#!/usr/bin/env python3
"""Leak scanner – fails if a tracked file looks like it contains private data.

Checks: BLE/Wi-Fi MAC addresses, device ids (pid/uid), access tokens, private keys, e-mail addresses,
private IPv4 addresses and credential assignments. Placeholders/examples are allowed (see ALLOW).

    python scripts/leak_scan.py                 # scan files tracked/staged by git
    python scripts/leak_scan.py --history       # additionally scan the full git history
    GGS_LEAK_DENYLIST=/path/outside/repo.txt    # extra private strings (one per line, never commit that file)

Used by .github/workflows/ci.yml and scripts/pre-commit (install: cp scripts/pre-commit .git/hooks/).
"""
from __future__ import annotations

import os
import re
import subprocess
import sys

ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip() or "."
SKIP_DIRS = ("webapp/vendor/", "ha-addon/ggs_gateway/app/webapp/vendor/")
SKIP_EXT = (".png", ".jpg", ".jpeg", ".gif", ".ico", ".woff", ".woff2", ".bin")

ALLOW = [
    r"(?i)aa:bb:cc:dd:ee:ff", r"(?i)00:11:22:33:44:55", r"(?i)12:34:56:78:9a:bc", r"(?i)xx:xx:xx:xx:xx:xx",
    r"(?i)aa:bb:cc:dd:ee:ff".replace(":", ""), r"00:00:00:00:00:00", r"(?i)ff:ff:ff:ff:ff:ff",
    r"192\.168\.1\.10\b", r"192\.168\.x\.x", r"127\.0\.0\.1", r"0\.0\.0\.0", r"255\.255\.255\.0",
    r"noreply@", r"@users\.noreply\.github\.com", r"example\.(com|org)",
    r"172\.30\.32\.2\b",   # Home Assistant ingress proxy (fixed, documented)
]
RULES = [
    ("mac-address", r"\b[0-9A-Fa-f]{2}([:-])[0-9A-Fa-f]{2}(\1[0-9A-Fa-f]{2}){4}\b"),
    ("device-id", r"\"(pid|uid|devId|sn|serial)\"\s*:\s*\"(?!<|\$|AABBCCDDEEFF|123456\"|0+\"|\")[^\"]{4,}\""),
    ("github-token", r"\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|github_pat_[A-Za-z0-9_]{40,}"),
    ("private-key", r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    ("aws-key", r"\bAKIA[0-9A-Z]{16}\b"),
    ("email", r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
    ("private-ipv4", r"\b(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b"),
    ("credential", r"(?i)\b(wifi_?pass(word)?|mqtt_?pass(word)?|password|passwd|psk|api_?key|secret)\b\s*[=:]\s*[\"'](?!your-|<|\*|mqtt-password|your|changeme|\")[^\"']{4,}[\"']"),
]
ALLOW_RE = [re.compile(a) for a in ALLOW]
RULE_RE = [(n, re.compile(r)) for n, r in RULES]


def deny_patterns() -> list[re.Pattern]:
    path = os.environ.get("GGS_LEAK_DENYLIST")
    if not path or not os.path.exists(path):
        return []
    out = []
    for line in open(path, encoding="utf-8"):
        s = line.strip()
        if not s:
            continue
        if re.fullmatch(r"([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}", s):
            h = s.replace(":", "")
            out.append(re.compile(r"[:\-_ ]?".join(re.escape(h[i:i + 2]) for i in range(0, 12, 2)), re.I))
        else:
            out.append(re.compile(re.escape(s), re.I))
    return out


def allowed(s: str) -> bool:
    return any(a.search(s) for a in ALLOW_RE)


def scan_text(name: str, text: str, deny: list[re.Pattern]) -> list[str]:
    hits = []
    for rule, rx in RULE_RE:
        for m in rx.finditer(text):
            if not allowed(m.group(0)):
                ln = text.count("\n", 0, m.start()) + 1
                hits.append(f"{name}:{ln}: {rule}: {m.group(0)[:12]}…")
    for rx in deny:
        for m in rx.finditer(text):
            ln = text.count("\n", 0, m.start()) + 1
            hits.append(f"{name}:{ln}: private-denylist match")
    return hits


def main() -> int:
    deny = deny_patterns()
    files = subprocess.run(["git", "-C", ROOT, "ls-files", "-c", "-o", "--exclude-standard"], capture_output=True, text=True).stdout.split("\n")
    hits: list[str] = []
    for f in filter(None, files):
        if f.startswith(SKIP_DIRS) or f.lower().endswith(SKIP_EXT) or f == "scripts/leak_scan.py":
            continue
        try:
            text = open(os.path.join(ROOT, f), encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        hits += scan_text(f, text, deny)
    if "--history" in sys.argv:
        log = subprocess.run(["git", "-C", ROOT, "log", "-p", "--all", "--", ".", ":!webapp/vendor", ":!ha-addon/ggs_gateway/app/webapp/vendor", ":!scripts/leak_scan.py"],
                             capture_output=True, text=True, encoding="utf-8", errors="replace").stdout
        hits += [h.replace("history:", "history (git log -p) line ") for h in scan_text("history", log, deny)]
    for h in hits:
        print("LEAK?", h)
    print(f"leak scan: {len(hits)} finding(s)")
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main())
