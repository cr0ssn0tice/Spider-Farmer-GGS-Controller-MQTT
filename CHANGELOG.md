# Changelog

## 2.2.0

- **Host gateway** (`gateway/ggs_gateway`): the bridge as software for a computer with Bluetooth. Holds the BLE
  link (v2/v1, auto-reconnect, release for the phone app), MQTT with the same topics and Home Assistant discovery
  as the ESP32 bridge, and serves the complete 3D web app over HTTP + WebSocket. Simulator mode `--simulate`.
- **LoxBerry plugin** (`loxberry/`): uses the LoxBerry MQTT Gateway broker automatically, subscribes `ggs/#` for
  the Miniserver, settings/status/log page with the embedded 3D web app, systemd service, token-protected port.
- **Home Assistant app** (`ha-addon/ggs_gateway`, `repository.yaml`): MQTT credentials from the Supervisor,
  web app through ingress (side panel), BlueZ via host D-Bus.
- **Web app**: new gateway transport – detected automatically when served by the gateway; works in every browser
  (no Web Bluetooth needed), *BLE freigeben / übernehmen*, status of the gateway link.
- `tools/ggs`: `adapter` selection and a disconnect callback in `GGSClient`.
- Tests: gateway end-to-end against the simulator with an in-process broker, config sources.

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
