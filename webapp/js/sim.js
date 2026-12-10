// sim.js – complete GGS simulator (demo mode): same interface as GGSConnection, all devices of the ecosystem.
import { Emitter } from "./ble.js";
import { MODULES, OUTLET_COUNT, getPath } from "./catalog.js";
import { isBlocked, newMsgId } from "./protocol.js";

const clone = (o) => JSON.parse(JSON.stringify(o));

export class Simulator extends Emitter {
  constructor() {
    super();
    this.kind = "sim";
    this.connected = false;
    this.uid = "demo"; this.pid = "DEMO00000000";
    const device = {};
    for (const m of MODULES) device[m.key] = clone(m.sim);
    const outlet = {};
    for (let i = 1; i <= OUTLET_COUNT; i++) outlet["O" + i] = { modeType: 0, mOnOff: i <= 3 ? 1 : 0 };
    this.cfg = {
      device, outlet,
      alarm: { temp: { vmin: 16, vmax: 32 }, humi: { vmin: 40, vmax: 90 }, co2: { vmin: 350, vmax: 1600 },
        tempSoil: { vmin: 10, vmax: 30 }, humiSoil: { vmin: 15, vmax: 90 }, ECSoil: { vmin: 1, vmax: 4.5 },
        vpd: { vmin: 0.4, vmax: 1.7 }, ppfd: { vmax: 4000 }, devOffline: 1, lightTemp: 1, dehumiWaterFull: 1, humiWaterLess: 1 },
      system: { buzzer: 1, lan: 2, hour: 24, verUpdateNum: 1, verUpdateTime: 0, verUpdateWho: "local" },
      target: { dayTime: { startTime: 21600, endTime: 0 }, temp: { targetDay: 25, targetNight: 21, deadband: 2 },
        humi: { targetDay: 60, targetNight: 55, deadband: 5 }, co2: { targetDay: 900, targetNight: 600, deadband: 100 } },
      plan: { stage: [] },
    };
    this.env = { temp: 24.5, humi: 58, co2: 820, ppfd: 640, tempSoil: 21.3, humiSoil: 47, ECSoil: 1.8 };
    this.offset = 0; this.up = 0; this.log = [];
    for (let i = 1; i <= 24; i++) this.log.push({ id: i, epoch: Math.floor(Date.now() / 1000) - (25 - i) * 28800, devType: 27, alarmType: 4 });
  }

  static supported() { return true; }

  async connect() {
    this.connected = true;
    this.emit("state", "connected");
    this.emit("log", "ok", "Demo-Modus: simuliertes GGS-Ökosystem mit allen Geräten");
    this.timer = setInterval(() => this._tick(), 2500);
    setTimeout(() => this._push(), 300);
  }
  disconnect() { clearInterval(this.timer); this.connected = false; this.emit("state", "disconnected"); }

  _tick() {
    this.up += 2.5;
    const d = this.cfg.device, e = this.env, day = this._lightOn("light");
    const blow = this._on("blower") ? d.blower.mLevel / 100 : 0;
    const heat = this._on("heater") ? 1 : 0;
    e.temp += ((day ? 27 : 21) + heat * 3 - blow * 3 - e.temp) * 0.05 + (Math.random() - 0.5) * 0.1;
    e.humi += ((this._on("humidifier") ? 68 : 52) - (this._on("dehumidifier") ? 10 : 0) - blow * 6 - e.humi) * 0.05 + (Math.random() - 0.5) * 0.4;
    e.co2 += ((day ? 650 : 900) - blow * 200 - e.co2) * 0.05 + (Math.random() - 0.5) * 8;
    e.ppfd = day ? (d.light.mLevel || d.light.timePeriod?.[0]?.brightness || 0) * 9 + Math.random() * 10 : 0;
    if (Math.random() < 0.5) this._push();
  }
  _on(k) { const b = this.cfg.device[k]; return b && b.mOnOff !== 0 && (b.mLevel ?? 1) > 0; }
  _lightOn(k) {
    const b = this.cfg.device[k];
    if (!b) return false;
    if (b.modeType === 0) return b.mOnOff !== 0 && b.mLevel > 0;
    return true;
  }
  _lightLevel(k) {
    const b = this.cfg.device[k];
    if (!this._lightOn(k)) return 0;
    return b.modeType === 0 ? b.mLevel : b.modeType === 1 ? b.timePeriod?.[0]?.brightness ?? 0 : Math.round(b.ppfdMaxBrightness * 0.7);
  }
  _vpd() {
    const t = this.env.temp, svp = 0.6108 * Math.exp((17.27 * t) / (t + 237.3));
    return +(svp * (1 - this.env.humi / 100)).toFixed(2);
  }
  _devsta() {
    const d = this.cfg.device, s = {};
    s.alarmLast = this.log.at(-1);
    s.oplogLast = { id: 1, epoch: Math.floor(Date.now() / 1000), devType: 28, opType: 1 };
    s.sensor = { temp: +this.env.temp.toFixed(1), humi: +this.env.humi.toFixed(1), vpd: this._vpd(), co2: Math.round(this.env.co2),
      ppfd: Math.round(this.env.ppfd), tempSoil: this.env.tempSoil, humiSoil: this.env.humiSoil, ECSoil: this.env.ECSoil,
      isDayEnvTarget: 1, isDaySensor: 1 };
    s.light = { modeType: d.light.modeType, on: this._lightOn("light") ? 1 : 0, level: this._lightLevel("light") };
    s.light2 = { modeType: d.light2.modeType, on: this._lightOn("light2") ? 1 : 0, level: this._lightLevel("light2") };
    for (const k of ["fan", "blower"]) s[k] = { modeType: d[k].modeType, on: d[k].mOnOff, level: d[k].mOnOff ? d[k].mLevel : 0 };
    for (const k of ["humidifier", "dehumidifier", "heater"]) s[k] = { modeType: d[k].modeType, on: d[k].mOnOff, level: d[k].mOnOff ? d[k].mLevel : 0 };
    s.outlet = {};
    for (const [k, v] of Object.entries(this.cfg.outlet)) s.outlet[k] = { modeType: v.modeType, on: v.mOnOff };
    return s;
  }
  _syssta() {
    const utc = Math.floor(Date.now() / 1000) + this.offset;
    return { sys: { ver: "3.11 (Demo)", hwcode: 1, hwver: "2.7", buildTime: "Demo", localtime: new Date(utc * 1000).toLocaleString("de-DE"),
      timezone: "Europe/Berlin", TZ: "CET-1CEST,M3.5.0,M10.5.0/3", gmtoff: 3600, upCount: 1, upTime: Math.floor(this.up), mem: 1259,
      UTC: utc, tzoff: 3600, ...this.cfg.system, wifi: { isConnect: 1, rssi: -60 }, eth: { isConnect: 0 }, mqtt: { isConnect: 0 },
      bluetooth: { isConnect: 1 } } };
  }
  _push() {
    this.emit("message", { method: "getDevSta", pid: this.pid, uid: this.uid, code: 200, msg: "ok", data: this._devsta() }, false);
    if (Math.random() < 0.3) this.emit("message", { method: "getSysSta", pid: this.pid, uid: this.uid, code: 200, msg: "ok", data: this._syssta() }, false);
  }

  async request(method, params) {
    if (isBlocked(method)) throw new Error(`Methode ${method} ist gesperrt`);
    if (!this.connected) throw new Error("Nicht verbunden");
    await new Promise((r) => setTimeout(r, 120 + Math.random() * 150));
    this.emit("log", method.startsWith("set") ? "write" : "read", `→ ${method} ${params ? JSON.stringify(params).slice(0, 160) : ""} (Demo)`);
    const base = { method, msgId: newMsgId(), code: 200, msg: "ok", pid: this.pid, uid: this.uid };
    switch (method) {
      case "getDevSta": return { ...base, data: this._devsta() };
      case "getSysSta": return { ...base, data: this._syssta() };
      case "getConfigFile": return { ...base, data: { configFile: clone(this.cfg) } };
      case "getConfigField": {
        const kp = params?.keyPath || [];
        const v = kp.length ? getPath(this.cfg, kp.join(".")) : undefined;
        return { ...base, data: v === undefined ? {} : { [kp.at(-1)]: clone(v) } };
      }
      case "setConfigField": {
        const kp = params.keyPath, val = params[kp.at(-1)];
        let o = this.cfg;
        for (const k of kp.slice(0, -1)) o = o[k] ||= {};
        o[kp.at(-1)] = clone(val);                       // whole block replaced – like the real device
        setTimeout(() => this._push(), 200);
        return base;
      }
      case "setDevTimezone": this.offset = (params.UTC || 0) - Math.floor(Date.now() / 1000); return base;
      case "getAlarmLog": {
        const lim = params?.limit || 10, from = params?.id || 1;
        const list = this.log.filter((e) => e.id >= from).slice(0, lim);
        return { ...base, data: list.length ? { count: list.length, list } : {} };
      }
      default: return base;                              // like the device: unknown → 200 without data
    }
  }
}
