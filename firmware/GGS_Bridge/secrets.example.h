// secrets.example.h – copy to secrets.h (git-ignored!) to bake default credentials into your own build.
// Alternative without any file: configure over the serial console (see README), values are stored in NVS.
#pragma once

#define SECRET_WIFI_SSID "your-wifi"
#define SECRET_WIFI_PASS "your-wifi-password"

#define SECRET_MQTT_HOST "192.168.1.10"
#define SECRET_MQTT_PORT 1883
#define SECRET_MQTT_USER "mqtt-user"
#define SECRET_MQTT_PASS "mqtt-password"

// LINK_MQTT, LINK_ZIGBEE or (LINK_MQTT | LINK_ZIGBEE)
#define DEFAULT_LINKS LINK_MQTT
