#!/bin/bash
# runs as user loxberry.  $3 plugin folder  $5 LoxBerry home
PBIN="$5/bin/plugins/$3"
PDATA="$5/data/plugins/$3"
PCONF="$5/config/plugins/$3"
VENV="$PDATA/venv"

echo "<INFO> Creating Python environment in $VENV"
rm -rf "$VENV"
if ! python3 -m venv --system-site-packages "$VENV"; then
  echo "<FAIL> python3 -m venv failed (package python3-venv missing?)"
  exit 2
fi
"$VENV/bin/python" -m pip install --upgrade --quiet pip >/dev/null 2>&1
echo "<INFO> Installing bleak, paho-mqtt, aiohttp (can take a few minutes on a Raspberry Pi)"
if ! "$VENV/bin/python" -m pip install --quiet -r "$PBIN/requirements.txt"; then
  echo "<FAIL> pip install failed – see the log above"
  exit 2
fi
echo "<OK> Python packages installed"

# a random access token for the web app port (the LoxBerry page passes it on)
"$VENV/bin/python" - "$PCONF/ggsgateway.json" <<'PY'
import json, secrets, sys
p = sys.argv[1]
c = json.load(open(p, encoding="utf-8"))
if not c.setdefault("web", {}).get("token"):
    c["web"]["token"] = secrets.token_urlsafe(18)
    json.dump(c, open(p, "w", encoding="utf-8"), indent=2)
    print("<OK> web access token created")
PY
chmod 600 "$PCONF/ggsgateway.json"
exit 0
