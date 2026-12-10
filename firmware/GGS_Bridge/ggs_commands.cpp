#include "ggs_commands.h"
#include <sys/time.h>

namespace ggs {

const ModuleInfo kModules[] = {
    {"light", "Light 1", 0, 100, true},
    {"light2", "Light 2", 0, 100, true},
    {"fan", "Clip fan", 1, 10, true},
    {"blower", "Inline fan", 25, 100, true},
    {"humidifier", "Humidifier", 0, 10, true},
    {"dehumidifier", "Dehumidifier", 0, 10, false},
    {"heater", "Heater", 0, 10, false},
};
const size_t kModuleCount = sizeof(kModules) / sizeof(kModules[0]);

const ModuleInfo* findModule(const String& key) {
  for (auto& m : kModules) if (key.equalsIgnoreCase(m.key)) return &m;
  return nullptr;
}

String Commands::result(bool ok, const String& cmd, const String& payload, bool isJson) {
  JsonDocument d;
  d["ok"] = ok; d["cmd"] = cmd;
  if (!ok) d["error"] = payload;
  else if (isJson && payload.length()) { JsonDocument r; if (!deserializeJson(r, payload)) d["result"] = r; else d["result"] = payload; }
  else if (payload.length()) d["result"] = payload;
  String s; serializeJson(d, s); return s;
}

ReplyCb Commands::wrap(const String& cmd, ResultCb cb) {
  return [cmd, cb](bool ok, Doc reply, const String& err) {
    if (!cb) return;
    if (!ok) { cb(false, result(false, cmd, err, false)); return; }
    String data;
    if (reply && !(*reply)["data"].isNull()) serializeJson((*reply)["data"], data);
    cb(true, result(true, cmd, err == "unchanged" ? String("\"unchanged\"") : data, true));
  };
}

// ------------------------------------------------------------------ live status
bool Commands::present(const String& m) const {
  JsonVariantConst d = c_.devsta[m];
  JsonVariantConst cfg = c_.config["device"][m];
  return (d.is<JsonObjectConst>() && (d["on"].is<int>() || d["modeType"].is<int>() || (d["level"] | 0) > 0)) ||
         (cfg.is<JsonObjectConst>() && cfg.size() > 0);
}
bool Commands::statusOn(const String& m) const {
  JsonVariantConst d = c_.devsta[m];
  if (d["on"].is<int>()) return d["on"].as<int>() != 0;
  return (d["level"] | 0) > 0;
}
int Commands::statusLevel(const String& m) const { return c_.devsta[m]["level"] | 0; }
int Commands::statusMode(const String& m) const {
  JsonVariantConst d = c_.devsta[m];
  if (d["modeType"].is<int>()) return d["modeType"];
  return c_.config["device"][m]["modeType"] | -1;
}

// ------------------------------------------------------------------ typed helpers
// keep the automatic mode for "mode auto" – only where the controller already has that field
static void rememberAuto(JsonObject b) {
  if (b["lastAutoModeType"].is<int>() && b["modeType"].is<int>() && b["modeType"].as<int>() != 0) b["lastAutoModeType"] = b["modeType"].as<int>();
}

// Manual override: switch the module to manual mode (0) and set mOnOff / mLevel in ONE full-block write.
void Commands::power(const String& module, bool on, ResultCb cb) {
  const ModuleInfo* mi = findModule(module);
  const String cmd = "power " + module + (on ? " on" : " off");
  if (!mi) { if (cb) cb(false, result(false, cmd, "unknown module", false)); return; }
  const int lastLvl = statusLevel(module);
  c_.updateBlock({"device", mi->key}, [mi, on, lastLvl](JsonObject b) {
    rememberAuto(b);
    b["modeType"] = 0;
    b["mOnOff"] = on ? 1 : 0;
    if (on) {
      int lvl = b["mLevel"] | 0;
      if (lvl < mi->minLevel || lvl <= 0) lvl = lastLvl > 0 ? lastLvl : (mi->maxLevel > 10 ? 60 : 5);
      b["mLevel"] = constrain(lvl, std::max(1, mi->minLevel), mi->maxLevel);
    }
  }, wrap(cmd, cb));
}

void Commands::level(const String& module, int level, ResultCb cb) {
  const ModuleInfo* mi = findModule(module);
  const String cmd = "level " + module + " " + level;
  if (!mi) { if (cb) cb(false, result(false, cmd, "unknown module", false)); return; }
  if (level <= 0) { power(module, false, cb); return; }
  const int lvl = constrain(level, std::max(1, mi->minLevel), mi->maxLevel);
  c_.updateBlock({"device", mi->key}, [lvl](JsonObject b) {
    rememberAuto(b);
    b["modeType"] = 0; b["mOnOff"] = 1; b["mLevel"] = lvl;
  }, wrap(cmd, cb));
}

void Commands::mode(const String& module, int code, ResultCb cb) {
  const ModuleInfo* mi = findModule(module);
  const String cmd = "mode " + module + " " + code;
  if (!mi) { if (cb) cb(false, result(false, cmd, "unknown module", false)); return; }
  c_.updateBlock({"device", mi->key}, [code](JsonObject b) {
    int c = code;
    if (c < 0) c = b["lastAutoModeType"] | 1;
    else if (c != 0 && b["lastAutoModeType"].is<int>()) b["lastAutoModeType"] = c;
    b["modeType"] = c;
  }, wrap(cmd, cb));
}

void Commands::outlet(int n, bool on, ResultCb cb) {
  const String cmd = "outlet " + String(n) + (on ? " on" : " off");
  if (n < 1 || n > 10) { if (cb) cb(false, result(false, cmd, "outlet 1-10", false)); return; }
  c_.updateBlock({"outlet", "O" + String(n)}, [on](JsonObject b) { b["modeType"] = 0; b["mOnOff"] = on ? 1 : 0; }, wrap(cmd, cb), true);
}

void Commands::outletMode(int n, int code, ResultCb cb) {
  const String cmd = "outlet " + String(n) + " mode " + code;
  if (n < 1 || n > 10) { if (cb) cb(false, result(false, cmd, "outlet 1-10", false)); return; }
  c_.updateBlock({"outlet", "O" + String(n)}, [code](JsonObject b) { b["modeType"] = code; }, wrap(cmd, cb), true);
}

void Commands::timeSync(uint32_t utc, ResultCb cb) {
  if (!utc) { struct timeval tv; gettimeofday(&tv, nullptr); utc = tv.tv_sec; }
  const String cmd = "time " + String(utc);
  if (utc < 1600000000UL) { if (cb) cb(false, result(false, cmd, "bridge has no valid time (NTP/Zigbee time not yet available)", false)); return; }
  c_.syncTime(utc, tzName, tzPosix, wrap(cmd, cb));
}

// ------------------------------------------------------------------ text commands
static String token(String& s) {
  s.trim();
  int sp = s.indexOf(' ');
  String t = sp < 0 ? s : s.substring(0, sp);
  s = sp < 0 ? String() : s.substring(sp + 1);
  s.trim();
  return t;
}

static bool parseOnOff(String v, bool& on) {
  v.toLowerCase();
  if (v == "on" || v == "1" || v == "true") { on = true; return true; }
  if (v == "off" || v == "0" || v == "false") { on = false; return true; }
  return false;
}

static bool cachePath(JsonVariantConst root, const std::vector<String>& p, size_t from, String& out) {
  JsonVariantConst n = root;
  for (size_t i = from; i < p.size(); i++) n = (p[i].length() && isDigit(p[i][0])) ? n[p[i].toInt()] : n[p[i]];
  if (n.isNull()) return false;
  serializeJson(n, out); return true;
}

void Commands::run(const String& lineIn, ResultCb cb) {
  String rest = lineIn;
  String cmd = token(rest); cmd.toLowerCase();
  const String full = lineIn;
  auto fail = [&](const String& e) { if (cb) cb(false, result(false, full, e, false)); };

  if (cmd == "power") {
    String m = token(rest); bool on;
    if (!parseOnOff(token(rest), on)) return fail("usage: power <module> on|off");
    return power(m, on, cb);
  }
  if (cmd == "level") {
    String m = token(rest); String v = token(rest);
    if (!v.length()) return fail("usage: level <module> <n>");
    return level(m, v.toInt(), cb);
  }
  if (cmd == "mode") {
    String m = token(rest); String v = token(rest);
    if (!v.length()) return fail("usage: mode <module> <code>|auto");
    return mode(m, v.equalsIgnoreCase("auto") ? -1 : v.toInt(), cb);
  }
  if (cmd == "outlet") {
    int n = token(rest).toInt(); String a = token(rest); bool on;
    if (a.equalsIgnoreCase("mode")) return outletMode(n, token(rest).toInt(), cb);
    if (!parseOnOff(a, on)) return fail("usage: outlet <1-10> on|off|mode <n>");
    return outlet(n, on, cb);
  }
  if (cmd == "set") {
    String path = token(rest);
    if (!path.length() || !rest.length()) return fail("usage: set <path> <json value>");
    JsonDocument v;
    if (deserializeJson(v, rest)) v.set(rest);  // bare string
    return c_.setPath(path, v.as<JsonVariantConst>(), wrap(full, cb));
  }
  if (cmd == "get") {
    String path = token(rest);
    auto p = Client::splitPath(path);
    if (p.empty()) return fail("usage: get <path>");
    String out;
    if (p[0] == "state") { if (cachePath(c_.devsta.as<JsonVariantConst>(), p, 1, out)) { if (cb) cb(true, result(true, full, out, true)); } else fail("no such state path"); return; }
    if (p[0] == "sys") { if (cachePath(c_.sys.as<JsonVariantConst>(), p, 1, out)) { if (cb) cb(true, result(true, full, out, true)); } else fail("no such sys path"); return; }
    return c_.getPath(path, [this, full, p, cb](bool ok, Doc d, const String& e) {
      if (!ok) { if (cb) cb(false, result(false, full, e, false)); return; }
      // the device cannot index lists: resolve the rest locally
      JsonVariantConst n = (*d)["data"];
      size_t i = 0;
      for (; i < p.size() && !(p[i].length() && isDigit(p[i][0])); i++) {}
      if (i > 0) n = n[p[i - 1]];
      for (; i < p.size(); i++) n = (p[i].length() && isDigit(p[i][0])) ? n[p[i].toInt()] : n[p[i]];
      String out; serializeJson(n, out);
      if (cb) cb(true, result(true, full, out, true));
    });
  }
  if (cmd == "time") { return timeSync(token(rest).toInt(), cb); }
  if (cmd == "refresh") { c_.refreshAll(); if (cb) cb(true, result(true, full, "", false)); return; }
  if (cmd == "raw") {
    JsonDocument q;
    if (deserializeJson(q, rest) || !q["method"].is<const char*>()) return fail("usage: raw {\"method\":\"getDevSta\",\"params\":{...}}");
    const String method = q["method"].as<const char*>();
    return c_.request(method, q["params"], [full, cb](bool ok, Doc d, const String& e) {
      if (!cb) return;
      if (!ok) { cb(false, result(false, full, e, false)); return; }
      String s; serializeJson(*d, s); cb(true, result(true, full, s, true));
    });
  }
  if (cmd == "ble") {
    String a = token(rest); a.toLowerCase();
    if (a == "on") c_.setEnabled(true);
    else if (a == "off") c_.setEnabled(false);
    else if (a == "pause") c_.pauseFor(uint32_t(std::max<long>(1, token(rest).toInt())) * 60000UL);
    else return fail("usage: ble on|off|pause <minutes>");
    if (cb) cb(true, result(true, full, "", false));
    return;
  }
  fail("unknown command (power, level, mode, outlet, set, get, time, refresh, raw, ble)");
}

}  // namespace ggs
