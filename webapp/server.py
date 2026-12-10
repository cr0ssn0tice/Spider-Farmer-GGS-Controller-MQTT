#!/usr/bin/env python3
"""server.py – serves GGS Local on http://localhost:8642 (stdlib only) incl. the same backup API as api.php.

Web Bluetooth needs a secure context: http://localhost counts as one, file:// does not.
Binds to 127.0.0.1 only.   Usage: python server.py [port]
"""
import json
import re
import sys
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent
BACKUPS = ROOT / "backups"
NAME = re.compile(r"^[A-Za-z0-9._-]{1,120}\.json$")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".mjs": "text/javascript"}

    def _json(self, code, obj=None, raw=None):
        body = raw if raw is not None else json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _api(self):
        q = parse_qs(urlparse(self.path).query)
        action, name = q.get("action", [""])[0], Path(q.get("name", [""])[0]).name
        BACKUPS.mkdir(exist_ok=True)
        if action == "list":
            files = sorted(BACKUPS.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
            return self._json(200, [{"name": f.name, "size": f.stat().st_size, "mtime": int(f.stat().st_mtime)} for f in files])
        if action == "get":
            f = BACKUPS / name
            if not NAME.match(name) or not f.is_file():
                return self._json(404, {"error": "not found"})
            return self._json(200, raw=f.read_bytes())
        if action == "save" and self.command == "POST" and NAME.match(name):
            n = min(int(self.headers.get("Content-Length", 0)), 2_000_000)
            body = self.rfile.read(n)
            try:
                json.loads(body)
            except ValueError:
                return self._json(400, {"error": "invalid json"})
            (BACKUPS / name).write_bytes(body)
            return self._json(200, {"saved": name})
        return self._json(400, {"error": "bad request"})

    def do_GET(self):
        if urlparse(self.path).path.endswith("/api.php"):
            return self._api()
        if urlparse(self.path).path.startswith("/backups"):
            return self._json(403, {"error": "forbidden"})
        return super().do_GET()

    def do_POST(self):
        if urlparse(self.path).path.endswith("/api.php"):
            return self._api()
        self.send_error(405)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


def main():
    port = next((int(a) for a in sys.argv[1:] if a.isdigit()), 8642)
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = f"http://localhost:{port}/"
    print(f"GGS Local läuft auf {url}  (Strg+C beendet)")
    if "--no-browser" not in sys.argv:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
