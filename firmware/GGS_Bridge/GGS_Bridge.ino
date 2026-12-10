// GGS Bridge – Spider Farmer GGS controller  <->  MQTT (Wi-Fi) and Zigbee 3.0, on one ESP32-C6.
// https://github.com/cr0ssn0tice/Spider-Farmer-GGS-Controller-MQTT        (c) cr0'  – MIT license
//
// BLE (NimBLE central) talks to the controller with protocol v2 (AES, like the vendor app) or v1 plaintext (docs/PROTOCOL.md).
// Interfaces: MQTT + Home Assistant discovery (docs/MQTT.md), Zigbee end device + Z2M/ZHA (docs/ZIGBEE.md),
//             serial console (115200 baud, type "help").
//
// Arduino IDE: board "ESP32C6 Dev Module" / "XIAO_ESP32C6", Partition Scheme "Custom" (partitions.csv in this folder),
//              Zigbee Mode "Zigbee ED (end device)"; libraries NimBLE-Arduino, PubSubClient, ArduinoJson.
// PlatformIO:  see ../platformio.ini
#include <Arduino.h>
#include <Preferences.h>
#include "settings.h"
#include "ggs_client.h"
#include "ggs_commands.h"
#include "mqtt_bridge.h"
#include "zigbee_bridge.h"

#ifndef GGS_BRIDGE_VERSION
#define GGS_BRIDGE_VERSION "2.1.0"
#endif

static ggs::Client client;
static ggs::Commands commands(client);
static MqttBridge mqtt(client, commands);
static ZigbeeBridge zigbee(client, commands);
static String line;

static void help() {
  Serial.println(F(
      "\nGGS Bridge console\n"
      "  show                      current settings (secrets masked)\n"
      "  set <key> <value>         wifi.ssid wifi.pass mqtt.host mqtt.port mqtt.user mqtt.pass mqtt.base\n"
      "                            links (mqtt | zigbee | mqtt,zigbee)  ha.discovery ha.prefix name\n"
      "                            ggs.name ggs.address ggs.poll(s) ggs.proto(auto|v1|v2) tz.name tz.posix ntp time.auto\n"
      "  save | reboot             store settings in NVS | restart\n"
      "  status                    link status and live values\n"
      "  zigbee-leave              leave the Zigbee network (re-pair afterwards)\n"
      "  erase-settings            delete stored bridge settings (the controller is not touched)\n"
      "  <controller command>      power|level|mode|outlet|set|get|time|refresh|raw|ble   (see README)\n"));
}

static void status() {
  Serial.printf("bridge %s  v%s  links:%s%s\n", bridgeId().c_str(), GGS_BRIDGE_VERSION,
                (settings.links & LINK_MQTT) ? " mqtt" : "", (settings.links & LINK_ZIGBEE) ? " zigbee" : "");
  Serial.printf("BLE  : %s %s\n", client.connected() ? "connected" : "searching", client.enabled() ? "" : "(released)");
  if (settings.links & LINK_MQTT) Serial.printf("MQTT : %s\n", mqtt.connected() ? "connected" : "not connected");
  if (settings.links & LINK_ZIGBEE) Serial.printf("Zigbee: %s\n", zigbee.connected() ? "joined" : "not joined (pairing mode?)");
  String js; serializeJson(client.devsta, js);
  Serial.println("state: " + js);
}

static void console(String l) {
  l.trim();
  if (!l.length()) return;
  if (l == "help" || l == "?") return help();
  if (l == "show") { Serial.print(settings.dump(true)); return; }
  if (l == "save") { settings.save(); Serial.println("saved – reboot to apply"); return; }
  if (l == "reboot") { ESP.restart(); }
  if (l == "status") return status();
  if (l == "zigbee-leave") { zigbee.leave(); return; }
  if (l == "erase-settings") { Preferences p; p.begin("ggs", false); p.clear(); p.end(); Serial.println("bridge settings erased"); return; }
  if (l.startsWith("set ")) {
    String r = l.substring(4); r.trim();
    const int sp = r.indexOf(' ');
    const String key = sp < 0 ? r : r.substring(0, sp);
    const String val = sp < 0 ? String() : r.substring(sp + 1);
    if (key.indexOf('.') >= 0 && settings.set(key, val)) { Serial.println("ok (" + key + ") – 'save' to keep"); return; }
    if (key == "links" || key == "name" || key == "ntp") { settings.set(key, val); Serial.println("ok – 'save' to keep"); return; }
    // otherwise: controller config path
  }
  commands.run(l, [](bool, const String& r) { Serial.println(r); });
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.printf("\nGGS Bridge v%s (c) cr0' – type 'help'\n", GGS_BRIDGE_VERSION);
  settings.load();
  commands.tzName = settings.tzName;
  commands.tzPosix = settings.tzPosix;

  ggs::ClientConfig cc;
  cc.namePrefix = settings.ggsName;
  cc.address = settings.ggsAddress;
  cc.pollMs = settings.pollMs;
  cc.proto = settings.proto;
  client.onLog = [](const String& lvl, const String& m) {
    Serial.println("[ggs] " + lvl + ": " + m);
    if (settings.links & LINK_MQTT) mqtt.publishLog(lvl, m);
  };
  client.onConnection = [](bool up) {
    if (settings.links & LINK_MQTT) mqtt.publishBle(up);
    if (settings.links & LINK_ZIGBEE) zigbee.onBle(up);
  };
  client.onDevsta = []() {
    if (settings.links & LINK_MQTT) mqtt.publishState();
    if (settings.links & LINK_ZIGBEE) zigbee.publishState();
  };
  client.onSys = []() { if (settings.links & LINK_MQTT) mqtt.publishSys(); };
  client.onConfig = [](const String& b) {
    if (settings.links & LINK_MQTT) mqtt.publishConfig(b);
    if (settings.links & LINK_ZIGBEE) zigbee.publishConfig(b);
  };

  // Zigbee first: it owns the 802.15.4 radio; Wi-Fi and BLE coexist on the C6 by time slicing
  if (settings.links & LINK_ZIGBEE) zigbee.begin();
  if (settings.links & LINK_MQTT) mqtt.begin();
  client.begin(cc);
  if (!settings.wifiSsid.length() && (settings.links & LINK_MQTT))
    Serial.println("No Wi-Fi configured: set wifi.ssid …, set wifi.pass …, set mqtt.host …, save, reboot");
}

void loop() {
  while (Serial.available()) {
    const char ch = Serial.read();
    if (ch == '\n' || ch == '\r') { if (line.length()) console(line); line = ""; }
    else if (line.length() < 4096) line += ch;
  }
  client.loop();
  if (settings.links & LINK_MQTT) mqtt.loop();
  if (settings.links & LINK_ZIGBEE) zigbee.loop();
  delay(5);
}
