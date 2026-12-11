// catalog.js – every GGS module with its fields, ranges and meaning.
// Sources: live config of SF-GGS-CB FW 3.11 (✔ = seen live), prior art spider-farmer-homeassistant (PA = captured
// from the vendor app there), ? = unconfirmed. Writes always send the WHOLE block (device replaces it, finding S-19).

export const FAN_MODES = [
  [0, "Manuell"], [1, "Zeitplan"], [2, "Zyklus"], [7, "Klima: Temperatur zuerst"], [8, "Klima: Feuchte zuerst"],
  [3, "Klima: nur Temperatur"], [4, "Klima: nur Feuchte"], [13, "Klima: Temp. & Feuchte"],
];
export const LIGHT_MODES = [[0, "Manuell"], [1, "Zeitplan"], [12, "PPFD-Regelung"]];
export const CLIMATE_MODES = [[0, "Manuell"], [1, "Zeitplan"], [2, "Zyklus"], [3, "Klima: Temperatur"], [4, "Klima: Feuchte"]];

// field: [path, label, type, opts]
//  type: num {min,max,step,unit} | sel {options} | bool | time (s since 00:00) | dur (s, shown in min) | week | pct
const scheduleFields = (p, extra = []) => [
  [`${p}.0.enabled`, "Zeitplan aktiv", "bool"],
  [`${p}.0.weekmask`, "Wochentage", "week"],
  [`${p}.0.startTime`, "Start", "time"],
  [`${p}.0.endTime`, "Ende", "time"],
  ...extra,
];
const cycleFields = [
  ["cycleTime.weekmask", "Zyklus-Wochentage", "week"],
  ["cycleTime.startTime", "Zyklus-Start", "time"],
  ["cycleTime.openDur", "Laufzeit", "dur"],
  ["cycleTime.closeDur", "Pause", "dur"],
  ["cycleTime.times", "Wiederholungen", "num", { min: 1, max: 100, step: 1 }],
];

const lightModule = (key, name, model) => ({
  key, name, model, kind: "light", icon: "💡", conn: "RJ12 / Licht-Adapter",
  status: (s) => ({ on: s?.on, level: s?.level, mode: s?.modeType }),
  groups: [
    { title: "Betrieb", fields: [
      ["modeType", "Modus", "sel", { options: LIGHT_MODES }],
      ["mOnOff", "Ein (manuell)", "bool"],
      ["mLevel", "Helligkeit manuell", "num", { min: 0, max: 100, step: 1, unit: "%" }],
    ] },
    { title: "Zeitplan (Modus Zeitplan)", fields: scheduleFields("timePeriod", [
      ["timePeriod.0.brightness", "Helligkeit", "num", { min: 11, max: 100, step: 1, unit: "%" }],
      ["timePeriod.0.fadeTime", "Sonnenauf-/untergang", "dur"],
    ]) },
    { title: "PPFD-Regelung (SensorPro nötig)", fields: scheduleFields("ppfdPeriod", [
      ["ppfdPeriod.0.brightness", "PPFD-Ziel", "num", { min: 20, max: 2000, step: 10, unit: "µmol/m²s" }],
      ["ppfdPeriod.0.fadeTime", "Überblendung", "dur"],
      ["ppfdMinBrightness", "min. Helligkeit", "num", { min: 11, max: 100, step: 1, unit: "%" }],
      ["ppfdMaxBrightness", "max. Helligkeit", "num", { min: 11, max: 100, step: 1, unit: "%" }],
    ]) },
    { title: "Hitzeschutz (Lampentemperatur)", fields: [
      ["darkTemp", "Dimmen ab", "num", { min: 15, max: 50, step: 1, unit: "°C" }],
      ["offTemp", "Aus ab", "num", { min: 15, max: 50, step: 1, unit: "°C" }],
    ] },
  ],
  sim: { modeType: 1, lastAutoModeType: 1, mOnOff: 1, mLevel: 60, ppfdMinBrightness: 11, ppfdMaxBrightness: 100,
    darkTemp: 35, offTemp: 40,
    timePeriod: [{ enabled: 1, weekmask: 127, startTime: 6 * 3600, endTime: 0, brightness: 80, fadeTime: 600 }],
    ppfdPeriod: [{ enabled: 1, weekmask: 127, startTime: 6 * 3600, endTime: 0, brightness: 700, fadeTime: 600 }] },
});

const fanModule = (key, name, model, isBlower) => ({
  key, name, model, kind: isBlower ? "blower" : "fan", icon: isBlower ? "🌀" : "🌬️", conn: "RJ12",
  status: (s) => ({ on: s?.on, level: s?.level, mode: s?.modeType }),
  groups: [
    { title: "Betrieb", fields: [
      ["modeType", "Modus", "sel", { options: FAN_MODES }],
      ["mOnOff", "Ein", "bool"],
      ["mLevel", "Stufe manuell", "num", isBlower ? { min: 25, max: 100, step: 1, unit: "%" } : { min: 1, max: 10, step: 1 }],
      ["maxSpeed", "Stufe Automatik (0 = Auto, nur Klima)", "num", isBlower ? { min: 0, max: 100, step: 1, unit: "%" } : { min: 0, max: 10, step: 1 }],
      ["minSpeed", "Standby-Stufe (0 = aus)", "num", isBlower ? { min: 0, max: 39, step: 1, unit: "%" } : { min: 0, max: 10, step: 1 }],
      ...(isBlower ? [["closeCO2", "Bei CO₂-Begasung aus", "bool"]]
        : [["shakeLevel", "Schwenken (0 = aus)", "num", { min: 0, max: 10, step: 1 }], ["natural", "Naturwind", "bool"]]),
    ] },
    { title: "Zeitplan", fields: scheduleFields("timePeriod") },
    { title: "Zyklus", fields: cycleFields },
  ],
  sim: isBlower
    ? { modeType: 0, mOnOff: 1, mLevel: 40, maxSpeed: 50, minSpeed: 0, closeCO2: 0,
      timePeriod: [{ enabled: 1, weekmask: 127, startTime: 0, endTime: 0 }],
      cycleTime: { weekmask: 127, startTime: 0, openDur: 900, closeDur: 900, times: 1 } }
    : { modeType: 0, mOnOff: 1, mLevel: 5, maxSpeed: 5, minSpeed: 0, shakeLevel: 6, natural: 0,
      timePeriod: [{ enabled: 1, weekmask: 127, startTime: 0, endTime: 0 }],
      cycleTime: { weekmask: 127, startTime: 0, openDur: 900, closeDur: 900, times: 1 } },
});

const climateModule = (key, name, model, icon, sim, note) => ({
  key, name, model, kind: key, icon, conn: "RJ12 oder Smart-Steckdose", note,
  status: (s) => ({ on: s?.on ?? (s?.level > 0 ? 1 : 0), level: s?.level, mode: s?.modeType }),
  groups: [
    { title: "Betrieb", fields: [
      ["modeType", "Modus (Codes teils unbestätigt)", "sel", { options: CLIMATE_MODES, free: true }],
      ["mOnOff", "Ein", "bool"],
      ["mLevel", "Stufe", "num", { min: 0, max: 10, step: 1 }],
    ] },
    { title: "Zeitplan / Zeitfenster", fields: scheduleFields("timePeriod") },
  ],
  sim,
});

export const MODULES = [
  lightModule("light", "LED-Licht 1", "SE/G/SF-Serie"),
  lightModule("light2", "LED-Licht 2", "zweite Leuchte / Glow-Bar / UVR"),
  fanModule("fan", "Umluftventilator", "6\" Clip Fan (EC)", false),
  fanModule("blower", "Abluft (Inline)", "Inline-Fan 4\"/6\" + Aktivkohlefilter", true),
  climateModule("humidifier", "Luftbefeuchter", "SF 5 L Cool-Mist", "💧",
    { modeType: 4, mOnOff: 1, mLevel: 4, timePeriod: [{ enabled: 1, weekmask: 127, startTime: 0, endTime: 0 }] },
    "Modus 4 = Feuchteregelung (live gesehen); Wasserstand als Alarm „humiWaterLess“."),
  climateModule("dehumidifier", "Luftentfeuchter", "GGS-kompatibel / Smart-Steckdose", "🫧",
    { modeType: 4, mOnOff: 1, mLevel: 1, timePeriod: [{ enabled: 1, weekmask: 127, startTime: 32400, endTime: 10800 }] },
    "Live nur Zeitfenster gesehen; Tank voll als Alarm „dehumiWaterFull“."),
  climateModule("heater", "Heizung", "RJ12-Heizlüfter", "🔥",
    { modeType: 3, mOnOff: 0, mLevel: 1, timePeriod: [{ enabled: 1, weekmask: 127, startTime: 0, endTime: 0 }] },
    "Felder aus Prior Art; Heizung im Test nie länger als 10 s ohne Aufsicht."),
];

export const OUTLET_COUNT = 10; // AC5 = O1…O5, AC10 = O1…O10, S-Station = O1
export const OUTLET_MODES = [[0, "Manuell"], [1, "Zeitplan"], [2, "Zyklus"]];

export const TARGET_FIELDS = [
  ["dayTime.startTime", "Tag beginnt", "time"], ["dayTime.endTime", "Tag endet", "time"],
  ["temp.targetDay", "Temperatur Tag", "num", { min: 10, max: 40, step: 0.5, unit: "°C" }],
  ["temp.targetNight", "Temperatur Nacht", "num", { min: 10, max: 40, step: 0.5, unit: "°C" }],
  ["temp.deadband", "Hysterese Temp.", "num", { min: 0.5, max: 10, step: 0.5, unit: "°C" }],
  ["humi.targetDay", "Feuchte Tag", "num", { min: 20, max: 95, step: 1, unit: "%" }],
  ["humi.targetNight", "Feuchte Nacht", "num", { min: 20, max: 95, step: 1, unit: "%" }],
  ["humi.deadband", "Hysterese Feuchte", "num", { min: 1, max: 20, step: 1, unit: "%" }],
  ["co2.targetDay", "CO₂ Tag", "num", { min: 0, max: 2500, step: 50, unit: "ppm" }],
  ["co2.targetNight", "CO₂ Nacht", "num", { min: 0, max: 2500, step: 50, unit: "ppm" }],
  ["co2.deadband", "Hysterese CO₂", "num", { min: 10, max: 250, step: 10, unit: "ppm" }],
];

export const ALARM_FIELDS = [
  ["temp.vmin", "Temp. min", "num", { min: 0, max: 50, step: 1, unit: "°C" }],
  ["temp.vmax", "Temp. max", "num", { min: 0, max: 50, step: 1, unit: "°C" }],
  ["humi.vmin", "Feuchte min", "num", { min: 0, max: 100, step: 1, unit: "%" }],
  ["humi.vmax", "Feuchte max", "num", { min: 0, max: 100, step: 1, unit: "%" }],
  ["vpd.vmin", "VPD min", "num", { min: 0, max: 3, step: 0.1, unit: "kPa" }],
  ["vpd.vmax", "VPD max", "num", { min: 0, max: 3, step: 0.1, unit: "kPa" }],
  ["co2.vmin", "CO₂ min", "num", { min: 0, max: 5000, step: 50, unit: "ppm" }],
  ["co2.vmax", "CO₂ max", "num", { min: 0, max: 5000, step: 50, unit: "ppm" }],
  ["ppfd.vmax", "PPFD max", "num", { min: 0, max: 4000, step: 50, unit: "µmol" }],
  ["tempSoil.vmin", "Bodentemp. min", "num", { min: 0, max: 50, step: 1, unit: "°C" }],
  ["tempSoil.vmax", "Bodentemp. max", "num", { min: 0, max: 50, step: 1, unit: "°C" }],
  ["humiSoil.vmin", "Bodenfeuchte min", "num", { min: 0, max: 100, step: 1, unit: "%" }],
  ["humiSoil.vmax", "Bodenfeuchte max", "num", { min: 0, max: 100, step: 1, unit: "%" }],
  ["ECSoil.vmin", "EC min", "num", { min: 0, max: 10, step: 0.1, unit: "mS/cm" }],
  ["ECSoil.vmax", "EC max", "num", { min: 0, max: 10, step: 0.1, unit: "mS/cm" }],
  ["devOffline", "Alarm Gerät offline", "bool"], ["lightTemp", "Alarm Lampentemperatur", "bool"],
  ["dehumiWaterFull", "Alarm Entfeuchter voll", "bool"], ["humiWaterLess", "Alarm Befeuchter leer", "bool"],
];

export const SYSTEM_FIELDS = [
  ["buzzer", "Summer", "bool"],
  ["hour", "Zeitformat", "sel", { options: [[24, "24 h"], [12, "12 h"]] }],
  ["lan", "Sprache (Code)", "num", { min: 0, max: 20, step: 1 }],
];

export const SENSORS = [
  ["temp", "Temperatur", "°C", "builtin"], ["humi", "Luftfeuchte", "%", "builtin"], ["vpd", "VPD", "kPa", "builtin"],
  ["co2", "CO₂", "ppm", "SensorPro 5-in-1"], ["ppfd", "PPFD", "µmol/m²s", "SensorPro 5-in-1"],
  ["tempSoil", "Bodentemperatur", "°C", "Soil Sensor Pro"], ["humiSoil", "Bodenfeuchte", "%", "Soil Sensor Pro"],
  ["ECSoil", "Boden-EC", "mS/cm", "Soil Sensor Pro"],
];

// ---------------------------------------------------------------- helpers
export function getPath(o, path) {
  for (const k of path.split(".")) { if (o == null) return undefined; o = o[/^\d+$/.test(k) ? Number(k) : k]; }
  return o;
}
export function setPath(o, path, v) {
  const ks = path.split(".");
  let cur = o;
  ks.slice(0, -1).forEach((k, i) => {
    const key = /^\d+$/.test(k) ? Number(k) : k;
    if (cur[key] == null) cur[key] = /^\d+$/.test(ks[i + 1]) ? [] : {};
    cur = cur[key];
  });
  const last = ks.at(-1);
  cur[/^\d+$/.test(last) ? Number(last) : last] = v;
}
export const secToHHMM = (s) => { s = Number(s) || 0; return `${String(Math.floor(s / 3600) % 24).padStart(2, "0")}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}`; };
export const hhmmToSec = (t) => { const [h, m] = String(t).split(":").map(Number); return (h || 0) * 3600 + (m || 0) * 60; };
export const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
