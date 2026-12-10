# How the protocol was reverse engineered

The goal was interoperability: control the GGS controller locally without the vendor cloud and app.
Everything was done on the author's own hardware, over BLE, from a normal laptop.

## 1. Cloud independence

With the controller's Internet access blocked, the vendor apps still controlled it over BLE – BLE is the
primary local control channel.

## 2. Passive analysis

1. **Advertising and GATT map** – scanning and a full GATT dump (bleak on Windows) revealed the vendor service
   `0x00FF` with `FF01` (notify) and `FF02` (write). No pairing, no Device Information service.
2. **Subscribing to `FF01`** without sending anything: the controller pushes `getDevSta`/`getSysSta` every few
   seconds. Messages are either bare JSON or wrapped in a binary frame starting with `AA AA 00 03`.
3. **Frame structure** – comparing frames of different lengths gave the length field, the chunk offsets and
   two 16-bit checksums. Trying the common CRC-16 variants identified **CRC-16/Modbus** for both the frame and
   the reassembled message. All captured frames validated afterwards.
4. **App traffic (HCI snoop log)** showed version-2 frames whose payload is encrypted; the replies were still
   version 1. Prior art (matthias1232/spider-farmer-homeassistant) publishes the static per-product AES key/IV
   from the app; with the pcode-1004 pair every captured app frame decrypted to valid JSON with valid padding.

## 3. Active verification

Rules: back up the full configuration first (`getConfigFile`), at most one write per second, read back every
write, restore every change, never send firmware/reset/pairing/Wi-Fi/debug methods, heater and humidifier
only briefly and supervised.

1. **Plaintext requests** – a self-built version-1 `getDevSta` frame was answered: encryption is optional.
   Self-built version-2 frames (single and multi-frame, a read and a reversible write) work as well – the tools
   default to v2 so they keep working if a firmware update ever makes encryption mandatory.
2. **Method discovery** – read methods were confirmed by their `data`; about 580 additional `get*` name
   candidates produced no further methods (the controller answers `code 200` to anything).
3. **Key paths** – `getConfigField` with 30+ key paths mapped the configuration tree.
4. **Writes** – nine field changes in every block type, each written and restored with read-back.
   One deliberate partial-block write proved that `setConfigField` replaces whole blocks (finding S-19) –
   that is why all tools implement the *safe write* pattern.
5. **Clock** – `setDevTimezone` sets the time zone and the clock (it had drifted by ~40 min).
6. **Transport limits** – chunk sizes 60/100/150/400 bytes, write lengths up to the ATT limit, long and
   reliable writes, 50 requests back-to-back, notification toggling and connection churn.

## 4. Tooling in this repository

```bash
cd tools && pip install -r requirements.txt
python -m ggs scan                      # find controllers
python -m ggs sniff --seconds 60 --hex  # passive: print every notification (raw + decoded)
python -m ggs state                     # getDevSta
python -m ggs config device.fan         # getConfigField
python -m ggs set device.fan.shakeLevel 6   # safe write with read-back
python -m ggs backup my_backup.json     # full configuration (keep it private: it contains ids)
python -m ggs raw '{"method":"getAlarmLog","params":{"limit":200}}'
python tests/test_protocol.py           # offline framing tests
```

## 5. Privacy when you continue the research

Captures and backups contain the controller's Wi-Fi MAC (`pid`), the account id (`uid`), the BLE address,
network details and timestamps. Do not commit or upload them. This repository's `.gitignore`, pre-commit hook and
CI leak scan (`scripts/leak_scan.py`) are there to catch mistakes – use `GGS_LEAK_DENYLIST=<file outside the repo>`
with your own identifiers for an additional exact-match check.
