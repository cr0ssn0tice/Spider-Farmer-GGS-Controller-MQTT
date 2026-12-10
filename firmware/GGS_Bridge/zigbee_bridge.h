// zigbee_bridge.h – Zigbee 3.0 end device (ESP32-C6 802.15.4 radio) exposing the GGS controller.
//
// Endpoints (see docs/ZIGBEE.md and zigbee/zigbee2mqtt/ggs_bridge.mjs):
//   10 temperature + humidity     11 VPD (analog in)        12 CO2            13 PPFD (analog in)
//   14 soil temp (analog in)      15 soil moisture          16 soil EC        17 daytime (binary in)
//   20 light (dimmable light)     21 light2 (dimmable light)
//   22 clip fan level 0-10 (analog out)   23 inline fan 0-100 % (analog out)   24 humidifier 0-10 (analog out)
//   25 dehumidifier (on/off)      26 heater (on/off)        30-39 outlets 1-10 (on/off)
//   40 GGS tunnel: manufacturer cluster 0xFC00 – any text command of the bridge (get/set/raw/…), chunked
#pragma once
#include "ggs_commands.h"

class ZigbeeBridge {
 public:
  ZigbeeBridge(ggs::Client& c, ggs::Commands& cmd) : c_(c), cmd_(cmd) {}
  void begin();
  void loop();
  bool connected();
  void leave();
  void onBle(bool up);
  void publishState();
  void publishConfig(const String& block);

 private:
  ggs::Client& c_;
  ggs::Commands& cmd_;
  uint32_t lastTime_ = 0;
};
