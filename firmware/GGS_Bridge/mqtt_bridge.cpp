#include "mqtt_bridge.h"
#include "settings.h"
#include <WiFi.h>
#include <PubSubClient.h>
#include <esp_sntp.h>

using namespace ggs;

static WiFiClient g_net;
static PubSubClient g_mqtt(g_net);
static MqttBridge* g_self = nullptr;

// mode code <-> name (docs/COMMANDS.md)
struct ModeName { int code; const char* name; };
static const ModeName kLightModes[] = {{0, "manual"}, {1, "schedule"}, {12, "ppfd"}};
static const ModeName kFanModes[] = {{0, "manual"}, {1, "schedule"}, {2, "cycle"}, {3, "temp_only"}, {4, "humi_only"},
                                     {7, "temp_priority"}, {8, "humi_priority"}, {13, "temp_and_humi"}};
static const ModeName kClimateModes[] = {{0, "manual"}, {1, "schedule"}, {2, "cycle"}, {3, "climate_temp"}, {4, "climate_humi"}};

static const ModeName* modesFor(const String& m, size_t& n) {
  if (m.startsWith("light")) { n = 3; return kLightModes; }
  if (m == "fan" || m == "blower") { n = 8; return kFanModes; }
  n = 5; return kClimateModes;
}
static String modeName(const String& m, int code) {
  size_t n; auto t = modesFor(m, n);
  for (size_t i = 0; i < n; i++) if (t[i].code == code) return t[i].name;
  return String(code);
}
static int modeCode(const String& m, const String& name) {
  size_t n; auto t = modesFor(m, n);
  for (size_t i = 0; i < n; i++) if (name.equalsIgnoreCase(t[i].name)) return t[i].code;
  if (name.equalsIgnoreCase("auto")) return -1;
  return name.toInt();
}

void MqttBridge::begin() {
  g_self = this;
  base_ = settings.mqttBase + "/" + bridgeId();
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(("ggs-bridge-" + bridgeId()).c_str());
  if (settings.wifiSsid.length()) WiFi.begin(settings.wifiSsid.c_str(), settings.wifiPass.c_str());
  setenv("TZ", settings.tzPosix.c_str(), 1); tzset();
  configTime(0, 0, settings.ntpServer.c_str());
  g_mqtt.setBufferSize(MQTT_MAX_PACKET_SIZE);
  g_mqtt.setKeepAlive(30);
  g_mqtt.setCallback([](char* topic, uint8_t* p, unsigned int n) {
    String pl; pl.reserve(n); for (unsigned i = 0; i < n; i++) pl += char(p[i]);
    if (g_self) g_self->onMessage(topic, pl);
  });
}

bool MqttBridge::connected() { return g_mqtt.connected(); }

void MqttBridge::connect() {
  if (WiFi.status() != WL_CONNECTED || !settings.mqttHost.length()) return;
  g_mqtt.setServer(settings.mqttHost.c_str(), settings.mqttPort);
  const String id = "ggs-bridge-" + bridgeId();
  const bool ok = settings.mqttUser.length()
      ? g_mqtt.connect(id.c_str(), settings.mqttUser.c_str(), settings.mqttPass.c_str(), t("status").c_str(), 1, true, "offline")
      : g_mqtt.connect(id.c_str(), t("status").c_str(), 1, true, "offline");
  if (!ok) { Serial.printf("[mqtt] connect failed rc=%d\n", g_mqtt.state()); return; }
  Serial.println("[mqtt] connected");
  pub("status", "online");
  g_mqtt.subscribe(t("+/power/set").c_str());
  g_mqtt.subscribe(t("+/level/set").c_str());
  g_mqtt.subscribe(t("+/mode/set").c_str());
  g_mqtt.subscribe(t("outlet/+/set").c_str());
  g_mqtt.subscribe(t("outlet/+/mode/set").c_str());
  g_mqtt.subscribe(t("set/#").c_str());
  g_mqtt.subscribe(t("cmd").c_str());
  g_mqtt.subscribe(t("raw").c_str());
  g_mqtt.subscribe(t("backup/get").c_str());
  g_mqtt.subscribe(t("restore").c_str());
  g_mqtt.subscribe(t("ble/set").c_str());
  g_mqtt.subscribe(t("time/set").c_str());
  g_mqtt.subscribe(t("refresh/set").c_str());
  if (settings.haDiscovery) g_mqtt.subscribe((settings.haPrefix + "/status").c_str());
  announced_ = "";
  publishBle(c_.connected());
  if (c_.lastDevsta) publishState();
}

void MqttBridge::loop() {
  if (!(settings.links & LINK_MQTT)) return;
  if (!g_mqtt.connected()) {
    if (millis() - lastTry_ > 5000) { lastTry_ = millis(); connect(); }
  } else {
    g_mqtt.loop();
  }
  // controller clock: sync once after NTP is available, then daily
  if (settings.autoTimeSync && c_.connected() && time(nullptr) > 1700000000 && (!timeSynced_ || millis() - lastNtpSync_ > 86400000UL)) {
    timeSynced_ = true; lastNtpSync_ = millis();
    cmd_.timeSync(0, [this](bool, const String& r) { result(r); });
  }
  if (g_mqtt.connected() && settings.haDiscovery && millis() - lastDisc_ > 30000) { lastDisc_ = millis(); discovery(); }
}

void MqttBridge::pub(const String& sub, const String& payload, bool retain) {
  if (g_mqtt.connected()) g_mqtt.publish(t(sub).c_str(), payload.c_str(), retain);
}
void MqttBridge::result(const String& json) { pub("result", json, false); }

void MqttBridge::publishBle(bool up) {
  pub("ble", up ? "online" : "offline");
  if (!up) timeSynced_ = false;
}
void MqttBridge::publishLog(const String& level, const String& msg) { pub("log", "[" + level + "] " + msg, false); }

void MqttBridge::publishState() {
  if (!g_mqtt.connected()) return;
  String js; serializeJson(c_.devsta, js);
  pub("state", js);
  JsonObjectConst s = c_.devsta["sensor"];
  for (JsonPairConst kv : s) { String v; serializeJson(kv.value(), v); pub("sensor/" + String(kv.key().c_str()), v); }
  for (size_t i = 0; i < kModuleCount; i++) {
    const String m = kModules[i].key;
    if (!cmd_.present(m)) continue;
    pub(m + "/power", cmd_.statusOn(m) ? "ON" : "OFF");
    pub(m + "/level", String(cmd_.statusLevel(m)));
    const int md = cmd_.statusMode(m);
    if (md >= 0) pub(m + "/mode", modeName(m, md));
  }
  JsonObjectConst out = c_.devsta["outlet"];
  for (JsonPairConst kv : out) {
    String k = kv.key().c_str(); if (!k.startsWith("O")) continue;
    const int on = kv.value()["on"] | (kv.value()["mOnOff"] | 0);
    pub("outlet/" + k.substring(1), on ? "ON" : "OFF");
  }
  if (settings.haDiscovery) discovery();
}

void MqttBridge::publishSys() {
  String js; serializeJson(c_.sys, js);
  pub("sys", js);
}

void MqttBridge::publishConfig(const String& block) {
  auto p = ggs::Client::splitPath(block);
  JsonVariantConst n = c_.config.as<JsonVariantConst>();
  for (auto& k : p) n = n[k];
  String js; serializeJson(n, js);
  String sub = "config"; for (auto& k : p) sub += "/" + k;
  pub(sub, js);
  if (block.startsWith("outlet.")) {
    const String k = p.size() > 1 ? p[1] : "";
    if (k.startsWith("O")) pub("outlet/" + k.substring(1), (n["mOnOff"] | 0) ? "ON" : "OFF");
  }
}

// ------------------------------------------------------------------ commands
void MqttBridge::onMessage(const String& topic, const String& payload) {
  auto done = [this](bool, const String& r) { result(r); };
  if (topic == settings.haPrefix + "/status") { if (payload == "online") { announced_ = ""; discovery(); } return; }
  if (!topic.startsWith(base_ + "/")) return;
  const String sub = topic.substring(base_.length() + 1);
  auto parts = ggs::Client::splitPath(sub);   // '/' separated too
  String up = payload; up.trim(); String low = up; low.toLowerCase();

  if (sub == "cmd") { cmd_.run(up, done); return; }
  if (sub == "raw") { cmd_.run("raw " + up, done); return; }
  if (sub == "refresh/set") { cmd_.run("refresh", done); return; }
  if (sub == "time/set") { cmd_.timeSync(up.toInt(), done); return; }
  if (sub == "ble/set") { cmd_.run("ble " + (low == "on" || low == "off" ? low : "pause " + up), done); return; }
  if (sub.startsWith("set/")) {
    String path = sub.substring(4); path.replace('/', '.');
    JsonDocument v; if (deserializeJson(v, up)) v.set(up);
    c_.setPath(path, v.as<JsonVariantConst>(), [this, path](bool ok, Doc, const String& e) {
      result(String("{\"ok\":") + (ok ? "true" : "false") + ",\"cmd\":\"set " + path + "\"" + (ok ? "" : ",\"error\":\"" + e + "\"") + "}");
    });
    return;
  }
  if (sub == "backup/get") {
    c_.request("getConfigFile", JsonVariantConst(), [this](bool ok, Doc d, const String& e) {
      if (!ok) { result("{\"ok\":false,\"cmd\":\"backup\",\"error\":\"" + e + "\"}"); return; }
      String js; serializeJson((*d)["data"], js); pub("backup", js, false);
    }, 30000);
    return;
  }
  if (sub == "restore") {
    // payload: {"configFile":{...}} or the configFile object; writes device.*, alarm, target, system block by block
    auto doc = std::make_shared<JsonDocument>();
    if (deserializeJson(*doc, up)) { result("{\"ok\":false,\"cmd\":\"restore\",\"error\":\"invalid JSON\"}"); return; }
    JsonVariantConst cf = (*doc)["configFile"].is<JsonObjectConst>() ? JsonVariantConst((*doc)["configFile"]) : doc->as<JsonVariantConst>();
    for (JsonPairConst kv : cf["device"].as<JsonObjectConst>())
      if (kv.value().as<JsonObjectConst>().size())
        c_.setPath("device." + String(kv.key().c_str()), kv.value(), [this, doc](bool ok, Doc, const String& e) { result(String("{\"ok\":") + (ok ? "true" : "false") + ",\"cmd\":\"restore device\"}"); });
    for (const char* b : {"alarm", "target", "system"})
      if (cf[b].as<JsonObjectConst>().size())
        c_.setPath(b, cf[b], [this, doc, b](bool ok, Doc, const String&) { result(String("{\"ok\":") + (ok ? "true" : "false") + ",\"cmd\":\"restore " + b + "\"}"); });
    return;
  }
  if (parts.size() >= 3 && parts[0] == "outlet") {
    const int n = parts[1].toInt();
    if (parts[2] == "set") cmd_.outlet(n, low == "on" || low == "1" || low == "true", done);
    else if (parts[2] == "mode") cmd_.outletMode(n, up.toInt(), done);
    return;
  }
  if (parts.size() == 3 && parts[2] == "set" && findModule(parts[0])) {
    const String m = parts[0];
    if (parts[1] == "power") cmd_.power(m, low == "on" || low == "1" || low == "true", done);
    else if (parts[1] == "level") cmd_.level(m, int(up.toFloat() + 0.5f), done);
    else if (parts[1] == "mode") cmd_.mode(m, modeCode(m, up), done);
    return;
  }
}

// ------------------------------------------------------------------ Home Assistant discovery
void MqttBridge::discovery() {
  if (!g_mqtt.connected() || !settings.haDiscovery) return;
  String sig = c_.connected() ? "c" : "-";
  for (size_t i = 0; i < kModuleCount; i++) sig += cmd_.present(kModules[i].key) ? "1" : "0";
  sig += String(c_.devsta["sensor"].as<JsonObjectConst>().size()) + "/" + c_.devsta["outlet"].as<JsonObjectConst>().size() + "/" + c_.config["outlet"].as<JsonObjectConst>().size();
  if (sig == announced_) return;
  announced_ = sig;

  const String id = bridgeId();
  auto dev = [&](JsonObject d) {
    JsonObject dv = d["dev"].to<JsonObject>();
    dv["ids"].to<JsonArray>().add("ggs_" + id);
    dv["name"] = settings.bridgeName;
    dv["mf"] = "cr0' GGS Bridge";
    dv["mdl"] = "GGS controller (SF-GGS-CB) via ESP32-C6";
    if (c_.sys["ver"].is<const char*>()) dv["sw"] = String("controller ") + c_.sys["ver"].as<const char*>();
    JsonObject av = d["avty"].to<JsonArray>().add<JsonObject>();
    av["t"] = t("status");
    JsonObject av2 = d["avty"].as<JsonArray>().add<JsonObject>();
    av2["t"] = t("ble"); av2["pl_avail"] = "online"; av2["pl_not_avail"] = "offline";
    d["avty_mode"] = "all";
  };
  auto send = [&](const String& comp, const String& obj, JsonDocument& d) {
    d["uniq_id"] = "ggs_" + id + "_" + obj;
    d["obj_id"] = "ggs_" + obj;
    dev(d.as<JsonObject>());
    String js; serializeJson(d, js);
    g_mqtt.publish((settings.haPrefix + "/" + comp + "/ggs_" + id + "/" + obj + "/config").c_str(), js.c_str(), true);
  };
  auto clear = [&](const String& comp, const String& obj) {
    g_mqtt.publish((settings.haPrefix + "/" + comp + "/ggs_" + id + "/" + obj + "/config").c_str(), "", true);
  };

  struct S { const char* key; const char* name; const char* unit; const char* cls; };
  static const S sensors[] = {
      {"temp", "Temperature", "°C", "temperature"}, {"humi", "Humidity", "%", "humidity"}, {"vpd", "VPD", "kPa", nullptr},
      {"co2", "CO2", "ppm", "carbon_dioxide"}, {"ppfd", "PPFD", "µmol/m²/s", nullptr}, {"tempSoil", "Soil temperature", "°C", "temperature"},
      {"humiSoil", "Soil moisture", "%", "moisture"}, {"ECSoil", "Soil EC", "mS/cm", nullptr}};
  JsonObjectConst sen = c_.devsta["sensor"];
  for (auto& s : sensors) {
    if (!sen[s.key].isNull() || !strcmp(s.key, "temp") || !strcmp(s.key, "humi") || !strcmp(s.key, "vpd")) {
      JsonDocument d; d["name"] = s.name; d["stat_t"] = t(String("sensor/") + s.key); d["unit_of_meas"] = s.unit;
      if (s.cls) d["dev_cla"] = s.cls;
      d["stat_cla"] = "measurement";
      send("sensor", s.key, d);
    }
  }
  { JsonDocument d; d["name"] = "Daytime"; d["stat_t"] = t("sensor/isDaySensor"); d["pl_on"] = "1"; d["pl_off"] = "0"; d["ic"] = "mdi:weather-sunny"; send("binary_sensor", "day", d); }
  { JsonDocument d; d["name"] = "BLE link"; d["stat_t"] = t("ble"); d["pl_on"] = "online"; d["pl_off"] = "offline"; d["dev_cla"] = "connectivity"; d["ent_cat"] = "diagnostic";
    String js; d["uniq_id"] = "ggs_" + id + "_ble"; d["obj_id"] = "ggs_ble";
    JsonObject dv = d["dev"].to<JsonObject>(); dv["ids"].to<JsonArray>().add("ggs_" + id); dv["name"] = settings.bridgeName;
    d["avty_t"] = t("status");
    serializeJson(d, js); g_mqtt.publish((settings.haPrefix + "/binary_sensor/ggs_" + id + "/ble/config").c_str(), js.c_str(), true); }
  { JsonDocument d; d["name"] = "Controller firmware"; d["stat_t"] = t("sys"); d["val_tpl"] = "{{ value_json.ver }}"; d["ent_cat"] = "diagnostic"; send("sensor", "fw", d); }
  { JsonDocument d; d["name"] = "Sync clock"; d["cmd_t"] = t("time/set"); d["pl_prs"] = "0"; d["ent_cat"] = "config"; d["ic"] = "mdi:clock-check"; send("button", "time", d); }
  { JsonDocument d; d["name"] = "Refresh"; d["cmd_t"] = t("refresh/set"); d["pl_prs"] = "1"; d["ent_cat"] = "diagnostic"; send("button", "refresh", d); }

  for (size_t i = 0; i < kModuleCount; i++) {
    const ModuleInfo& mi = kModules[i];
    const String m = mi.key;
    const bool here = cmd_.present(m);
    const String kind = m.startsWith("light") ? "light" : (m == "fan" || m == "blower") ? "fan" : "switch";
    if (!here) { clear(kind, m); clear("select", m + "_mode"); clear("number", m + "_level"); continue; }
    JsonDocument d; d["name"] = mi.name;
    if (kind == "light") {
      d["cmd_t"] = t(m + "/power/set"); d["stat_t"] = t(m + "/power");
      d["bri_cmd_t"] = t(m + "/level/set"); d["bri_stat_t"] = t(m + "/level"); d["bri_scl"] = 100; d["on_cmd_type"] = "brightness";
    } else if (kind == "fan") {
      d["cmd_t"] = t(m + "/power/set"); d["stat_t"] = t(m + "/power");
      d["pct_cmd_t"] = t(m + "/level/set"); d["pct_stat_t"] = t(m + "/level");
      d["spd_rng_min"] = std::max(1, mi.minLevel); d["spd_rng_max"] = mi.maxLevel;
    } else {
      d["cmd_t"] = t(m + "/power/set"); d["stat_t"] = t(m + "/power");
      d["ic"] = m == "heater" ? "mdi:radiator" : m == "humidifier" ? "mdi:air-humidifier" : "mdi:air-humidifier-off";
    }
    send(kind, m, d);
    if (kind == "switch" && mi.dimmable) {
      JsonDocument n; n["name"] = String(mi.name) + " level"; n["cmd_t"] = t(m + "/level/set"); n["stat_t"] = t(m + "/level");
      n["min"] = 1; n["max"] = mi.maxLevel; n["step"] = 1; send("number", m + "_level", n);
    }
    JsonDocument s; s["name"] = String(mi.name) + " mode"; s["cmd_t"] = t(m + "/mode/set"); s["stat_t"] = t(m + "/mode");
    JsonArray ops = s["options"].to<JsonArray>(); size_t n; auto tbl = modesFor(m, n); for (size_t k = 0; k < n; k++) ops.add(tbl[k].name);
    s["ic"] = "mdi:cog"; send("select", m + "_mode", s);
  }

  // outlets: announce those the controller reports
  JsonObjectConst outs = c_.config["outlet"].as<JsonObjectConst>().size() ? c_.config["outlet"].as<JsonObjectConst>() : c_.devsta["outlet"].as<JsonObjectConst>();
  for (int n = 1; n <= 10; n++) {
    const String k = "O" + String(n);
    if (outs[k].isNull()) { clear("switch", "outlet" + String(n)); continue; }
    JsonDocument d; d["name"] = "Outlet " + String(n); d["cmd_t"] = t("outlet/" + String(n) + "/set"); d["stat_t"] = t("outlet/" + String(n));
    d["dev_cla"] = "outlet"; send("switch", "outlet" + String(n), d);
  }

  // climate targets (values from config/target)
  struct N { const char* obj; const char* name; const char* path; float mn, mx, st; const char* unit; };
  static const N nums[] = {
      {"t_day", "Target temp day", "temp/targetDay", 10, 40, 0.5, "°C"}, {"t_night", "Target temp night", "temp/targetNight", 10, 40, 0.5, "°C"},
      {"h_day", "Target humidity day", "humi/targetDay", 20, 95, 1, "%"}, {"h_night", "Target humidity night", "humi/targetNight", 20, 95, 1, "%"},
      {"c_day", "Target CO2 day", "co2/targetDay", 0, 2500, 50, "ppm"}, {"c_night", "Target CO2 night", "co2/targetNight", 0, 2500, 50, "ppm"}};
  for (auto& x : nums) {
    String p = x.path; const int sl = p.indexOf('/');
    JsonDocument d; d["name"] = x.name; d["cmd_t"] = t(String("set/target/") + x.path); d["stat_t"] = t("config/target");
    d["val_tpl"] = "{{ value_json." + p.substring(0, sl) + "." + p.substring(sl + 1) + " }}";
    d["min"] = x.mn; d["max"] = x.mx; d["step"] = x.st; d["unit_of_meas"] = x.unit; d["ent_cat"] = "config";
    send("number", x.obj, d);
  }
  { JsonDocument d; d["name"] = "Fan oscillation"; d["cmd_t"] = t("set/device/fan/shakeLevel"); d["stat_t"] = t("config/device/fan");
    d["val_tpl"] = "{{ value_json.shakeLevel }}"; d["min"] = 0; d["max"] = 10; d["step"] = 1; d["ent_cat"] = "config";
    if (cmd_.present("fan")) send("number", "fan_shake", d); else clear("number", "fan_shake"); }
}
