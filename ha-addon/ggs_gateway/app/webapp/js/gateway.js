// gateway.js – transport over the GGS Gateway (LoxBerry plugin / Home Assistant app / python -m ggs_gateway).
// The gateway holds the BLE link on the host; this page talks to it over a WebSocket (works behind HA ingress).
import { Emitter } from "./ble.js";
import { isBlocked } from "./protocol.js";

export class GatewayConnection extends Emitter {
  constructor(info = null) {
    super();
    this.kind = "gw";
    this.info = info;
    this.ws = null;
    this.pending = new Map();
    this.nextId = 1;
    this.connected = false;     // BLE link on the gateway is up
    this.online = false;        // WebSocket to the gateway is up
    this.manual = false;
    this.version = info?.version_active || 2;
    this.fellBack = !!info?.fellBack;
    this.chunk = 150;
    this._proto = info?.proto || "auto";
  }

  // GET gw/info relative to the page: present only when the page is served by the gateway
  static async detect() {
    if (location.protocol === "file:") return null;
    try {
      const r = await fetch("gw/info", { cache: "no-store" });
      if (!r.ok) return null;
      const j = await r.json();
      return j && j.gateway ? j : null;
    } catch { return null; }
  }

  get proto() { return this._proto; }
  set proto(v) { this._proto = v; this.send({ op: "proto", value: v }).catch(() => {}); }

  url() {
    const u = new URL("gw/ws", location.href);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    return u.href;
  }

  connect() {
    this.manual = false;
    return new Promise((resolve, reject) => {
      this.emit("log", "info", "Verbinde mit dem GGS Gateway …");
      const ws = (this.ws = new WebSocket(this.url()));
      let opened = false;
      ws.onopen = () => { opened = true; this.online = true; resolve(); };
      ws.onerror = () => { if (!opened) reject(new Error("Gateway nicht erreichbar")); };
      ws.onclose = () => this._closed(opened);
      ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } this._onMsg(m); };
    });
  }

  _closed(wasOpen) {
    this.online = false;
    for (const [, p] of this.pending) p.reject(new Error("Gateway-Verbindung getrennt"));
    this.pending.clear();
    if (this.connected) { this.connected = false; this.emit("state", "disconnected"); }
    if (wasOpen) this.emit("log", "warn", "Verbindung zum Gateway getrennt");
    if (!this.manual) setTimeout(() => { if (!this.manual) this.connect().catch(() => {}); }, 3000);
  }

  _status(s) {
    this.info = s;
    this.emit("gateway", s);
    if (s.version_active && s.version_active !== this.version) { this.version = s.version_active; this.emit("proto", this.version); }
    const up = s.ble === "connected";
    if (up !== this.connected) {
      this.connected = up;
      this.emit("state", up ? "connected" : "disconnected");
      this.emit("log", up ? "ok" : "warn", up ? "Gateway: Controller per BLE verbunden" : `Gateway: BLE ${GatewayConnection.bleText(s)}`);
    }
  }

  static bleText(s) {
    return ({ connecting: "verbindet …", disconnected: "getrennt – Gateway verbindet neu", paused: "für die Handy-App freigegeben",
      disabled: "abgeschaltet", connected: "verbunden" })[s?.ble] || s?.ble || "?";
  }

  _onMsg(m) {
    if (m.type === "hello" || m.type === "status") return this._status(m);
    if (m.type === "message") return this.emit("message", m.msg);
    if (m.type === "proto") { this.version = m.version; this.emit("proto", m.version); return; }
    if (m.type === "log") return this.emit("log", m.level === "warning" ? "warn" : m.level, "Gateway: " + m.text);
    if (m.type === "reply") {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.reply); else p.reject(new Error(m.error || "Fehler"));
    }
  }

  send(obj, timeoutMs = 20000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Gateway nicht verbunden"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("Zeitüberschreitung (Gateway)")); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ ...obj, id }));
    });
  }

  async request(method, params, opts = {}) {
    if (isBlocked(method)) throw new Error(`Methode ${method} ist gesperrt`);
    const t = opts.timeout || 15000;
    return this.send({ op: "request", method, params, timeout: t / 1000 }, t + 5000);
  }

  pauseBle(minutes = 30) { return this.send({ op: "ble", action: "pause", minutes }); }
  resumeBle() { return this.send({ op: "ble", action: "on" }); }

  disconnect() {
    this.manual = true;
    try { this.ws?.close(); } catch { /* ignore */ }
    if (this.connected) { this.connected = false; this.emit("state", "disconnected"); }
  }
}
