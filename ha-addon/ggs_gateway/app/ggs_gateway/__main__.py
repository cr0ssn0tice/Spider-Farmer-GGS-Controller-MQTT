"""python -m ggs_gateway [--config FILE] [--mode standalone|loxberry|homeassistant]"""
from __future__ import annotations

import argparse
import asyncio
import logging
import logging.handlers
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


LEVELS = {"debug": logging.DEBUG, "info": logging.INFO, "warning": logging.WARNING, "error": logging.ERROR}
FMT = "%(asctime)s %(levelname)-7s %(name)s: %(message)s"


def setup_logging(logfile: str | None) -> None:
    """stdout, or a rotating file (LoxBerry keeps logs in RAM: max 3 × 512 KiB)."""
    root = logging.getLogger()
    root.handlers.clear()
    if logfile:
        Path(logfile).parent.mkdir(parents=True, exist_ok=True)
        try:
            h: logging.Handler = logging.handlers.RotatingFileHandler(logfile, maxBytes=512 * 1024, backupCount=2, encoding="utf-8")
        except PermissionError:
            # e.g. created by root (older versions let systemd write it): the directory is ours, so move it aside
            old = Path(logfile)
            try:
                old.replace(old.with_suffix(".old"))
            except OSError:
                old.unlink(missing_ok=True)
            h = logging.handlers.RotatingFileHandler(logfile, maxBytes=512 * 1024, backupCount=2, encoding="utf-8")
            print(f"log file {logfile} was not writable – moved aside", file=sys.stderr)
    else:
        h = logging.StreamHandler(sys.stdout)
    h.setFormatter(logging.Formatter(FMT))
    root.addHandler(h)
    root.setLevel(logging.INFO)
    sys.excepthook = lambda t, v, tb: logging.getLogger("ggs").critical("uncaught exception", exc_info=(t, v, tb))


def apply_level(name: str) -> None:
    """error / warning / info / debug. Third-party libraries stay quieter: bleak/dbus are extremely chatty at debug."""
    lvl = LEVELS.get(str(name).lower(), logging.INFO)
    logging.getLogger().setLevel(lvl)
    for lib in ("bleak", "ggs.paho", "dbus_fast", "aiohttp", "asyncio", "amqtt", "transitions"):
        logging.getLogger(lib).setLevel(max(lvl, logging.INFO if lib in ("bleak", "ggs.paho") else logging.WARNING))
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)


async def main_async(args) -> None:
    log = logging.getLogger("ggs")
    cfg = config.resolve(config.load(args.config), args.mode, log)
    level = args.log_level or cfg.get("log_level", "info")
    apply_level(level)
    if args.simulate:
        cfg["ble"]["simulate"] = True
        log.warning("SIMULATION – no controller is contacted")
    import platform
    log.warning("GGS Gateway %s started (%s mode, log level %s) – Python %s, %s", __version__, args.mode, level,
                platform.python_version(), platform.platform(terse=True))
    log.info("BLE proto %s, adapter %s, controller %s, poll %ss", cfg["ble"]["proto"], cfg["ble"]["adapter"] or "default",
             "configured" if cfg["ble"]["address"] else "auto-discover", cfg["ble"]["poll"])
    try:
        from importlib.metadata import version as _v
        log.debug("packages: bleak %s, paho-mqtt %s, aiohttp %s", _v("bleak"), _v("paho-mqtt"), _v("aiohttp"))
    except Exception:
        pass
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

    def link_done(t: asyncio.Task) -> None:
        if not t.cancelled() and t.exception():
            log.critical("BLE link task crashed – restarting the gateway", exc_info=t.exception())
            stop.set()
    task.add_done_callback(link_done)
    try:
        await stop.wait()
    finally:
        log.warning("stopping")
        task.cancel()
        for what, fn in (("BLE", lambda: asyncio.wait_for(link.client.disconnect(), 5) if link.client else None),
                         ("web", lambda: web.stop() if web else None)):
            try:
                c = fn()
                if c:
                    await c
            except Exception as e:
                log.debug("stopping %s: %s", what, e)
        if bridge:
            try:
                bridge.stop()
            except Exception as e:
                log.warning("stopping MQTT: %s", e)


def main() -> None:
    ap = argparse.ArgumentParser(prog="ggs_gateway", description="GGS controller BLE ⇄ MQTT gateway with web app")
    ap.add_argument("--config", help="JSON config file (see gateway/config.example.json)")
    ap.add_argument("--mode", choices=["standalone", "loxberry", "homeassistant"], default=os.environ.get("GGS_MODE", "standalone"))
    ap.add_argument("--webroot", help="directory of the web app (default: ../webapp)")
    ap.add_argument("--data", help="data directory for backups")
    ap.add_argument("--simulate", action="store_true", help="simulated controller, no Bluetooth (testing/demo)")
    ap.add_argument("--no-mqtt", action="store_true")
    ap.add_argument("--no-web", action="store_true")
    ap.add_argument("--logfile", help="log to this file (rotating, 3 × 512 KiB) instead of stdout")
    ap.add_argument("--log-level", choices=list(LEVELS), help="overrides log_level of the config")
    ap.add_argument("--version", action="version", version=__version__)
    args = ap.parse_args()
    setup_logging(args.logfile)
    try:
        asyncio.run(main_async(args))
    except KeyboardInterrupt:
        pass
    except Exception:
        logging.getLogger("ggs").critical("gateway stopped by an error", exc_info=True)
        sys.exit(1)


if __name__ == "__main__":
    main()
