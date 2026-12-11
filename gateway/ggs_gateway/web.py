"""HTTP + WebSocket server: serves the GGS Local web app (3D view) and lets it talk to the controller through the gateway."""
from __future__ import annotations

import asyncio
import hmac
import json
import logging
import re
import time
from pathlib import Path
from typing import Any

from aiohttp import WSMsgType, web

from ggs.client import GGSError
from ggs.protocol import is_blocked

from . import __version__
from .commands import Commands
from .link import Link

log = logging.getLogger("ggs.web")
BACKUP_NAME = re.compile(r"^[A-Za-z0-9._-]{1,120}\.json$")
COOKIE = "ggs_token"
TYPES = {".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html",
         ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
         ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2", ".glb": "model/gltf-binary",
         ".hdr": "application/octet-stream", ".wasm": "application/wasm", ".md": "text/plain"}


class WebServer:
    def __init__(self, cfg: dict, link: Link, cmds: Commands, webroot: Path, datadir: Path, mqtt=None) -> None:
        self.cfg = cfg
        self.w = cfg["web"]
        self.link = link
        self.cmds = cmds
        self.mqtt = mqtt
        self.root = webroot.resolve()
        self.backups = datadir / "backups"
        self.clients: set[web.WebSocketResponse] = set()
        self.runner: web.AppRunner | None = None
        link.on(self._on_link)

    # ------------------------------------------------------------------ access control
    def _allowed(self, req: web.Request) -> bool:
        ips = self.w.get("allow_ips") or []
        if ips and (req.remote or "") not in ips:
            return False
        tok = self.w.get("token") or ""
        if not tok:
            return True
        given = req.query.get("token") or req.cookies.get(COOKIE) or req.headers.get("X-GGS-Token") or ""
        return hmac.compare_digest(given.encode(), tok.encode())

    @web.middleware
    async def guard(self, req: web.Request, handler):
        if not self._allowed(req):
            log.info("web: denied %s %s from %s (token/IP)", req.method, req.path, req.remote)
            if req.path.startswith("/gw/") or req.path.endswith("api.php"):
                return web.json_response({"error": "forbidden"}, status=403)
            return web.Response(status=403, content_type="text/html",
                                text="<h1>403</h1><p>GGS Gateway: open the web app from the LoxBerry plugin page "
                                     "(or append ?token=… from the plugin settings).</p>")
        resp = await handler(req)
        tok = self.w.get("token") or ""
        if tok and req.query.get("token") and isinstance(resp, web.StreamResponse) and not resp.prepared:
            resp.set_cookie(COOKIE, tok, httponly=True, samesite="Strict", max_age=400 * 86400)
        return resp

    # ------------------------------------------------------------------ routes
    def app(self) -> web.Application:
        app = web.Application(middlewares=[self.guard], client_max_size=4 * 1024 * 1024)
        app.router.add_get("/gw/info", self.info)
        app.router.add_get("/gw/ws", self.ws)
        app.router.add_route("*", "/api.php", self.api)
        app.router.add_get("/{tail:.*}", self.static)
        return app

    def status(self) -> dict:
        return {"gateway": True, "version": __version__, "name": self.cfg.get("name"), "ble": self.link.state,
                "proto": self.link.proto, "version_active": self.link.version,
                "fellBack": bool(self.link.client and self.link.client.fell_back),
                "mqtt": bool(self.mqtt and self.mqtt.up), "mqttBase": self.mqtt.base if self.mqtt else None,
                "pausedUntil": int(self.link.paused_until) if self.link.paused_until > time.time() else 0,
                "lastError": self.link.last_error, "attempts": self.link.attempts,
                "diag": {k: self.link.diag.get(k) for k in ("adapters", "bluetoothd", "rfkill", "raspberry", "problems")} if self.link.diag else None}

    async def info(self, req: web.Request) -> web.Response:
        return web.json_response(self.status(), headers={"Cache-Control": "no-store"})

    async def static(self, req: web.Request) -> web.StreamResponse:
        rel = req.match_info["tail"] or "index.html"
        if rel.startswith("backups") or rel.endswith((".py", ".php", ".bat", ".command")):
            raise web.HTTPForbidden()
        f = (self.root / rel).resolve()
        if self.root not in f.parents and f != self.root:
            raise web.HTTPForbidden()
        if f.is_dir():
            f = f / "index.html"
        if not f.is_file():
            raise web.HTTPNotFound()
        headers = {"Cache-Control": "no-cache"}
        ct = TYPES.get(f.suffix.lower())
        if ct:
            headers["Content-Type"] = ct + ("; charset=utf-8" if ct.startswith("text") or ct.endswith("json") else "")
        return web.FileResponse(f, headers=headers)

    # ------------------------------------------------------------------ backups (same API as webapp/api.php)
    async def api(self, req: web.Request) -> web.Response:
        action = req.query.get("action", "")
        name = Path(req.query.get("name", "")).name
        self.backups.mkdir(parents=True, exist_ok=True)
        if action == "list":
            files = sorted(self.backups.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
            return web.json_response([{"name": f.name, "size": f.stat().st_size, "mtime": int(f.stat().st_mtime)} for f in files])
        if action == "get":
            f = self.backups / name
            if not BACKUP_NAME.match(name) or not f.is_file():
                return web.json_response({"error": "not found"}, status=404)
            return web.Response(body=f.read_bytes(), content_type="application/json")
        if action == "save" and req.method == "POST" and BACKUP_NAME.match(name):
            body = await req.read()
            try:
                json.loads(body)
            except ValueError:
                return web.json_response({"error": "invalid json"}, status=400)
            (self.backups / name).write_bytes(body)
            return web.json_response({"saved": name})
        return web.json_response({"error": "bad request"}, status=400)

    # ------------------------------------------------------------------ websocket
    async def ws(self, req: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse(heartbeat=25, max_msg_size=4 * 1024 * 1024)
        await ws.prepare(req)
        self.clients.add(ws)
        log.debug("web app connected from %s (%d open)", req.remote, len(self.clients))
        await ws.send_json({"type": "hello", **self.status()})
        try:
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                try:
                    q = json.loads(msg.data)
                except ValueError:
                    continue
                asyncio.get_running_loop().create_task(self._handle(ws, q))
        finally:
            self.clients.discard(ws)
            log.debug("web app disconnected (%d open)", len(self.clients))
        return ws

    async def _handle(self, ws: web.WebSocketResponse, q: dict) -> None:
        op, rid = q.get("op"), q.get("id")
        try:
            if op == "request":
                reply = await self._request(str(q.get("method") or ""), q.get("params"), float(q.get("timeout") or 15))
                out = {"type": "reply", "id": rid, "ok": True, "reply": reply}
            elif op == "ble":
                a = q.get("action")
                if a == "pause":
                    self.link.pause(float(q.get("minutes") or 30))
                elif a in ("on", "off"):
                    self.link.set_enabled(a == "on")
                out = {"type": "reply", "id": rid, "ok": True}
            elif op == "proto":
                self.link.set_proto(str(q.get("value")))
                out = {"type": "reply", "id": rid, "ok": True}
            elif op == "cmd":
                out = {"type": "reply", "id": rid, "ok": True, "reply": await self.cmds.run(str(q.get("line") or ""))}
            else:
                out = {"type": "reply", "id": rid, "ok": False, "error": f"unknown op {op}"}
        except (GGSError, asyncio.TimeoutError, ValueError) as e:
            out = {"type": "reply", "id": rid, "ok": False, "error": str(e) or type(e).__name__}
        if not ws.closed:
            await ws.send_json(out)

    async def _request(self, method: str, params: Any, timeout: float) -> dict:
        if not method or is_blocked(method):
            raise GGSError(f"method {method or '?'} is blocked by the gateway")
        link = self.link
        # answer reads from the gateway cache when it is fresh – the controller handles one request at a time
        now = time.time()
        if method == "getDevSta" and link.devsta and now - link.t_devsta < link.poll + 2:
            return {"method": method, "code": 200, "data": link.devsta, "cached": True}
        if method == "getSysSta" and link.sys and now - link.t_sys < 60:
            return {"method": method, "code": 200, "data": {"sys": link.sys}, "cached": True}
        if method == "getConfigFile" and link.config and now - link.t_config < 60:
            return {"method": method, "code": 200, "data": {"configFile": link.config}, "cached": True}
        reply = await link.request(method, params, timeout=min(max(timeout, 5), 60))
        if method == "getConfigFile":
            cf = (reply.get("data") or {}).get("configFile")
            if isinstance(cf, dict):
                if link.config.get("outlet") and not cf.get("outlet"):
                    cf["outlet"] = link.config["outlet"]
                link.config, link.t_config = cf, time.time()
                link.emit("config", "")
        elif method == "setConfigField":
            link.note_write(params)
        return reply

    def _broadcast(self, obj: dict) -> None:
        for ws in list(self.clients):
            if not ws.closed:
                asyncio.get_running_loop().create_task(ws.send_json(obj))

    def _on_link(self, ev: str, data: Any) -> None:
        if not self.clients:
            return
        if ev == "link":
            self._broadcast({"type": "status", **self.status()})
        elif ev == "message":
            if data.get("method") in ("getDevSta", "getSysSta"):
                self._broadcast({"type": "message", "msg": data})
        elif ev == "proto":
            self._broadcast({"type": "proto", "version": data})
        elif ev == "log":
            self._broadcast({"type": "log", "level": data[0], "text": data[1]})

    # ------------------------------------------------------------------ lifecycle
    async def start(self) -> None:
        self.runner = web.AppRunner(self.app(), access_log=None)
        await self.runner.setup()
        site = web.TCPSite(self.runner, self.w.get("host") or "0.0.0.0", int(self.w.get("port") or 8642))
        await site.start()
        log.info("web app on http://%s:%s/", self.w.get("host"), self.w.get("port"))

    async def stop(self) -> None:
        for ws in list(self.clients):
            await ws.close()
        if self.runner:
            await self.runner.cleanup()
