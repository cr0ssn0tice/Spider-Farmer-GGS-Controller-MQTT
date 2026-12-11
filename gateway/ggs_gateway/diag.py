"""Bluetooth diagnosis for Linux hosts (LoxBerry / Raspberry Pi / Home Assistant).

Reads only /sys, /proc and the boot config – no root needed, changes nothing. Returns facts plus a list of
problems with a concrete hint each, so a log line tells the user what to fix."""
from __future__ import annotations

import os
import re
import sys
from pathlib import Path

BOOT_CONFIGS = ("/boot/firmware/config.txt", "/boot/config.txt")


def _read(p: Path) -> str:
    try:
        return p.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return ""


def _procs(root: Path) -> set[str]:
    names: set[str] = set()
    for d in (root / "proc").glob("[0-9]*"):
        n = _read(d / "comm")
        if n:
            names.add(n)
    return names


def mask(addr: str) -> str:
    """AA:BB:CC:DD:EE:FF -> XX:XX:XX:XX:EE:FF (logs are often pasted into issues)."""
    if re.fullmatch(r"(?i)[0-9a-f]{2}(:[0-9a-f]{2}){5}", addr or ""):
        return "XX:XX:XX:XX:" + addr[-5:].upper()
    return addr


def bluetooth(root: str = "/", force_linux: bool = False) -> dict:
    out: dict = {"platform": sys.platform, "adapters": [], "rfkill": [], "bluetoothd": None, "uart_attach": None,
                 "raspberry": None, "boot_disable_bt": None, "stack_loaded": None, "blacklist": [],
                 "boot_krnbt_off": None, "problems": []}
    if not (sys.platform.startswith("linux") or force_linux):
        return out
    R = Path(root)
    probs = out["problems"]

    model = _read(R / "proc/device-tree/model").replace("\x00", "")
    out["raspberry"] = model if "Raspberry" in model else None

    sysbt = R / "sys/class/bluetooth"
    out["stack_loaded"] = sysbt.is_dir()          # missing entirely = kernel module 'bluetooth' not loaded
    for f in sorted((R / "etc/modprobe.d").glob("*.conf")):
        for l in _read(f).splitlines():
            m = re.match(r"\s*(blacklist|install)\s+(bluetooth|btbcm|hci_uart|btusb|btintel|btrtl)\b(.*)", l)
            if m and (m.group(1) == "blacklist" or re.search(r"/bin/(false|true)", m.group(3))):
                out["blacklist"].append(f"{f.name}: {l.strip()}")
    out["adapters"] = sorted(p.name for p in sysbt.iterdir() if re.fullmatch(r"hci\d+", p.name)) if sysbt.is_dir() else []

    for r in sorted((R / "sys/class/rfkill").glob("rfkill*")):
        if _read(r / "type") == "bluetooth":
            out["rfkill"].append({"name": _read(r / "name"), "soft": _read(r / "soft") == "1", "hard": _read(r / "hard") == "1"})

    procs = _procs(R)
    out["bluetoothd"] = "bluetoothd" in procs
    out["uart_attach"] = bool({"hciattach", "btattach"} & procs) or None

    for cfg in BOOT_CONFIGS:
        txt = _read(R / cfg.lstrip("/"))
        if txt:
            hits = [l.strip() for l in txt.splitlines() if re.match(r"\s*dtoverlay\s*=\s*(pi3-)?disable-bt", l)]
            out["boot_disable_bt"] = {"file": cfg, "lines": hits} if hits else False
            out["boot_krnbt_off"] = bool(re.search(r"(?m)^\s*dtparam\s*=\s*krnbt\s*=\s*(off|0)", txt))
            break

    if out["boot_disable_bt"]:
        probs.append({"code": "boot_disable_bt", "text": f"Bluetooth is disabled in {out['boot_disable_bt']['file']} "
                      f"({', '.join(out['boot_disable_bt']['lines'])}) – remove/comment that line and reboot"})
    if out["blacklist"]:
        probs.append({"code": "blacklist", "text": "Bluetooth kernel modules are blocked in /etc/modprobe.d ("
                      + "; ".join(out["blacklist"]) + ") – comment those lines out ('#') and reboot"})
    if out["boot_krnbt_off"]:
        probs.append({"code": "krnbt_off", "text": "dtparam=krnbt=off in the boot config – then hciuart must attach the adapter; "
                      "remove the line and reboot, or check 'systemctl status hciuart'"})
    if out["stack_loaded"] is False and not out["blacklist"]:
        probs.append({"code": "no_stack", "text": "the Bluetooth kernel stack is not loaded (/sys/class/bluetooth missing) – "
                      "'sudo modprobe bluetooth hci_uart', check 'dmesg | grep -i blue'"})
    if not out["adapters"]:
        hint = "no Bluetooth adapter (/sys/class/bluetooth is empty)"
        if out["raspberry"]:
            hint += " – Raspberry Pi: the on-board adapter needs the service hciuart (package pi-bluetooth): " \
                    "'sudo systemctl enable --now hciuart'; if hciuart failed with 'Initialization timed out' reboot the Pi; " \
                    "or plug in a USB Bluetooth dongle"
        else:
            hint += " – plug in a USB Bluetooth adapter"
        probs.append({"code": "no_adapter", "text": hint})
    for r in out["rfkill"]:
        if r["hard"]:
            probs.append({"code": "rfkill_hard", "text": f"Bluetooth {r['name']} is hard-blocked (switch/firmware)"})
        elif r["soft"]:
            probs.append({"code": "rfkill_soft", "text": f"Bluetooth {r['name']} is soft-blocked – 'sudo rfkill unblock bluetooth'"})
    if not out["bluetoothd"]:
        probs.append({"code": "no_bluetoothd", "text": "BlueZ daemon bluetoothd is not running – 'sudo systemctl enable --now bluetooth' "
                      "(it does not start without an adapter)"})
    return out


def explain(err: str) -> str | None:
    """Short explanation for typical bleak/BlueZ errors."""
    e = err or ""
    if "org.bluez" in e and ("activate service" in e or "ServiceUnknown" in e or "was not provided" in e):
        return "BlueZ (bluetoothd) is not running on this host"
    if "No Bluetooth adapters found" in e or ("adapter" in e.lower() and "not found" in e.lower()):
        return "no usable Bluetooth adapter"
    if "AccessDenied" in e or "NotPermitted" in e:
        return "no permission for Bluetooth (user not in group bluetooth?)"
    if e.strip() in ("TimeoutError", "") or "le-connection-abort" in e:
        return "the controller was seen but the BLE connection was not established in time – is the phone app or " \
               "the ESP32 bridge connected? (the controller accepts only one link)"
    if "failed to discover services" in e:
        return "the link came up but dropped during service discovery – usually radio/adapter trouble, it is retried"
    if "InProgress" in e:
        return "another Bluetooth operation is in progress"
    if "not found" in e.lower() and "device" in e.lower():
        return "controller not found – out of range, or another app (phone, ESP32 bridge) holds the only BLE link"
    return None


def summary(d: dict) -> str:
    rf = ", ".join(f"{r['name']}{' soft-blocked' if r['soft'] else ''}{' hard-blocked' if r['hard'] else ''}" for r in d["rfkill"]) or "-"
    return (f"adapters={','.join(d['adapters']) or 'none'} bluetoothd={'running' if d['bluetoothd'] else 'NOT running'} "
            f"rfkill=[{rf}] raspberry={'yes' if d['raspberry'] else 'no'}"
            + (" stack=NOT loaded" if d.get("stack_loaded") is False else "")
            + (f" blacklist={d['blacklist']}" if d.get("blacklist") else "")
            + (f" boot-config disable-bt={d['boot_disable_bt']['lines']}" if d.get("boot_disable_bt") else ""))


if __name__ == "__main__":       # python -m ggs_gateway.diag
    import json
    d = bluetooth()
    print(json.dumps(d, indent=2))
    sys.exit(1 if d["problems"] else 0)
