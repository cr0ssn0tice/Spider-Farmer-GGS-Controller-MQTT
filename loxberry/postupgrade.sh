#!/bin/bash
BK="/tmp/$1_upgrade"
echo "<INFO> Restoring configuration from $BK"
cp -a "$BK/config/." "$5/config/plugins/$3/" 2>/dev/null
[ -d "$BK/data/backups" ] && cp -a "$BK/data/backups" "$5/data/plugins/$3/"
rm -rf "$BK"
exit 0
