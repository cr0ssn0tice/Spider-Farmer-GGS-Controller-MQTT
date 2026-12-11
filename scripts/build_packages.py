#!/usr/bin/env python3
"""Assemble the host packages from the shared sources (tools/ggs, gateway/ggs_gateway, webapp).

  python scripts/build_packages.py            sync ha-addon/ggs_gateway/app + build dist/loxberry-ggsgateway-<ver>.zip
  python scripts/build_packages.py --check    fail if ha-addon/ggs_gateway/app is out of date (CI)
"""
from __future__ import annotations

import filecmp
import re
import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = re.search(r'__version__ = "([^"]+)"', (ROOT / "gateway/ggs_gateway/__init__.py").read_text()).group(1)
SKIP_DIRS = {"__pycache__", "backups", ".pytest_cache"}
SKIP_FILES = {"server.py", "api.php", "start-windows.bat", "start-mac.command", "start-linux.sh", "__main__.py@ggs"}


def sources() -> dict[str, Path]:
    """relative target path -> source file"""
    out: dict[str, Path] = {}

    def add(src: Path, dst: str, tag: str = "") -> None:
        for f in sorted(src.rglob("*")):
            if f.is_dir() or SKIP_DIRS & set(f.relative_to(src).parts) or f.suffix == ".pyc":
                continue
            if f.name in SKIP_FILES or f"{f.name}@{tag}" in SKIP_FILES:
                continue
            out[f"{dst}/{f.relative_to(src).as_posix()}"] = f
    add(ROOT / "tools/ggs", "ggs", "ggs")
    add(ROOT / "gateway/ggs_gateway", "ggs_gateway")
    add(ROOT / "webapp", "webapp")
    out["requirements.txt"] = ROOT / "gateway/requirements.txt"
    out["LICENSE"] = ROOT / "LICENSE"
    return out


def sync_addon(check: bool) -> bool:
    app = ROOT / "ha-addon/ggs_gateway/app"
    want = sources()
    have = {p.relative_to(app).as_posix() for p in app.rglob("*") if p.is_file()} if app.exists() else set()
    stale = sorted(have - set(want))
    changed = sorted(k for k, f in want.items() if not (app / k).is_file() or not filecmp.cmp(f, app / k, shallow=False))
    if check:
        for k in stale + changed:
            print("out of date:", k)
        return not (stale or changed)
    for k in stale:
        (app / k).unlink()
    for k in changed:
        (app / k).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(want[k], app / k)
    for d in sorted((p for p in app.rglob("*") if p.is_dir()), reverse=True):
        if not any(d.iterdir()):
            d.rmdir()
    print(f"ha-addon: {len(changed)} updated, {len(stale)} removed")
    return True


def loxberry_zip() -> Path:
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    out = dist / f"loxberry-ggsgateway-{VERSION}.zip"
    lb = ROOT / "loxberry"
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        def put(arc: str, src: Path) -> None:
            info = zipfile.ZipInfo.from_file(src, arc)
            executable = src.suffix == ".sh" or arc in ("daemon/daemon", "uninstall/uninstall")
            info.external_attr = (0o755 if executable else 0o644) << 16
            data = src.read_bytes()
            if src.suffix in (".sh", ".cfg", "") and b"\r\n" in data:
                data = data.replace(b"\r\n", b"\n")          # LoxBerry runs these with bash
            z.writestr(info, data, zipfile.ZIP_DEFLATED)
        for f in sorted(lb.rglob("*")):
            rel = f.relative_to(lb).as_posix()
            if f.is_file() and rel not in ("release.cfg", "prerelease.cfg", "README.md"):
                put(rel, f)
        for k, f in sources().items():
            put(f"bin/{k}", f)
    print(f"LoxBerry plugin: {out.relative_to(ROOT)} ({out.stat().st_size // 1024} KiB)")
    return out


def main() -> int:
    if "--check" in sys.argv:
        return 0 if sync_addon(True) else 1
    cfg = (ROOT / "loxberry/plugin.cfg").read_text()
    ha = (ROOT / "ha-addon/ggs_gateway/config.yaml").read_text()
    assert f"VERSION={VERSION}" in cfg, "loxberry/plugin.cfg VERSION differs from ggs_gateway.__version__"
    assert f'version: "{VERSION}"' in ha, "ha-addon config.yaml version differs from ggs_gateway.__version__"
    sync_addon(False)
    loxberry_zip()
    return 0


if __name__ == "__main__":
    sys.exit(main())
