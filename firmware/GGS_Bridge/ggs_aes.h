// ggs_aes.h – compact AES-128-CBC with PKCS#7 for GGS protocol v2 (no mbedTLS dependency).
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <vector>

namespace ggs {

// Static AES-128 key/IV per Spider Farmer product code, shipped in the vendor app.
// Publicly documented by github.com/matthias1232/spider-farmer-homeassistant (firmware/ggs/main/ggs_ble.c);
// the pcode-1004 pair was verified independently against captured app traffic and live on firmware 3.11.
// Product-wide constants (identical on every device), not per-user secrets.
struct ProductKey { uint16_t pcode; const char* key; const char* iv; };
extern const ProductKey kProductKeys[];
extern const size_t kProductKeyCount;
static constexpr uint16_t kGgsPcode = 1004;
const ProductKey* productKey(uint16_t pcode);   // nullptr if unknown

std::vector<uint8_t> aesCbcEncrypt(const uint8_t key[16], const uint8_t iv[16], const uint8_t* data, size_t len);
// false on bad length or padding
bool aesCbcDecrypt(const uint8_t key[16], const uint8_t iv[16], const uint8_t* data, size_t len, std::vector<uint8_t>& out);

}  // namespace ggs
