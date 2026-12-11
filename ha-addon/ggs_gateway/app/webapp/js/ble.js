// ble.js – Web Bluetooth transport for SF-GGS-CB (Chrome/Edge on Windows, macOS, Linux, Android).
import { SERVICE, CHAR_NOTIFY, CHAR_WRITE, buildFrames, Reassembler, newMsgId, isBlocked } from "./protocol.js";

export class Emitter {
  constructor() { this.h = {}; }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); return () => this.off(ev, fn); }
  off(ev, fn) { this.h[ev] = (this.h[ev] || []).filter((f) => f !== fn); }
  emit(ev, ...a) { for (const fn of this.h[ev] || []) try { fn(...a); } catch (e) { console.error(e); } }
}

export class GGSConnection extends Emitter {
  constructor() {
    super();
    this.kind = "ble";
    this.device = null; this.rx = null; this.tx = null;
    this.reasm = new Reassembler();
    this.pending = new Map();
    this.queue = Promise.resolve();
    this.uid = ""; this.pid = "";
    this.chunk = Number(localStorage.getItem("ggs.chunk") || 150);
    this.lastSet = 0;
    this.connected = false;
    // "auto" (default): v2 like the vendor app, one fallback to v1 if v2 stays unanswered; "v1" / "v2" fixed
    this.proto = localStorage.getItem("ggs.proto") || "auto";
    this.version = this.proto === "v1" ? 1 : 2;
    this.fellBack = false;
  }

  static supported() { return !!(navigator.bluetooth && window.isSecureContext); }

  async connect() {
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: "SF-GGS-CB" }, { services: [SERVICE] }],
      optionalServices: [SERVICE],
    });
    this.device.addEventListener("gattserverdisconnected", () => this._lost());
    await this._open();
  }

  async _open() {
    this.emit("log", "info", `Verbinde mit ${this.device.name || "GGS"} …`);
    const server = await this.device.gatt.connect();
    const svc = await server.getPrimaryService(SERVICE);
    this.rx = await svc.getCharacteristic(CHAR_NOTIFY);
    this.tx = await svc.getCharacteristic(CHAR_WRITE);
    this.rx.addEventListener("characteristicvaluechanged", (e) => this._onNotify(e.target.value));
    await this.rx.startNotifications();
    this.connected = true;
    this.emit("state", "connected");
    this.emit("log", "ok", "Verbunden, Benachrichtigungen aktiv");
  }

  async reconnect() { if (this.device) await this._open(); }

  disconnect() {
    this.manual = true;
    try { this.device?.gatt?.disconnect(); } catch { /* ignore */ }
  }

  _lost() {
    this.connected = false;
    for (const [, p] of this.pending) p.reject(new Error("Verbindung getrennt"));
    this.pending.clear();
    this.emit("state", "disconnected");
    this.emit("log", "warn", "Verbindung getrennt");
    if (!this.manual && localStorage.getItem("ggs.autoreconnect") !== "0") {
      setTimeout(() => this.reconnect().catch((e) => this.emit("log", "err", "Reconnect: " + e.message)), 3000);
    }
    this.manual = false;
  }

  _onNotify(dv) {
    const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
    this.emit("raw", "rx", bytes);
    for (const m of this.reasm.feed(bytes)) {
      if (m.text == null) { this.emit("log", "warn", `v${m.version}-Nachricht nicht entschlüsselbar – ignoriert`); continue; }
      let obj;
      try { obj = JSON.parse(m.text); } catch { this.emit("log", "warn", "Unlesbare Nachricht"); continue; }
      if (obj.uid) this.uid = obj.uid;
      if (obj.pid) this.pid = obj.pid;
      const p = obj.msgId && this.pending.get(obj.msgId);
      if (p) { this.pending.delete(obj.msgId); clearTimeout(p.timer); p.resolve(obj); }
      this.emit("message", obj, !!p);
    }
  }

  // Sends one request, resolves with the reply that carries the same msgId.
  request(method, params, opts = {}) {
    return this._request(method, params, opts).catch((e) => {
      if (/^Timeout/.test(e.message) && this.proto === "auto" && !this.fellBack) {
        this.fellBack = true;
        this.version = 3 - this.version;
        this.emit("log", "warn", `Keine Antwort – wechsle auf Protokoll v${this.version}`);
        this.emit("proto", this.version);
        return this._request(method, params, opts);
      }
      throw e;
    });
  }

  _request(method, params, { timeout = 12000 } = {}) {
    if (isBlocked(method)) return Promise.reject(new Error(`Methode ${method} ist gesperrt`));
    if (!this.connected) return Promise.reject(new Error("Nicht verbunden"));
    const run = async () => {
      const msg = { method, msgId: newMsgId(), pid: this.pid, uid: this.uid };
      if (this.version === 2) msg.pcode = this.reasm.pcode;
      if (params !== undefined) msg.params = params;
      if (method.startsWith("set")) {                       // max. 1 write command per second
        const wait = 1000 - (Date.now() - this.lastSet);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        this.lastSet = Date.now();
      }
      const reply = new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.pending.delete(msg.msgId); reject(new Error(`Timeout: ${method}`)); }, timeout);
        this.pending.set(msg.msgId, { resolve, reject, timer });
      });
      for (const f of buildFrames(msg, this.chunk, this.version, this.reasm.pcode)) {
        this.emit("raw", "tx", f);
        await this.tx.writeValueWithResponse(f);
      }
      this.emit("log", method.startsWith("set") ? "write" : "read", `→ ${method} ${params ? JSON.stringify(params).slice(0, 160) : ""}`);
      return reply;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}
