"""Linux/BlueZ: the client keeps scanning while it connects (BlueZ drops temporary devices when a scan stops)."""
import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from ggs import client as cl  # noqa: E402

ADDR = "AA:BB:CC:DD:EE:FF"


class FakeScanner:
    log: list = []
    seen = True

    def __init__(self, detection_callback=None, **kw):
        self.cb = detection_callback
        self.kw = kw

    async def start(self):
        FakeScanner.log.append("scan-start")
        if FakeScanner.seen:
            other = SimpleNamespace(address="00:00:00:00:00:00", name="Phone")
            dev = SimpleNamespace(address=ADDR, name="SF-GGS-CB", details={"path": "/org/bluez/hci0/dev_x"})
            loop = asyncio.get_running_loop()
            loop.call_later(0.01, self.cb, other, SimpleNamespace(local_name="Phone", rssi=-50, service_uuids=[]))
            loop.call_later(0.02, self.cb, dev, SimpleNamespace(local_name="SF-GGS-CB", rssi=-70, service_uuids=[]))

    async def stop(self):
        FakeScanner.log.append("scan-stop")


class FakeBleak:
    fail = False

    def __init__(self, target, **kw):
        self.target = target
        self.is_connected = False

    async def connect(self):
        FakeScanner.log.append(f"connect:{self.target.address}")
        if FakeBleak.fail:
            raise asyncio.TimeoutError
        self.is_connected = True

    async def disconnect(self):
        FakeScanner.log.append("disconnect")

    async def start_notify(self, *_a):
        FakeScanner.log.append("notify")


@pytest.fixture
def fake(monkeypatch):
    monkeypatch.setattr(cl, "BleakScanner", FakeScanner)
    monkeypatch.setattr(cl, "BleakClient", FakeBleak)
    monkeypatch.setattr(cl.sys, "platform", "linux")
    FakeScanner.log = []
    FakeScanner.seen = True
    FakeBleak.fail = False


@pytest.mark.parametrize("address", [ADDR, ADDR.lower(), None])
def test_connects_while_scanning(fake, address):
    c = cl.GGSClient(address, adapter="hci0")
    asyncio.run(c.connect(scan_timeout=2))
    assert FakeScanner.log == ["scan-start", f"connect:{ADDR}", "scan-stop", "notify"]
    assert c.connected


def test_not_seen(fake):
    FakeScanner.seen = False
    c = cl.GGSClient(ADDR)
    with pytest.raises(cl.GGSError, match="not seen"):
        asyncio.run(c.connect(scan_timeout=0.1))
    assert FakeScanner.log == ["scan-start", "scan-stop"]


def test_scanner_stopped_before_connect(fake):
    c = cl.GGSClient(ADDR)
    c.scan_during_connect = False
    asyncio.run(c.connect(scan_timeout=2))
    assert FakeScanner.log == ["scan-start", "scan-stop", f"connect:{ADDR}", "notify"]


def test_failed_connect_cancels_and_stops_scan(fake):
    FakeBleak.fail = True
    c = cl.GGSClient(ADDR)
    with pytest.raises(asyncio.TimeoutError):
        asyncio.run(c.connect(scan_timeout=2))
    assert FakeScanner.log == ["scan-start", f"connect:{ADDR}", "disconnect", "scan-stop"]
