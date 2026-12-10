// mqtt_bridge.h – Wi-Fi + MQTT interface with Home Assistant discovery.
// Topic root: <mqtt.base>/<bridgeId>   (see docs/MQTT.md for the full topic list)
#pragma once
#include "ggs_commands.h"

class MqttBridge {
 public:
  MqttBridge(ggs::Client& c, ggs::Commands& cmd) : c_(c), cmd_(cmd) {}
  void begin();
  void loop();
  bool connected();

  // hooks from the client
  void publishState();
  void publishSys();
  void publishConfig(const String& block);
  void publishBle(bool up);
  void publishLog(const String& level, const String& msg);

 private:
  void connect();
  void onMessage(const String& topic, const String& payload);
  void discovery();
  void pub(const String& sub, const String& payload, bool retain = true);
  void result(const String& json);
  String t(const String& sub) const { return base_ + "/" + sub; }

  ggs::Client& c_;
  ggs::Commands& cmd_;
  String base_;
  uint32_t lastTry_ = 0, lastDisc_ = 0, lastNtpSync_ = 0;
  String announced_;   // signature of modules announced via discovery
  bool timeSynced_ = false;
};
