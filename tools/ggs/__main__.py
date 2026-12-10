"""ggs – command line tool for the Spider Farmer GGS controller over BLE.

    python -m ggs scan
    python -m ggs state | sys | config [path]
    python -m ggs get device.fan.shakeLevel
    python -m ggs set device.fan.shakeLevel 6          (safe write: read, modify full block, write, read back)
    python -m ggs power light on | level fan 7 | mode light 1
    python -m ggs time                                  (sync controller clock to this computer)
    python -m ggs alarms [--limit 200]
    python -m ggs backup out.json | restore in.json [--yes]
    python -m ggs raw '{"method":"getDevSta"}'
    python -m ggs sniff [--seconds 60] [--hex]          (print every notification)

Options: --address <BLE address> (otherwise the strongest "SF-GGS-CB" is used), --chunk <bytes>, --proto auto|v1|v2.
Write commands are throttled to 1/s. Methods for OTA, reset, pairing, Wi-Fi, debug and erase are blocked.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys

from .client import GGSClient, GGSError, discover
from .protocol import split_path

MODULE_RANGE = {"light": (0, 100), "light2": (0, 100), "fan": (1, 10), "blower": (25, 100),
                "humidifier": (0, 10), "dehumidifier": (0, 10), "heater": (0, 10)}


def jdump(o) -> None:
    print(json.dumps(o, indent=2, ensure_ascii=False))


def parse_value(s: str):
    try:
        return json.loads(s)
    except ValueError:
        return s


async def main(a: argparse.Namespace) -> int:
    if a.cmd == "scan":
        for dev, rssi in await discover():
            print(f"{dev.address}  {rssi:>4} dBm  {dev.name}")
        return 0

    async with GGSClient(a.address, a.chunk, proto=a.proto) as c:
        c.on_info = lambda s: print(f"# {s}", file=sys.stderr)
        if a.cmd == "state":
            jdump(await c.dev_state())
        elif a.cmd == "sys":
            jdump(await c.sys_state())
        elif a.cmd == "config":
            jdump(await c.get_field(split_path(a.path)) if a.path else await c.config_file())
        elif a.cmd == "get":
            path = split_path(a.path)
            keys = [p for p in path if not p.isdigit()]
            node = await c.get_field(path[:len(keys)] if len(keys) == len(path) else path[:path.index(next(p for p in path if p.isdigit()))])
            for p in path[len(keys):] if len(keys) != len(path) else []:
                node = node[int(p)] if p.isdigit() else node[p]
            jdump(node)
        elif a.cmd == "set":
            jdump(await c.set_path(a.path, parse_value(a.value)))
        elif a.cmd in ("power", "level", "mode"):
            lo, hi = MODULE_RANGE[a.module]

            def mutate(b: dict) -> None:
                if a.cmd == "mode":
                    b["modeType"] = int(a.value)
                    return
                if b.get("modeType", 0):
                    b["lastAutoModeType"] = b["modeType"]
                b["modeType"] = 0
                if a.cmd == "power":
                    b["mOnOff"] = 1 if a.value in ("on", "1") else 0
                else:
                    lvl = int(a.value)
                    b["mOnOff"] = 1 if lvl > 0 else 0
                    if lvl > 0:
                        b["mLevel"] = max(max(lo, 1), min(hi, lvl))
            jdump(await c.update_block(["device", a.module], mutate))
        elif a.cmd == "time":
            jdump(await c.sync_time(a.tz, a.posix))
        elif a.cmd == "alarms":
            jdump(await c.alarm_log(a.limit))
        elif a.cmd == "backup":
            cfg = await c.config_file()
            with open(a.file, "w", encoding="utf-8") as f:
                json.dump({"configFile": cfg}, f, indent=2, ensure_ascii=False)
            print(f"saved {a.file}")
        elif a.cmd == "restore":
            with open(a.file, encoding="utf-8") as f:
                cfg = json.load(f)
            cfg = cfg.get("configFile", cfg)
            blocks = [(["device", k], v) for k, v in cfg.get("device", {}).items() if v] + \
                     [([k], cfg[k]) for k in ("alarm", "target", "system") if cfg.get(k)]
            for kp, v in blocks:
                print(("write " if a.yes else "would write ") + "/".join(kp))
                if a.yes:
                    await c.update_block(kp, lambda b, v=v: (b.clear(), b.update(v)))
            if not a.yes:
                print("dry run – add --yes to write")
        elif a.cmd == "raw":
            q = json.loads(a.json)
            jdump(await c.request(q["method"], q.get("params")))
        elif a.cmd == "sniff":
            c.on_message = lambda m: print(json.dumps(m, ensure_ascii=False))
            if a.hex:
                c.on_raw = lambda d, b: print(d, b.hex())
            await c.request("getDevSta")
            await asyncio.sleep(a.seconds)
    return 0


def cli() -> None:
    ap = argparse.ArgumentParser(prog="ggs", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--address", help="BLE address (default: auto-discover SF-GGS-CB)")
    ap.add_argument("--chunk", type=int, default=150, help="payload bytes per frame (default 150)")
    ap.add_argument("--proto", choices=("auto", "v1", "v2"), default="auto",
                    help="request encoding: v1 plaintext, v2 AES like the vendor app, auto (default) = v2 with v1 fallback")
    sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("scan"); sp.add_parser("state"); sp.add_parser("sys")
    p = sp.add_parser("config"); p.add_argument("path", nargs="?")
    p = sp.add_parser("get"); p.add_argument("path")
    p = sp.add_parser("set"); p.add_argument("path"); p.add_argument("value")
    for name in ("power", "level", "mode"):
        p = sp.add_parser(name); p.add_argument("module", choices=list(MODULE_RANGE)); p.add_argument("value")
    p = sp.add_parser("time"); p.add_argument("--tz", default="Europe/Berlin"); p.add_argument("--posix", default="CET-1CEST,M3.5.0,M10.5.0/3")
    p = sp.add_parser("alarms"); p.add_argument("--limit", type=int, default=200)
    p = sp.add_parser("backup"); p.add_argument("file")
    p = sp.add_parser("restore"); p.add_argument("file"); p.add_argument("--yes", action="store_true")
    p = sp.add_parser("raw"); p.add_argument("json")
    p = sp.add_parser("sniff"); p.add_argument("--seconds", type=float, default=60); p.add_argument("--hex", action="store_true")
    a = ap.parse_args()
    try:
        sys.exit(asyncio.run(main(a)))
    except GGSError as e:
        print(f"error: {e}", file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    cli()
