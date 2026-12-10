// ggs_client.h – BLE central for the Spider Farmer GGS controller (SF-GGS-CB) on ESP32 (NimBLE).
//
// - finds the controller by name prefix (or optional fixed address – never required)
// - one request in flight, replies matched by msgId, write commands throttled to 1/s
// - SAFE WRITE: the controller REPLACES a whole config block on setConfigField, so every change is
//   read block -> modify -> write full block -> read back and compare.
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include <NimBLEDevice.h>
#include <deque>
#include <memory>
#include <functional>
#include "ggs_protocol.h"

namespace ggs {

using Doc = std::shared_ptr<JsonDocument>;
using ReplyCb = std::function<void(bool ok, Doc reply, const String& err)>;
using MutateFn = std::function<void(JsonObject block)>;

struct ClientConfig {
  String namePrefix = "SF-GGS-CB";
  String address;            // optional "aa:bb:cc:dd:ee:ff"; empty = discover by name
  uint32_t pollMs = 10000;   // getDevSta interval
  uint16_t chunk = 150;      // max payload bytes per frame
  uint8_t proto = 0;         // 0 auto (v2 like the vendor app, v1 fallback), 1 = v1 plaintext only, 2 = v2 AES only
};

class Client {
 public:
  void begin(const ClientConfig& cfg);
  void loop();

  bool connected() const { return connected_; }
  bool enabled() const { return enabled_; }
  uint16_t protocolVersion() const { return version_; }
  void setEnabled(bool on);                 // release the controller for the phone app (single BLE link!)
  void pauseFor(uint32_t ms);               // temporary release
  String peerName() const { return peerName_; }
  int rssi() const { return rssi_; }

  // raw request; params may be null
  void request(const String& method, JsonVariantConst params, ReplyCb cb, uint32_t timeoutMs = 12000);
  // read-modify-write of one config block, e.g. {"device","fan"} or {"target"}
  void updateBlock(const std::vector<String>& keyPath, MutateFn mutate, ReplyCb cb, bool createIfEmpty = false);
  // set a leaf by dotted path, e.g. "device.fan.shakeLevel" = 6 or "target.temp.targetDay" = 25.5
  void setPath(const String& dotted, JsonVariantConst value, ReplyCb cb);
  void getPath(const String& dotted, ReplyCb cb);
  void refreshAll();                        // devsta + sys + config blocks
  void syncTime(uint32_t utc, const String& tzName, const String& tzPosix, ReplyCb cb);

  // caches (valid after the first successful reads)
  JsonDocument devsta;    // getDevSta.data
  JsonDocument sys;       // getSysSta.data.sys
  JsonDocument config;    // {device:{...}, alarm:{...}, target:{...}, system:{...}, outlet:{...}}
  uint32_t lastDevsta = 0;

  // events
  std::function<void(bool)> onConnection;
  std::function<void()> onDevsta;
  std::function<void()> onSys;
  std::function<void(const String& block)> onConfig;  // "device.fan", "alarm", …
  std::function<void(const String& level, const String& msg)> onLog;

  static std::vector<String> splitPath(const String& dotted);
  static std::vector<String> blockOf(const std::vector<String>& path);  // config block that contains path

  // used by NimBLE callbacks
  void _onNotify(const uint8_t* d, size_t n);
  void _onDisconnect();

 private:
  struct Req { String method; Doc params; ReplyCb cb; uint32_t timeout; String msgId; uint32_t deadline = 0; };
  bool connectNow();
  bool fallback(const String& why);   // auto mode: switch v2<->v1 once
  uint16_t version_ = 2;
  bool fellBack_ = false;
  void onMessage(uint16_t ver, const String& text);
  void pump();
  void log(const char* lvl, const String& m) { if (onLog) onLog(lvl, m); }
  String nextMsgId();

  ClientConfig cfg_;
  NimBLEClient* cli_ = nullptr;
  NimBLERemoteCharacteristic* tx_ = nullptr;
  NimBLERemoteCharacteristic* rx_ = nullptr;
  Reassembler reasm_{[this](uint16_t v, const String& t) { onMessage(v, t); }};
  QueueHandle_t rxq_ = nullptr;
  std::deque<Req> queue_;
  std::unique_ptr<Req> inflight_;
  volatile bool connected_ = false;
  volatile bool lost_ = false;
  bool enabled_ = true;
  uint32_t pauseUntil_ = 0, lastTry_ = 0, lastPoll_ = 0, lastSet_ = 0, backoff_ = 3000;
  uint64_t lastId_ = 0;
  String pid_, uid_, peerName_;
  int rssi_ = 0;
};

}  // namespace ggs
