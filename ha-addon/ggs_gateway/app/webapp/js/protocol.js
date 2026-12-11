// protocol.js – GGS BLE framing (v1 plaintext and v2 AES), verified live against SF-GGS-CB FW 3.11.
//
// Frame (big endian):
//   AA AA | 00 03 | len = frame_len-8 (u16) | version (u16, 1 = plaintext) | CRC16/Modbus of whole message (u16)
//   | total (u32) | offset (u32) | chunk_len (u16) | chunk | CRC16/Modbus over everything before (u16)
// v2 = AES-128-CBC/PKCS#7 with the static per-product key/IV of the vendor app (what the app sends). FW 3.11 accepts
// both v1 (S-13) and v2; v2 is the default because the app uses it, v1 stays as fallback.
// Chunk sizes 60/100/150/400 verified (C-01…C-06). Keep frames below the ATT MTU: Chrome turns larger writes into
// Prepared/Long Writes, which the device accepts but ignores (G-07/G-08).

export const SERVICE = "000000ff-0000-1000-8000-00805f9b34fb";
export const CHAR_NOTIFY = "0000ff01-0000-1000-8000-00805f9b34fb";
export const CHAR_WRITE = "0000ff02-0000-1000-8000-00805f9b34fb";
const HEADER = 20;

import { cbcEncrypt, cbcDecrypt } from "./aes.js";

// Static AES-128 key/IV per Spider Farmer product code, shipped in the vendor app. Publicly documented by
// github.com/matthias1232/spider-farmer-homeassistant (firmware/ggs/main/ggs_ble.c); pcode 1004 verified against
// captured app traffic and live on FW 3.11. Product-wide constants, not per-user secrets.
export const GGS_PCODE = 1004;
const te = new TextEncoder();
export const KEYS = new Map([
  [1004, ["iVi6D24KxbrvXUuO", "RnWokNEvKW6LcWJg"]],   // GGS controller (SF-GGS-CB)
  [1002, ["mKli62mtym9j6Odi", "h411AfTnVVusvsjE"]],
  [1003, ["lVIlATSlxaS1btfd", "84Rf7SUkinfvxNlc"]],
  [1005, ["BkJu61kLt3afuogT", "2AKVNUbU4mvU3Elt"]],
  [1007, ["FIUz0N1xrmaaso61", "75YdgtITdMfiyS5x"]],
  [1008, ["v04Y436txRWeHd6w", "2pci13UbdjPR1blE"]],
  [0, ["bt3MSw3YDM0gRdEP", "J4G0M9dX1f1v3fXr"]],
].map(([pc, [k, iv]]) => [pc, [te.encode(k), te.encode(iv)]]));

export function encrypt(bytes, pcode = GGS_PCODE) {
  const [k, iv] = KEYS.get(pcode) || KEYS.get(GGS_PCODE);
  return cbcEncrypt(k, iv, bytes);
}

// tries the preferred key first, then all others → { pcode, bytes } or null
export function decrypt(bytes, prefer = GGS_PCODE) {
  for (const pc of [prefer, ...[...KEYS.keys()].filter((k) => k !== prefer)]) {
    if (!KEYS.has(pc)) continue;
    const [k, iv] = KEYS.get(pc);
    const pt = cbcDecrypt(k, iv, bytes);
    if (pt && (pt[0] === 0x7b || pt[0] === 0x5b)) return { pcode: pc, bytes: pt };
  }
  return null;
}

export function crc16modbus(bytes) {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc & 0xffff;
}

let lastId = 0;
export function newMsgId() {
  let id = Date.now();
  if (id <= lastId) id = lastId + 1;
  lastId = id;
  return String(id);
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: false });

export function buildFrames(obj, chunkSize = 150, version = 1, pcode = GGS_PCODE) {
  let msg = enc.encode(typeof obj === "string" ? obj : JSON.stringify(obj));
  if (version === 2) msg = encrypt(msg, pcode);
  else version = 1;
  const msgCrc = crc16modbus(msg);
  const frames = [];
  for (let off = 0; off < msg.length; off += chunkSize) {
    const chunk = msg.subarray(off, Math.min(off + chunkSize, msg.length));
    const f = new Uint8Array(HEADER + chunk.length + 2);
    const v = new DataView(f.buffer);
    v.setUint16(0, 0xaaaa);
    v.setUint16(2, 0x0003);
    v.setUint16(4, f.length - 8);
    v.setUint16(6, version);
    v.setUint16(8, msgCrc);
    v.setUint32(10, msg.length);
    v.setUint32(14, off);
    v.setUint16(18, chunk.length);
    f.set(chunk, HEADER);
    v.setUint16(HEADER + chunk.length, crc16modbus(f.subarray(0, HEADER + chunk.length)));
    frames.push(f);
  }
  return frames;
}

// Stream reassembler: notifications may split or join frames; bare JSON replies come without a frame.
export class Reassembler {
  constructor() {
    this.buf = new Uint8Array(0); this.groups = new Map(); this.stats = { frames: 0, crcErr: 0, v2: 0 };
    this.pcode = GGS_PCODE;   // key that last decrypted a v2 message
  }

  feed(data) {
    const out = [];
    const n = new Uint8Array(this.buf.length + data.length);
    n.set(this.buf); n.set(data, this.buf.length);
    this.buf = n;
    for (;;) {
      if (this.buf.length === 0) break;
      if (this.buf[0] === 0x7b) {                    // '{' bare JSON
        const end = jsonEnd(this.buf);
        if (end < 0) { if (this.buf.length > 65536) this.buf = new Uint8Array(0); break; }
        out.push({ version: 0, text: dec.decode(this.buf.subarray(0, end)) });
        this.buf = this.buf.subarray(end);
        continue;
      }
      const start = findMagic(this.buf);
      if (start < 0) { this.buf = this.buf.subarray(Math.max(0, this.buf.length - 1)); break; }
      if (start > 0) { this.buf = this.buf.subarray(start); continue; }
      if (this.buf.length < HEADER) break;
      const v = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
      const total = v.getUint16(4) + 8;
      if (total < HEADER + 2 || total > 4096) { this.buf = this.buf.subarray(2); continue; }
      if (this.buf.length < total) break;
      const frame = this.buf.subarray(0, total);
      this.buf = this.buf.subarray(total);
      const fv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
      if (crc16modbus(frame.subarray(0, total - 2)) !== fv.getUint16(total - 2)) { this.stats.crcErr++; continue; }
      this.stats.frames++;
      const version = fv.getUint16(6), msgCrc = fv.getUint16(8), len = fv.getUint32(10), off = fv.getUint32(14),
        clen = fv.getUint16(18);
      const key = `${version}:${msgCrc}:${len}`;
      let g = this.groups.get(key);
      if (!g) { g = { data: new Uint8Array(len), got: 0, seen: new Set(), t: Date.now() }; this.groups.set(key, g); }
      if (!g.seen.has(off) && off + clen <= len) { g.data.set(frame.subarray(HEADER, HEADER + clen), off); g.seen.add(off); g.got += clen; }
      if (g.got >= len) {
        this.groups.delete(key);
        if (crc16modbus(g.data) !== msgCrc) { this.stats.crcErr++; continue; }
        if (version === 2) {
          this.stats.v2++;
          const d = decrypt(g.data, this.pcode);
          if (d) this.pcode = d.pcode;
          out.push({ version, text: d ? dec.decode(d.bytes) : null });
          continue;
        }
        if (version !== 1) { out.push({ version, text: null }); continue; }
        out.push({ version, text: dec.decode(g.data) });
      }
    }
    const now = Date.now();
    for (const [k, g] of this.groups) if (now - g.t > 30000) this.groups.delete(k);
    return out;
  }
}

function findMagic(b) {
  for (let i = 0; i + 1 < b.length; i++) if (b[i] === 0xaa && b[i + 1] === 0xaa) return i;
  return -1;
}

function jsonEnd(b) {
  let depth = 0, str = false, esc = false;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (str) { if (esc) esc = false; else if (c === 0x5c) esc = true; else if (c === 0x22) str = false; continue; }
    if (c === 0x22) str = true;
    else if (c === 0x7b || c === 0x5b) depth++;
    else if (c === 0x7d || c === 0x5d) { depth--; if (depth === 0) return i + 1; }
  }
  return -1;
}

// Methods that never leave this app (blocklist from the RE project: OTA, reset, bind, Wi-Fi, debug …).
const BLOCKED = ["ota", "upgrade", "update_fw", "reset", "factory", "bind", "unbind", "pair", "wifi", "netcfg",
  "activate", "debug", "erase", "format", "clear"];
const BLOCKED_METHODS = new Set(["setWifi", "setDevActive", "setDevDeactive"]);
export function isBlocked(method) {
  const m = String(method).toLowerCase();
  return BLOCKED_METHODS.has(method) || BLOCKED.some((f) => m.includes(f));
}
