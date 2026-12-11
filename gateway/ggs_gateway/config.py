"""Configuration: defaults <- JSON file <- host integration (LoxBerry / Home Assistant) <- environment."""
from __future__ import annotations

import copy
import hashlib
import json
import os
import socket
import urllib.request
from pathlib import Path
from typing import Any

DEFAULTS: dict[str, Any] = {
    "name": "GGS Gateway",
    "ble": {
        "address": "",          # empty = first controller advertising SF-GGS-CB
        "adapter": "",          # Linux: hci0, hci1 … (empty = default)
        "proto": "auto",        # auto | v1 | v2
        "chunk": 150,
        "poll": 10,             # seconds between getDevSta
        "enabled": True,
    },
    "mqtt": {
        "enabled": True,
        "source": "auto",       # auto (= host system's broker) | config | loxberry | homeassistant
        "host": "localhost",
        "port": 1883,
        "user": "",
        "password": "",
        "tls": False,
        "base": "ggs",
        "id": "",               # empty = derived from the host name (never from the controller)
        "ha_discovery": True,
        "ha_prefix": "homeassistant",
    },
    "web": {
        "enabled": True,
        "host": "0.0.0.0",
        "port": 8642,
        "token": "",            # non-empty: required once as ?token=… (then cookie)
        "allow_ips": [],        # non-empty: only these client IPs (e.g. HA ingress 172.30.32.2)
    },
    "time": {
        "auto_sync": True,
        "tz_name": "Europe/Berlin",
        "tz_posix": "CET-1CEST,M3.5.0,M10.5.0/3",
    },
    "log_level": "info",
    "data_dir": "",             # backups; empty = ./data
}


def merge(dst: dict, src: dict) -> dict:
    for k, v in (src or {}).items():
        if isinstance(v, dict) and isinstance(dst.get(k), dict):
            merge(dst[k], v)
        else:
            dst[k] = v
    return dst


def default_id() -> str:
    return hashlib.sha256(("ggs-gw:" + socket.gethostname()).encode()).hexdigest()[:6]


def load(path: str | None) -> dict:
    cfg = copy.deepcopy(DEFAULTS)
    if path and Path(path).is_file():
        merge(cfg, json.loads(Path(path).read_text(encoding="utf-8") or "{}"))
    return cfg


# ------------------------------------------------------------------ LoxBerry
def loxberry_mqtt(lbhomedir: str | None = None) -> dict | None:
    """Broker of the LoxBerry MQTT Gateway from config/system/general.json (LoxBerry 3.x/4.x)."""
    home = lbhomedir or os.environ.get("LBHOMEDIR") or "/opt/loxberry"
    f = Path(home) / "config" / "system" / "general.json"
    try:
        m = json.loads(f.read_text(encoding="utf-8")).get("Mqtt") or {}
    except (OSError, ValueError):
        return None
    if not m.get("Brokerhost"):
        return None
    return {"host": m["Brokerhost"], "port": int(m.get("Brokerport") or 1883),
            "user": m.get("Brokeruser") or "", "password": m.get("Brokerpass") or "", "tls": False}


# ------------------------------------------------------------------ Home Assistant (Supervisor)
def ha_options(path: str = "/data/options.json") -> dict:
    """Translate the app options (flat) into the nested gateway config."""
    try:
        o = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return ha_translate(o)


def ha_translate(o: dict) -> dict:
    out: dict = {"ble": {}, "mqtt": {}, "time": {}}
    m = {"ble_address": ("ble", "address"), "ble_adapter": ("ble", "adapter"), "protocol": ("ble", "proto"),
         "poll_seconds": ("ble", "poll"), "chunk": ("ble", "chunk"),
         "mqtt_base": ("mqtt", "base"), "mqtt_id": ("mqtt", "id"), "ha_discovery": ("mqtt", "ha_discovery"),
         "mqtt_host": ("mqtt", "host"), "mqtt_port": ("mqtt", "port"), "mqtt_user": ("mqtt", "user"),
         "mqtt_password": ("mqtt", "password"), "time_sync": ("time", "auto_sync"), "timezone": ("time", "tz_name"),
         "timezone_posix": ("time", "tz_posix")}
    for k, (a, b) in m.items():
        if k in o and o[k] not in (None, ""):
            out[a][b] = o[k]
    if o.get("log_level"):
        out["log_level"] = o["log_level"]
    return out


def ha_mqtt_service() -> dict | None:
    """MQTT credentials the Supervisor hands out (services: mqtt:want/need)."""
    token = os.environ.get("SUPERVISOR_TOKEN")
    if not token:
        return None
    req = urllib.request.Request("http://supervisor/services/mqtt", headers={"Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            d = json.loads(r.read()).get("data") or {}
    except (OSError, ValueError):
        return None
    if not d.get("host"):
        return None
    return {"host": d["host"], "port": int(d.get("port") or 1883), "user": d.get("username") or "",
            "password": d.get("password") or "", "tls": bool(d.get("ssl"))}


def resolve(cfg: dict, mode: str, log) -> dict:
    """Fill MQTT credentials from the host system and apply mode specific defaults."""
    if cfg["mqtt"].get("source") in (None, "", "auto"):
        cfg["mqtt"]["source"] = {"loxberry": "loxberry", "homeassistant": "homeassistant"}.get(mode, "config")
    if mode == "homeassistant":
        merge(cfg, ha_options())
        cfg["web"].update({"host": "0.0.0.0", "port": int(os.environ.get("GGS_INGRESS_PORT", 8099)), "token": "",
                           "allow_ips": ["172.30.32.2", "127.0.0.1", "::1"]})
        cfg["data_dir"] = "/data"
        if not cfg["mqtt"].get("id"):
            cfg["mqtt"]["id"] = "ha"
        cfg["mqtt"]["source"] = "config" if ha_options().get("mqtt", {}).get("host") else "homeassistant"
    src = cfg["mqtt"]["source"]
    if src == "loxberry":
        m = loxberry_mqtt()
        if m:
            cfg["mqtt"].update(m)
            log.info("MQTT: using the LoxBerry MQTT Gateway broker %s:%s", m["host"], m["port"])
        else:
            log.warning("MQTT: LoxBerry MQTT Gateway not configured – using the plugin settings")
    elif src == "homeassistant":
        m = ha_mqtt_service()
        if m:
            cfg["mqtt"].update(m)
            log.info("MQTT: using the broker provided by Home Assistant (%s:%s)", m["host"], m["port"])
        else:
            log.warning("MQTT: no broker from Home Assistant (install/start the Mosquitto broker app) – MQTT disabled")
            cfg["mqtt"]["enabled"] = False
    for key, (a, b, conv) in {"GGS_MQTT_HOST": ("mqtt", "host", str), "GGS_MQTT_PORT": ("mqtt", "port", int),
                              "GGS_MQTT_USER": ("mqtt", "user", str), "GGS_MQTT_PASSWORD": ("mqtt", "password", str),
                              "GGS_WEB_PORT": ("web", "port", int), "GGS_BLE_ADDRESS": ("ble", "address", str)}.items():
        if os.environ.get(key):
            cfg[a][b] = conv(os.environ[key])
    if not cfg["mqtt"].get("id"):
        cfg["mqtt"]["id"] = default_id()
    if str(cfg.get("log_level", "info")).lower() not in ("debug", "info", "warning", "error"):
        cfg["log_level"] = "info"
    if cfg["ble"]["proto"] not in ("auto", "v1", "v2"):
        cfg["ble"]["proto"] = "auto"
    return cfg
