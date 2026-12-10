"""Offline tests for the framing (no controller needed):  python -m pytest tools/tests  or  python tools/tests/test_protocol.py"""
import json
import os
import random
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from ggs.protocol import Reassembler, block_of, build_frames, crc16modbus, is_blocked  # noqa: E402


def test_crc_reference_vector():
    assert crc16modbus(b"123456789") == 0x4B37


def test_frame_layout():
    f = build_frames({"method": "getDevSta", "msgId": "1", "pid": "", "uid": ""})[0]
    assert f[:4] == b"\xaa\xaa\x00\x03"
    assert int.from_bytes(f[4:6], "big") == len(f) - 8
    assert int.from_bytes(f[6:8], "big") == 1
    assert crc16modbus(f[:-2]) == int.from_bytes(f[-2:], "big")


def test_roundtrip_random_splits():
    msg = {"method": "getConfigFile", "data": {"x": "y" * 3000, "n": list(range(200))}}
    text = json.dumps(msg, separators=(",", ":"))
    for chunk in (60, 100, 150, 400):
        stream = b"".join(build_frames(text, chunk))
        r, out, i = Reassembler(), [], 0
        while i < len(stream):
            n = random.randint(1, 60)
            out += r.feed(stream[i:i + n])
            i += n
        assert out == [(1, text)], chunk


def test_bare_json_and_garbage():
    r = Reassembler()
    out = r.feed(b'\x00\x01{"a":{"b":"}"}}') + r.feed(build_frames('{"c":1}')[0])
    assert (1, '{"c":1}') in out


def test_corrupt_frame_rejected():
    f = bytearray(build_frames('{"c":1}')[0])
    f[25] ^= 0xFF
    r = Reassembler()
    assert r.feed(bytes(f)) == [] and r.crc_errors == 1


def test_blocklist_and_blocks():
    assert is_blocked("startOta") and is_blocked("factoryReset") and is_blocked("setWifi")
    assert not is_blocked("setConfigField") and not is_blocked("getDevSta")
    assert block_of(["device", "fan", "mLevel"]) == ["device", "fan"]
    assert block_of(["target", "temp", "targetDay"]) == ["target"]


def test_aes_fips197():
    from ggs import aes
    k = bytes.fromhex("000102030405060708090a0b0c0d0e0f")
    assert aes.encrypt_block(k, bytes.fromhex("00112233445566778899aabbccddeeff")).hex() == "69c4e0d86a7b0430d8cdb78070b4c55a"


def test_v2_roundtrip():
    from ggs.protocol import decrypt
    msg = '{"method":"getDevSta","msgId":"1","pid":"","uid":"","pcode":1004,"pad":"' + "x" * 300 + '"}'
    for chunk in (60, 150, 400):
        frames = build_frames(msg, chunk, version=2)
        assert all(f[6:8] == b"\x00\x02" for f in frames)
        assert msg.encode() not in b"".join(frames)              # really encrypted
        r = Reassembler()
        assert r.feed(b"".join(frames)) == [(2, msg)]
    # deterministic (static key + IV): the first block equals the one the vendor app sends for getDevSta
    assert decrypt(build_frames(msg, 999, version=2)[0][20:-2]) == (1004, msg.encode())


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
