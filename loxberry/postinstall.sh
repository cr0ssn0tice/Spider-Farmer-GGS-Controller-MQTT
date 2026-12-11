#!/bin/bash
# runs as user loxberry.  $3 plugin folder  $5 LoxBerry home
# Creates the Python environment WITHOUT depending on apt (python3-venv may be missing or not installable):
#   1. python3 -m venv  (with ensurepip)
#   2. python3 -m venv --without-pip  + pip from the system (system site packages) or get-pip.py
PBIN="$5/bin/plugins/$3"
PDATA="$5/data/plugins/$3"
PCONF="$5/config/plugins/$3"
VENV="$PDATA/venv"
PY=python3

if ! command -v $PY >/dev/null 2>&1; then
  echo "<FAIL> python3 not found"
  exit 2
fi
if ! $PY -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'; then
  echo "<FAIL> Python 3.9 or newer required, found $($PY -V 2>&1)"
  exit 2
fi
echo "<INFO> $($PY -V 2>&1) – creating Python environment in $VENV"
rm -rf "$VENV"

has_pip() { "$VENV/bin/python" -m pip --version >/dev/null 2>&1; }

if $PY -m venv --system-site-packages "$VENV" >/dev/null 2>&1 && has_pip; then
  echo "<OK> venv created (with ensurepip)"
else
  echo "<INFO> python3-venv/ensurepip not available – creating venv without pip"
  rm -rf "$VENV"
  if ! $PY -m venv --without-pip --system-site-packages "$VENV"; then
    echo "<FAIL> python3 -m venv --without-pip failed"
    exit 2
  fi
  if has_pip; then
    echo "<OK> using the system pip inside the venv"
  else
    echo "<INFO> no pip on the system – bootstrapping pip with get-pip.py"
    GP="$PDATA/get-pip.py"
    if ! curl -fsSL -o "$GP" https://bootstrap.pypa.io/get-pip.py && ! wget -q -O "$GP" https://bootstrap.pypa.io/get-pip.py; then
      echo "<FAIL> could not download get-pip.py (internet?)"
      exit 2
    fi
    "$VENV/bin/python" "$GP" --quiet || { echo "<FAIL> get-pip.py failed"; exit 2; }
    rm -f "$GP"
  fi
fi

echo "<INFO> Updating pip in the venv"
"$VENV/bin/python" -m pip install --quiet --disable-pip-version-check --upgrade pip 2>&1 | tail -3
echo "<INFO> Installing bleak, paho-mqtt, aiohttp (can take a few minutes on a Raspberry Pi)"
if ! "$VENV/bin/python" -m pip install --disable-pip-version-check --prefer-binary -r "$PBIN/requirements.txt"; then
  echo "<FAIL> pip install failed – see the messages above"
  exit 2
fi
if ! "$VENV/bin/python" -c "import bleak, paho.mqtt.client, aiohttp" 2>&1; then
  echo "<FAIL> Python packages installed but cannot be imported"
  exit 2
fi
echo "<OK> Python packages installed: $("$VENV/bin/python" -c 'import bleak, aiohttp, importlib.metadata as m; print("bleak", m.version("bleak"), "· aiohttp", aiohttp.__version__, "· paho-mqtt", m.version("paho-mqtt"))' 2>/dev/null)"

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
