"""MQTT bridge – same topics as the ESP32 bridge (docs/MQTT.md), including Home Assistant discovery."""
from __future__ import annotations

import asyncio
import json
import logging
import ssl
from typing import Any

import paho.mqtt.client as mqtt

from . import __version__
from .commands import MODULES, Commands, find_module, mode_code, mode_name, modes_for, on_off, parse_value
from .link import Link

log = logging.getLogger("ggs.mqtt")


def _client(cid: str) -> mqtt.Client:
    try:                                    # paho-mqtt 2.x
        from paho.mqtt.enums import CallbackAPIVersion
        return mqtt.Client(CallbackAPIVersion.VERSION2, client_id=cid)
    except ImportError:                     # paho-mqtt 1.x (Debian bullseye/bookworm packages)
        return mqtt.Client(client_id=cid)


SENSORS = [("temp", "Temperature", "°C", "temperature"), ("humi", "Humidity", "%", "humidity"), ("vpd", "VPD", "kPa", None),
           ("co2", "CO2", "ppm", "carbon_dioxide"), ("ppfd", "PPFD", "µmol/m²/s", None),
           ("tempSoil", "Soil temperature", "°C", "temperature"), ("humiSoil", "Soil moisture", "%", "moisture"),
           ("ECSoil", "Soil EC", "mS/cm", None)]
TARGETS = [("t_day", "Target temp day", "temp", "targetDay", 10, 40, 0.5, "°C"),
           ("t_night", "Target temp night", "temp", "targetNight", 10, 40, 0.5, "°C"),
           ("h_day", "Target humidity day", "humi", "targetDay", 20, 95, 1, "%"),
           ("h_night", "Target humidity night", "humi", "targetNight", 20, 95, 1, "%"),
           ("c_day", "Target CO2 day", "co2", "targetDay", 0, 2500, 50, "ppm"),
           ("c_night", "Target CO2 night", "co2", "targetNight", 0, 2500, 50, "ppm")]


class MqttBridge:
    def __init__(self, cfg: dict, link: Link, cmds: Commands) -> None:
        self.cfg = cfg
        m = cfg["mqtt"]
        self.m = m
        self.link = link
        self.cmds = cmds
        self.base = f"{m['base'].strip('/')}/{m['id']}"
        self.id = m["id"]
        self.loop: asyncio.AbstractEventLoop | None = None
        self.cache: dict[str, str] = {}
        self.announced = ""
        self.up = False
        self.c = _client(f"ggs-gateway-{self.id}")
        link.on(self._on_link)

    def t(self, sub: str) -> str:
        return f"{self.base}/{sub}"

    # ------------------------------------------------------------------ connection
    def start(self) -> None:
        self.loop = asyncio.get_running_loop()
        m = self.m
        if m.get("user"):
            self.c.username_pw_set(m["user"], m.get("password") or None)
        if m.get("tls"):
            self.c.tls_set(cert_reqs=ssl.CERT_REQUIRED)
        self.c.will_set(self.t("status"), "offline", qos=1, retain=True)
        self.c.on_connect = self._on_connect
        self.c.on_disconnect = self._on_disconnect
        self.c.on_message = self._on_message
        self.c.reconnect_delay_set(2, 60)
        self.c.enable_logger(logging.getLogger("ggs.paho"))       # paho's own messages (debug: every packet)
        log.info("MQTT: connecting to %s:%s as %s (topics %s/…)", m["host"], m["port"], m.get("user") or "anonymous", self.base)
        self.c.connect_async(m["host"], int(m["port"]), keepalive=30)
        self.c.loop_start()

    def stop(self) -> None:
        if self.up:
            info = self.c.publish(self.t("status"), "offline", qos=1, retain=True)
            try:
                info.wait_for_publish(2)            # paho >= 1.6
            except TypeError:                       # paho 1.5 (Debian bullseye): no timeout argument
                import time
                for _ in range(20):
                    if info.is_published():
                        break
                    time.sleep(0.1)
        self.c.disconnect()
        self.c.loop_stop()

    def _on_connect(self, client, userdata, flags, rc, *props) -> None:
        if (rc if isinstance(rc, int) else getattr(rc, "value", 0)) != 0:
            log.error("MQTT: connect refused by %s:%s (%s) – check user/password of the broker", self.m["host"], self.m["port"],
                      mqtt.connack_string(rc) if isinstance(rc, int) else rc)
            return
        self.up = True
        self.cache.clear()
        self.announced = ""
        log.info("MQTT: connected")
        client.publish(self.t("status"), "online", qos=1, retain=True)
        for sub in ("+/power/set", "+/level/set", "+/mode/set", "outlet/+/set", "outlet/+/mode/set", "set/#", "cmd", "raw",
                    "backup/get", "restore", "ble/set", "time/set", "refresh/set"):
            client.subscribe(self.t(sub))
        if self.m.get("ha_discovery"):
            client.subscribe(f"{self.m['ha_prefix']}/status")
        self._threadsafe(self.publish_all)

    def _on_disconnect(self, client, userdata, *a) -> None:
        if self.up:
            log.warning("MQTT: disconnected (%s) – reconnecting", a[-2] if len(a) >= 2 else (a[0] if a else "?"))
        self.up = False

    def _threadsafe(self, fn, *a) -> None:
        if self.loop:
            self.loop.call_soon_threadsafe(fn, *a)

    def _on_message(self, client, userdata, msg) -> None:
        payload = msg.payload.decode("utf-8", "replace")
        if self.loop:
            asyncio.run_coroutine_threadsafe(self.handle(msg.topic, payload), self.loop)

    # ------------------------------------------------------------------ publishing
    def pub(self, sub: str, payload: Any, retain: bool = True, force: bool = False) -> None:
        if not self.up:
            return
        s = payload if isinstance(payload, str) else json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
        if retain and not force and self.cache.get(sub) == s:
            return                                  # unchanged: keep the broker (and Loxone) quiet
        if retain:
            self.cache[sub] = s
        self.c.publish(self.t(sub), s, qos=0, retain=retain)

    def result(self, r: dict) -> None:
        (log.info if r.get("ok") else log.warning)("command %s: %s", r.get("cmd"), "ok" if r.get("ok") else r.get("error"))
        self.pub("result", r, retain=False)

    def _on_link(self, ev: str, data: Any) -> None:
        if ev == "link":
            self.pub("ble", "online" if data == "connected" else "offline")
            self.pub("link", data)
            self.discovery()
        elif ev == "devsta":
            self.publish_state()
        elif ev == "sys":
            self.pub("sys", data)
            self.discovery()
        elif ev == "config":
            self.publish_config(data)
        elif ev == "proto":
            self.pub("protocol", f"v{data}")
        elif ev == "log":
            self.pub("log", f"[{data[0]}] {data[1]}", retain=False)

    def publish_all(self) -> None:
        self.pub("ble", "online" if self.link.connected else "offline")
        self.pub("link", self.link.state)
        self.pub("gateway", {"version": __version__, "name": self.cfg.get("name")})
        if self.link.devsta:
            self.publish_state()
        if self.link.sys:
            self.pub("sys", self.link.sys)
        if self.link.config:
            self.publish_config("")
        self.discovery()

    def publish_state(self) -> None:
        d = self.link.devsta
        self.pub("state", d)
        for k, v in (d.get("sensor") or {}).items():
            self.pub(f"sensor/{k}", v if isinstance(v, str) else json.dumps(v))
        for mi in MODULES:
            if not self.cmds.present(mi.key):
                continue
            self.pub(f"{mi.key}/power", "ON" if self.cmds.status_on(mi.key) else "OFF")
            self.pub(f"{mi.key}/level", str(self.cmds.status_level(mi.key)))
            md = self.cmds.status_mode(mi.key)
            if md >= 0:
                self.pub(f"{mi.key}/mode", mode_name(mi.key, md))
        for k, v in (d.get("outlet") or {}).items():
            if k.startswith("O") and isinstance(v, dict):
                self.pub(f"outlet/{k[1:]}", "ON" if (v.get("on") or v.get("mOnOff")) else "OFF")
        self.discovery()

    def publish_config(self, block: str) -> None:
        cfg = self.link.config
        if not block:                       # whole file: every block that has its own topic
            for k, v in cfg.items():
                if k in ("device", "outlet") and isinstance(v, dict):
                    for kk, vv in v.items():
                        self.publish_config(f"{k}.{kk}")
                else:
                    self.pub(f"config/{k}", v)
            self.discovery()
            return
        p = block.split(".")
        node: Any = cfg
        for k in p:
            node = (node or {}).get(k) if isinstance(node, dict) else None
        if node is None:
            return
        self.pub("config/" + "/".join(p), node)
        if p[0] == "outlet" and len(p) > 1 and p[1].startswith("O") and isinstance(node, dict):
            self.pub(f"outlet/{p[1][1:]}", "ON" if node.get("mOnOff") else "OFF")

    # ------------------------------------------------------------------ commands
    async def handle(self, topic: str, payload: str) -> None:
        try:
            await self._handle(topic, payload)
        except Exception as e:      # never let one bad message kill the bridge
            log.exception("MQTT command %s failed", topic)
            self.result({"ok": False, "cmd": topic, "error": str(e)})

    async def _handle(self, topic: str, payload: str) -> None:
        log.debug("command %s = %s", topic, payload[:200])
        if topic == f"{self.m['ha_prefix']}/status":
            if payload == "online":
                self.announced = ""
                self.discovery()
            return
        if not topic.startswith(self.base + "/"):
            return
        sub = topic[len(self.base) + 1:]
        parts = sub.split("/")
        up = payload.strip()
        low = up.lower()
        c = self.cmds
        if sub == "cmd":
            return self.result(await c.run(up))
        if sub == "raw":
            try:
                q = json.loads(up)
                return self.result(await c.raw(q["method"], q.get("params")))
            except (ValueError, KeyError, TypeError):
                return self.result({"ok": False, "cmd": "raw", "error": 'payload: {"method":"…","params":{…}}'})
        if sub == "refresh/set":
            self.link.refresh()
            return self.result({"ok": True, "cmd": "refresh"})
        if sub == "time/set":
            return self.result(await c.time_sync(int(float(up)) if up.replace(".", "").isdigit() else 0))
        if sub == "ble/set":
            return self.result(await c.run("ble " + (low if low in ("on", "off") else f"pause {up or 30}")))
        if sub.startswith("set/"):
            return self.result(await c.set_path(sub[4:].replace("/", "."), parse_value(up)))
        if sub == "backup/get":
            r = await c.backup()
            if r["ok"]:
                self.pub("backup", {"configFile": self.link.config}, retain=False)
            return self.result({k: v for k, v in r.items() if k != "result"})
        if sub == "restore":
            try:
                doc = json.loads(up)
            except ValueError:
                return self.result({"ok": False, "cmd": "restore", "error": "invalid JSON"})
            for r in await c.restore(doc):
                self.result({k: v for k, v in r.items() if k != "result"})
            return
        if len(parts) >= 3 and parts[0] == "outlet" and parts[1].isdigit():
            n = int(parts[1])
            if parts[2] == "set":
                return self.result(await c.outlet(n, bool(on_off(low))))
            if parts[2] == "mode":
                return self.result(await c.outlet_mode(n, int(float(up))))
            return
        if len(parts) == 3 and parts[2] == "set" and find_module(parts[0]):
            m = parts[0]
            if parts[1] == "power":
                return self.result(await c.power(m, bool(on_off(low))))
            if parts[1] == "level":
                return self.result(await c.level(m, int(float(up) + 0.5)))
            if parts[1] == "mode":
                try:
                    return self.result(await c.mode(m, mode_code(m, up)))
                except ValueError:
                    return self.result({"ok": False, "cmd": f"mode {m} {up}", "error": "unknown mode"})

    # ------------------------------------------------------------------ Home Assistant discovery
    def discovery(self) -> None:
        if not self.up or not self.m.get("ha_discovery"):
            return
        link, cmds = self.link, self.cmds
        sig = ("c" if link.connected else "-") + "".join("1" if cmds.present(m.key) else "0" for m in MODULES)
        sig += f"{len(link.devsta.get('sensor') or {})}/{len(link.devsta.get('outlet') or {})}/{len(link.config.get('outlet') or {})}/{link.sys.get('ver', '')}"
        if sig == self.announced:
            return
        self.announced = sig
        pfx, gid = self.m["ha_prefix"], self.id

        def dev(d: dict) -> None:
            dv = {"ids": [f"ggs_{gid}"], "name": self.cfg.get("name") or "GGS Gateway", "mf": "GGS Gateway (community)",
                  "mdl": "GGS controller (SF-GGS-CB) via host BLE gateway", "sw": f"gateway {__version__}"}
            if link.sys.get("ver"):
                dv["sw"] += f" / controller {link.sys['ver']}"
            d["dev"] = dv
            d["avty"] = [{"t": self.t("status")}, {"t": self.t("ble"), "pl_avail": "online", "pl_not_avail": "offline"}]
            d["avty_mode"] = "all"

        def send(comp: str, obj: str, d: dict) -> None:
            d["uniq_id"] = f"ggs_{gid}_{obj}"
            d["obj_id"] = f"ggs_{obj}"
            dev(d)
            self.c.publish(f"{pfx}/{comp}/ggs_{gid}/{obj}/config", json.dumps(d, ensure_ascii=False), retain=True)

        def clear(comp: str, obj: str) -> None:
            self.c.publish(f"{pfx}/{comp}/ggs_{gid}/{obj}/config", "", retain=True)

        sen = link.devsta.get("sensor") or {}
        for key, name, unit, cls in SENSORS:
            if key in sen or key in ("temp", "humi", "vpd"):
                d = {"name": name, "stat_t": self.t(f"sensor/{key}"), "unit_of_meas": unit, "stat_cla": "measurement"}
                if cls:
                    d["dev_cla"] = cls
                send("sensor", key, d)
        send("binary_sensor", "day", {"name": "Daytime", "stat_t": self.t("sensor/isDaySensor"), "pl_on": "1", "pl_off": "0",
                                      "ic": "mdi:weather-sunny"})
        ble = {"name": "BLE link", "stat_t": self.t("ble"), "pl_on": "online", "pl_off": "offline", "dev_cla": "connectivity",
               "ent_cat": "diagnostic", "uniq_id": f"ggs_{gid}_ble", "obj_id": "ggs_ble", "avty_t": self.t("status")}
        dev(ble)
        ble.pop("avty", None)
        ble.pop("avty_mode", None)
        self.c.publish(f"{pfx}/binary_sensor/ggs_{gid}/ble/config", json.dumps(ble, ensure_ascii=False), retain=True)
        send("sensor", "fw", {"name": "Controller firmware", "stat_t": self.t("sys"), "val_tpl": "{{ value_json.ver }}",
                              "ent_cat": "diagnostic"})
        send("sensor", "protocol", {"name": "BLE protocol", "stat_t": self.t("protocol"), "ent_cat": "diagnostic",
                                    "ic": "mdi:lock"})
        send("button", "time", {"name": "Sync clock", "cmd_t": self.t("time/set"), "pl_prs": "0", "ent_cat": "config",
                                "ic": "mdi:clock-check"})
        send("button", "refresh", {"name": "Refresh", "cmd_t": self.t("refresh/set"), "pl_prs": "1", "ent_cat": "diagnostic"})
        send("button", "ble_pause", {"name": "Release BLE for phone app (30 min)", "cmd_t": self.t("ble/set"), "pl_prs": "30",
                                     "ent_cat": "config", "ic": "mdi:bluetooth-off"})

        for mi in MODULES:
            m = mi.key
            kind = "light" if m.startswith("light") else "fan" if m in ("fan", "blower") else "switch"
            if not cmds.present(m):
                clear(kind, m)
                clear("select", f"{m}_mode")
                clear("number", f"{m}_level")
                continue
            d: dict = {"name": mi.name, "cmd_t": self.t(f"{m}/power/set"), "stat_t": self.t(f"{m}/power")}
            if kind == "light":
                d.update(bri_cmd_t=self.t(f"{m}/level/set"), bri_stat_t=self.t(f"{m}/level"), bri_scl=100, on_cmd_type="brightness")
            elif kind == "fan":
                d.update(pct_cmd_t=self.t(f"{m}/level/set"), pct_stat_t=self.t(f"{m}/level"),
                         spd_rng_min=max(1, mi.min_level), spd_rng_max=mi.max_level)
            else:
                d["ic"] = {"heater": "mdi:radiator", "humidifier": "mdi:air-humidifier"}.get(m, "mdi:air-humidifier-off")
            send(kind, m, d)
            if kind == "switch" and mi.dimmable:
                send("number", f"{m}_level", {"name": f"{mi.name} level", "cmd_t": self.t(f"{m}/level/set"),
                                              "stat_t": self.t(f"{m}/level"), "min": 1, "max": mi.max_level, "step": 1})
            send("select", f"{m}_mode", {"name": f"{mi.name} mode", "cmd_t": self.t(f"{m}/mode/set"), "stat_t": self.t(f"{m}/mode"),
                                         "options": list(modes_for(m).values()), "ic": "mdi:cog"})

        outs = link.config.get("outlet") or link.devsta.get("outlet") or {}
        for n in range(1, 11):
            if f"O{n}" not in outs:
                clear("switch", f"outlet{n}")
                continue
            send("switch", f"outlet{n}", {"name": f"Outlet {n}", "cmd_t": self.t(f"outlet/{n}/set"), "stat_t": self.t(f"outlet/{n}"),
                                          "dev_cla": "outlet"})
        for obj, name, blk, fld, mn, mx, st, unit in TARGETS:
            send("number", obj, {"name": name, "cmd_t": self.t(f"set/target/{blk}/{fld}"), "stat_t": self.t("config/target"),
                                 "val_tpl": f"{{{{ value_json.{blk}.{fld} }}}}", "min": mn, "max": mx, "step": st,
                                 "unit_of_meas": unit, "ent_cat": "config"})
        if cmds.present("fan"):
            send("number", "fan_shake", {"name": "Fan oscillation", "cmd_t": self.t("set/device/fan/shakeLevel"),
                                         "stat_t": self.t("config/device/fan"), "val_tpl": "{{ value_json.shakeLevel }}",
                                         "min": 0, "max": 10, "step": 1, "ent_cat": "config"})
        else:
            clear("number", "fan_shake")
