"""Gateway integration test: simulated controller + in-process MQTT broker (amqtt) + web/WebSocket.
Skipped when the optional packages are missing:  pip install aiohttp paho-mqtt amqtt"""
import asyncio
import json
import socket
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "gateway")]

aiohttp = pytest.importorskip("aiohttp")
pytest.importorskip("paho.mqtt.client")
amqtt_broker = pytest.importorskip("amqtt.broker")


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


async def wait_for(cond, timeout=10.0):
    t = time.time()
    while time.time() - t < timeout:
        if cond():
            return True
        await asyncio.sleep(0.05)
    raise AssertionError("condition not met in time")


async def scenario(tmp: Path) -> None:
    from ggs_gateway import config
    from ggs_gateway.commands import Commands
    from ggs_gateway.link import Link
    from ggs_gateway.mqtt import MqttBridge
    from ggs_gateway.web import WebServer
    import logging
    import paho.mqtt.client as mqtt
    from paho.mqtt.enums import CallbackAPIVersion

    mport, wport = free_port(), free_port()
    broker = amqtt_broker.Broker({"listeners": {"default": {"type": "tcp", "bind": f"127.0.0.1:{mport}"}},
                                  "plugins": {"amqtt.plugins.authentication.AnonymousAuthPlugin": {"allow_anonymous": True}}})
    await broker.start()
    cfg = config.load(None)
    config.merge(cfg, {"ble": {"simulate": True, "poll": 3}, "mqtt": {"host": "127.0.0.1", "port": mport, "id": "t1"},
                       "web": {"host": "127.0.0.1", "port": wport, "token": "secret"}, "time": {"auto_sync": False}})
    cfg = config.resolve(cfg, "standalone", logging.getLogger("t"))
    link = Link(cfg)
    cmds = Commands(link)
    bridge = MqttBridge(cfg, link, cmds)
    bridge.start()
    web = WebServer(cfg, link, cmds, ROOT / "webapp", tmp, bridge)
    await web.start()
    task = asyncio.get_running_loop().create_task(link.run())

    got, results = {}, []
    c = mqtt.Client(CallbackAPIVersion.VERSION2)

    def on_msg(_c, _u, m):
        p = m.payload.decode()
        (results.append(json.loads(p)) if m.topic.endswith("/result") else got.__setitem__(m.topic, p))
    c.on_message = on_msg
    c.connect("127.0.0.1", mport)
    c.subscribe("ggs/#")
    c.subscribe("homeassistant/#")
    c.loop_start()
    B = "ggs/t1/"
    try:
        await wait_for(lambda: link.connected and got.get(B + "ble") == "online" and B + "config/target" in got)
        await wait_for(lambda: B + "light/power" in got and B + "sensor/temp" in got)
        assert got[B + "status"] == "online"
        assert got[B + "protocol"] == "v2"
        disc = {t for t, v in got.items() if t.startswith("homeassistant/") and v}
        for obj in ("light/ggs_t1/light", "fan/ggs_t1/fan", "fan/ggs_t1/blower", "switch/ggs_t1/heater", "switch/ggs_t1/outlet1",
                    "number/ggs_t1/t_day", "select/ggs_t1/fan_mode", "sensor/ggs_t1/temp", "binary_sensor/ggs_t1/ble"):
            assert f"homeassistant/{obj}/config" in disc, obj
        assert not got.get("homeassistant/light/ggs_t1/light2/config")       # empty block -> not announced

        async def command(topic, payload, n=1):
            k = len(results)
            c.publish(B + topic, payload)
            await wait_for(lambda: len(results) >= k + n)
            return results[k:k + n]

        r, = await command("heater/power/set", "ON")
        assert r["ok"], r
        await wait_for(lambda: got.get(B + "heater/power") == "ON")
        assert json.loads(got[B + "config/device/heater"])["mOnOff"] == 1
        r, = await command("blower/level/set", "10")                       # below minimum 25 -> clamped
        assert r["ok"] and r["result"]["mLevel"] == 25
        r, = await command("fan/mode/set", "temp_only")
        assert r["ok"] and r["result"]["modeType"] == 3
        await wait_for(lambda: got.get(B + "fan/mode") == "temp_only")
        r, = await command("outlet/2/set", "ON")
        assert r["ok"]
        await wait_for(lambda: got.get(B + "outlet/2") == "ON")
        r, = await command("set/target/temp/targetDay", "25.5")
        assert r["ok"] and json.loads(got[B + "config/target"])["temp"] == {"targetDay": 25.5, "targetNight": 22}
        r, = await command("cmd", "get device.fan.shakeLevel")
        assert r["ok"] and r["result"] == 10
        r, = await command("raw", '{"method":"otaStart"}')
        assert not r["ok"] and "blocked" in r["error"]
        r, = await command("cmd", "power nosuch on")
        assert not r["ok"]

        async with aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as s:
            base = f"http://127.0.0.1:{wport}/"
            async with s.get(base) as resp:
                assert resp.status == 403                                     # token required
            async with s.get(base + "?token=secret") as resp:
                assert resp.status == 200 and "GGS" in await resp.text()      # sets cookie
            async with s.get(base + "gw/info") as resp:
                info = await resp.json()
                assert info["gateway"] and info["ble"] == "connected" and info["mqtt"]
            async with s.get(base + "js/gateway.js") as resp:
                assert resp.status == 200 and resp.headers["Content-Type"].startswith("text/javascript")
            async with s.get(base + "server.py") as resp:
                assert resp.status == 403
            async with s.get(base + "../gateway/ggs_gateway/web.py") as resp:
                assert resp.status in (403, 404)
            async with s.post(base + "api.php?action=save&name=b1.json", data=b'{"configFile":{}}') as resp:
                assert (await resp.json())["saved"] == "b1.json"
            async with s.get(base + "api.php?action=list") as resp:
                assert [f["name"] for f in await resp.json()] == ["b1.json"]

            async with s.ws_connect(base + "gw/ws") as ws:
                hello = await ws.receive_json()
                assert hello["type"] == "hello" and hello["ble"] == "connected"

                async def rq(i, **q):
                    await ws.send_json({"id": i, **q})
                    while True:
                        m = await ws.receive_json(timeout=10)
                        if m.get("type") == "reply" and m["id"] == i:
                            return m
                m = await rq(1, op="request", method="getDevSta")
                assert m["ok"] and m["reply"]["data"]["sensor"]["temp"]
                m = await rq(2, op="request", method="getConfigField", params={"keyPath": ["device", "fan"]})
                fan = m["reply"]["data"]["fan"]
                fan["shakeLevel"] = 6
                m = await rq(3, op="request", method="setConfigField", params={"keyPath": ["device", "fan"], "fan": fan})
                assert m["ok"]
                await wait_for(lambda: json.loads(got.get(B + "config/device/fan", "{}")).get("shakeLevel") == 6)
                m = await rq(4, op="request", method="factoryReset")
                assert not m["ok"] and "blocked" in m["error"]
                m = await rq(5, op="ble", action="pause", minutes=1)
                assert m["ok"]
                await wait_for(lambda: link.state == "paused")
                await wait_for(lambda: got.get(B + "ble") == "offline")
                m = await rq(6, op="ble", action="on")
                await wait_for(lambda: link.connected, 15)

        # lost link -> reconnect
        link.client.drop()
        await wait_for(lambda: link.state != "connected")
        await wait_for(lambda: link.connected, 30)
    finally:
        c.loop_stop()
        task.cancel()
        await web.stop()
        bridge.stop()
        await broker.shutdown()


def test_gateway_end_to_end(tmp_path):
    asyncio.run(asyncio.wait_for(scenario(tmp_path), 120))
