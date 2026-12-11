// aes.js – compact AES-128-CBC with PKCS#7 for GGS protocol v2 (synchronous, no WebCrypto needed).
// Same algorithm as firmware/GGS_Bridge/ggs_aes.cpp and tools/ggs/aes.py.

const SBOX = new Uint8Array(256), INV = new Uint8Array(256);
(() => {
  let p = 1, q = 1;
  const rotl = (x, s) => ((x << s) | (x >> (8 - s))) & 0xff;
  do {
    p = (p ^ ((p << 1) & 0xff) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xff;
    if (q & 0x80) q ^= 0x09;
    const x = q ^ rotl(q, 1) ^ rotl(q, 2) ^ rotl(q, 3) ^ rotl(q, 4) ^ 0x63;
    SBOX[p] = x; INV[x] = p;
  } while (p !== 1);
  SBOX[0] = 0x63; INV[0x63] = 0;
})();

const xt = (a) => (a & 0x80 ? ((a << 1) ^ 0x1b) & 0xff : a << 1);
function mul(a, b) { let r = 0; while (b) { if (b & 1) r ^= a; a = xt(a); b >>= 1; } return r; }

function expand(key) {
  const rk = new Uint8Array(176);
  rk.set(key);
  let rcon = 1;
  for (let i = 16; i < 176; i += 4) {
    let t = [rk[i - 4], rk[i - 3], rk[i - 2], rk[i - 1]];
    if (i % 16 === 0) { t = [SBOX[t[1]] ^ rcon, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]]; rcon = xt(rcon); }
    for (let j = 0; j < 4; j++) rk[i + j] = rk[i - 16 + j] ^ t[j];
  }
  return rk;
}

function encBlock(rk, s) {
  const t = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] ^= rk[i];
  for (let r = 1; r <= 10; r++) {
    for (let i = 0; i < 16; i++) t[i] = SBOX[s[(i + 4 * (i % 4)) % 16]];
    if (r < 10) {
      for (let c = 0; c < 4; c++) {
        const a0 = t[4 * c], a1 = t[4 * c + 1], a2 = t[4 * c + 2], a3 = t[4 * c + 3];
        s[4 * c] = xt(a0) ^ xt(a1) ^ a1 ^ a2 ^ a3;
        s[4 * c + 1] = a0 ^ xt(a1) ^ xt(a2) ^ a2 ^ a3;
        s[4 * c + 2] = a0 ^ a1 ^ xt(a2) ^ xt(a3) ^ a3;
        s[4 * c + 3] = xt(a0) ^ a0 ^ a1 ^ a2 ^ xt(a3);
      }
    } else s.set(t);
    for (let i = 0; i < 16; i++) s[i] ^= rk[16 * r + i];
  }
}

function decBlock(rk, s) {
  const t = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] ^= rk[160 + i];
  for (let r = 9; r >= 0; r--) {
    for (let i = 0; i < 16; i++) t[i] = INV[s[(i + 16 - 4 * (i % 4)) % 16]] ^ rk[16 * r + i];
    if (r > 0) {
      for (let c = 0; c < 4; c++) {
        const a = t.subarray(4 * c, 4 * c + 4);
        s[4 * c] = mul(a[0], 14) ^ mul(a[1], 11) ^ mul(a[2], 13) ^ mul(a[3], 9);
        s[4 * c + 1] = mul(a[0], 9) ^ mul(a[1], 14) ^ mul(a[2], 11) ^ mul(a[3], 13);
        s[4 * c + 2] = mul(a[0], 13) ^ mul(a[1], 9) ^ mul(a[2], 14) ^ mul(a[3], 11);
        s[4 * c + 3] = mul(a[0], 11) ^ mul(a[1], 13) ^ mul(a[2], 9) ^ mul(a[3], 14);
      }
    } else s.set(t);
  }
}

export function encryptBlock(key, block) { const s = Uint8Array.from(block); encBlock(expand(key), s); return s; }

export function cbcEncrypt(key, iv, data) {
  const rk = expand(key), pad = 16 - (data.length % 16);
  const out = new Uint8Array(data.length + pad);
  out.set(data); out.fill(pad, data.length);
  let prev = iv;
  for (let o = 0; o < out.length; o += 16) {
    const b = out.subarray(o, o + 16);
    for (let i = 0; i < 16; i++) b[i] ^= prev[i];
    encBlock(rk, b);
    prev = b;
  }
  return out;
}

// returns the unpadded plaintext or null
export function cbcDecrypt(key, iv, data) {
  if (!data.length || data.length % 16) return null;
  const rk = expand(key), out = Uint8Array.from(data);
  let prev = Uint8Array.from(iv);
  for (let o = 0; o < out.length; o += 16) {
    const b = out.subarray(o, o + 16), cur = Uint8Array.from(b);
    decBlock(rk, b);
    for (let i = 0; i < 16; i++) b[i] ^= prev[i];
    prev = cur;
  }
  const pad = out[out.length - 1];
  if (pad < 1 || pad > 16) return null;
  for (let i = out.length - pad; i < out.length; i++) if (out[i] !== pad) return null;
  return out.subarray(0, out.length - pad);
}
