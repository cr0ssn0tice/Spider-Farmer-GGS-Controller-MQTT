"""Config sources: LoxBerry general.json and Home Assistant app options."""
import json
import logging
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "gateway")]

from ggs_gateway import config  # noqa: E402

LOG = logging.getLogger("t")


def test_loxberry_broker(tmp_path, monkeypatch):
    (tmp_path / "config/system").mkdir(parents=True)
    (tmp_path / "config/system/general.json").write_text(json.dumps(
        {"Mqtt": {"Brokerhost": "localhost", "Brokerport": "1884", "Brokeruser": "loxberry", "Brokerpass": "pw", "Udpinport": "11884"}}))
    monkeypatch.setenv("LBHOMEDIR", str(tmp_path))
    cfg = config.resolve(config.load(None), "loxberry", LOG)
    assert cfg["mqtt"]["host"] == "localhost" and cfg["mqtt"]["port"] == 1884
    assert cfg["mqtt"]["user"] == "loxberry" and cfg["mqtt"]["password"] == "pw"
    assert len(cfg["mqtt"]["id"]) == 6


def test_loxberry_without_mqtt_gateway(tmp_path, monkeypatch):
    monkeypatch.setenv("LBHOMEDIR", str(tmp_path))
    cfg = config.load(None)
    cfg["mqtt"]["host"] = "broker.lan"
    assert config.resolve(cfg, "loxberry", LOG)["mqtt"]["host"] == "broker.lan"


def test_homeassistant_options(monkeypatch):
    opts = {"protocol": "v1", "poll_seconds": 7, "mqtt_id": "tent", "ha_discovery": True, "ble_address": "", "log_level": "debug"}
    monkeypatch.setattr(config, "ha_options", lambda path="": config.ha_translate(opts))
    monkeypatch.setattr(config, "ha_mqtt_service", lambda: {"host": "core-mosquitto", "port": 1883, "user": "addons", "password": "x", "tls": False})
    cfg = config.resolve(config.load(None), "homeassistant", LOG)
    assert cfg["ble"]["proto"] == "v1" and cfg["ble"]["poll"] == 7
    assert cfg["mqtt"]["host"] == "core-mosquitto" and cfg["mqtt"]["id"] == "tent"
    assert cfg["web"]["port"] == 8099 and "172.30.32.2" in cfg["web"]["allow_ips"] and not cfg["web"]["token"]
    assert cfg["log_level"] == "debug"


def test_homeassistant_external_broker(monkeypatch):
    opts = {"mqtt_host": "broker.example.org", "mqtt_port": 1885, "mqtt_user": "u", "mqtt_password": "p"}
    monkeypatch.setattr(config, "ha_options", lambda path="": config.ha_translate(opts))
    monkeypatch.setattr(config, "ha_mqtt_service", lambda: (_ for _ in ()).throw(AssertionError("must not be used")))
    cfg = config.resolve(config.load(None), "homeassistant", LOG)
    assert (cfg["mqtt"]["host"], cfg["mqtt"]["port"], cfg["mqtt"]["user"]) == ("broker.example.org", 1885, "u")
