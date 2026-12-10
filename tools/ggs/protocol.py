"""GGS BLE framing – see docs/PROTOCOL.md.

Frame (big endian):
    AA AA | 00 03 | len=frame_len-8 (u16) | version (u16) | CRC16/Modbus(payload) (u16)
    | total (u32) | offset (u32) | chunk_len (u16) | chunk | CRC16/Modbus(frame[:-2]) (u16)

version 1: payload = UTF-8 JSON
version 2: payload = AES-128-CBC/PKCS#7(JSON) with the static per-product key/IV of the vendor app
"""
from __future__ import annotations

import json
import struct
import time
from dataclasses import dataclass, field

from . import aes

HEADER = 20
SERVICE_UUID = "000000ff-0000-1000-8000-00805f9b34fb"
NOTIFY_UUID = "0000ff01-0000-1000-8000-00805f9b34fb"
WRITE_UUID = "0000ff02-0000-1000-8000-00805f9b34fb"
NAME_PREFIX = "SF-GGS-CB"

# Static AES-128 key/IV per Spider Farmer product code (pcode), shipped in the vendor app.
# Publicly documented by github.com/matthias1232/spider-farmer-homeassistant (firmware/ggs/main/ggs_ble.c);
# the pcode-1004 pair was verified independently against captured app traffic. These are product-wide
# constants – identical on every device – not per-user secrets.
GGS_PCODE = 1004
KEYS: dict[int, tuple[bytes, bytes]] = {
    1004: (b"iVi6D24KxbrvXUuO", b"RnWokNEvKW6LcWJg"),   # GGS controller (SF-GGS-CB)
    1002: (b"mKli62mtym9j6Odi", b"h411AfTnVVusvsjE"),
    1003: (b"lVIlATSlxaS1btfd", b"84Rf7SUkinfvxNlc"),
    1005: (b"BkJu61kLt3afuogT", b"2AKVNUbU4mvU3Elt"),
    1007: (b"FIUz0N1xrmaaso61", b"75YdgtITdMfiyS5x"),
    1008: (b"v04Y436txRWeHd6w", b"2pci13UbdjPR1blE"),
    0: (b"bt3MSw3YDM0gRdEP", b"J4G0M9dX1f1v3fXr"),
}


def encrypt(message: bytes, pcode: int = GGS_PCODE) -> bytes:
    key, iv = KEYS[pcode]
    return aes.cbc_encrypt(key, iv, message)


def decrypt(payload: bytes, prefer: int = GGS_PCODE) -> tuple[int, bytes] | None:
    """Tries the preferred key first, then all others. Returns (pcode, json bytes) or None."""
    for pc in [prefer] + [k for k in KEYS if k != prefer]:
        if pc not in KEYS:
            continue
        pt = aes.cbc_decrypt(*KEYS[pc], payload)
        if pt and pt[:1] in (b"{", b"["):
            return pc, pt
    return None


# never sent by these tools (firmware update, reset, pairing, Wi-Fi provisioning, debug, erase …)
_BLOCKED_FRAGMENTS = ("ota", "upgrade", "update_fw", "reset", "factory", "bind", "pair", "wifi", "netcfg",
                      "activate", "debug", "erase", "format", "clear", "reboot")
_BLOCKED_METHODS = {"setDevActive", "setDevDeactive"}


def is_blocked(method: str) -> bool:
    m = method.lower()
    return method in _BLOCKED_METHODS or any(f in m for f in _BLOCKED_FRAGMENTS)


def crc16modbus(data: bytes, crc: int = 0xFFFF) -> int:
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc


def build_frames(message: dict | str | bytes, chunk: int = 150, version: int = 1, pcode: int = GGS_PCODE) -> list[bytes]:
    """Frames a message. version 2 encrypts it first (the ciphertext is then chunked like plaintext)."""
    if isinstance(message, dict):
        message = json.dumps(message, separators=(",", ":"))
    msg = message.encode() if isinstance(message, str) else message
    if version == 2:
        msg = encrypt(msg, pcode)
    elif version != 1:
        raise ValueError("version must be 1 or 2")
    mcrc = crc16modbus(msg)
    frames = []
    for off in range(0, len(msg), chunk):
        part = msg[off:off + chunk]
        head = struct.pack(">HHHHHIIH", 0xAAAA, 0x0003, HEADER + len(part) + 2 - 8, version, mcrc, len(msg), off, len(part))
        body = head + part
        frames.append(body + struct.pack(">H", crc16modbus(body)))
    return frames


def _json_end(buf: bytes) -> int:
    depth, in_str, esc = 0, False, False
    for i, c in enumerate(buf):
        if in_str:
            if esc:
                esc = False
            elif c == 0x5C:
                esc = True
            elif c == 0x22:
                in_str = False
            continue
        if c == 0x22:
            in_str = True
        elif c in (0x7B, 0x5B):
            depth += 1
        elif c in (0x7D, 0x5D):
            depth -= 1
            if depth == 0:
                return i + 1
    return -1


@dataclass
class _Group:
    data: bytearray
    seen: set = field(default_factory=set)
    got: int = 0
    t: float = field(default_factory=time.monotonic)


class Reassembler:
    """Feeds raw notification bytes, yields (version, text|None). Handles split/joined frames and bare JSON."""

    def __init__(self, pcode: int = GGS_PCODE) -> None:
        self.buf = b""
        self.groups: dict[tuple, _Group] = {}
        self.frames = self.crc_errors = self.encrypted = 0
        self.pcode = pcode          # key that last decrypted a v2 message

    def feed(self, data: bytes) -> list[tuple[int, str | None]]:
        self.buf += bytes(data)
        out: list[tuple[int, str | None]] = []
        while self.buf:
            if self.buf[0] == 0x7B:
                end = _json_end(self.buf)
                if end < 0:
                    if len(self.buf) > 65536:
                        self.buf = b""
                    break
                out.append((0, self.buf[:end].decode("utf-8", "replace")))
                self.buf = self.buf[end:]
                continue
            start = self.buf.find(b"\xaa\xaa")
            if start < 0:
                self.buf = self.buf[-1:]
                break
            if start:
                self.buf = self.buf[start:]
                continue
            if len(self.buf) < HEADER:
                break
            total = struct.unpack_from(">H", self.buf, 4)[0] + 8
            if total < HEADER + 2 or total > 4096:
                self.buf = self.buf[2:]
                continue
            if len(self.buf) < total:
                break
            frame, self.buf = self.buf[:total], self.buf[total:]
            if crc16modbus(frame[:-2]) != struct.unpack_from(">H", frame, total - 2)[0]:
                self.crc_errors += 1
                continue
            self.frames += 1
            _, _, _, ver, mcrc, mlen, off, clen = struct.unpack_from(">HHHHHIIH", frame)
            if off + clen > mlen:
                self.crc_errors += 1
                continue
            key = (ver, mcrc, mlen)
            g = self.groups.setdefault(key, _Group(bytearray(mlen)))
            if off not in g.seen:
                g.data[off:off + clen] = frame[HEADER:HEADER + clen]
                g.seen.add(off)
                g.got += clen
            if g.got >= mlen:
                del self.groups[key]
                if crc16modbus(bytes(g.data)) != mcrc:
                    self.crc_errors += 1
                    continue
                if ver == 2:
                    self.encrypted += 1
                    d = decrypt(bytes(g.data), self.pcode)
                    if d is None:
                        out.append((ver, None))
                        continue
                    self.pcode = d[0]
                    out.append((ver, d[1].decode("utf-8", "replace")))
                    continue
                if ver != 1:
                    out.append((ver, None))
                    continue
                out.append((ver, g.data.decode("utf-8", "replace")))
        now = time.monotonic()
        for k in [k for k, g in self.groups.items() if now - g.t > 30]:
            del self.groups[k]
        return out


def block_of(path: list[str]) -> list[str]:
    """Config block that must be written as a whole for a given path."""
    if path and path[0] in ("device", "outlet") and len(path) >= 2:
        return path[:2]
    return path[:1]


def split_path(dotted: str) -> list[str]:
    return [p for p in dotted.replace("/", ".").split(".") if p]
