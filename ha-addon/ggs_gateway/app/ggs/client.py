"""Async BLE client for the GGS controller (bleak). Works on Windows, macOS and Linux."""
from __future__ import annotations

import asyncio
import copy
import json
import time
from typing import Any, Callable

from bleak import BleakClient, BleakScanner

from .protocol import (NAME_PREFIX, NOTIFY_UUID, SERVICE_UUID, WRITE_UUID, Reassembler, block_of, build_frames,
                       is_blocked, split_path)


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

    async def __aenter__(self) -> "GGSClient":
        await self.connect()
        return self

    async def __aexit__(self, *exc) -> None:
        await self.disconnect()

    async def connect(self) -> None:
        target = self.address
        if not target:
            devs = await discover(adapter=self.adapter)
            if not devs:
                raise GGSError("no controller found (is the phone app connected? only one BLE link is possible)")
            target = devs[0][0]
        kw: dict = {"disconnected_callback": lambda _c: self._lost()}
        if self.adapter:
            kw["adapter"] = self.adapter
        self.ble = BleakClient(target, **kw)
        await self.ble.connect()
        await self.ble.start_notify(NOTIFY_UUID, self._notify)

    @property
    def connected(self) -> bool:
        return bool(self.ble and self.ble.is_connected)

    async def disconnect(self) -> None:
        if self.ble and self.ble.is_connected:
            await self.ble.disconnect()

    def _lost(self) -> None:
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
            for f in build_frames(msg, self.chunk, self.version, self.reasm.pcode):
                if self.on_raw:
                    self.on_raw("tx", f)
                await self.ble.write_gatt_char(WRITE_UUID, f, response=True)
            try:
                reply = await asyncio.wait_for(fut, timeout)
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
