// settings.h – runtime configuration stored in NVS (never in the source code).
// Defaults may come from an optional, git-ignored secrets.h (see secrets.example.h).
// Change at runtime over the serial console:  set wifi.ssid MyWifi  …  save  reboot
#pragma once
#include <Arduino.h>

enum : uint8_t { LINK_MQTT = 1, LINK_ZIGBEE = 2 };

struct Settings {
  String wifiSsid, wifiPass;
  String mqttHost, mqttUser, mqttPass;
  uint16_t mqttPort = 1883;
  String mqttBase = "ggs";             // topic root: <base>/<bridgeId>/…
  bool haDiscovery = true;
  String haPrefix = "homeassistant";
  String bridgeName = "GGS Bridge";
  String ggsAddress;                   // optional fixed BLE address of the controller (empty = discover)
  String ggsName = "SF-GGS-CB";
  uint32_t pollMs = 10000;
  uint8_t proto = 0;                   // 0 auto (v2, v1 fallback), 1 v1 plaintext, 2 v2 AES
  uint8_t links = LINK_MQTT;           // LINK_MQTT | LINK_ZIGBEE
  String tzName = "Europe/Berlin";
  String tzPosix = "CET-1CEST,M3.5.0,M10.5.0/3";
  String ntpServer = "pool.ntp.org";
  bool autoTimeSync = true;

  void load();
  void save();
  bool set(const String& key, const String& value);   // false = unknown key
  String dump(bool maskSecrets = true) const;
};

extern Settings settings;
String bridgeId();   // stable id from the ESP32's own MAC (not the controller's)
