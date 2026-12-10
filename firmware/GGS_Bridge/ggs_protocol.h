// ggs_protocol.h – Spider Farmer GGS BLE framing (v1 plaintext JSON, v2 AES-128-CBC JSON).
//
// Frame layout (all integers big endian):
//   off  size  field
//   0    2     magic 0xAAAA
//   2    2     type  0x0003
//   4    2     len   = frame_length - 8
//   6    2     version (1 = plaintext JSON, 2 = AES-128-CBC/PKCS#7 with the static product key, see ggs_aes.h)
//   8    2     CRC16/Modbus over the WHOLE payload (all chunks; for v2 the ciphertext)
//   10   4     total message length
//   14   4     offset of this chunk
//   18   2     chunk length
//   20   n     chunk bytes
//   20+n 2     CRC16/Modbus over bytes [0, 20+n)
//
// Replies arrive as notifications; frames may be split across or joined within notifications.
// Some replies are plain JSON without a frame. Both are handled by Reassembler.
#pragma once
#include <Arduino.h>
#include <vector>
#include <functional>
#include "ggs_aes.h"

namespace ggs {

static constexpr size_t kHeader = 20;
static constexpr size_t kMaxMessage = 16384;   // getConfigFile is ~6 KB

uint16_t crc16modbus(const uint8_t* data, size_t len, uint16_t crc = 0xFFFF);

// Splits a JSON message into frames of at most `chunk` payload bytes; version 2 encrypts it first.
// Keep header+chunk+2 below the negotiated ATT MTU-3 (device ignores prepared/long writes).
std::vector<std::vector<uint8_t>> buildFrames(const String& json, size_t chunk = 150, uint16_t version = 1,
                                              uint16_t pcode = kGgsPcode);

class Reassembler {
 public:
  using Handler = std::function<void(uint16_t version, const String& text)>;
  explicit Reassembler(Handler h) : handler_(std::move(h)) {}
  void feed(const uint8_t* data, size_t len);
  void reset();
  uint32_t frames = 0, crcErrors = 0, encrypted = 0, undecryptable = 0;
  uint16_t pcode = kGgsPcode;   // key that last decrypted a v2 message

 private:
  struct Group { uint16_t version; uint16_t crc; uint32_t len; uint32_t got; uint32_t t; std::vector<uint8_t> data; std::vector<uint32_t> offs; };
  void process();
  Handler handler_;
  std::vector<uint8_t> buf_;
  std::vector<Group> groups_;
};

// Methods the bridge never forwards (OTA, reset, pairing, Wi-Fi provisioning, debug, erase …).
bool isBlockedMethod(const String& method);

}  // namespace ggs
