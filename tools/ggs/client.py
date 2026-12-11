"""Async BLE client for the GGS controller (bleak). Works on Windows, macOS and Linux."""
from __future__ import annotations

import asyncio
import copy
import json
import logging
import sys
import time
from typing import Any, Callable

from bleak import BleakClient, BleakScanner

from .protocol import (NAME_PREFIX, NOTIFY_UUID, SERVICE_UUID, WRITE_UUID, Reassembler, block_of, build_frames,
                       is_blocked, split_path)


log = logging.getLogger("ggs.ble")


class GGSError(RuntimeError):
    pass


async def discover(timeout: float = 8.0, prefix: str = NAME_PREFIX, adapter: str | None = None):
    """Return advertised GGS controllers as (device, rssi). adapter: e.g. "hci0" (Linux only)."""
    kw = {"adapter": adapter} if adapter else {}
    found = await BleakScanner.discover(timeout=timeout, return_adv=True, **kw)
    out = []
    for dev, adv in found.values():
        name = adv.local_name or dev.name or ""
        if name.startswith(prefix) or SERVICE_UUID in (adv.service_uuids or []):
            out.append((dev, adv.rssi))
    return sorted(out, key=lambda x: -x[1])


class GGSClient:
    def __init__(self, address: str | None = None, chunk: int = 150, on_message: Callable[[dict], None] | None = None,
                 on_raw: Callable[[str, bytes], None] | None = None, proto: str = "auto",
                 adapter: str | None = None, on_disconnect: Callable[[], None] | None = None) -> None:
        """proto: "v1" plaintext, "v2" AES (like the vendor app) or "auto" – v2 first (what the vendor app
        sends, accepted by every firmware seen so far), v1 when v2 gets no reply or a write does not read back."""
        if proto not in ("auto", "v1", "v2"):
            raise ValueError("proto must be auto, v1 or v2")
        self.proto = proto
        self.version = 1 if proto == "v1" else 2
        self.on_info: Callable[[str], None] | None = None
        self.fell_back = False
        self.address = address
        self.chunk = chunk
        self.on_message = on_message
        self.on_raw = on_raw
        self.reasm = Reassembler()
        self.pending: dict[str, asyncio.Future] = {}
        self.lock = asyncio.Lock()
        self.last_set = 0.0
        self.last_id = 0
        self.pid = ""
        self.uid = ""
        self.ble: BleakClient | None = None
        self.adapter = adapter
        self.on_disconnect = on_disconnect
        self.scan_during_connect = True     # Linux: keep the scanner running while connecting (see connect)
        self.connect_timeout = 20.0

    async def __aenter__(self) -> "GGSClient":
        await self.connect()
        return self

    async def __aexit__(self, *exc) -> None:
        await self.disconnect()

    async def connect(self, scan_timeout: float = 15.0) -> None:
        target = self.address
        kw: dict = {"disconnected_callback": lambda _c: self._lost()}
        if self.adapter:
            kw["adapter"] = self.adapter
        if sys.platform.startswith("linux") and not hasattr(target, "details"):
            # BlueZ (5.55 and others) drops a "temporary" device as soon as discovery stops, so connecting
            # after a finished scan fails with "device ... not found". Keep scanning until connected.
            await self._connect_scanning(target, kw, scan_timeout)
        else:
            if not target:
                devs = await discover(adapter=self.adapter)
                if not devs:
                    raise GGSError("no controller found (is the phone app connected? only one BLE link is possible)")
                target = devs[0][0]
            self.ble = BleakClient(target, **kw)
            log.debug("GATT connect …")
            await self.ble.connect()
        log.debug("GATT connected, MTU %s – enabling notifications", getattr(self.ble, "mtu_size", "?"))
        await self.ble.start_notify(NOTIFY_UUID, self._notify)

    async def _connect_scanning(self, address: str | None, kw: dict, scan_timeout: float) -> None:
        found: asyncio.Future = asyncio.get_running_loop().create_future()
        want = (address or "").upper()

        def seen(dev, adv) -> None:
            name = adv.local_name or dev.name or ""
            ok = dev.address.upper() == want if want else (name.startswith(NAME_PREFIX) or SERVICE_UUID in (adv.service_uuids or []))
            if ok and not found.done():
                log.info("controller %s XX:XX:XX:XX:%s seen, RSSI %s dBm", name or "?", dev.address[-5:], adv.rssi)
                found.set_result((dev, adv.rssi))

        scanner = BleakScanner(detection_callback=seen, **({"adapter": self.adapter} if self.adapter else {}))
        log.debug("scanning for the controller (up to %.0f s) …", scan_timeout)
        await scanner.start()
        try:
            try:
                dev, rssi = await asyncio.wait_for(found, scan_timeout)
            except asyncio.TimeoutError:
                raise GGSError("controller not seen in the scan – out of range, switched off, or another device "
                               "(phone app, ESP32 bridge) holds the only BLE link") from None
            if rssi is not None and rssi < -90:
                log.warning("weak signal (%s dBm) – move the host/adapter closer to the controller", rssi)
            self.ble = BleakClient(dev, timeout=self.connect_timeout, **kw)
            if not self.scan_during_connect:
                # some adapters (Raspberry Pi on-board Broadcom/Cypress) cannot scan and connect at once
                await self._stop(scanner)
                scanner = None
            log.debug("GATT connect … (scanner %s, timeout %.0f s)", "running" if scanner else "stopped", self.connect_timeout)
            t0 = time.monotonic()
            try:
                await self.ble.connect()
            except BaseException:
                log.debug("GATT connect gave up after %.1f s", time.monotonic() - t0)
                try:
                    await self.ble.disconnect()     # cancel a pending LE connection in BlueZ
                except Exception:                   # noqa: BLE001
                    pass
                raise
            log.debug("GATT link up after %.1f s", time.monotonic() - t0)
        finally:
            if scanner:
                await self._stop(scanner)

    @staticmethod
    async def _stop(scanner) -> None:
        try:
            await scanner.stop()
        except Exception as e:            # noqa: BLE001 – a failing stop must not hide the real result
            log.debug("scanner stop: %s", e)
    @property
    def connected(self) -> bool:
        return bool(self.ble and self.ble.is_connected)

    async def disconnect(self) -> None:
        if self.ble and self.ble.is_connected:
            await self.ble.disconnect()

    def _lost(self) -> None:
        log.debug("BLE disconnected callback")
        for fut in list(self.pending.values()):
            if not fut.done():
                fut.set_exception(GGSError("BLE link lost"))
        self.pending.clear()
        if self.on_disconnect:
            self.on_disconnect()

    def _notify(self, _char, data: bytearray) -> None:
        if self.on_raw:
            self.on_raw("rx", bytes(data))
        for ver, text in self.reasm.feed(bytes(data)):
            if text is None:
                continue
            try:
                obj = json.loads(text)
            except ValueError:
                continue
            self.pid = obj.get("pid", self.pid) or self.pid
            self.uid = str(obj.get("uid", self.uid) or self.uid)
            fut = self.pending.pop(str(obj.get("msgId", "")), None)
            if fut and not fut.done():
                fut.set_result(obj)
            if self.on_message:
                self.on_message(obj)

    def _msg_id(self) -> str:
        mid = int(time.time() * 1000)
        if mid <= self.last_id:
            mid = self.last_id + 1
        self.last_id = mid
        return str(mid)

    def _fallback(self, why: str) -> bool:
        if self.proto == "auto" and not self.fell_back:
            self.fell_back = True
            self.version = 3 - self.version
            if self.on_info:
                self.on_info(f"switching to protocol v{self.version}: {why}")
            return True
        return False

    async def request(self, method: str, params: Any = None, timeout: float = 12.0) -> dict:
        if is_blocked(method):
            raise GGSError(f"method {method} is blocked by this tool")
        try:
            return await self._request(method, params, timeout)
        except asyncio.TimeoutError:
            if self._fallback(f"no reply to v{self.version} {method}"):
                return await self._request(method, params, timeout)
            raise GGSError(f"{method}: no reply within {timeout:.0f} s") from None

    async def _request(self, method: str, params: Any, timeout: float) -> dict:
        async with self.lock:
            if method.startswith("set"):
                wait = 1.0 - (time.monotonic() - self.last_set)
                if wait > 0:
                    await asyncio.sleep(wait)
                self.last_set = time.monotonic()
            msg = {"method": method, "msgId": self._msg_id(), "pid": self.pid, "uid": self.uid}
            if self.version == 2:
                msg["pcode"] = self.reasm.pcode
            if params is not None:
                msg["params"] = params
            fut = asyncio.get_running_loop().create_future()
            self.pending[msg["msgId"]] = fut
            frames = build_frames(msg, self.chunk, self.version, self.reasm.pcode)
            log.debug("tx %s msgId=%s v%d %d frame(s)", method, msg["msgId"], self.version, len(frames))
            for f in frames:
                if self.on_raw:
                    self.on_raw("tx", f)
                await self.ble.write_gatt_char(WRITE_UUID, f, response=True)
            try:
                reply = await asyncio.wait_for(fut, timeout)
            except asyncio.TimeoutError:
                log.debug("no reply to %s msgId=%s within %.0f s", method, msg["msgId"], timeout)
                raise
            finally:
                self.pending.pop(msg["msgId"], None)
        if reply.get("code", 200) != 200:
            raise GGSError(f"{method}: code {reply.get('code')} {reply.get('msg', '')}")
        return reply

    # -------------------------------------------------------------- convenience
    async def dev_state(self) -> dict:
        return (await self.request("getDevSta")).get("data", {})

    async def sys_state(self) -> dict:
        return (await self.request("getSysSta")).get("data", {}).get("sys", {})

    async def config_file(self) -> dict:
        return (await self.request("getConfigFile", timeout=30)).get("data", {}).get("configFile", {})

    async def get_field(self, key_path: list[str]) -> Any:
        r = await self.request("getConfigField", {"keyPath": key_path})
        return r.get("data", {}).get(key_path[-1]) if key_path else r.get("data")

    async def update_block(self, key_path: list[str], mutate: Callable[[dict], None], create: bool = False) -> dict:
        """SAFE WRITE: the controller replaces the whole block – read, modify, write full block, read back."""
        cur = await self.get_field(key_path)
        if not isinstance(cur, dict) or (not cur and not create):
            raise GGSError(f"block {'/'.join(key_path)} is empty on the controller (module not connected?)")
        new = copy.deepcopy(cur)
        mutate(new)
        if new == cur:
            return cur
        await self.request("setConfigField", {"keyPath": key_path, key_path[-1]: new})
        back = await self.get_field(key_path)
        if back != new and self._fallback(f"v{self.version} write was not applied"):
            await self.request("setConfigField", {"keyPath": key_path, key_path[-1]: new})
            back = await self.get_field(key_path)
        if back != new:
            raise GGSError(f"readback of {'/'.join(key_path)} differs – controller rejected the change")
        return back

    async def set_path(self, dotted: str, value: Any) -> dict:
        path = split_path(dotted)
        blk = block_of(path)
        rel = path[len(blk):]
        if not rel:
            return await self.update_block(blk, lambda b: (b.clear(), b.update(value)), create=True)

        def mutate(b: dict) -> None:
            node: Any = b
            for k in rel[:-1]:
                node = node[int(k)] if isinstance(node, list) else node.setdefault(k, {})
            last = rel[-1]
            if isinstance(node, list):
                node[int(last)] = value
            else:
                node[last] = value
        return await self.update_block(blk, mutate, create=blk[0] == "outlet")

    async def sync_time(self, tz_name: str = "Europe/Berlin", tz_posix: str = "CET-1CEST,M3.5.0,M10.5.0/3") -> dict:
        return await self.request("setDevTimezone", {"timezone": tz_name, "TZ": tz_posix, "UTC": int(time.time()), "gmtoff": 0})

    async def alarm_log(self, limit: int = 200, start_id: int | None = None) -> dict:
        p: dict = {"limit": limit}
        if start_id is not None:
            p["id"] = start_id
        return (await self.request("getAlarmLog", p, timeout=20)).get("data", {})
