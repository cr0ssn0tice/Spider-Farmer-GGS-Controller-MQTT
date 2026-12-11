"""Typed commands and the text command language (same as the ESP32 bridge, docs/COMMANDS.md)."""
from __future__ import annotations

import json
import time
from dataclasses import dataclass
from typing import Any

from ggs.client import GGSError
from ggs.protocol import is_blocked, split_path

from .link import Link


@dataclass(frozen=True)
class Module:
    key: str
    name: str
    min_level: int
    max_level: int
    dimmable: bool


MODULES = [
    Module("light", "Light 1", 0, 100, True),
    Module("light2", "Light 2", 0, 100, True),
    Module("fan", "Clip fan", 1, 10, True),
    Module("blower", "Inline fan", 25, 100, True),
    Module("humidifier", "Humidifier", 0, 10, True),
    Module("dehumidifier", "Dehumidifier", 0, 10, False),
    Module("heater", "Heater", 0, 10, False),
]
BY_KEY = {m.key: m for m in MODULES}

LIGHT_MODES = {0: "manual", 1: "schedule", 12: "ppfd"}
FAN_MODES = {0: "manual", 1: "schedule", 2: "cycle", 3: "temp_only", 4: "humi_only", 7: "temp_priority",
             8: "humi_priority", 13: "temp_and_humi"}
CLIMATE_MODES = {0: "manual", 1: "schedule", 2: "cycle", 3: "climate_temp", 4: "climate_humi"}


def modes_for(m: str) -> dict[int, str]:
    if m.startswith("light"):
        return LIGHT_MODES
    if m in ("fan", "blower"):
        return FAN_MODES
    return CLIMATE_MODES


def mode_name(m: str, code: int) -> str:
    return modes_for(m).get(code, str(code))


def mode_code(m: str, name: str) -> int:
    name = name.strip().lower()
    for c, n in modes_for(m).items():
        if n == name:
            return c
    if name == "auto":
        return -1
    return int(float(name))


def find_module(key: str) -> Module | None:
    return BY_KEY.get((key or "").lower())


def result(ok: bool, cmd: str, payload: Any = None) -> dict:
    d: dict = {"ok": ok, "cmd": cmd}
    if not ok:
        d["error"] = str(payload)
    elif payload is not None:
        d["result"] = payload
    return d


def on_off(v: str) -> bool | None:
    v = (v or "").strip().lower()
    if v in ("on", "1", "true"):
        return True
    if v in ("off", "0", "false"):
        return False
    return None


class Commands:
    def __init__(self, link: Link) -> None:
        self.link = link

    # ------------------------------------------------------------------ status
    def present(self, m: str) -> bool:
        d = self.link.devsta.get(m)
        cfg = (self.link.config.get("device") or {}).get(m)
        live = isinstance(d, dict) and ("on" in d or "modeType" in d or (d.get("level") or 0) > 0)
        return live or (isinstance(cfg, dict) and len(cfg) > 0)

    def status_on(self, m: str) -> bool:
        d = self.link.devsta.get(m) or {}
        if isinstance(d.get("on"), int):
            return d["on"] != 0
        return (d.get("level") or 0) > 0

    def status_level(self, m: str) -> int:
        return int((self.link.devsta.get(m) or {}).get("level") or 0)

    def status_mode(self, m: str) -> int:
        d = self.link.devsta.get(m) or {}
        if isinstance(d.get("modeType"), int):
            return d["modeType"]
        v = ((self.link.config.get("device") or {}).get(m) or {}).get("modeType")
        return v if isinstance(v, int) else -1

    # ------------------------------------------------------------------ typed
    @staticmethod
    def _remember_auto(b: dict) -> None:
        if isinstance(b.get("lastAutoModeType"), int) and isinstance(b.get("modeType"), int) and b["modeType"] != 0:
            b["lastAutoModeType"] = b["modeType"]

    async def _run(self, cmd: str, coro) -> dict:
        try:
            r = await coro
            return result(True, cmd, r)
        except (GGSError, ValueError, KeyError, IndexError, TypeError) as e:
            return result(False, cmd, e)

    async def power(self, module: str, on: bool) -> dict:
        mi = find_module(module)
        cmd = f"power {module} {'on' if on else 'off'}"
        if not mi:
            return result(False, cmd, "unknown module")
        last = self.status_level(mi.key)

        def mutate(b: dict) -> None:
            self._remember_auto(b)
            b["modeType"] = 0
            b["mOnOff"] = 1 if on else 0
            if on:
                lvl = b.get("mLevel") or 0
                if lvl < mi.min_level or lvl <= 0:
                    lvl = last if last > 0 else (60 if mi.max_level > 10 else 5)
                b["mLevel"] = max(max(1, mi.min_level), min(mi.max_level, lvl))
        return await self._run(cmd, self.link.update_block(["device", mi.key], mutate))

    async def level(self, module: str, level: int) -> dict:
        mi = find_module(module)
        cmd = f"level {module} {level}"
        if not mi:
            return result(False, cmd, "unknown module")
        if level <= 0:
            return await self.power(module, False)
        lvl = max(max(1, mi.min_level), min(mi.max_level, level))

        def mutate(b: dict) -> None:
            self._remember_auto(b)
            b.update(modeType=0, mOnOff=1, mLevel=lvl)
        return await self._run(cmd, self.link.update_block(["device", mi.key], mutate))

    async def mode(self, module: str, code: int) -> dict:
        mi = find_module(module)
        cmd = f"mode {module} {code}"
        if not mi:
            return result(False, cmd, "unknown module")

        def mutate(b: dict) -> None:
            c = code
            if c < 0:
                c = b.get("lastAutoModeType") or 1
            elif c != 0 and isinstance(b.get("lastAutoModeType"), int):
                b["lastAutoModeType"] = c
            b["modeType"] = c
        return await self._run(cmd, self.link.update_block(["device", mi.key], mutate))

    async def outlet(self, n: int, on: bool) -> dict:
        cmd = f"outlet {n} {'on' if on else 'off'}"
        if not 1 <= n <= 10:
            return result(False, cmd, "outlet 1-10")
        return await self._run(cmd, self.link.update_block(["outlet", f"O{n}"], lambda b: b.update(modeType=0, mOnOff=1 if on else 0), True))

    async def outlet_mode(self, n: int, code: int) -> dict:
        cmd = f"outlet {n} mode {code}"
        if not 1 <= n <= 10:
            return result(False, cmd, "outlet 1-10")
        return await self._run(cmd, self.link.update_block(["outlet", f"O{n}"], lambda b: b.update(modeType=code), True))

    async def time_sync(self, utc: int = 0) -> dict:
        t = self.link.cfg["time"]
        utc = int(utc or time.time())
        cmd = f"time {utc}"
        if utc < 1_600_000_000:
            return result(False, cmd, "host has no valid time")
        params = {"timezone": t["tz_name"], "TZ": t["tz_posix"], "UTC": utc, "gmtoff": 0}
        return await self._run(cmd, self._data(self.link.request("setDevTimezone", params)))

    async def set_path(self, path: str, value: Any) -> dict:
        return await self._run(f"set {path}", self.link.set_path(path, value))

    @staticmethod
    async def _data(coro):
        r = await coro
        return r.get("data")

    async def backup(self) -> dict:
        return await self._run("backup", self.link.refresh_config())

    async def restore(self, doc: dict) -> list[dict]:
        cf = doc.get("configFile") if isinstance(doc.get("configFile"), dict) else doc
        out = []
        for k, v in (cf.get("device") or {}).items():
            if isinstance(v, dict) and v:
                out.append(await self._run(f"restore device.{k}", self.link.set_path(f"device.{k}", v)))
        for b in ("alarm", "target", "system"):
            if isinstance(cf.get(b), dict) and cf[b]:
                out.append(await self._run(f"restore {b}", self.link.set_path(b, cf[b])))
        return out

    async def raw(self, method: str, params: Any = None) -> dict:
        cmd = f"raw {method}"
        if is_blocked(method):
            return result(False, cmd, "method is blocked")
        r = await self._run(cmd, self.link.request(method, params, timeout=30))
        if r["ok"] and method == "setConfigField":
            self.link.note_write(params)
        return r

    # ------------------------------------------------------------------ text commands
    async def run(self, line: str) -> dict:
        full = line.strip()
        parts = full.split(None, 1)
        if not parts:
            return result(False, full, "empty command")
        cmd, rest = parts[0].lower(), (parts[1] if len(parts) > 1 else "")
        args = rest.split()

        def fail(e: str) -> dict:
            return result(False, full, e)

        if cmd == "power":
            on = on_off(args[1]) if len(args) > 1 else None
            return fail("usage: power <module> on|off") if on is None else await self.power(args[0], on)
        if cmd == "level":
            return fail("usage: level <module> <n>") if len(args) < 2 else await self.level(args[0], int(float(args[1]) + 0.5))
        if cmd == "mode":
            if len(args) < 2:
                return fail("usage: mode <module> <code>|auto")
            try:
                return await self.mode(args[0], mode_code(args[0], args[1]))
            except ValueError:
                return fail("unknown mode")
        if cmd == "outlet":
            if len(args) < 2 or not args[0].isdigit():
                return fail("usage: outlet <1-10> on|off|mode <n>")
            if args[1].lower() == "mode" and len(args) > 2:
                return await self.outlet_mode(int(args[0]), int(args[2]))
            on = on_off(args[1])
            return fail("usage: outlet <1-10> on|off|mode <n>") if on is None else await self.outlet(int(args[0]), on)
        if cmd == "set":
            sp = rest.split(None, 1)
            if len(sp) < 2:
                return fail("usage: set <path> <json value>")
            return await self.set_path(sp[0], parse_value(sp[1]))
        if cmd == "get":
            if not args:
                return fail("usage: get <path>")
            p = split_path(args[0])
            if p[0] in ("state", "sys"):
                node: Any = self.link.devsta if p[0] == "state" else self.link.sys
                try:
                    for k in p[1:]:
                        node = node[int(k)] if isinstance(node, list) else node[k]
                except (KeyError, IndexError, ValueError, TypeError):
                    return fail(f"no such {p[0]} path")
                return result(True, full, node)
            return await self._run(full, self._get(p))
        if cmd == "time":
            return await self.time_sync(int(args[0]) if args and args[0].isdigit() else 0)
        if cmd == "refresh":
            self.link.refresh()
            return result(True, full)
        if cmd == "raw":
            try:
                q = json.loads(rest)
                return await self.raw(q["method"], q.get("params"))
            except (ValueError, KeyError, TypeError):
                return fail('usage: raw {"method":"getDevSta","params":{...}}')
        if cmd == "ble":
            a = args[0].lower() if args else ""
            if a == "on":
                self.link.set_enabled(True)
            elif a == "off":
                self.link.set_enabled(False)
            elif a == "pause":
                self.link.pause(float(args[1]) if len(args) > 1 else 30)
            else:
                return fail("usage: ble on|off|pause <minutes>")
            return result(True, full)
        return fail("unknown command (power, level, mode, outlet, set, get, time, refresh, raw, ble)")

    async def _get(self, p: list[str]) -> Any:
        # the device cannot index lists: ask for the block up to the first index, resolve the rest locally
        i = next((k for k, s in enumerate(p) if s.isdigit()), len(p))
        r = await self.link.request("getConfigField", {"keyPath": p[:i]})
        node: Any = (r.get("data") or {}).get(p[i - 1]) if i else r.get("data")
        for k in p[i:]:
            node = node[int(k)] if isinstance(node, list) else node[k]
        return node


def parse_value(s: str) -> Any:
    s = s.strip()
    try:
        return json.loads(s)
    except ValueError:
        return s
