"""BLE link manager: keeps one connection to the GGS controller, polls it and caches state/system/config."""
from __future__ import annotations

import asyncio
import logging
import sys
import time
from typing import Any, Callable

from ggs.client import GGSClient, GGSError, discover
from ggs.protocol import split_path

from . import diag

log = logging.getLogger("ggs.link")


class Link:
    """Events (listener(event, data)):
    link    "connecting" | "connected" | "disconnected" | "paused" | "disabled"
    devsta  getDevSta data          sys     getSysSta sys object
    config  dotted block path that changed ("" = whole configFile)
    message every decoded message (pushes and replies)
    proto   active protocol version  log     (level, text)"""

    def __init__(self, cfg: dict) -> None:
        self.cfg = cfg
        b = cfg["ble"]
        self.address = b.get("address") or None
        self.adapter = b.get("adapter") or None
        self.proto = b.get("proto", "auto")
        self.chunk = int(b.get("chunk") or 150)
        self.poll = max(3.0, float(b.get("poll") or 10))
        self.enabled = bool(b.get("enabled", True))
        self.paused_until = 0.0
        self.client: GGSClient | None = None
        self.state = "disconnected"
        self.devsta: dict = {}
        self.sys: dict = {}
        self.config: dict = {}
        self.t_devsta = self.t_sys = self.t_config = 0.0
        self.listeners: list[Callable[[str, Any], None]] = []
        self._wake = asyncio.Event()
        self._lost = asyncio.Event()
        self._refresh = asyncio.Event()
        self._last_time_sync = 0.0
        self.diag: dict = {}
        self.last_error = ""
        self._diag_sig = ""
        self.attempts = 0

    # ------------------------------------------------------------------ events
    def on(self, fn: Callable[[str, Any], None]) -> None:
        self.listeners.append(fn)

    def emit(self, ev: str, data: Any = None) -> None:
        for fn in self.listeners:
            try:
                fn(ev, data)
            except Exception:  # a broken listener must not stop the link
                log.exception("listener failed on %s", ev)

    def info(self, level: str, text: str) -> None:
        getattr(log, {"ok": "info", "err": "error", "warn": "warning"}.get(level, level), log.info)(text)
        self.emit("log", (level, text))

    def _set(self, st: str) -> None:
        if st != self.state:
            self.state = st
            self.emit("link", st)

    @property
    def connected(self) -> bool:
        return bool(self.client and self.client.connected and self.state == "connected")

    @property
    def version(self) -> int:
        return self.client.version if self.client else (1 if self.proto == "v1" else 2)

    # ------------------------------------------------------------------ control
    def set_enabled(self, on: bool) -> None:
        self.enabled = on
        self.paused_until = 0.0
        self._kick()

    def pause(self, minutes: float) -> None:
        self.paused_until = time.time() + max(1.0, minutes) * 60
        self.info("info", f"BLE link released for {minutes:g} min (phone app can connect now)")
        self._kick()

    def set_proto(self, proto: str) -> None:
        if proto in ("auto", "v1", "v2"):
            self.proto = proto
            if self.client:
                self.client.proto = proto
                self.client.version = 1 if proto == "v1" else 2
                self.client.fell_back = False
            self.emit("proto", self.version)

    def refresh(self) -> None:
        self._refresh.set()

    def _kick(self) -> None:
        self._wake.set()
        self._lost.set()

    # ------------------------------------------------------------------ main loop
    async def run(self) -> None:
        backoff = 5.0
        if not self.cfg["ble"].get("simulate"):
            self.check_bluetooth(force=True)
        while True:
            self._wake.clear()
            if not self.enabled or time.time() < self.paused_until:
                self._set("disabled" if not self.enabled else "paused")
                wait = 30.0 if not self.enabled else min(30.0, self.paused_until - time.time())
                await self._sleep(self._wake, max(1.0, wait))
                continue
            self._set("connecting")
            self._lost.clear()
            self.attempts += 1
            sim = bool(self.cfg["ble"].get("simulate"))
            cls = GGSClient
            if sim:
                from .fake import FakeClient as cls
            c = cls(self.address, chunk=self.chunk, on_message=self._on_message, proto=self.proto,
                    adapter=self.adapter, on_disconnect=self._lost.set)
            c.on_info = lambda s: (self.info("info", s), self.emit("proto", c.version))
            # alternate: scanner running during connect (BlueZ keeps the device) / stopped (Broadcom chips)
            c.scan_during_connect = self.attempts % 2 == 1
            try:
                if not sim:
                    await self._find(c)
                log.debug("connecting to %s (adapter %s, proto %s, chunk %d)", diag.mask(str(getattr(c.address, "address", c.address))),
                          self.adapter or "default", self.proto, self.chunk)
                await asyncio.wait_for(c.connect(), 45)
                self.client = c
                self._set("connected")
                self.info("ok", f"BLE connected to the controller (attempt {self.attempts})")
                self.attempts = 0
                self.last_error = ""
                self.emit("proto", c.version)
                backoff = 5.0
                await asyncio.sleep(1.5)            # first pushes carry pid/uid
                await self.refresh_all()
                await self._poll_loop()
            except (GGSError, asyncio.TimeoutError, OSError, Exception) as e:  # bleak raises many types
                msg = str(e) or type(e).__name__
                self.last_error = msg
                why = diag.explain(msg)
                if self.state == "connecting":
                    # stays a warning for the first tries, then an error (visible at log level "error")
                    self.info("err" if self.attempts >= 3 else "warn",
                              f"BLE connect failed (attempt {self.attempts}): {msg}" + (f" → {why}" if why else ""))
                else:
                    self.info("warn", f"BLE link: {msg}" + (f" → {why}" if why else ""))
                log.debug("BLE exception", exc_info=True)
                if not sim:
                    self.check_bluetooth(force=self.attempts == 1)
            finally:
                self.client = None
                try:
                    await asyncio.wait_for(c.disconnect(), 10)
                except Exception:
                    pass
                if self.state == "connected":
                    self.info("warn", "BLE disconnected")
                self._set("disconnected")
            if self.enabled and time.time() >= self.paused_until:
                log.debug("next BLE attempt in %.0f s", backoff)
                await self._sleep(self._wake, backoff)
                backoff = min(backoff * 2, 120.0)

    async def _find(self, c: GGSClient) -> None:
        """Scan (when no address is configured) and log what is around – helps the most with 'never connects'."""
        if self.address or sys.platform.startswith("linux"):
            return          # Linux: GGSClient scans while it connects (BlueZ drops devices once a scan ends)
        log.debug("scanning 8 s for %s… (adapter %s)", "SF-GGS-CB", self.adapter or "default")
        devs = await discover(adapter=self.adapter)
        if not devs:
            raise GGSError("no controller found in the scan (out of range, switched off, or the phone app / "
                           "ESP32 bridge holds the only BLE link)")
        for d, rssi in devs:
            log.debug("found %s %s RSSI %s", d.name, diag.mask(d.address), rssi)
        d, rssi = devs[0]
        log.info("controller %s %s found, RSSI %s dBm%s", d.name or "SF-GGS-CB", diag.mask(d.address), rssi,
                 " (weak signal – move the host closer)" if rssi is not None and rssi < -85 else "")
        c.address = d

    def check_bluetooth(self, force: bool = False) -> dict:
        """Run the host Bluetooth diagnosis; log problems as errors when they change (else at debug)."""
        self.diag = diag.bluetooth()
        sig = ";".join(p["code"] for p in self.diag["problems"])
        lvl = logging.ERROR if self.diag["problems"] else logging.INFO
        if force or sig != self._diag_sig:
            self._diag_sig = sig
            log.log(logging.INFO if not self.diag["problems"] else logging.WARNING, "Bluetooth diagnosis: %s", diag.summary(self.diag))
            for p in self.diag["problems"]:
                log.log(lvl, "Bluetooth problem: %s", p["text"])
                self.emit("log", ("err", "Bluetooth: " + p["text"]))
        else:
            log.debug("Bluetooth diagnosis unchanged: %s", diag.summary(self.diag))
        return self.diag

    @staticmethod
    async def _sleep(ev: asyncio.Event, seconds: float) -> None:
        try:
            await asyncio.wait_for(ev.wait(), seconds)
        except asyncio.TimeoutError:
            pass

    async def _poll_loop(self) -> None:
        fails = 0
        last_sys = time.time()
        while self.client and self.client.connected and self.enabled and time.time() >= self.paused_until:
            self._refresh.clear()
            done, _ = await asyncio.wait({asyncio.ensure_future(self._lost.wait()), asyncio.ensure_future(self._refresh.wait())},
                                         timeout=self.poll, return_when=asyncio.FIRST_COMPLETED)
            for t in _:
                t.cancel()
            if self._lost.is_set():
                return
            try:
                if self._refresh.is_set():
                    await self.refresh_all()
                    last_sys = time.time()
                elif time.time() - self.t_devsta >= self.poll - 0.5:
                    await self.refresh_state()
                if time.time() - last_sys > 300:
                    last_sys = time.time()
                    await self.refresh_sys()
                await self._auto_time_sync()
                fails = 0
            except GGSError as e:
                fails += 1
                self.info("warn", f"poll: {e}")
                if fails >= 3:
                    raise GGSError("controller does not answer – reconnecting") from None

    async def _auto_time_sync(self) -> None:
        t = self.cfg["time"]
        if t.get("auto_sync") and time.time() > 1_700_000_000 and time.time() - self._last_time_sync > 86400:
            self._last_time_sync = time.time()
            try:
                await self.client.sync_time(t["tz_name"], t["tz_posix"])
                self.info("ok", f"controller clock synced ({t['tz_name']})")
            except GGSError as e:
                self.info("warn", f"time sync: {e}")

    # ------------------------------------------------------------------ requests
    def need(self) -> GGSClient:
        if not self.connected:
            raise GGSError("controller not connected (BLE " + self.state + ")")
        return self.client

    async def request(self, method: str, params: Any = None, timeout: float = 12.0) -> dict:
        return await self.need().request(method, params, timeout)

    async def refresh_state(self) -> dict:
        await self.request("getDevSta")       # cache updated in _on_message
        return self.devsta

    async def refresh_sys(self) -> dict:
        await self.request("getSysSta")
        return self.sys

    async def refresh_config(self) -> dict:
        r = await self.request("getConfigFile", timeout=30)
        cf = (r.get("data") or {}).get("configFile") or {}
        if not cf.get("outlet"):
            try:
                o = await self.request("getConfigField", {"keyPath": ["outlet"]})
                if (o.get("data") or {}).get("outlet"):
                    cf["outlet"] = o["data"]["outlet"]
            except GGSError:
                pass
        self.config = cf
        self.t_config = time.time()
        self.emit("config", "")
        return cf

    async def refresh_all(self) -> None:
        await self.refresh_sys()
        await self.refresh_state()
        await self.refresh_config()

    def store_block(self, path: list[str], value: Any) -> None:
        node = self.config
        for k in path[:-1]:
            node = node.setdefault(k, {})
        node[path[-1]] = value
        self.emit("config", ".".join(path))

    async def update_block(self, path: list[str], mutate, create: bool = False) -> dict:
        back = await self.need().update_block(path, mutate, create)
        self.store_block(path, back)
        self._refresh_soon()
        return back

    async def set_path(self, dotted: str, value: Any) -> dict:
        from ggs.protocol import block_of
        path = split_path(dotted)
        back = await self.need().set_path(dotted, value)
        self.store_block(block_of(path), back)
        self._refresh_soon()
        return back

    def note_write(self, params: Any) -> None:
        """A raw setConfigField (from the web app) went through: keep the cache in step."""
        if isinstance(params, dict) and isinstance(params.get("keyPath"), list) and params["keyPath"]:
            kp = [str(k) for k in params["keyPath"]]
            if kp[-1] in params:
                self.store_block(kp, params[kp[-1]])
        self._refresh_soon()

    def _refresh_soon(self) -> None:
        async def later():
            await asyncio.sleep(1.2)
            if self.connected:
                try:
                    await self.refresh_state()
                except GGSError:
                    pass
        asyncio.get_running_loop().create_task(later())

    # ------------------------------------------------------------------ incoming
    def _on_message(self, obj: dict) -> None:
        m, d = obj.get("method"), obj.get("data")
        log.debug("rx %s msgId=%s code=%s", m, obj.get("msgId"), obj.get("code"))
        if m == "getDevSta" and isinstance(d, dict):
            self.devsta = d
            self.t_devsta = time.time()
            self.emit("devsta", d)
        elif m == "getSysSta" and isinstance(d, dict) and isinstance(d.get("sys"), dict):
            self.sys = d["sys"]
            self.t_sys = time.time()
            self.emit("sys", self.sys)
        self.emit("message", obj)
