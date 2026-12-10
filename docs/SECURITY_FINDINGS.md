# Security observations (controller firmware 3.11)

These observations come from black-box testing of a controller owned by the author, over BLE only.
They matter for everyone who runs the controller: **anyone within Bluetooth range can read and change its
configuration.** Details that would directly enable damage (crash triggers) are intentionally left out. The v2 key
is already public and product-wide; it is documented in [PROTOCOL.md](PROTOCOL.md#21-version-2--aes-128-cbc).

| ID | Observation | Impact |
|---|---|---|
| S-01 | No pairing or bonding; any central can connect and subscribe | anyone in range has full access |
| S-02 | After subscribing, the controller pushes status including network details and account/device ids | information disclosure |
| S-03 | Advertising contains device identifiers and state flags | passive tracking |
| S-04 | The vendor app's request encryption uses a product-wide static key and IV | no confidentiality against anyone who has the app (key: [PROTOCOL.md](PROTOCOL.md#21-version-2--aes-128-cbc)) |
| S-05 | Fixed IV – identical requests give identical ciphertext | request types recognisable without the key |
| S-06 | Integrity only via CRC-16, no message authentication | commands can be forged |
| S-07 | Replies are always plaintext | – |
| S-08 | Self-built `setConfigField` commands are executed | remote control without credentials |
| S-09 / S-12 | No replay protection, no `uid`/`pid` check | old captured commands still work |
| S-11 | Only one BLE connection; no advertising while connected | whoever holds the link locks the app out |
| S-13 | Encryption is optional – plaintext (v1) requests are accepted | basis of this project |
| S-14 | Certain malformed requests crash and reboot the controller (details withheld) | denial of service, clock drift after reboot |
| S-16 | Undocumented `getAlarmLog` returns the full alarm history | usage profile |
| S-18 | `FF02` is readable and returns the last written frame – also across connections | the next central can read the app's last command |
| S-19 | `setConfigField` replaces whole blocks without schema validation | partial writes silently delete settings |
| S-20 | Change-tracking fields (`system.verUpdate*`) can be overwritten | history/sync can be forged |
| S-21 | Clock and time zone can be set without authentication | light schedules can be shifted |
| S-22 / S-23 | GATT properties not enforced (invalid CCCD values accepted, write-only characteristic readable) | – |
| S-24 | SMP pairing is not supported at all | cannot be hardened by bonding |

What held up: wrong CRCs, wrong versions, broken JSON/UTF-8, wrong types, very long fields and 50 back-to-back
requests were all handled without problems; reliable/long writes are ignored instead of misparsed.

## Recommendations for owners

- Keep the controller's Wi-Fi in an isolated IoT network; its status messages reveal network details.
- Expect that a neighbour within BLE range could change settings. Check schedules and the clock occasionally
  (`get sys.UTC`, `time` to resync).
- After using the vendor app, send any harmless command (e.g. `getDevSta`) so `FF02` no longer holds the
  app's last frame (S-18).
- A bridge that stays connected also blocks other BLE centrals (S-11) – a side effect that can be useful.

## Responsible disclosure

These points were found on the author's own device for interoperability. Vendor-specific crash details are
not published. If you represent the vendor and want details, open a GitHub issue asking for a private contact.
