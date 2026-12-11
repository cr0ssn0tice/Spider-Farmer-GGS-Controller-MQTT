"""python -m ggs_gateway [--config FILE] [--mode standalone|loxberry|homeassistant]"""
from __future__ import annotations

import argparse
import asyncio
import logging
import os
import signal
import sys
from pathlib import Path

from . import __version__, config
from .commands import Commands
from .link import Link


def find_webroot(arg: str | None) -> Path | None:
    here = Path(__file__).resolve().parent
    for p in ([Path(arg)] if arg else []) + [here.parent / "webapp", here.parent.parent / "webapp"]:
        if (p / "index.html").is_file():
            return p
    return None


async def main_async(args) -> None:
    log = logging.getLogger("ggs")
    cfg = config.resolve(config.load(args.config), args.mode, log)
    if args.simulate:
        cfg["ble"]["simulate"] = True
        log.warning("SIMULATION – no controller is contacted")
    logging.getLogger().setLevel(getattr(logging, str(cfg.get("log_level", "info")).upper(), logging.INFO))
    log.info("GGS Gateway %s (%s mode) – BLE proto %s, adapter %s, controller %s", __version__, args.mode,
             cfg["ble"]["proto"], cfg["ble"]["adapter"] or "default", "configured" if cfg["ble"]["address"] else "auto-discover")
    datadir = Path(args.data or cfg.get("data_dir") or Path.cwd() / "data")
    datadir.mkdir(parents=True, exist_ok=True)

    link = Link(cfg)
    cmds = Commands(link)
    bridge = None
    if cfg["mqtt"].get("enabled") and not args.no_mqtt:
        from .mqtt import MqttBridge
        bridge = MqttBridge(cfg, link, cmds)
        bridge.start()
    web = None
    webroot = find_webroot(args.webroot)
    if cfg["web"].get("enabled") and not args.no_web:
        if webroot:
            from .web import WebServer
            web = WebServer(cfg, link, cmds, webroot, datadir, bridge)
            await web.start()
        else:
            log.warning("web app files not found – web UI disabled (use --webroot)")

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except (NotImplementedError, RuntimeError):   # Windows
            pass
    task = loop.create_task(link.run())
    try:
        await stop.wait()
    finally:
        log.info("stopping")
        task.cancel()
        if link.client:
            try:
                await asyncio.wait_for(link.client.disconnect(), 5)
            except Exception:
                pass
        if web:
            await web.stop()
        if bridge:
            bridge.stop()


def main() -> None:
    ap = argparse.ArgumentParser(prog="ggs_gateway", description="GGS controller BLE ⇄ MQTT gateway with web app")
    ap.add_argument("--config", help="JSON config file (see gateway/config.example.json)")
    ap.add_argument("--mode", choices=["standalone", "loxberry", "homeassistant"], default=os.environ.get("GGS_MODE", "standalone"))
    ap.add_argument("--webroot", help="directory of the web app (default: ../webapp)")
    ap.add_argument("--data", help="data directory for backups")
    ap.add_argument("--simulate", action="store_true", help="simulated controller, no Bluetooth (testing/demo)")
    ap.add_argument("--no-mqtt", action="store_true")
    ap.add_argument("--no-web", action="store_true")
    ap.add_argument("--version", action="version", version=__version__)
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s", stream=sys.stdout)
    try:
        asyncio.run(main_async(args))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
