#include "settings.h"
#include <Preferences.h>
#include <esp_mac.h>

#if __has_include("secrets.h")
#include "secrets.h"
#endif
#ifndef SECRET_WIFI_SSID
#define SECRET_WIFI_SSID ""
#endif
#ifndef SECRET_WIFI_PASS
#define SECRET_WIFI_PASS ""
#endif
#ifndef SECRET_MQTT_HOST
#define SECRET_MQTT_HOST ""
#endif
#ifndef SECRET_MQTT_PORT
#define SECRET_MQTT_PORT 1883
#endif
#ifndef SECRET_MQTT_USER
#define SECRET_MQTT_USER ""
#endif
#ifndef SECRET_MQTT_PASS
#define SECRET_MQTT_PASS ""
#endif
#ifndef DEFAULT_LINKS
#define DEFAULT_LINKS LINK_MQTT
#endif

Settings settings;

String bridgeId() {
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_BASE);
  char b[16]; snprintf(b, sizeof b, "%02x%02x%02x", mac[3], mac[4], mac[5]);
  return b;
}

void Settings::load() {
  Preferences p;
  p.begin("ggs", true);
  wifiSsid = p.getString("wifiSsid", SECRET_WIFI_SSID);
  wifiPass = p.getString("wifiPass", SECRET_WIFI_PASS);
  mqttHost = p.getString("mqttHost", SECRET_MQTT_HOST);
  mqttPort = p.getUShort("mqttPort", SECRET_MQTT_PORT);
  mqttUser = p.getString("mqttUser", SECRET_MQTT_USER);
  mqttPass = p.getString("mqttPass", SECRET_MQTT_PASS);
  mqttBase = p.getString("mqttBase", mqttBase);
  haDiscovery = p.getBool("haDisc", haDiscovery);
  haPrefix = p.getString("haPrefix", haPrefix);
  bridgeName = p.getString("name", bridgeName);
  ggsAddress = p.getString("ggsAddr", "");
  ggsName = p.getString("ggsName", ggsName);
  pollMs = p.getUInt("pollMs", pollMs);
  proto = p.getUChar("proto", proto);
  links = p.getUChar("links", DEFAULT_LINKS);
  tzName = p.getString("tzName", tzName);
  tzPosix = p.getString("tzPosix", tzPosix);
  ntpServer = p.getString("ntp", ntpServer);
  autoTimeSync = p.getBool("autoTime", autoTimeSync);
  p.end();
}

void Settings::save() {
  Preferences p;
  p.begin("ggs", false);
  p.putString("wifiSsid", wifiSsid); p.putString("wifiPass", wifiPass);
  p.putString("mqttHost", mqttHost); p.putUShort("mqttPort", mqttPort);
  p.putString("mqttUser", mqttUser); p.putString("mqttPass", mqttPass);
  p.putString("mqttBase", mqttBase); p.putBool("haDisc", haDiscovery); p.putString("haPrefix", haPrefix);
  p.putString("name", bridgeName); p.putString("ggsAddr", ggsAddress); p.putString("ggsName", ggsName);
  p.putUInt("pollMs", pollMs); p.putUChar("proto", proto); p.putUChar("links", links);
  p.putString("tzName", tzName); p.putString("tzPosix", tzPosix); p.putString("ntp", ntpServer); p.putBool("autoTime", autoTimeSync);
  p.end();
}

bool Settings::set(const String& k, const String& v) {
  if (k == "wifi.ssid") wifiSsid = v;
  else if (k == "wifi.pass") wifiPass = v;
  else if (k == "mqtt.host") mqttHost = v;
  else if (k == "mqtt.port") mqttPort = v.toInt();
  else if (k == "mqtt.user") mqttUser = v;
  else if (k == "mqtt.pass") mqttPass = v;
  else if (k == "mqtt.base") mqttBase = v;
  else if (k == "ha.discovery") haDiscovery = v == "1" || v == "on" || v == "true";
  else if (k == "ha.prefix") haPrefix = v;
  else if (k == "name") bridgeName = v;
  else if (k == "ggs.address") ggsAddress = v;
  else if (k == "ggs.name") ggsName = v;
  else if (k == "ggs.proto") { if (v == "v1") proto = 1; else if (v == "v2") proto = 2; else if (v == "auto") proto = 0; else return false; }
  else if (k == "ggs.poll") pollMs = std::max<long>(3000, v.toInt() * 1000);
  else if (k == "links") {
    String s = v; s.toLowerCase();
    links = (s.indexOf("mqtt") >= 0 ? LINK_MQTT : 0) | (s.indexOf("zigbee") >= 0 ? LINK_ZIGBEE : 0);
    if (!links) links = LINK_MQTT;
  }
  else if (k == "tz.name") tzName = v;
  else if (k == "tz.posix") tzPosix = v;
  else if (k == "ntp") ntpServer = v;
  else if (k == "time.auto") autoTimeSync = v == "1" || v == "on" || v == "true";
  else return false;
  return true;
}

String Settings::dump(bool mask) const {
  auto m = [&](const String& s) { return mask && s.length() ? String("********") : s; };
  String o;
  o += "links        = " + String((links & LINK_MQTT) ? "mqtt " : "") + ((links & LINK_ZIGBEE) ? "zigbee" : "") + "\n";
  o += "name         = " + bridgeName + "   (bridge id " + bridgeId() + ")\n";
  o += "wifi.ssid    = " + wifiSsid + "\n";
  o += "wifi.pass    = " + m(wifiPass) + "\n";
  o += "mqtt.host    = " + mqttHost + ":" + mqttPort + "\n";
  o += "mqtt.user    = " + mqttUser + "\n";
  o += "mqtt.pass    = " + m(mqttPass) + "\n";
  o += "mqtt.base    = " + mqttBase + "\n";
  o += "ha.discovery = " + String(haDiscovery ? "on" : "off") + " (prefix " + haPrefix + ")\n";
  o += "ggs.name     = " + ggsName + "\n";
  o += "ggs.address  = " + (ggsAddress.length() ? m(ggsAddress) : String("(auto discover)")) + "\n";
  o += "ggs.poll     = " + String(pollMs / 1000) + " s\n";
  o += "ggs.proto    = " + String(proto == 1 ? "v1" : proto == 2 ? "v2" : "auto") + "\n";
  o += "tz           = " + tzName + " / " + tzPosix + "\n";
  o += "ntp          = " + ntpServer + "  time.auto = " + (autoTimeSync ? "on" : "off") + "\n";
  return o;
}
