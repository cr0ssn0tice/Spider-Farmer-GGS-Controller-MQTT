#!/bin/bash
# runs as root after the installation.  $3 plugin folder  $5 LoxBerry home
PBIN="$5/bin/plugins/$3"
PDATA="$5/data/plugins/$3"
PCONF="$5/config/plugins/$3"
PLOG="$5/log/plugins/$3"
mkdir -p "$PLOG" && chown loxberry:loxberry "$PLOG"

echo "<INFO> Allowing user loxberry to use Bluetooth (group bluetooth)"
getent group bluetooth >/dev/null || groupadd -r bluetooth
usermod -a -G bluetooth loxberry

# Raspberry Pi: the on-board adapter is attached over UART by hciuart (package pi-bluetooth)
if grep -qa "Raspberry" /proc/device-tree/model 2>/dev/null; then
  if ! systemctl list-unit-files | grep -q '^hciuart.service'; then
    echo "<INFO> Raspberry Pi without hciuart – trying to install pi-bluetooth"
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends pi-bluetooth >/dev/null 2>&1 \
      && echo "<OK> pi-bluetooth installed" || echo "<WARNING> pi-bluetooth could not be installed (apt sources?) – the on-board adapter may stay unavailable"
  fi
  # never restart hciuart while the adapter is up: re-initialising the chip times out and removes hci0
  if systemctl list-unit-files | grep -q '^hciuart.service'; then
    systemctl enable hciuart >/dev/null 2>&1
    ls /sys/class/bluetooth 2>/dev/null | grep -q hci || systemctl start hciuart >/dev/null 2>&1
  fi
  for f in /boot/firmware/config.txt /boot/config.txt; do
    if [ -f "$f" ]; then
      if grep -Eq '^\s*dtoverlay\s*=\s*(pi3-)?disable-bt' "$f"; then
        echo "<WARNING> Bluetooth is DISABLED in $f ($(grep -E '^\s*dtoverlay\s*=\s*(pi3-)?disable-bt' "$f" | head -1)). Comment that line out and reboot – or use a USB Bluetooth adapter."
      fi
      break
    fi
  done
fi
rfkill unblock bluetooth 2>/dev/null
systemctl enable bluetooth >/dev/null 2>&1
systemctl is-active --quiet bluetooth || systemctl start bluetooth >/dev/null 2>&1
sleep 2
if ls /sys/class/bluetooth 2>/dev/null | grep -q hci; then
  echo "<OK> Bluetooth adapter(s): $(ls /sys/class/bluetooth | tr '\n' ' ')"
else
  echo "<WARNING> No Bluetooth adapter found (/sys/class/bluetooth empty) – the gateway cannot reach the controller until one is available."
fi
systemctl is-active --quiet bluetooth && echo "<OK> bluetoothd is running" || echo "<WARNING> bluetooth.service is not running (starts only with an adapter): $(systemctl is-active bluetooth 2>&1)"

echo "<INFO> Installing service ggsgateway"
cat > /etc/systemd/system/ggsgateway.service <<UNIT
[Unit]
Description=GGS Gateway (Spider Farmer GGS controller BLE <-> MQTT, LoxBerry plugin)
After=network-online.target bluetooth.service
Wants=network-online.target bluetooth.service

[Service]
User=loxberry
Group=loxberry
SupplementaryGroups=bluetooth
Environment=LBHOMEDIR=$5
Environment=PYTHONUNBUFFERED=1
WorkingDirectory=$PBIN
ExecStart=$PDATA/venv/bin/python -m ggs_gateway --mode loxberry --config $PCONF/ggsgateway.json --data $PDATA --webroot $PBIN/webapp --logfile $PLOG/ggsgateway.log
Restart=always
RestartSec=10
StandardOutput=null
StandardError=journal

[Install]
WantedBy=multi-user.target
UNIT
# the log file must belong to loxberry (up to 2.2.1 systemd created it as root)
chown -R loxberry:loxberry "$PLOG"
systemctl daemon-reload
systemctl enable ggsgateway >/dev/null 2>&1
systemctl restart ggsgateway
sleep 4
if systemctl is-active --quiet ggsgateway; then
  echo "<OK> ggsgateway is running"
else
  echo "<WARNING> ggsgateway is not running – last messages:"
  journalctl -u ggsgateway -n 15 --no-pager 2>/dev/null | sed 's/^/<WARNING>   /'
fi

# diagnosis summary into the installation log
cd "$PBIN" && "$PDATA/venv/bin/python" - <<'PY' 2>/dev/null
from ggs_gateway import diag
d = diag.bluetooth()
print("<INFO> Bluetooth diagnosis: " + diag.summary(d))
for p in d["problems"]:
    print("<WARNING> " + p["text"])
PY
exit 0
