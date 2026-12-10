# GGS BLE protocol

Everything here was verified live against an `SF-GGS-CB` controller running firmware **3.11** (hardware 2.7).
Reference implementations that produce byte-identical frames:
[`firmware/GGS_Bridge/ggs_protocol.cpp`](../firmware/GGS_Bridge/ggs_protocol.cpp) ·
[`tools/ggs/protocol.py`](../tools/ggs/protocol.py) ·
[`webapp/js/protocol.js`](../webapp/js/protocol.js)

## 1. Link layer

| Item | Value |
|---|---|
| Advertised name | `SF-GGS-CB` (light controller variant: `SF-GGS-LC`, not covered) |
| Pairing / bonding | **none** – the controller rejects SMP; any central in range can connect |
| Connections | **one at a time** – while a central is connected the controller stops advertising |
| Service | `0x00FF` (`000000ff-0000-1000-8000-00805f9b34fb`) |
| `0xFF01` | notify – replies and unsolicited pushes (CCCD `0x2902`) |
| `0xFF02` | write with response – requests |
| MTU | the controller accepts up to 517; frames must still fit in **one** ATT write (see §4) |

No Device Information service is present; the firmware version is only available through `getSysSta`.

## 2. Frame format

All integers are big endian.

```
offset size field
0      2    magic          0xAAAA
2      2    type           0x0003
4      2    len            frame_length - 8
6      2    version        1 = plaintext JSON, 2 = AES-128-CBC encrypted JSON (see §2.1)
8      2    msg_crc        CRC-16/Modbus over the complete payload (all chunks; v2: the ciphertext)
10     4    total          length of the complete message
14     4    offset         offset of this chunk in the message
18     2    chunk_len
20     n    chunk          UTF-8 JSON bytes
20+n   2    frame_crc      CRC-16/Modbus over bytes [0, 20+n)
```

CRC-16/Modbus: poly `0xA001` (reflected `0x8005`), init `0xFFFF`, no final XOR; check value
`crc("123456789") = 0x4B37`.

A long message is split into chunks with the same `msg_crc`/`total`; the receiver collects chunks by
`(version, msg_crc, total)` and verifies `msg_crc` over the reassembled message.

### 2.1 Version 2 – AES-128-CBC

The vendor app encrypts its requests:

| Item | Value |
|---|---|
| Cipher | AES-128-CBC, PKCS#7 padding, **static** key and IV (no key exchange, no per-device secret) |
| Key / IV for the GGS controller (pcode 1004) | `iVi6D24KxbrvXUuO` / `RnWokNEvKW6LcWJg` (ASCII) |
| Other product codes | 1002, 1003, 1005, 1007, 1008 and a default – see `KEYS` in [`tools/ggs/protocol.py`](../tools/ggs/protocol.py) |
| Payload | `AES(JSON)`; `total`, `chunk_len` and `msg_crc` refer to the **ciphertext**, which is chunked exactly like v1 |
| Envelope | the app adds `"pcode":1004`; the tools do the same for v2 |

The keys ship inside the vendor app and were first published by
[matthias1232/spider-farmer-homeassistant](https://github.com/matthias1232/spider-farmer-homeassistant)
(`firmware/ggs/main/ggs_ble.c`). The pcode-1004 pair was verified independently against captured app traffic and
live on firmware 3.11. Because key and IV are fixed, equal messages produce equal ciphertext (finding S-04/S-05).
The product code is also broadcast in the advertising data (manufacturer data, company `0xFFFF`:
`FF FF | pcode u16 LE | flags | Wi-Fi MAC`).

### 2.2 Which version to send

| Firmware | v1 requests | v2 requests | Replies |
|---|---|---|---|
| 3.11 (verified live) | accepted | accepted (single and multi-frame, reads and writes) | v1 plaintext |
| 3.14, 3.20 (community reports, [#4](https://github.com/cr0ssn0tice/Spider-Farmer-GGS-Controller-MQTT/issues/4), [#7](https://github.com/cr0ssn0tice/Spider-Farmer-GGS-Controller-MQTT/issues/7)) | ignored (no reply) | required | **v2**, same static key – decrypted automatically |

Decrypt a v2 message only after reassembling all chunks by offset – the CBC chain runs across chunk boundaries.
A partial XOR "keystream" derived from known plaintext only matches the first 16-byte block, because CBC with a
fixed IV is deterministic for the first block only.

All implementations therefore default to **`auto`**: send v2 like the app, and switch to v1 once if a v2 request
gets no reply or a write does not read back. v2 replies, should a firmware ever send them, are decrypted with every
known key. Force a version with `--proto v1|v2` (CLI), `set ggs.proto v1|v2|auto` (bridge) or the web app settings.

### Example: `getDevSta` request (v1, one frame)

```
aaaa 0003 0042 0001 1bad 00000034 00000000 0034
7b226d6574686f64223a22676574446576537461222c226d73674964223a2231222c22706964223a22222c22756964223a22227d
1e02
```
= `{"method":"getDevSta","msgId":"1","pid":"","uid":""}`

## 3. Receiving

Notifications are a byte stream, not message boundaries:

- one frame may be split over several notifications, several frames may arrive in one notification;
- some replies (typically `getDevSta`) arrive as **bare JSON** without a frame;
- after subscribing, the controller pushes `getDevSta`/`getSysSta` every 5–10 s without being asked.

A robust receiver therefore keeps a buffer, resynchronises on `AA AA` or `{`, checks both CRCs and matches
replies to requests by `msgId`. All three implementations in this repository do exactly that.

## 4. Envelope

```json
request : {"method":"<name>","msgId":"<unique>","pid":"<echo>","uid":"<echo>","params":{...}}
reply   : {"method":"<name>","msgId":"<same>","pid":"…","uid":"…","code":200,"msg":"ok","data":{...}}
```

- `msgId`: any unique string; the tools use the millisecond timestamp. Replies echo it.
- `pid`/`uid`: the controller fills them in its replies; requests may echo them or send empty strings
  (the controller does not check them). **Never publish your real `pid`/`uid`** – `pid` is the controller's Wi-Fi MAC,
  `uid` the vendor account id.
- The controller answers **every** method name with `code 200`, even unknown ones. Success is only visible
  through `data` or through a read-back.

## 5. Write limits (measured)

| Observation | Consequence |
|---|---|
| Frames up to 497 bytes are processed | default chunk is 150 bytes payload (170-byte frames) |
| 498+ bytes become a *Long/Prepared Write* – accepted but **ignored** | never rely on long writes; keep frame ≤ MTU-3 |
| ≥ 512 bytes → ATT error `0x0D` | – |
| Reliable writes (prepare/execute) are acknowledged and ignored | – |
| 50 requests back-to-back are all answered (≈ 16 s) | the tools still throttle **writes** to 1/s |

## 6. The most important rule: `setConfigField` replaces whole blocks

`setConfigField {"keyPath":["device","fan"], "fan":{...}}` **replaces** the complete `fan` block. Sending only
`{"mLevel":4}` deletes every other field of the fan (mode, schedule, cycle …). Every write in this project is
therefore a *safe write*:

1. `getConfigField` of the block
2. change the field(s) locally
3. `setConfigField` with the **complete** block
4. `getConfigField` again and compare – `code 200` alone proves nothing

Block boundaries: `device.<module>`, `outlet.O<n>`, `alarm`, `target`, `system`, `plan`.
The `system` block must always be sent with its `verUpdate*` fields.

See [COMMANDS.md](COMMANDS.md) for every method, key path and value range.
