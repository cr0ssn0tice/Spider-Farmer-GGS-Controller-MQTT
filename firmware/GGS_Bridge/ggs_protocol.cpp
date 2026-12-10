#include "ggs_protocol.h"

namespace ggs {

uint16_t crc16modbus(const uint8_t* d, size_t n, uint16_t crc) {
  for (size_t i = 0; i < n; i++) {
    crc ^= d[i];
    for (int b = 0; b < 8; b++) crc = (crc & 1) ? (crc >> 1) ^ 0xA001 : (crc >> 1);
  }
  return crc;
}

static inline void be16(uint8_t* p, uint16_t v) { p[0] = v >> 8; p[1] = v; }
static inline void be32(uint8_t* p, uint32_t v) { p[0] = v >> 24; p[1] = v >> 16; p[2] = v >> 8; p[3] = v; }
static inline uint16_t rd16(const uint8_t* p) { return (uint16_t(p[0]) << 8) | p[1]; }
static inline uint32_t rd32(const uint8_t* p) { return (uint32_t(p[0]) << 24) | (uint32_t(p[1]) << 16) | (uint32_t(p[2]) << 8) | p[3]; }

std::vector<std::vector<uint8_t>> buildFrames(const String& json, size_t chunk, uint16_t version, uint16_t pcode) {
  std::vector<std::vector<uint8_t>> out;
  const uint8_t* msg = reinterpret_cast<const uint8_t*>(json.c_str());
  size_t len = json.length();
  std::vector<uint8_t> cipher;
  if (version == 2) {
    const ProductKey* k = productKey(pcode);
    if (!k) k = productKey(kGgsPcode);
    cipher = aesCbcEncrypt(reinterpret_cast<const uint8_t*>(k->key), reinterpret_cast<const uint8_t*>(k->iv), msg, len);
    msg = cipher.data();
    len = cipher.size();
  } else {
    version = 1;
  }
  const uint16_t msgCrc = crc16modbus(msg, len);
  if (chunk == 0) chunk = 150;
  for (size_t off = 0; off < len; off += chunk) {
    const size_t n = std::min(chunk, len - off);
    std::vector<uint8_t> f(kHeader + n + 2);
    be16(&f[0], 0xAAAA);
    be16(&f[2], 0x0003);
    be16(&f[4], uint16_t(f.size() - 8));
    be16(&f[6], version);
    be16(&f[8], msgCrc);
    be32(&f[10], uint32_t(len));
    be32(&f[14], uint32_t(off));
    be16(&f[18], uint16_t(n));
    memcpy(&f[kHeader], msg + off, n);
    be16(&f[kHeader + n], crc16modbus(f.data(), kHeader + n));
    out.push_back(std::move(f));
  }
  return out;
}

void Reassembler::reset() { buf_.clear(); groups_.clear(); }

void Reassembler::feed(const uint8_t* data, size_t len) {
  buf_.insert(buf_.end(), data, data + len);
  if (buf_.size() > kMaxMessage * 2) buf_.erase(buf_.begin(), buf_.end() - kMaxMessage);
  process();
  const uint32_t now = millis();
  for (size_t i = 0; i < groups_.size();) {
    if (now - groups_[i].t > 30000) groups_.erase(groups_.begin() + i); else i++;
  }
}

// returns index after the closing brace of a complete JSON value at buf[0], or 0 if incomplete
static size_t jsonEnd(const std::vector<uint8_t>& b) {
  int depth = 0; bool str = false, esc = false;
  for (size_t i = 0; i < b.size(); i++) {
    const uint8_t c = b[i];
    if (str) { if (esc) esc = false; else if (c == '\\') esc = true; else if (c == '"') str = false; continue; }
    if (c == '"') str = true;
    else if (c == '{' || c == '[') depth++;
    else if (c == '}' || c == ']') { if (--depth == 0) return i + 1; }
  }
  return 0;
}

void Reassembler::process() {
  for (;;) {
    if (buf_.empty()) return;
    if (buf_[0] == '{') {                                   // bare JSON reply
      const size_t end = jsonEnd(buf_);
      if (!end) { if (buf_.size() > kMaxMessage) buf_.clear(); return; }
      String s; s.reserve(end);
      for (size_t i = 0; i < end; i++) s += char(buf_[i]);
      buf_.erase(buf_.begin(), buf_.begin() + end);
      handler_(0, s);
      continue;
    }
    size_t start = SIZE_MAX;
    for (size_t i = 0; i + 1 < buf_.size(); i++) if (buf_[i] == 0xAA && buf_[i + 1] == 0xAA) { start = i; break; }
    if (start == SIZE_MAX) { if (buf_.size() > 1) buf_.erase(buf_.begin(), buf_.end() - 1); return; }
    if (start > 0) { buf_.erase(buf_.begin(), buf_.begin() + start); continue; }
    if (buf_.size() < kHeader) return;
    const size_t total = size_t(rd16(&buf_[4])) + 8;
    if (total < kHeader + 2 || total > 4096) { buf_.erase(buf_.begin(), buf_.begin() + 2); continue; }
    if (buf_.size() < total) return;
    std::vector<uint8_t> fr(buf_.begin(), buf_.begin() + total);
    buf_.erase(buf_.begin(), buf_.begin() + total);
    if (crc16modbus(fr.data(), total - 2) != rd16(&fr[total - 2])) { crcErrors++; continue; }
    frames++;
    const uint16_t ver = rd16(&fr[6]), mcrc = rd16(&fr[8]);
    const uint32_t mlen = rd32(&fr[10]), off = rd32(&fr[14]);
    const uint16_t clen = rd16(&fr[18]);
    if (mlen > kMaxMessage || off + clen > mlen || kHeader + clen + 2 != total) { crcErrors++; continue; }
    Group* g = nullptr;
    for (auto& x : groups_) if (x.version == ver && x.crc == mcrc && x.len == mlen) { g = &x; break; }
    if (!g) {
      groups_.push_back(Group{ver, mcrc, mlen, 0, uint32_t(millis()), std::vector<uint8_t>(mlen), {}});
      g = &groups_.back();
    }
    bool seen = false;
    for (auto o : g->offs) if (o == off) { seen = true; break; }
    if (!seen) { memcpy(g->data.data() + off, &fr[kHeader], clen); g->offs.push_back(off); g->got += clen; }
    if (g->got >= g->len) {
      Group done = std::move(*g);
      groups_.erase(groups_.begin() + (g - groups_.data()));
      if (crc16modbus(done.data.data(), done.len) != done.crc) { crcErrors++; continue; }
      if (done.version == 2) {
        encrypted++;
        std::vector<uint8_t> pt;
        bool ok = false;
        const ProductKey* first = productKey(pcode);
        for (size_t i = 0; i <= kProductKeyCount && !ok; i++) {
          const ProductKey* k = i == 0 ? first : &kProductKeys[i - 1];
          if (!k || (i > 0 && k == first)) continue;
          ok = aesCbcDecrypt(reinterpret_cast<const uint8_t*>(k->key), reinterpret_cast<const uint8_t*>(k->iv),
                             done.data.data(), done.len, pt) && !pt.empty() && (pt[0] == '{' || pt[0] == '[');
          if (ok) pcode = k->pcode;
        }
        if (!ok) { undecryptable++; handler_(2, String()); continue; }
        String s; s.reserve(pt.size());
        for (auto c : pt) s += char(c);
        handler_(2, s);
        continue;
      }
      if (done.version != 1) { handler_(done.version, String()); continue; }
      String s; s.reserve(done.len);
      for (auto c : done.data) s += char(c);
      handler_(1, s);
    }
  }
}

bool isBlockedMethod(const String& method) {
  static const char* frag[] = {"ota", "upgrade", "update_fw", "reset", "factory", "bind", "pair", "wifi",
                               "netcfg", "activate", "debug", "erase", "format", "clear", "reboot"};
  String m = method; m.toLowerCase();
  if (method == "setDevActive" || method == "setDevDeactive") return true;
  for (auto f : frag) if (m.indexOf(f) >= 0) return true;
  return false;
}

}  // namespace ggs
