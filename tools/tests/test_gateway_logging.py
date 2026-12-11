"""Log file handling: a log file that is not writable (created by root) is moved aside."""
import logging
import logging.handlers
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "gateway")]

from ggs_gateway import __main__ as gm  # noqa: E402


def test_unwritable_logfile_is_moved_aside(tmp_path, monkeypatch):
    f = tmp_path / "ggsgateway.log"
    f.write_text("old root-owned content\n")
    real = logging.handlers.RotatingFileHandler
    calls = {"n": 0}

    def fake(*a, **kw):
        calls["n"] += 1
        if calls["n"] == 1:
            raise PermissionError(13, "Permission denied")
        return real(*a, **kw)
    monkeypatch.setattr(logging.handlers, "RotatingFileHandler", fake)
    gm.setup_logging(str(f))
    gm.apply_level("debug")
    logging.getLogger("ggs").warning("hello")
    for h in logging.getLogger().handlers:
        h.flush()
        h.close()
    logging.getLogger().handlers.clear()
    assert (tmp_path / "ggsgateway.old").read_text() == "old root-owned content\n"
    assert "WARNING ggs: hello" in f.read_text()


def test_levels(tmp_path):
    f = tmp_path / "g.log"
    gm.setup_logging(str(f))
    gm.apply_level("error")
    logging.getLogger("ggs").warning("hidden")
    logging.getLogger("ggs").error("shown")
    gm.apply_level("debug")
    logging.getLogger("bleak").debug("bleak noise")          # libraries stay quiet even at debug
    logging.getLogger("ggs.ble").debug("tx getDevSta")
    for h in logging.getLogger().handlers:
        h.flush()
        h.close()
    logging.getLogger().handlers.clear()
    t = f.read_text()
    assert "shown" in t and "hidden" not in t and "bleak noise" not in t and "tx getDevSta" in t
