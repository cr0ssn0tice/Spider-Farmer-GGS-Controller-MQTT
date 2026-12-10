// protocol.js – GGS BLE framing (v1 plaintext), verified live against SF-GGS-CB FW 3.11.
//
// Frame (big endian):
//   AA AA | 00 03 | len = frame_len-8 (u16) | version (u16, 1 = plaintext) | CRC16/Modbus of whole message (u16)
//   | total (u32) | offset (u32) | chunk_len (u16) | chunk | CRC16/Modbus over everything before (u16)
// The device accepts v1 plaintext requests (S-13) – so no AES key is needed or shipped here.
// Chunk sizes 60/100/150/400 verified (C-01…C-06). Keep frames below the ATT MTU: Chrome turns larger writes into
// Prepared/Long Writes, which the device accepts but ignores (G-07/G-08).

export const SERVICE = "000000ff-0000-1000-8000-00805f9b34fb";
export const CHAR_NOTIFY = "0000ff01-0000-1000-8000-00805f9b34fb";
export const CHAR_WRITE = "0000ff02-0000-1000-8000-00805f9b34fb";
const HEADER = 20;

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

export function buildFrames(obj, chunkSize = 150) {
  const msg = enc.encode(typeof obj === "string" ? obj : JSON.stringify(obj));
  const msgCrc = crc16modbus(msg);
  const frames = [];
  for (let off = 0; off < msg.length; off += chunkSize) {
    const chunk = msg.subarray(off, Math.min(off + chunkSize, msg.length));
    const f = new Uint8Array(HEADER + chunk.length + 2);
    const v = new DataView(f.buffer);
    v.setUint16(0, 0xaaaa);
    v.setUint16(2, 0x0003);
    v.setUint16(4, f.length - 8);
    v.setUint16(6, 1);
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
  constructor() { this.buf = new Uint8Array(0); this.groups = new Map(); this.stats = { frames: 0, crcErr: 0, v2: 0 }; }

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
        if (version !== 1) { this.stats.v2++; out.push({ version, text: null }); continue; }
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
