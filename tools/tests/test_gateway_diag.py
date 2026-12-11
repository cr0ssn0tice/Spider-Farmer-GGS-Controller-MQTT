"""Bluetooth diagnosis against fake Linux file trees."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "gateway")]

from ggs_gateway import diag  # noqa: E402


def w(p: Path, text: str) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)


def test_raspberry_with_bluetooth_disabled(tmp_path):
    w(tmp_path / "proc/device-tree/model", "Raspberry Pi 4 Model B Rev 1.4\x00")
    w(tmp_path / "proc/1/comm", "systemd")
    (tmp_path / "sys/class/bluetooth").mkdir(parents=True)
    w(tmp_path / "boot/config.txt", "dtparam=audio=on\ndtoverlay=disable-bt\n#dtoverlay=disable-bt\n")
    d = diag.bluetooth(str(tmp_path), force_linux=True)
    codes = [p["code"] for p in d["problems"]]
    assert codes == ["boot_disable_bt", "no_adapter", "no_bluetoothd"]
    assert d["boot_disable_bt"]["lines"] == ["dtoverlay=disable-bt"]
    assert "hciuart" in d["problems"][1]["text"]
    assert "adapters=none" in diag.summary(d) and "NOT running" in diag.summary(d)


def test_healthy_and_rfkill(tmp_path):
    w(tmp_path / "proc/device-tree/model", "Raspberry Pi 4 Model B\x00")
    w(tmp_path / "proc/42/comm", "bluetoothd")
    (tmp_path / "sys/class/bluetooth/hci0").mkdir(parents=True)
    w(tmp_path / "boot/firmware/config.txt", "dtparam=audio=on\n")
    d = diag.bluetooth(str(tmp_path), force_linux=True)
    assert d["problems"] == [] and d["adapters"] == ["hci0"] and d["bluetoothd"]
    for f, v in (("type", "bluetooth"), ("name", "hci0"), ("soft", "1"), ("hard", "0")):
        w(tmp_path / "sys/class/rfkill/rfkill0" / f, v)
    d = diag.bluetooth(str(tmp_path), force_linux=True)
    assert [p["code"] for p in d["problems"]] == ["rfkill_soft"]


def test_explain_and_mask():
    e = "[org.freedesktop.DBus.Error.TimedOut] Failed to activate service 'org.bluez': timed out (service_start_timeout=25000ms)"
    assert "bluetoothd" in diag.explain(e)
    assert diag.explain("something else") is None
    assert diag.mask("AA:BB:CC:DD:EE:FF") == "XX:XX:XX:XX:EE:FF"


def test_blacklisted_modules(tmp_path):
    w(tmp_path / "proc/device-tree/model", "Raspberry Pi 4 Model B Rev 1.5\x00")
    w(tmp_path / "etc/modprobe.d/raspi-blacklist.conf", "blacklist btbcm\nblacklist hci_uart\n#blacklist btusb\n")
    w(tmp_path / "etc/modprobe.d/other.conf", "install bluetooth /bin/false\noptions snd x=1\n")
    w(tmp_path / "boot/config.txt", "dtparam=krnbt=off\n")
    d = diag.bluetooth(str(tmp_path), force_linux=True)
    codes = [p["code"] for p in d["problems"]]
    assert codes[:2] == ["blacklist", "krnbt_off"] and "no_stack" not in codes
    assert len(d["blacklist"]) == 3 and "stack=NOT loaded" in diag.summary(d)


def test_stack_not_loaded(tmp_path):
    w(tmp_path / "proc/device-tree/model", "Raspberry Pi 4\x00")
    d = diag.bluetooth(str(tmp_path), force_linux=True)
    assert "no_stack" in [p["code"] for p in d["problems"]]
