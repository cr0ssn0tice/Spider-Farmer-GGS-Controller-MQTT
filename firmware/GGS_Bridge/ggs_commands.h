// ggs_commands.h – one command layer for MQTT, Zigbee tunnel and the serial console.
//
// Text commands (case-insensitive keywords):
//   power  <module> on|off          module: light light2 fan blower humidifier dehumidifier heater
//   level  <module> <n>             light 0-100 %, fan 1-10, blower 25-100 %, humidifier/dehumidifier/heater 0-10
//   mode   <module> <code>|auto     see docs/COMMANDS.md for the mode codes
//   outlet <1-10> on|off|mode <n>
//   set    <dotted.path> <json>     e.g.  set target.temp.targetDay 25.5   set device.fan.shakeLevel 6
//   get    <dotted.path>            config path, or state.<path> / sys.<path> from the cache
//   time   [unix_utc]               sync controller clock (uses bridge time if omitted)
//   refresh                         re-read state, system and configuration
//   raw    {"method":...,"params":...}   any non-blocked method
//   ble    on|off|pause <minutes>    release the single BLE link for the phone app
#pragma once
#include "ggs_client.h"

namespace ggs {

struct ModuleInfo { const char* key; const char* name; int minLevel; int maxLevel; bool dimmable; };
extern const ModuleInfo kModules[];
extern const size_t kModuleCount;
const ModuleInfo* findModule(const String& key);

using ResultCb = std::function<void(bool ok, const String& json)>;  // json: {"ok":..,"cmd":..,"result"|"error":..}

class Commands {
 public:
  explicit Commands(Client& c) : c_(c) {}
  void run(const String& line, ResultCb cb);

  // typed helpers (used by MQTT/Zigbee endpoints)
  void power(const String& module, bool on, ResultCb cb);
  void level(const String& module, int level, ResultCb cb);   // level 0 = off
  void mode(const String& module, int code, ResultCb cb);     // -1 = back to last automatic mode
  void outlet(int n, bool on, ResultCb cb);
  void outletMode(int n, int code, ResultCb cb);
  void timeSync(uint32_t utc, ResultCb cb);

  // live status of a module from getDevSta: on, level, mode
  bool statusOn(const String& module) const;
  int statusLevel(const String& module) const;
  int statusMode(const String& module) const;
  bool present(const String& module) const;

  String tzName = "Europe/Berlin";
  String tzPosix = "CET-1CEST,M3.5.0,M10.5.0/3";

 private:
  static String result(bool ok, const String& cmd, const String& payload, bool isJson);
  ReplyCb wrap(const String& cmd, ResultCb cb);
  Client& c_;
};

}  // namespace ggs
