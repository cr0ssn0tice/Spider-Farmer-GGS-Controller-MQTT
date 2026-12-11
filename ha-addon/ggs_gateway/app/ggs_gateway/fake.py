"""Simulated controller (--simulate): same request/answer behaviour as the GGS (whole-block replace,
code 200 for everything), no Bluetooth needed. Used for tests and for trying the gateway without hardware."""
from __future__ import annotations

import asyncio
import copy
import random
import time
from typing import Any

from ggs.client import GGSClient


def _period(start: int, bright: int = 85) -> list:
    return [{"enabled": 1, "weekmask": 127, "startTime": start, "brightness": bright, "fadeTime": 600}]


CONFIG = {
    "device": {
        "light": {"modeType": 1, "mOnOff": 1, "mLevel": 60, "lastAutoModeType": 1, "timePeriod": _period(21600)},
        "light2": {},
        "fan": {"modeType": 0, "mOnOff": 1, "mLevel": 3, "shakeLevel": 10, "lastAutoModeType": 1},
        "blower": {"modeType": 0, "mOnOff": 1, "mLevel": 40, "lastAutoModeType": 3},
        "humidifier": {"modeType": 4, "mOnOff": 0, "mLevel": 5, "lastAutoModeType": 4},
        "dehumidifier": {"modeType": 0, "mOnOff": 0, "mLevel": 5},
        "heater": {"modeType": 0, "mOnOff": 0, "mLevel": 5},
    },
    "outlet": {f"O{n}": {"modeType": 0, "mOnOff": 0} for n in range(1, 5)},
    "target": {"temp": {"targetDay": 26, "targetNight": 22}, "humi": {"targetDay": 60, "targetNight": 55},
               "co2": {"targetDay": 800, "targetNight": 600}},
    "alarm": {"temp": {"vmin": 15, "vmax": 35}, "humi": {"vmin": 30, "vmax": 85}},
    "system": {"tempUnit": 0},
}


class FakeClient(GGSClient):
    def __init__(self, *a, **kw) -> None:
        super().__init__(*a, **kw)
        self.cfg = copy.deepcopy(CONFIG)
        self._up = False
        self.t0 = time.time()

    @property
    def connected(self) -> bool:
        return self._up

    async def connect(self) -> None:
        await asyncio.sleep(0.2)
        self._up = True

    async def disconnect(self) -> None:
        self._up = False

    def drop(self) -> None:
        """Test hook: behave like a lost BLE link."""
        self._up = False
        self._lost()

    def _devsta(self) -> dict:
        t = time.time() - self.t0
        out: dict = {"sensor": {"temp": round(25 + 1.5 * __import__("math").sin(t / 60) + random.uniform(-0.1, 0.1), 1),
                                "humi": round(58 + random.uniform(-0.5, 0.5), 1), "vpd": 1.32, "co2": 720,
                                "isDayEnvTarget": 1, "isDaySensor": 1}}
        for k, b in self.cfg["device"].items():
            if not b:
                out[k] = {"level": 0}
                continue
            on = b.get("mOnOff", 0) if b.get("modeType") == 0 else 1
            out[k] = {"modeType": b.get("modeType", 0), "on": on, "level": b.get("mLevel", 0) if on else 0}
        out["outlet"] = {k: {"on": v.get("mOnOff", 0)} for k, v in self.cfg["outlet"].items()}
        return out

    async def _request(self, method: str, params: Any, timeout: float) -> dict:
        if not self._up:
            raise asyncio.TimeoutError()
        await asyncio.sleep(0.05)
        data: Any = {}
        if method == "getDevSta":
            data = self._devsta()
        elif method == "getSysSta":
            data = {"sys": {"ver": "sim", "hwver": "sim", "localtime": time.strftime("%Y-%m-%d %H:%M:%S"),
                            "timezone": "Europe/Berlin", "upTime": int(time.time() - self.t0)}}
        elif method == "getConfigFile":
            data = {"configFile": copy.deepcopy(self.cfg)}
        elif method == "getConfigField":
            node: Any = self.cfg
            for k in params["keyPath"]:
                node = node.get(k, {}) if isinstance(node, dict) else {}
            data = {params["keyPath"][-1]: copy.deepcopy(node)}
        elif method == "setConfigField":
            kp = params["keyPath"]
            node = self.cfg
            for k in kp[:-1]:
                node = node.setdefault(k, {})
            node[kp[-1]] = copy.deepcopy(params[kp[-1]])          # whole block replace, like the device
        reply = {"method": method, "code": 200, "msg": "ok", "data": data, "pid": "sim", "uid": "sim"}
        if self.on_message:
            self.on_message(reply)
        return reply
