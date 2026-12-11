#!/bin/bash
# $1 tmp folder  $2 plugin name  $3 plugin folder  $4 version  $5 LoxBerry home
BK="/tmp/$1_upgrade"
echo "<INFO> Saving configuration and backups to $BK"
mkdir -p "$BK/config" "$BK/data"
cp -a "$5/config/plugins/$3/." "$BK/config/" 2>/dev/null
[ -d "$5/data/plugins/$3/backups" ] && cp -a "$5/data/plugins/$3/backups" "$BK/data/"
exit 0
