"""GGS Gateway – runs on a host (LoxBerry, Home Assistant, any Linux/Windows/macOS box) and bridges the
Spider Farmer GGS controller (BLE) to MQTT and to the GGS Local web app."""
__version__ = "2.2.0"

try:                                   # packaged: ggs/ sits next to ggs_gateway/ ; repo: ../tools/ggs
    import ggs  # noqa: F401
except ImportError:
    import sys as _sys
    from pathlib import Path as _P
    _sys.path.insert(0, str(_P(__file__).resolve().parents[2] / "tools"))
