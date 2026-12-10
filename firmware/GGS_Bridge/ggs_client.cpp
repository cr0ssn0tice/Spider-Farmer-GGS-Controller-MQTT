#include "ggs_client.h"
#include <sys/time.h>

namespace ggs {

static const NimBLEUUID kService((uint16_t)0x00FF);
static const NimBLEUUID kNotify((uint16_t)0xFF01);
static const NimBLEUUID kWrite((uint16_t)0xFF02);

struct RxChunk { uint16_t len; uint8_t data[244]; };
static Client* g_client = nullptr;

class ClientCb : public NimBLEClientCallbacks {
  void onDisconnect(NimBLEClient*, int reason) override { if (g_client) g_client->_onDisconnect(); }
};
static ClientCb g_clientCb;

static void notifyCb(NimBLERemoteCharacteristic*, uint8_t* data, size_t len, bool) {
  if (g_client) g_client->_onNotify(data, len);
}

void Client::begin(const ClientConfig& cfg) {
  cfg_ = cfg;
  version_ = cfg.proto == 1 ? 1 : 2;
  g_client = this;
  rxq_ = xQueueCreate(64, sizeof(RxChunk));
  NimBLEDevice::init("");
  NimBLEDevice::setMTU(247);
  NimBLEDevice::setPower(9);
  config.to<JsonObject>();
}

// runs in the NimBLE host task: only copy bytes into the queue
void Client::_onNotify(const uint8_t* d, size_t n) {
  while (n) {
    RxChunk c; c.len = std::min<size_t>(n, sizeof(c.data));
    memcpy(c.data, d, c.len);
    xQueueSend(rxq_, &c, 0);
    d += c.len; n -= c.len;
  }
}
void Client::_onDisconnect() { lost_ = true; }

void Client::setEnabled(bool on) {
  enabled_ = on;
  if (!on && cli_ && cli_->isConnected()) cli_->disconnect();
  log("info", on ? "BLE link enabled" : "BLE link released (controller free for the app)");
}
void Client::pauseFor(uint32_t ms) {
  pauseUntil_ = millis() + ms;
  if (cli_ && cli_->isConnected()) cli_->disconnect();
  log("info", "BLE link paused for " + String(ms / 1000) + " s");
}

bool Client::connectNow() {
  NimBLEAddress addr;
  bool found = false;
  if (cfg_.address.length()) {
    addr = NimBLEAddress(std::string(cfg_.address.c_str()), BLE_ADDR_PUBLIC);
    found = true;
  } else {
    NimBLEScan* scan = NimBLEDevice::getScan();
    scan->setActiveScan(true);
    scan->setInterval(97); scan->setWindow(67);
    NimBLEScanResults res = scan->getResults(6000, false);
    for (int i = 0; i < res.getCount(); i++) {
      const NimBLEAdvertisedDevice* dev = res.getDevice(i);
      String name = dev->getName().c_str();
      if ((name.length() && name.startsWith(cfg_.namePrefix)) || dev->isAdvertisingService(kService)) {
        addr = dev->getAddress(); peerName_ = name; rssi_ = dev->getRSSI(); found = true; break;
      }
    }
    scan->clearResults();
  }
  if (!found) { log("warn", "controller not found (is the phone app connected? only one BLE link is possible)"); return false; }

  if (!cli_) { cli_ = NimBLEDevice::createClient(); cli_->setClientCallbacks(&g_clientCb, false); cli_->setConnectTimeout(8000); }
  if (!cli_->connect(addr)) { log("warn", "BLE connect failed"); return false; }
  NimBLERemoteService* svc = cli_->getService(kService);
  if (!svc) { log("err", "service 0x00FF missing"); cli_->disconnect(); return false; }
  rx_ = svc->getCharacteristic(kNotify);
  tx_ = svc->getCharacteristic(kWrite);
  if (!rx_ || !tx_ || !rx_->canNotify()) { log("err", "characteristics FF01/FF02 missing"); cli_->disconnect(); return false; }
  if (!rx_->subscribe(true, notifyCb, true)) { log("err", "subscribe failed"); cli_->disconnect(); return false; }
  const uint16_t mtu = cli_->getMTU();
  cfg_.chunk = std::min<uint16_t>(cfg_.chunk, mtu > 3 + kHeader + 2 ? mtu - 3 - kHeader - 2 : 20);
  reasm_.reset();
  connected_ = true; lost_ = false; backoff_ = 3000;
  log("ok", "connected to " + (peerName_.length() ? peerName_ : String("controller")) + ", MTU " + mtu + ", chunk " + cfg_.chunk);
  if (onConnection) onConnection(true);
  refreshAll();
  return true;
}

void Client::loop() {
  RxChunk c;
  while (rxq_ && xQueueReceive(rxq_, &c, 0) == pdTRUE) reasm_.feed(c.data, c.len);

  if (lost_ && connected_) {
    connected_ = false; lost_ = false; tx_ = rx_ = nullptr;
    if (inflight_) { auto r = std::move(inflight_); if (r->cb) r->cb(false, nullptr, "disconnected"); }
    while (!queue_.empty()) { auto r = std::move(queue_.front()); queue_.pop_front(); if (r.cb) r.cb(false, nullptr, "disconnected"); }
    log("warn", "BLE disconnected");
    if (onConnection) onConnection(false);
  }

  const uint32_t now = millis();
  if (!connected_) {
    if (!enabled_ || (pauseUntil_ && int32_t(pauseUntil_ - now) > 0)) return;
    if (now - lastTry_ >= backoff_) {
      lastTry_ = now;
      if (!connectNow()) backoff_ = std::min<uint32_t>(backoff_ * 2, 60000);
      lastTry_ = millis();
    }
    return;
  }

  if (inflight_ && int32_t(now - inflight_->deadline) > 0) {
    auto r = std::move(inflight_);
    if (fallback("no reply to " + r->method)) {
      queue_.push_front(std::move(*r));          // retry the same request with the other encoding
    } else {
      log("warn", "timeout: " + r->method);
      if (r->cb) r->cb(false, nullptr, "timeout");
    }
  }
  if (now - lastPoll_ >= cfg_.pollMs && queue_.size() < 4) {
    lastPoll_ = now;
    request("getDevSta", JsonVariantConst(), nullptr);
  }
  pump();
}

String Client::nextMsgId() {
  struct timeval tv; gettimeofday(&tv, nullptr);
  uint64_t id = (tv.tv_sec > 1600000000) ? uint64_t(tv.tv_sec) * 1000 + tv.tv_usec / 1000 : 1700000000000ULL + millis();
  if (id <= lastId_) id = lastId_ + 1;
  lastId_ = id;
  char b[24]; snprintf(b, sizeof b, "%llu", (unsigned long long)id);
  return b;
}

void Client::request(const String& method, JsonVariantConst params, ReplyCb cb, uint32_t timeoutMs) {
  if (isBlockedMethod(method)) { if (cb) cb(false, nullptr, "method blocked: " + method); return; }
  if (!connected_) { if (cb) cb(false, nullptr, "not connected"); return; }
  Req r; r.method = method; r.cb = std::move(cb); r.timeout = timeoutMs;
  if (!params.isNull()) { r.params = std::make_shared<JsonDocument>(); r.params->set(params); }
  queue_.push_back(std::move(r));
  pump();
}

void Client::pump() {
  if (inflight_ || queue_.empty() || !connected_ || !tx_) return;
  if (queue_.front().method.startsWith("set") && millis() - lastSet_ < 1000) return;  // max 1 write per second
  inflight_.reset(new Req(std::move(queue_.front())));
  queue_.pop_front();
  Req& r = *inflight_;
  if (r.method.startsWith("set")) lastSet_ = millis();
  JsonDocument msg;
  msg["method"] = r.method;
  r.msgId = nextMsgId();
  msg["msgId"] = r.msgId;
  msg["pid"] = pid_;
  msg["uid"] = uid_;
  if (version_ == 2) msg["pcode"] = reasm_.pcode;
  if (r.params) msg["params"] = r.params->as<JsonVariantConst>();
  String js; serializeJson(msg, js);
  for (auto& f : buildFrames(js, cfg_.chunk, version_, reasm_.pcode)) {
    if (!tx_->writeValue(f.data(), f.size(), true)) {
      auto rr = std::move(inflight_);
      log("err", "write failed: " + rr->method);
      if (rr->cb) rr->cb(false, nullptr, "write failed");
      return;
    }
  }
  r.deadline = millis() + r.timeout;
}

void Client::onMessage(uint16_t ver, const String& text) {
  if (!text.length()) { log("warn", "v" + String(ver) + " message could not be decrypted"); return; }
  auto doc = std::make_shared<JsonDocument>();
  if (deserializeJson(*doc, text)) { log("warn", "unparsable message"); return; }
  JsonObject o = doc->as<JsonObject>();
  if (o["pid"].is<const char*>()) pid_ = o["pid"].as<const char*>();
  if (o["uid"].is<const char*>()) uid_ = o["uid"].as<const char*>();
  else if (o["uid"].is<long>()) uid_ = String(o["uid"].as<long>());
  const String method = o["method"] | "";
  if (method == "getDevSta" && o["data"].is<JsonObject>()) {
    devsta.set(o["data"]); lastDevsta = millis();
    if (onDevsta) onDevsta();
  } else if (method == "getSysSta" && o["data"]["sys"].is<JsonObject>()) {
    sys.set(o["data"]["sys"]);
    if (onSys) onSys();
  }
  const String id = o["msgId"].is<const char*>() ? String(o["msgId"].as<const char*>()) : String(o["msgId"].as<unsigned long long>());
  if (inflight_ && id == inflight_->msgId) {
    auto r = std::move(inflight_);
    const int code = o["code"] | 200;
    if (r->cb) r->cb(code == 200, doc, code == 200 ? String() : String("code ") + code);
    pump();
  }
}

// ------------------------------------------------------------------ paths and safe write
std::vector<String> Client::splitPath(const String& dotted) {
  std::vector<String> out; int s = 0;
  for (int i = 0; i <= (int)dotted.length(); i++) {
    if (i == (int)dotted.length() || dotted[i] == '.' || dotted[i] == '/') { if (i > s) out.push_back(dotted.substring(s, i)); s = i + 1; }
  }
  return out;
}

std::vector<String> Client::blockOf(const std::vector<String>& p) {
  if (p.empty()) return {};
  if ((p[0] == "device" || p[0] == "outlet") && p.size() >= 2) return {p[0], p[1]};
  return {p[0]};
}

static void storeBlock(JsonDocument& config, const std::vector<String>& kp, JsonVariantConst v) {
  JsonVariant node = config.as<JsonVariant>();
  for (size_t i = 0; i + 1 < kp.size(); i++) {
    if (!node[kp[i]].is<JsonObject>()) node[kp[i]].to<JsonObject>();
    node = node[kp[i]];
  }
  node[kp.back()].set(v);
}

static String joinPath(const std::vector<String>& kp) { String s; for (auto& k : kp) { if (s.length()) s += '.'; s += k; } return s; }

bool Client::fallback(const String& why) {
  if (cfg_.proto != 0 || fellBack_) return false;
  fellBack_ = true;
  version_ = 3 - version_;
  log("warn", "switching to protocol v" + String(version_) + ": " + why);
  return true;
}

void Client::updateBlock(const std::vector<String>& keyPath, MutateFn mutate, ReplyCb cb, bool createIfEmpty) {
  if (keyPath.empty()) { if (cb) cb(false, nullptr, "empty keyPath"); return; }
  const String name = keyPath.back();
  JsonDocument p; JsonArray kp = p["keyPath"].to<JsonArray>(); for (auto& k : keyPath) kp.add(k);
  request("getConfigField", p.as<JsonVariantConst>(), [this, keyPath, name, mutate, cb, createIfEmpty](bool ok, Doc cur, const String& err) {
    if (!ok) { if (cb) cb(false, nullptr, "read failed: " + err); return; }
    JsonVariantConst blk = (*cur)["data"][name];
    if (!blk.is<JsonObject>() || (blk.as<JsonObjectConst>().size() == 0 && !createIfEmpty)) {
      if (cb) cb(false, nullptr, "block " + joinPath(keyPath) + " is empty on the controller (module not connected?)");
      return;
    }
    auto next = std::make_shared<JsonDocument>();
    (*next).set(blk);
    if (!(*next).is<JsonObject>()) (*next).to<JsonObject>();
    mutate((*next).as<JsonObject>());
    String a, b; serializeJson(blk, a); serializeJson(*next, b);
    if (a == b) { storeBlock(config, keyPath, blk); if (cb) cb(true, cur, "unchanged"); return; }
    JsonDocument sp; JsonArray k2 = sp["keyPath"].to<JsonArray>(); for (auto& k : keyPath) k2.add(k);
    sp[name] = next->as<JsonVariantConst>();
    request("setConfigField", sp.as<JsonVariantConst>(), [this, keyPath, name, next, cb, mutate, createIfEmpty](bool ok, Doc, const String& err) {
      if (!ok) { if (cb) cb(false, nullptr, "write failed: " + err); return; }
      JsonDocument rp; JsonArray k3 = rp["keyPath"].to<JsonArray>(); for (auto& k : keyPath) k3.add(k);
      request("getConfigField", rp.as<JsonVariantConst>(), [this, keyPath, name, next, cb, mutate, createIfEmpty](bool ok, Doc back, const String& err) {
        if (!ok) { if (cb) cb(false, nullptr, "readback failed: " + err); return; }
        JsonVariantConst got = (*back)["data"][name];
        String want, have; serializeJson(*next, want); serializeJson(got, have);
        storeBlock(config, keyPath, got);
        if (onConfig) onConfig(joinPath(keyPath));
        const bool same = want == have;
        if (!same && fallback("write " + joinPath(keyPath) + " was not applied")) {
          updateBlock(keyPath, mutate, cb, createIfEmpty);   // once more with the other encoding
          return;
        }
        log(same ? "ok" : "warn", "write " + joinPath(keyPath) + (same ? " confirmed" : " NOT confirmed by readback"));
        if (cb) cb(same, back, same ? String() : String("readback differs"));
      });
    });
  });
}

static bool setByPath(JsonVariant root, const std::vector<String>& rel, JsonVariantConst value) {
  JsonVariant node = root;
  for (size_t i = 0; i < rel.size(); i++) {
    const String& k = rel[i];
    const bool last = i + 1 == rel.size();
    const bool idx = k.length() && isDigit(k[0]);
    if (idx) {
      if (!node.is<JsonArray>()) return false;
      size_t n = k.toInt();
      if (n >= node.size()) return false;
      if (last) { node[n].set(value); return true; }
      node = node[n];
    } else {
      if (last) { node[k].set(value); return true; }
      if (!node[k].is<JsonObject>() && !node[k].is<JsonArray>()) node[k].to<JsonObject>();
      node = node[k];
    }
  }
  return false;
}

void Client::setPath(const String& dotted, JsonVariantConst value, ReplyCb cb) {
  auto p = splitPath(dotted);
  auto blk = blockOf(p);
  if (blk.empty() || p.size() <= blk.size()) {
    // whole block given
    if (!value.is<JsonObjectConst>()) { if (cb) cb(false, nullptr, "path must point inside a block (e.g. device.fan.mLevel)"); return; }
    auto v = std::make_shared<JsonDocument>(); v->set(value);
    updateBlock(blk, [v](JsonObject b) { b.clear(); for (auto kv : v->as<JsonObjectConst>()) b[kv.key()] = kv.value(); }, cb, true);
    return;
  }
  std::vector<String> rel(p.begin() + blk.size(), p.end());
  auto v = std::make_shared<JsonDocument>(); v->set(value);
  updateBlock(blk, [rel, v](JsonObject b) { setByPath(b, rel, v->as<JsonVariantConst>()); }, cb, blk[0] == "outlet");
}

void Client::getPath(const String& dotted, ReplyCb cb) {
  auto p = splitPath(dotted);
  JsonDocument q; JsonArray kp = q["keyPath"].to<JsonArray>();
  for (auto& k : p) { if (k.length() && isDigit(k[0])) break; kp.add(k); }  // list index not supported by device
  request("getConfigField", q.as<JsonVariantConst>(), cb);
}

void Client::refreshAll() {
  request("getDevSta", JsonVariantConst(), nullptr);
  request("getSysSta", JsonVariantConst(), nullptr);
  for (const char* top : {"device", "alarm", "target", "system", "outlet"}) {
    String t = top;
    JsonDocument q; q["keyPath"].to<JsonArray>().add(t);
    request("getConfigField", q.as<JsonVariantConst>(), [this, t](bool ok, Doc d, const String&) {
      if (!ok || !(*d)["data"][t].is<JsonObject>()) return;
      config[t].set((*d)["data"][t]);
      if (t == "device" || t == "outlet") { for (auto kv : config[t].as<JsonObject>()) if (onConfig) onConfig(t + "." + kv.key().c_str()); }
      else if (onConfig) onConfig(t);
    });
  }
}

void Client::syncTime(uint32_t utc, const String& tzName, const String& tzPosix, ReplyCb cb) {
  JsonDocument p;
  p["timezone"] = tzName; p["TZ"] = tzPosix; p["UTC"] = utc; p["gmtoff"] = 0;
  request("setDevTimezone", p.as<JsonVariantConst>(), [this, cb](bool ok, Doc d, const String& e) {
    request("getSysSta", JsonVariantConst(), nullptr);
    if (cb) cb(ok, d, e);
  });
}

}  // namespace ggs
