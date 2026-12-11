// app.js – GGS Local: state, safe writes (read → merge → full block → readback), UI.
import { GGSConnection } from "./ble.js";
import { GatewayConnection } from "./gateway.js";
import { Simulator } from "./sim.js";
import { TentScene } from "./scene.js";
import { isBlocked } from "./protocol.js";
import {
  MODULES, OUTLET_COUNT, OUTLET_MODES, TARGET_FIELDS, ALARM_FIELDS, SYSTEM_FIELDS, SENSORS, FAN_MODES, LIGHT_MODES,
  getPath, setPath, secToHHMM, hhmmToSec, WEEKDAYS,
} from "./catalog.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "html") e.innerHTML = v;
    else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};
const clone = (o) => JSON.parse(JSON.stringify(o ?? null));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const S = { gw: null, conn: null, devsta: null, sys: null, cfg: null, present: new Set(), alarmLog: null, busy: 0, open: new Set(["light"]) };

// ------------------------------------------------------------------ logging / toasts
const logBox = () => $("#log");
function log(level, text) {
  const t = new Date().toLocaleTimeString("de-DE");
  const row = h("div", { class: `lg ${level}` }, h("time", {}, t), h("span", {}, text));
  logBox()?.prepend(row);
  while (logBox()?.children.length > 400) logBox().lastChild.remove();
}
function toast(text, kind = "info") {
  const el = h("div", { class: `toast ${kind}` }, text);
  $("#toasts").append(el); setTimeout(() => el.classList.add("out"), 3800); setTimeout(() => el.remove(), 4400);
}
function busy(on) { S.busy += on ? 1 : -1; document.body.classList.toggle("busy", S.busy > 0); }

// ------------------------------------------------------------------ connection
async function connect(kind) {
  if (kind === "sim" && S.conn && S.conn.kind !== "sim" && S.conn.connected) { toast("Demo ist nur ohne Controller-Verbindung verfügbar", "err"); return; }
  try {
    if (S.conn) { clearInterval(S.poll); S.conn.disconnect(); }
    if (kind === "ble" && !GGSConnection.supported()) {
      toast("Web Bluetooth fehlt: Chrome oder Edge verwenden und die Seite über http://localhost öffnen.", "err");
      return;
    }
    const c = (S.conn = kind === "ble" ? new GGSConnection() : kind === "gw" ? new GatewayConnection(S.gw) : new Simulator());
    if (kind === "gw") c.on("gateway", (s) => { S.gw = s; setConnState(c.connected ? "connected" : "disconnected"); });
    c.on("log", log);
    c.on("state", (st) => { setConnState(st); if (st === "connected") initialLoad(); });
    c.on("message", onMessage);
    const showProto = (v) => { const el = $("#protoInfo"); if (el) el.textContent = (kind !== "sim" ? `Protokoll v${v}${v === 2 ? " (AES)" : " (Klartext)"}${kind === "gw" ? " · über GGS Gateway" : ""}` : "Demo-Simulator") + " · Vollblock-Writes mit Readback"; };
    showProto(c.version || 2); c.on("proto", showProto);
    c.on("raw", (dir, bytes) => { if ($("#rawToggle")?.checked) log("raw", `${dir} ${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`); });
    await c.connect();
  } catch (e) {
    if (e.name !== "NotFoundError") toast("Verbindung fehlgeschlagen: " + e.message, "err");
    log("err", e.message); setConnState("disconnected");
  }
}

function setConnState(st) {
  const pill = $("#connState"), kind = S.conn?.kind;
  pill.className = `pill ${st}`;
  const gwOnline = kind === "gw" && S.conn.online;
  pill.textContent = st === "connected" ? (kind === "sim" ? "Demo verbunden" : kind === "gw" ? "Gateway · GGS verbunden" : "GGS verbunden")
    : gwOnline ? "Gateway · BLE " + GatewayConnection.bleText(S.gw) : "getrennt";
  if (gwOnline && st !== "connected") pill.className = "pill connecting";
  $("#btnDisconnect").disabled = !(st === "connected" || gwOnline);
  $("#btnDemo").hidden = st === "connected" && kind !== "sim";   // demo only while not connected to the controller
  const bp = $("#btnBlePause");
  if (bp) {
    bp.hidden = !gwOnline;
    const paused = S.gw?.ble === "paused" || S.gw?.ble === "disabled";
    bp.textContent = paused ? "BLE übernehmen" : "BLE freigeben";
    bp.title = paused ? "Gateway verbindet sich wieder mit dem Controller" : "Gibt die BLE-Verbindung 30 min frei, damit sich die Handy-App verbinden kann";
  }
  document.body.classList.toggle("connected", st === "connected");
  document.body.classList.toggle("demo", kind === "sim");
}

async function req(method, params, opts) {
  if (!S.conn?.connected) throw new Error("Nicht verbunden");
  const r = await S.conn.request(method, params, opts);
  if (r.code !== 200) throw new Error(`${method}: code ${r.code} ${r.msg || ""}`);
  return r;
}

async function initialLoad() {
  busy(true);
  try {
    await new Promise((r) => setTimeout(r, S.conn.kind === "ble" ? 1500 : S.conn.kind === "gw" ? 0 : 100));   // wait for first pushes (uid)
    const sys = await req("getSysSta"); onMessage(sys);
    const dev = await req("getDevSta"); onMessage(dev);
    await loadConfig();
    clearInterval(S.poll);
    S.poll = setInterval(() => S.conn?.connected && req("getDevSta").then(onMessage).catch(() => {}), 8000);
  } catch (e) { toast("Laden fehlgeschlagen: " + e.message, "err"); log("err", e.message); }
  busy(false);
}

async function loadConfig() {
  const r = await req("getConfigFile", undefined, { timeout: 25000 });
  S.cfg = r.data?.configFile || {};
  if (!S.cfg.outlet) {                                       // not part of configFile on every firmware
    try { const o = await req("getConfigField", { keyPath: ["outlet"] }); if (o.data?.outlet) S.cfg.outlet = o.data.outlet; } catch { /* ignore */ }
  }
  detectPresent(); renderAll();
  log("ok", "Konfiguration geladen");
}

function onMessage(m) {
  if (!m?.data) return;
  if (m.method === "getDevSta") { S.devsta = m.data; detectPresent(); renderLive(); }
  if (m.method === "getSysSta") { S.sys = m.data.sys; renderSys(); }
}

function detectPresent() {
  const p = new Set(), d = S.devsta || {}, dev = S.cfg?.device || {};
  for (const m of MODULES) {
    const blk = dev[m.key];
    if ((blk && Object.keys(blk).length) || (d[m.key] && Object.keys(d[m.key]).some((k) => k !== "level" || d[m.key].level))) p.add(m.key);
  }
  if ((S.cfg?.outlet && Object.keys(S.cfg.outlet).length) || (d.outlet && Object.keys(d.outlet).length)) p.add("outlet");
  if (d.sensor) p.add("sensor");
  if (d.sensor && d.sensor.tempSoil != null) p.add("soil");
  S.present = p;
  scene?.setPresent(p);
}

// ------------------------------------------------------------------ safe write
// The device REPLACES the whole block (finding S-19): always read it fresh, change, send all of it, read back.
async function safeWrite(keyPath, mutate, label) {
  if (S.conn && S.conn.kind !== "sim" && !confirmIfNeeded(keyPath, label)) return false;
  busy(true);
  const name = keyPath.at(-1);
  try {
    const cur = await req("getConfigField", { keyPath });
    const block = cur.data?.[name];
    if (!block || !Object.keys(block).length) throw new Error(`Block ${keyPath.join("/")} ist auf dem Gerät leer (Gerät nicht angeschlossen?)`);
    const next = clone(block);
    mutate(next);
    if (JSON.stringify(next) === JSON.stringify(block)) { toast("Keine Änderung"); return true; }
    await req("setConfigField", { keyPath, [name]: next });
    await new Promise((r) => setTimeout(r, 400));
    const back = (await req("getConfigField", { keyPath })).data?.[name];
    const ok = JSON.stringify(back) === JSON.stringify(next);
    // cache
    let o = S.cfg; for (const k of keyPath.slice(0, -1)) o = o[k] ||= {}; o[name] = back ?? next;
    toast(ok ? `${label || name}: übernommen ✓` : `${label || name}: Readback weicht ab!`, ok ? "ok" : "err");
    log(ok ? "ok" : "err", `${keyPath.join("/")} ${ok ? "geschrieben und bestätigt" : "Readback ≠ gesendet"}`);
    req("getDevSta").then(onMessage).catch(() => {});
    renderAll();
    return ok;
  } catch (e) { toast(e.message, "err"); log("err", e.message); return false; } finally { busy(false); }
}
function confirmIfNeeded(keyPath, label) {
  if (localStorage.getItem("ggs.confirm") === "0") return true;
  return confirm(`Schreiben auf das Gerät: ${label || keyPath.join("/")}\n\nDer komplette Block wird gelesen, geändert, gesendet und zurückgelesen. Fortfahren?`);
}

// ------------------------------------------------------------------ form widgets
function widget(def, value, onchange) {
  const [path, label, type, o = {}] = def;
  let input;
  const fire = (v) => onchange(path, v);
  if (type === "bool") {
    input = h("label", { class: "switch" }, h("input", { type: "checkbox", ...(value ? { checked: true } : {}), onchange: (e) => fire(e.target.checked ? 1 : 0) }), h("i"));
  } else if (type === "sel") {
    const opts = [...o.options];
    if (value != null && !opts.some(([v]) => v === value)) opts.push([value, `Code ${value}`]);
    input = h("select", { onchange: (e) => fire(Number(e.target.value)) }, opts.map(([v, t]) => h("option", { value: v, ...(v === value ? { selected: true } : {}) }, t)));
  } else if (type === "time") {
    input = h("input", { type: "time", value: secToHHMM(value), onchange: (e) => fire(hhmmToSec(e.target.value)) });
  } else if (type === "dur") {
    input = h("span", { class: "unitwrap" }, h("input", { type: "number", min: 0, max: 1440, step: 1, value: Math.round((value || 0) / 60), onchange: (e) => fire(Number(e.target.value) * 60) }), h("em", {}, "min"));
  } else if (type === "week") {
    input = h("span", { class: "week", title: "Bit 0 = Mo (Reihenfolge unbestätigt; 127 = alle Tage)" },
      WEEKDAYS.map((d, i) => h("button", { type: "button", class: (value ?? 127) & (1 << i) ? "on" : "", onclick: (e) => { const nv = (value ?? 127) ^ (1 << i); value = nv; e.target.classList.toggle("on"); fire(nv); } }, d)));
  } else {
    const range = o.max - o.min <= 100;
    const num = h("input", { type: "number", min: o.min, max: o.max, step: o.step, value: value ?? "", onchange: (e) => { if (rng) rng.value = e.target.value; fire(Number(e.target.value)); } });
    const rng = range ? h("input", { type: "range", min: o.min, max: o.max, step: o.step, value: value ?? o.min, oninput: (e) => { num.value = e.target.value; }, onchange: (e) => fire(Number(e.target.value)) }) : null;
    input = h("span", { class: "numwrap" }, rng, num, o.unit ? h("em", {}, o.unit) : null);
  }
  return h("div", { class: `field ${value === undefined ? "missing" : ""}`, title: value === undefined ? "Feld fehlt im Gerätedatensatz – wird beim Speichern ergänzt" : path }, h("span", { class: "lbl" }, label), input);
}

// Form with draft: edits collect locally, one write applies all of them.
function blockForm(keyPath, groups, block, label) {
  const draft = {};
  const wrap = h("div", { class: "form" });
  for (const g of groups) {
    const sec = h("fieldset", {}, h("legend", {}, g.title));
    for (const f of g.fields) sec.append(widget(f, getPath(block, f[0]), (p, v) => { draft[p] = v; apply.disabled = false; apply.textContent = `Übernehmen (${Object.keys(draft).length})`; }));
    wrap.append(sec);
  }
  const apply = h("button", { class: "primary", disabled: true, onclick: () => safeWrite(keyPath, (b) => { for (const [p, v] of Object.entries(draft)) setPath(b, p, v); }, label) }, "Übernehmen");
  const raw = h("details", { class: "raw" }, h("summary", {}, "Rohdaten (JSON) bearbeiten"),
    h("textarea", { spellcheck: "false", rows: 10 }, JSON.stringify(block, null, 1)),
    h("button", { onclick: (e) => {
      let obj; try { obj = JSON.parse(e.target.previousSibling.value); } catch (er) { toast("JSON ungültig: " + er.message, "err"); return; }
      safeWrite(keyPath, (b) => { for (const k of Object.keys(b)) delete b[k]; Object.assign(b, obj); }, label + " (JSON)");
    } }, "JSON vollständig schreiben"));
  wrap.append(h("div", { class: "actions" }, apply, h("button", { onclick: () => reloadBlock(keyPath) }, "Neu laden")), raw);
  return wrap;
}
async function reloadBlock(keyPath) {
  try { const r = await req("getConfigField", { keyPath }); let o = S.cfg; for (const k of keyPath.slice(0, -1)) o = o[k] ||= {}; o[keyPath.at(-1)] = r.data?.[keyPath.at(-1)] || {}; renderAll(); toast("Neu geladen"); } catch (e) { toast(e.message, "err"); }
}

// ------------------------------------------------------------------ rendering
function statusOf(key) {
  const s = S.devsta?.[key] || {};
  const on = s.on ?? (s.level > 0 ? 1 : 0);
  return { on, level: s.level ?? 0, mode: s.modeType };
}
const modeName = (key, mt) => {
  const t = key.startsWith("light") ? LIGHT_MODES : FAN_MODES;
  return (t.find(([v]) => v === mt) || [mt, mt == null ? "" : `Modus ${mt}`])[1];
};
const levelText = (key, lv) => key === "fan" ? `Stufe ${lv}` : key === "blower" || key.startsWith("light") ? `${lv} %` : `Stufe ${lv}`;

function renderDevices() {
  const box = $("#tab-devices"); box.innerHTML = "";
  const filter = $("#onlyPresent")?.checked;
  for (const m of MODULES) {
    const here = S.present.has(m.key);
    if (filter && !here) continue;
    const blk = S.cfg?.device?.[m.key] || {};
    const st = statusOf(m.key);
    const card = h("section", { class: `card dev ${here ? "" : "absent"} ${st.on ? "is-on" : ""}`, id: "card-" + m.key });
    const head = h("header", { onclick: () => { S.open.has(m.key) ? S.open.delete(m.key) : S.open.add(m.key); renderDevices(); } },
      h("span", { class: "ico" }, m.icon),
      h("div", { class: "ttl" }, h("b", {}, m.name), h("small", {}, `${m.model} · ${m.conn}`)),
      h("span", { class: "badge" }, here ? (st.on ? `AN · ${levelText(m.key, st.level)}` : "AUS") : "nicht angeschlossen"),
      here && st.mode != null ? h("span", { class: "badge mode" }, modeName(m.key, st.mode)) : null);
    card.append(head);
    if (here) card.append(quickControls(m, blk, st));
    if (S.open.has(m.key)) {
      if (here) card.append(blockForm(["device", m.key], m.groups, blk, m.name));
      else card.append(h("p", { class: "hint" }, `Dieses Gerät meldet der Controller nicht (Konfigurationsblock leer). Im Demo-Modus vollständig bedienbar. ${m.note || ""}`));
    }
    box.append(card);
  }
  box.append(outletCard(), sensorCard());
}

function quickControls(m, blk, st) {
  const key = m.key, isLight = key.startsWith("light");
  const kp = ["device", key];
  const row = h("div", { class: "quick" });
  const onBtn = h("button", { class: `toggle ${st.on ? "on" : ""}`, onclick: () => {
    const turnOn = !st.on;
    if (turnOn && (key === "heater") && !confirm("Heizung einschalten? Nur unter Aufsicht.")) return;
    safeWrite(kp, (b) => {
      if (isLight) { if (b.modeType !== 0) b.lastAutoModeType = b.modeType; b.modeType = 0; b.mOnOff = turnOn ? 1 : 0; if (turnOn && !b.mLevel) b.mLevel = 50; }
      else { b.mOnOff = turnOn ? 1 : 0; if (turnOn && !b.mLevel) b.mLevel = key === "blower" ? 50 : key === "fan" ? 5 : 1; }
    }, `${m.name} ${turnOn ? "ein" : "aus"}`);
  } }, st.on ? "Ausschalten" : "Einschalten");
  row.append(onBtn);
  const lvlDef = m.groups[0].fields.find((f) => f[0] === "mLevel");
  if (lvlDef) {
    const o = lvlDef[3];
    const val = h("output", {}, blk.mLevel ?? "–");
    row.append(h("label", { class: "lvl" }, h("span", {}, "Manuell"), h("input", { type: "range", min: o.min, max: o.max, step: o.step, value: blk.mLevel ?? o.min,
      oninput: (e) => { val.value = e.target.value; },
      onchange: (e) => safeWrite(kp, (b) => { b.mLevel = Number(e.target.value); if (isLight) { if (b.modeType !== 0) b.lastAutoModeType = b.modeType; b.modeType = 0; b.mOnOff = 1; } }, `${m.name} Stufe ${e.target.value}`) }), val));
  }
  const modeDef = m.groups[0].fields.find((f) => f[0] === "modeType");
  if (modeDef) {
    row.append(h("select", { class: "modesel", onchange: (e) => safeWrite(kp, (b) => { b.modeType = Number(e.target.value); if (key === "fan" || key === "blower") { b.mOnOff = 1; if (!b.mLevel) b.mLevel = key === "blower" ? 50 : 5; } }, `${m.name} Modus`) },
      [...modeDef[3].options, ...(blk.modeType != null && !modeDef[3].options.some(([v]) => v === blk.modeType) ? [[blk.modeType, `Code ${blk.modeType}`]] : [])]
        .map(([v, t]) => h("option", { value: v, ...(v === blk.modeType ? { selected: true } : {}) }, t))));
  }
  if (isLight && blk.modeType === 0 && blk.lastAutoModeType) {
    row.append(h("button", { onclick: () => safeWrite(kp, (b) => { b.modeType = b.lastAutoModeType; }, `${m.name} zurück auf Automatik`) }, "↺ Automatik"));
  }
  if ((key === "fan" || key === "blower") && blk.modeType !== 0) row.append(h("span", { class: "hint" }, "Manuelle Stufe wirkt nur im Modus „Manuell“."));
  return row;
}

function outletCard() {
  const here = S.present.has("outlet");
  const cfg = S.cfg?.outlet || {}, st = S.devsta?.outlet || {};
  const card = h("section", { class: `card dev ${here ? "" : "absent"}`, id: "card-outlet" },
    h("header", {}, h("span", { class: "ico" }, "🔌"), h("div", { class: "ttl" }, h("b", {}, "Steckdosen AC5 / AC10 / S-Station"), h("small", {}, "O1…O10, für Pumpe, Bewässerung, Heizmatte, Fremdgeräte")),
      h("span", { class: "badge" }, here ? `${Object.values(st).filter((o) => (o.on ?? o.mOnOff)).length} an` : "nicht angeschlossen")));
  const grid = h("div", { class: "outlets" });
  for (let i = 1; i <= OUTLET_COUNT; i++) {
    const k = "O" + i, c = cfg[k], s = st[k];
    const on = s ? (s.on ?? s.mOnOff) : c?.mOnOff;
    const exists = !!(c || s);
    grid.append(h("div", { class: `outlet ${on ? "on" : ""} ${exists ? "" : "na"}` },
      h("b", {}, k),
      h("select", { disabled: !exists, onchange: (e) => safeWrite(["outlet", k], (b) => { b.modeType = Number(e.target.value); }, `Steckdose ${k} Modus`) },
        OUTLET_MODES.map(([v, t]) => h("option", { value: v, ...(c?.modeType === v ? { selected: true } : {}) }, t))),
      h("button", { class: `toggle ${on ? "on" : ""}`, disabled: !exists, onclick: () => safeWrite(["outlet", k], (b) => { b.modeType = 0; b.mOnOff = on ? 0 : 1; }, `Steckdose ${k} ${on ? "aus" : "ein"}`) }, on ? "AN" : "AUS")));
  }
  card.append(grid);
  if (!here) card.append(h("p", { class: "hint" }, "Keine Steckdosenleiste gemeldet. Format laut Prior Art: keyPath [\"outlet\",\"O1\"], Block {modeType, mOnOff, …}."));
  return card;
}

function sensorCard() {
  const s = S.devsta?.sensor || {};
  return h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "📡"), h("div", { class: "ttl" }, h("b", {}, "Sensoren"), h("small", {}, "eingebaut · SensorPro 5-in-1 · Soil Sensor Pro"))),
    h("div", { class: "sensors" }, SENSORS.map(([k, l, u, src]) => h("div", { class: `sv ${s[k] == null ? "na" : ""}` }, h("small", {}, l), h("b", {}, s[k] ?? "–", h("em", {}, " " + u)), h("i", {}, src)))));
}

function renderClimate() {
  const box = $("#tab-climate"); box.innerHTML = "";
  if (!S.cfg?.target) { box.append(h("p", { class: "hint" }, "Nicht verbunden.")); return; }
  box.append(h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "🎯"), h("div", { class: "ttl" }, h("b", {}, "Sollwerte & Tag/Nacht"), h("small", {}, "für Klima-Modi von Lüftern, Befeuchter, Heizung"))),
    blockForm(["target"], [{ title: "Tag / Nacht", fields: TARGET_FIELDS.slice(0, 2) }, { title: "Temperatur", fields: TARGET_FIELDS.slice(2, 5) }, { title: "Luftfeuchte", fields: TARGET_FIELDS.slice(5, 8) }, { title: "CO₂", fields: TARGET_FIELDS.slice(8) }], S.cfg.target, "Sollwerte")));
  box.append(planCard());
}

function planCard() {
  const st = S.cfg?.plan?.stage || [];
  const now = Date.now() / 1000;
  return h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "🌱"), h("div", { class: "ttl" }, h("b", {}, "Grow-Plan"), h("small", {}, `${st.length} Phasen · nur Anzeige (Schreiben würde den ganzen Plan ersetzen)`))),
    h("div", { class: "plan" }, st.map((p) => {
      const active = p.startDate <= now && now < p.endDate;
      return h("div", { class: `pstage ${active ? "active" : ""}`, style: `--c:${p.color || "#7cc242"}` },
        h("b", {}, p.label || `Phase ${p.stageId}`),
        h("small", {}, `${new Date(p.startDate * 1000).toLocaleDateString("de-DE")} – ${new Date(p.endDate * 1000).toLocaleDateString("de-DE")}`),
        h("small", {}, `Licht ${secToHHMM(p.light1?.timePeriod?.[0]?.startTime ?? p.light1?.startTime)} · ${p.light1?.timePeriod?.[0]?.brightness ?? p.light1?.brightness ?? "–"} %`),
        h("small", {}, `Temp ${p.target?.temp?.targetDay ?? "–"}° · rF ${p.target?.humi?.targetDay ?? "–"} %`));
    })),
    h("details", { class: "raw" }, h("summary", {}, "Plan als JSON"), h("pre", {}, JSON.stringify(S.cfg?.plan || {}, null, 1))));
}

function renderAlarms() {
  const box = $("#tab-alarms"); box.innerHTML = "";
  if (!S.cfg?.alarm) { box.append(h("p", { class: "hint" }, "Nicht verbunden.")); return; }
  box.append(h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "🚨"), h("div", { class: "ttl" }, h("b", {}, "Alarmgrenzen"))),
    blockForm(["alarm"], [{ title: "Klima", fields: ALARM_FIELDS.slice(0, 9) }, { title: "Boden", fields: ALARM_FIELDS.slice(9, 15) }, { title: "Meldungen", fields: ALARM_FIELDS.slice(15) }], S.cfg.alarm, "Alarmgrenzen")));
  const tbl = h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "📜"), h("div", { class: "ttl" }, h("b", {}, "Alarmhistorie"), h("small", {}, "getAlarmLog {limit:200} – Codes undokumentiert")),
    h("button", { onclick: loadAlarmLog }, "Laden")));
  if (S.alarmLog) {
    const L = [...S.alarmLog].reverse();
    tbl.append(h("div", { class: "tablewrap" }, h("table", {}, h("thead", {}, h("tr", {}, ["#", "Zeit", "devType", "alarmType"].map((t) => h("th", {}, t)))),
      h("tbody", {}, L.map((e) => h("tr", {}, h("td", {}, e.id), h("td", {}, new Date(e.epoch * 1000).toLocaleString("de-DE")), h("td", {}, e.devType), h("td", {}, e.alarmType ?? "–")))))));
  }
  box.append(tbl);
}
async function loadAlarmLog() {
  busy(true);
  try { const r = await req("getAlarmLog", { limit: 200 }, { timeout: 25000 }); S.alarmLog = r.data?.list || []; renderAlarms(); toast(`${S.alarmLog.length} Einträge`); } catch (e) { toast(e.message, "err"); }
  busy(false);
}

function renderSystem() {
  const box = $("#tab-system"); box.innerHTML = "";
  const sys = S.sys || {};
  const host = Math.floor(Date.now() / 1000), drift = sys.UTC ? sys.UTC - host : null;
  box.append(h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "🧠"), h("div", { class: "ttl" }, h("b", {}, "Controller"), h("small", {}, "getSysSta"))),
    h("div", { class: "kv", id: "sysKV" }, [
      ["Firmware", sys.ver], ["Hardware", sys.hwver], ["Build", sys.buildTime], ["Ortszeit", sys.localtime], ["Zeitzone", sys.timezone],
      ["Uhr-Abweichung", drift == null ? "–" : `${drift > 0 ? "+" : ""}${drift} s`], ["Neustarts", sys.upCount], ["Laufzeit", sys.upTime != null ? `${Math.floor(sys.upTime / 3600)} h ${Math.floor(sys.upTime / 60) % 60} min` : "–"],
      ["Freier Speicher", sys.mem], ["WLAN", sys.wifi ? (sys.wifi.isConnect ? `verbunden, ${sys.wifi.rssi} dBm, Kanal ${sys.wifi.channel ?? "–"}` : "getrennt") : "–"],
      ["Cloud (MQTT)", sys.mqtt ? (sys.mqtt.isConnect ? "verbunden" : "aus") : "–"], ["Config-Version", `${sys.verUpdateNum ?? "–"} (${sys.verUpdateWho ?? "–"})`],
    ].map(([k, v]) => h("div", {}, h("small", {}, k), h("b", { class: k === "Uhr-Abweichung" && Math.abs(drift) > 60 ? "warn" : "" }, v ?? "–")))),
    h("div", { class: "actions" },
      h("button", { class: "primary", onclick: syncTime }, "🕒 Uhr mit diesem Rechner synchronisieren"),
      h("button", { onclick: () => req("getSysSta").then(onMessage).catch((e) => toast(e.message, "err")) }, "Aktualisieren"))));
  if (S.cfg?.system) box.append(h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "⚙️"), h("div", { class: "ttl" }, h("b", {}, "Systemeinstellungen"), h("small", {}, "voller Block inkl. verUpdate* (sonst gehen sie verloren, S-20)"))),
    blockForm(["system"], [{ title: "Allgemein", fields: SYSTEM_FIELDS }], S.cfg.system, "System")));
  box.append(backupCard(), settingsCard());
}

async function syncTime() {
  const sys = S.sys || {};
  const params = { timezone: sys.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone, TZ: sys.TZ || "CET-1CEST,M3.5.0,M10.5.0/3", UTC: Math.floor(Date.now() / 1000), gmtoff: 0 };
  if (S.conn && S.conn.kind !== "sim" && !confirm(`Uhr stellen: ${params.timezone}, ${new Date().toLocaleString("de-DE")}?`)) return;
  busy(true);
  try { await req("setDevTimezone", params); await new Promise((r) => setTimeout(r, 800)); onMessage(await req("getSysSta")); toast("Uhr synchronisiert ✓", "ok"); } catch (e) { toast(e.message, "err"); }
  busy(false);
}

function backupCard() {
  const list = h("div", { class: "backups" }, h("small", {}, "Server-Backups werden geladen …"));
  refreshBackups(list);
  return h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "💾"), h("div", { class: "ttl" }, h("b", {}, "Backup & Wiederherstellung"), h("small", {}, "Download im Browser oder Speicherung über api.php / server.py"))),
    h("div", { class: "actions" },
      h("button", { class: "primary", onclick: () => backup(true) }, "Backup jetzt (Server)"),
      h("button", { onclick: () => backup(false) }, "Als Datei herunterladen"),
      h("label", { class: "filebtn" }, "Datei wiederherstellen …", h("input", { type: "file", accept: ".json", onchange: (e) => e.target.files[0]?.text().then((t) => restoreFrom(JSON.parse(t))) }))),
    list);
}
async function backup(toServer) {
  busy(true);
  try {
    const r = await req("getConfigFile", undefined, { timeout: 25000 });
    const doc = { savedAt: new Date().toISOString(), source: S.conn.kind, configFile: r.data.configFile };
    const name = `ggs_${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    if (toServer) {
      const res = await fetch("api.php?action=save&name=" + encodeURIComponent(name), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(doc) });
      if (!res.ok) throw new Error("Server-Backup nicht möglich (App über start-Skript starten)");
      toast("Backup gespeichert ✓", "ok"); refreshBackups($(".backups"));
    } else {
      const a = h("a", { href: URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" })), download: name }); a.click();
    }
  } catch (e) { toast(e.message, "err"); }
  busy(false);
}
async function refreshBackups(el) {
  if (!el) return;
  try {
    const r = await fetch("api.php?action=list"); if (!r.ok) throw 0;
    const files = await r.json();
    el.innerHTML = "";
    if (!files.length) el.append(h("small", {}, "Noch keine Server-Backups."));
    for (const f of files) el.append(h("div", { class: "bk" }, h("span", {}, f.name), h("small", {}, `${(f.size / 1024).toFixed(1)} KB`),
      h("button", { onclick: async () => restoreFrom(await (await fetch("api.php?action=get&name=" + encodeURIComponent(f.name))).json()) }, "Wiederherstellen …")));
  } catch { el.innerHTML = "<small>Kein Backup-Server (Seite statisch geöffnet) – Datei-Download nutzen.</small>"; }
}
async function restoreFrom(doc) {
  const cf = doc.configFile || doc.data?.configFile || doc;
  const blocks = [];
  for (const [k, v] of Object.entries(cf.device || {})) if (v && Object.keys(v).length) blocks.push([["device", k], v]);
  for (const k of ["alarm", "target", "system"]) if (cf[k]) blocks.push([[k], cf[k]]);
  for (const [k, v] of Object.entries(cf.outlet || {})) blocks.push([["outlet", k], v]);
  const diff = [];
  for (const [kp, v] of blocks) {
    let cur = S.cfg; for (const k of kp) cur = cur?.[k];
    if (JSON.stringify(cur) !== JSON.stringify(v)) diff.push([kp, v]);
  }
  if (!diff.length) { toast("Backup entspricht dem aktuellen Zustand"); return; }
  if (!confirm(`Wiederherstellen: ${diff.length} Block/Blöcke weichen ab:\n${diff.map(([kp]) => "• " + kp.join("/")).join("\n")}\n\nGrow-Plan wird nicht geschrieben. Fortfahren?`)) return;
  const saved = localStorage.getItem("ggs.confirm"); localStorage.setItem("ggs.confirm", "0");
  try { for (const [kp, v] of diff) await safeWrite(kp, (b) => { for (const k of Object.keys(b)) delete b[k]; Object.assign(b, clone(v)); }, "Restore " + kp.join("/")); }
  finally { if (saved == null) localStorage.removeItem("ggs.confirm"); else localStorage.setItem("ggs.confirm", saved); }
}

function settingsCard() {
  const chunk = S.conn?.chunk || Number(localStorage.getItem("ggs.chunk") || 150);
  return h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "🛠️"), h("div", { class: "ttl" }, h("b", {}, "Einstellungen"))),
    h("div", { class: "form" },
      h("div", { class: "field" }, h("span", { class: "lbl" }, "Fragmentgröße (Byte)"), h("select", { onchange: (e) => { localStorage.setItem("ggs.chunk", e.target.value); if (S.conn) S.conn.chunk = Number(e.target.value); } },
        [60, 100, 150, 400].map((v) => h("option", { value: v, ...(v === chunk ? { selected: true } : {}) }, `${v}${v === 150 ? " (Standard, macOS-sicher)" : v === 400 ? " (nur Windows, MTU ≥ 425)" : ""}`)))),
      h("div", { class: "field" }, h("span", { class: "lbl" }, "Protokoll"), h("select", { onchange: (e) => { localStorage.setItem("ggs.proto", e.target.value); if (S.conn && "proto" in S.conn) { S.conn.proto = e.target.value; S.conn.version = e.target.value === "v1" ? 1 : 2; S.conn.fellBack = false; S.conn.emit("proto", S.conn.version); } } },
        [["auto", "Automatisch (v2 wie die App, Fallback v1)"], ["v2", "v2 – AES verschlüsselt"], ["v1", "v1 – Klartext"]].map(([v, t]) => h("option", { value: v, ...(v === (localStorage.getItem("ggs.proto") || "auto") ? { selected: true } : {}) }, t)))),
      h("div", { class: "field" }, h("span", { class: "lbl" }, "Vor jedem Schreiben fragen"), h("label", { class: "switch" }, h("input", { type: "checkbox", ...(localStorage.getItem("ggs.confirm") !== "0" ? { checked: true } : {}), onchange: (e) => localStorage.setItem("ggs.confirm", e.target.checked ? "1" : "0") }), h("i"))),
      h("div", { class: "field" }, h("span", { class: "lbl" }, "Automatisch neu verbinden"), h("label", { class: "switch" }, h("input", { type: "checkbox", ...(localStorage.getItem("ggs.autoreconnect") !== "0" ? { checked: true } : {}), onchange: (e) => localStorage.setItem("ggs.autoreconnect", e.target.checked ? "1" : "0") }), h("i")))));
}

function renderConsole() {
  const box = $("#tab-console");
  if (box.dataset.ready) return;
  box.dataset.ready = 1;
  const method = h("input", { list: "methods", placeholder: "Methode, z. B. getConfigField", value: "getConfigField" });
  const params = h("textarea", { rows: 4, spellcheck: "false" }, '{"keyPath":["device","light"]}');
  const out = h("pre", { class: "out" });
  box.append(h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "⌨️"), h("div", { class: "ttl" }, h("b", {}, "Expertenkonsole"), h("small", {}, "beliebige Anfrage · gesperrt: OTA, Reset, Bind, WLAN, Debug"))),
    h("div", { class: "form" }, method, params,
      h("datalist", { id: "methods" }, ["getDevSta", "getSysSta", "getConfigFile", "getConfigField", "getAlarmLog", "setConfigField", "setDevTimezone", "setSensorHeating"].map((m) => h("option", { value: m }))),
      h("div", { class: "actions" }, h("button", { class: "primary", onclick: async () => {
        let p; try { p = params.value.trim() ? JSON.parse(params.value) : undefined; } catch (e) { toast("params: " + e.message, "err"); return; }
        if (isBlocked(method.value)) { toast("Gesperrte Methode", "err"); return; }
        if (method.value.startsWith("set") && !confirm(`${method.value} direkt senden? (keine Block-Zusammenführung!)`)) return;
        try { const r = await S.conn.request(method.value, p, { timeout: 25000 }); out.textContent = JSON.stringify(r, null, 1); } catch (e) { out.textContent = e.message; }
      } }, "Senden"))), out),
    h("section", { class: "card" }, h("header", {}, h("span", { class: "ico" }, "🧾"), h("div", { class: "ttl" }, h("b", {}, "Protokoll")),
      h("label", { class: "chk" }, h("input", { type: "checkbox", id: "rawToggle" }), " Rohframes")), h("div", { id: "log" })));
}

function renderLive() {
  const s = S.devsta?.sensor || {};
  const tiles = [["temp", "Temperatur", "°C"], ["humi", "Luftfeuchte", "%"], ["vpd", "VPD", "kPa"], ["co2", "CO₂", "ppm"], ["ppfd", "PPFD", "µmol"]];
  $("#tiles").innerHTML = tiles.filter(([k]) => s[k] != null || ["temp", "humi", "vpd"].includes(k))
    .map(([k, l, u]) => `<div class="tile t-${k}"><small>${l}</small><b>${esc(s[k] ?? "–")}<em>${u}</em></b></div>`).join("") +
    `<div class="tile"><small>Tag/Nacht</small><b>${s.isDaySensor ? "☀️ Tag" : s.isDaySensor === 0 ? "🌙 Nacht" : "–"}</b></div>`;
  const d = S.devsta || {};
  const lv = (k) => (d[k]?.on ?? (d[k]?.level > 0)) ? d[k]?.level ?? 0 : 0;
  const outlets = [];
  for (let i = 1; i <= OUTLET_COUNT; i++) { const o = d.outlet?.["O" + i]; outlets.push(o ? (o.on ?? o.mOnOff) : 0); }
  scene?.update({ light: lv("light"), light2: lv("light2"), fan: lv("fan"), shake: S.cfg?.device?.fan?.shakeLevel ?? 0, blower: lv("blower"),
    humid: d.humidifier ? (d.humidifier.level || (d.humidifier.on ? 1 : 0)) : 0, dehum: d.dehumidifier ? (d.dehumidifier.on ?? d.dehumidifier.level) : 0,
    heater: d.heater ? (d.heater.on ?? d.heater.level) : 0, outlets });
  for (const m of MODULES) { const st = statusOf(m.key); scene?.setLabel(m.key, S.present.has(m.key) ? (st.on ? levelText(m.key, st.level) : "aus") : "nicht vorhanden"); }
  scene?.setLabel("outlet", `${outlets.filter(Boolean).length}/10 an`);
  scene?.setLabel("sensor", s.temp != null ? `${s.temp} °C · ${s.humi} %` : "");
  scene?.setLabel("soil", s.tempSoil != null ? `${s.humiSoil} % · EC ${s.ECSoil}` : "nicht vorhanden");
  scene?.setLabel("controller", S.sys?.ver ? `FW ${S.sys.ver}` : "");
  scene?.drawScreen(s);
  // refresh badges without rebuilding forms the user may be editing
  for (const m of MODULES) {
    const card = $("#card-" + m.key); if (!card) continue;
    const st = statusOf(m.key), here = S.present.has(m.key);
    card.classList.toggle("is-on", !!st.on);
    const b = $(".badge", card); if (b) b.textContent = here ? (st.on ? `AN · ${levelText(m.key, st.level)}` : "AUS") : "nicht angeschlossen";
  }
  const sc = $("#tab-devices .sensors"); if (sc) sc.replaceWith($(".sensors", sensorCard()));
}

function renderSys() { if ($("#tab-system").classList.contains("active")) { const kv = $("#sysKV"); if (kv && !document.activeElement?.closest("#tab-system .form")) renderSystem(); } renderLive(); }
function renderAll() { renderDevices(); renderClimate(); renderAlarms(); renderSystem(); renderConsole(); renderLive(); }

// ------------------------------------------------------------------ boot
let scene = null;
window.addEventListener("DOMContentLoaded", async () => {
  try {
    scene = new TentScene($("#viewport"), { onSelect: (key) => {
      showTab("devices");
      if (MODULES.some((m) => m.key === key)) { S.open.add(key); renderDevices(); }
      const el = $("#card-" + (key === "soil" || key === "sensor" ? "outlet" : key)) || $("#card-" + key);
      (key === "sensor" || key === "soil" ? $("#tab-devices .sensors") : el)?.scrollIntoView({ behavior: "smooth", block: "start" });
      if (key === "controller") showTab("system");
    } });
  } catch (e) { $("#viewport").innerHTML = `<p class="hint">3D nicht verfügbar: ${esc(e.message)}</p>`; }
  S.gw = await GatewayConnection.detect();
  $("#btnConnect").onclick = () => connect(S.gw ? "gw" : "ble");
  const bp = $("#btnBlePause");
  if (bp) bp.onclick = async () => {
    if (S.conn?.kind !== "gw") return;
    const paused = S.gw?.ble === "paused" || S.gw?.ble === "disabled";
    try { await (paused ? S.conn.resumeBle() : S.conn.pauseBle(30)); toast(paused ? "Gateway übernimmt BLE wieder" : "BLE 30 min freigegeben – Handy-App kann sich verbinden"); }
    catch (e) { toast(e.message, "err"); }
  };
  $("#btnDemo").onclick = () => connect("sim");
  $("#btnDisconnect").onclick = () => { clearInterval(S.poll); S.conn?.disconnect(); };
  $$(".tabs button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  $("#onlyPresent").onchange = renderDevices;
  $$("[data-view]").forEach((b) => (b.onclick = () => scene?.view(b.dataset.view)));
  $("#optWalls").onchange = (e) => scene?.setWallsTransparent(e.target.checked);
  $("#optAll").onchange = (e) => { if (scene) { scene.showAll = e.target.checked; scene.update({}); } };
  $("#optLabels").onchange = (e) => { if (scene) { scene.showLabels = e.target.checked; scene.update({}); } };
  $("#optRotate").onchange = (e) => { if (scene) scene.controls.autoRotate = e.target.checked; };
  if (scene) $("#optQuality").value = scene.quality;
  $("#optQuality").onchange = (e) => { localStorage.setItem("ggs.qualityFixed", "1"); scene?.setQuality(e.target.value); };
  if (!S.gw && !GGSConnection.supported()) $("#bleWarn").hidden = false;
  renderAll();
  setConnState("disconnected");
  log("info", "Bereit. „Verbinden“ für den echten Controller, „Demo“ für alle Geräte simuliert.");
  if (new URLSearchParams(location.search).has("demo")) connect("sim");
  else if (S.gw) { log("info", `GGS Gateway ${S.gw.version} erkannt – Verbindung läuft über den Host.`); connect("gw"); }
});
function showTab(t) {
  $$(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === t));
  $$(".tab").forEach((x) => x.classList.toggle("active", x.id === "tab-" + t));
  if (t === "system") renderSystem();
}
