#!/bin/bash
# GGS Local starten (macOS/Linux): PHP falls vorhanden, sonst python3. Danach Chrome oder Edge verwenden.
cd "$(dirname "$0")"
if command -v php >/dev/null 2>&1; then
  echo "GGS Local mit PHP auf http://localhost:8642"
  (sleep 1; open "http://localhost:8642/" 2>/dev/null || xdg-open "http://localhost:8642/") &
  exec php -S 127.0.0.1:8642
fi
exec python3 server.py
