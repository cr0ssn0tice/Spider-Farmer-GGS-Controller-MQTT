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
rfkill unblock bluetooth 2>/dev/null
systemctl enable --now bluetooth >/dev/null 2>&1 || echo "<WARNING> bluetooth.service could not be started – is there a Bluetooth adapter?"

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
ExecStart=$PDATA/venv/bin/python -m ggs_gateway --mode loxberry --config $PCONF/ggsgateway.json --data $PDATA --webroot $PBIN/webapp
Restart=always
RestartSec=10
StandardOutput=append:$PLOG/ggsgateway.log
StandardError=append:$PLOG/ggsgateway.log

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable ggsgateway >/dev/null 2>&1
systemctl restart ggsgateway && echo "<OK> ggsgateway started" || echo "<WARNING> ggsgateway did not start – see $PLOG/ggsgateway.log"
exit 0
