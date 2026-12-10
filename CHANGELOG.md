# Changelog

## 2.1.0

- **Protocol v2 (AES-128-CBC) support** in the ESP32-C6 bridge, the Python tools and the web app. Requests are now
  sent like the vendor app (static, public product key for pcode 1004) with automatic fallback to v1 plaintext.
  Verified live on firmware 3.11 (single and multi-frame requests, reads and a reversible write). Keeps the
  controller controllable if a future firmware makes encryption mandatory.
- Encrypted (v2) messages from the controller are decrypted with every known product key.
- New setting `ggs.proto auto|v1|v2` (bridge), `--proto` (CLI), *Einstellungen → Protokoll* (web app).
- Dependency-free AES-128 implementations (C++, Python, JS), cross-checked against FIPS-197 and each other.

## 2.0.0

- Complete rewrite: ESP32-C6 bridge with MQTT (Home Assistant discovery) and Zigbee 3.0 (Zigbee2MQTT converter,
  ZHA), local 3D web app, Python CLI, protocol/RE/security documentation, leak scanning.
