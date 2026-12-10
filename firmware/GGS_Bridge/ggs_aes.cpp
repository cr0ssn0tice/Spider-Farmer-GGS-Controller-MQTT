#include "ggs_aes.h"
#include <string.h>

namespace ggs {

const ProductKey kProductKeys[] = {
    {1004, "iVi6D24KxbrvXUuO", "RnWokNEvKW6LcWJg"},   // GGS controller (SF-GGS-CB)
    {1002, "mKli62mtym9j6Odi", "h411AfTnVVusvsjE"},
    {1003, "lVIlATSlxaS1btfd", "84Rf7SUkinfvxNlc"},
    {1005, "BkJu61kLt3afuogT", "2AKVNUbU4mvU3Elt"},
    {1007, "FIUz0N1xrmaaso61", "75YdgtITdMfiyS5x"},
    {1008, "v04Y436txRWeHd6w", "2pci13UbdjPR1blE"},
    {0, "bt3MSw3YDM0gRdEP", "J4G0M9dX1f1v3fXr"},
};
const size_t kProductKeyCount = sizeof(kProductKeys) / sizeof(kProductKeys[0]);

const ProductKey* productKey(uint16_t pcode) {
  for (size_t i = 0; i < kProductKeyCount; i++)
    if (kProductKeys[i].pcode == pcode) return &kProductKeys[i];
  return nullptr;
}

namespace {

uint8_t sbox[256], inv[256];
bool ready = false;

inline uint8_t xt(uint8_t a) { return (a & 0x80) ? uint8_t((a << 1) ^ 0x1B) : uint8_t(a << 1); }
inline uint8_t rotl(uint8_t x, int s) { return uint8_t((x << s) | (x >> (8 - s))); }
uint8_t mul(uint8_t a, uint8_t b) {
  uint8_t r = 0;
  while (b) { if (b & 1) r ^= a; a = xt(a); b >>= 1; }
  return r;
}

void init() {
  if (ready) return;
  uint8_t p = 1, q = 1;
  do {
    p = p ^ uint8_t(p << 1) ^ ((p & 0x80) ? 0x1B : 0);
    q ^= q << 1; q ^= q << 2; q ^= q << 4;
    if (q & 0x80) q ^= 0x09;
    const uint8_t x = q ^ rotl(q, 1) ^ rotl(q, 2) ^ rotl(q, 3) ^ rotl(q, 4) ^ 0x63;
    sbox[p] = x; inv[x] = p;
  } while (p != 1);
  sbox[0] = 0x63; inv[0x63] = 0;
  ready = true;
}

void expand(const uint8_t key[16], uint8_t rk[176]) {
  memcpy(rk, key, 16);
  uint8_t rcon = 1;
  for (int i = 16; i < 176; i += 4) {
    uint8_t t[4] = {rk[i - 4], rk[i - 3], rk[i - 2], rk[i - 1]};
    if (i % 16 == 0) {
      const uint8_t t0 = t[0];
      t[0] = sbox[t[1]] ^ rcon; t[1] = sbox[t[2]]; t[2] = sbox[t[3]]; t[3] = sbox[t0];
      rcon = xt(rcon);
    }
    for (int j = 0; j < 4; j++) rk[i + j] = rk[i - 16 + j] ^ t[j];
  }
}

void encBlock(const uint8_t rk[176], uint8_t s[16]) {
  uint8_t t[16];
  for (int i = 0; i < 16; i++) s[i] ^= rk[i];
  for (int r = 1; r <= 10; r++) {
    for (int i = 0; i < 16; i++) t[i] = sbox[s[(i + 4 * (i % 4)) % 16]];   // SubBytes + ShiftRows
    if (r < 10) {
      for (int c = 0; c < 4; c++) {
        const uint8_t* a = &t[4 * c];
        const uint8_t a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3];
        s[4 * c + 0] = xt(a0) ^ xt(a1) ^ a1 ^ a2 ^ a3;
        s[4 * c + 1] = a0 ^ xt(a1) ^ xt(a2) ^ a2 ^ a3;
        s[4 * c + 2] = a0 ^ a1 ^ xt(a2) ^ xt(a3) ^ a3;
        s[4 * c + 3] = xt(a0) ^ a0 ^ a1 ^ a2 ^ xt(a3);
      }
    } else {
      memcpy(s, t, 16);
    }
    for (int i = 0; i < 16; i++) s[i] ^= rk[16 * r + i];
  }
}

void decBlock(const uint8_t rk[176], uint8_t s[16]) {
  uint8_t t[16];
  for (int i = 0; i < 16; i++) s[i] ^= rk[160 + i];
  for (int r = 9; r >= 0; r--) {
    for (int i = 0; i < 16; i++) t[i] = inv[s[(i + 16 - 4 * (i % 4)) % 16]];   // InvShiftRows + InvSubBytes
    for (int i = 0; i < 16; i++) t[i] ^= rk[16 * r + i];
    if (r > 0) {
      for (int c = 0; c < 4; c++) {
        const uint8_t* a = &t[4 * c];
        s[4 * c + 0] = mul(a[0], 14) ^ mul(a[1], 11) ^ mul(a[2], 13) ^ mul(a[3], 9);
        s[4 * c + 1] = mul(a[0], 9) ^ mul(a[1], 14) ^ mul(a[2], 11) ^ mul(a[3], 13);
        s[4 * c + 2] = mul(a[0], 13) ^ mul(a[1], 9) ^ mul(a[2], 14) ^ mul(a[3], 11);
        s[4 * c + 3] = mul(a[0], 11) ^ mul(a[1], 13) ^ mul(a[2], 9) ^ mul(a[3], 14);
      }
    } else {
      memcpy(s, t, 16);
    }
  }
}

}  // namespace

std::vector<uint8_t> aesCbcEncrypt(const uint8_t key[16], const uint8_t iv[16], const uint8_t* data, size_t len) {
  init();
  uint8_t rk[176];
  expand(key, rk);
  const size_t pad = 16 - len % 16;
  std::vector<uint8_t> out(len + pad);
  memcpy(out.data(), data, len);
  memset(out.data() + len, int(pad), pad);
  const uint8_t* prev = iv;
  for (size_t o = 0; o < out.size(); o += 16) {
    for (int i = 0; i < 16; i++) out[o + i] ^= prev[i];
    encBlock(rk, &out[o]);
    prev = &out[o];
  }
  return out;
}

bool aesCbcDecrypt(const uint8_t key[16], const uint8_t iv[16], const uint8_t* data, size_t len, std::vector<uint8_t>& out) {
  if (len == 0 || len % 16) return false;
  init();
  uint8_t rk[176];
  expand(key, rk);
  out.assign(data, data + len);
  uint8_t prev[16], cur[16];
  memcpy(prev, iv, 16);
  for (size_t o = 0; o < len; o += 16) {
    memcpy(cur, &out[o], 16);
    decBlock(rk, &out[o]);
    for (int i = 0; i < 16; i++) out[o + i] ^= prev[i];
    memcpy(prev, cur, 16);
  }
  const uint8_t pad = out.back();
  if (pad < 1 || pad > 16) return false;
  for (size_t i = len - pad; i < len; i++) if (out[i] != pad) return false;
  out.resize(len - pad);
  return true;
}

}  // namespace ggs
