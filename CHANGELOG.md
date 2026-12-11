# Changelog

## 2.2.6

- Linux: connection attempts alternate between keeping the scanner running and stopping it before connecting
  (Raspberry Pi on-board Broadcom/Cypress adapters handle scan + connect at once poorly); GATT connect timeout
  20 s; a failed attempt cancels the pending BlueZ connection. Timeouts and service-discovery drops are explained
  in the log.

## 2.2.5

- LoxBerry installer no longer restarts `hciuart`/`bluetooth` when the adapter is already up – on a Raspberry Pi
  re-initialising the on-board chip times out and removes `hci0` until the next reboot. It only starts them
  when no adapter is present.

## 2.2.4

- Linux/BlueZ: the BLE client keeps scanning while it connects. BlueZ (e.g. 5.55 on Raspberry Pi OS bullseye /
  LoxBerry) removes a just-discovered device as soon as the scan ends, which made every attempt fail with
  `device 'dev_…' not found`. The log now shows when the controller is seen and its signal strength.
- Bluetooth diagnosis also detects blocked kernel modules (`/etc/modprobe.d`, e.g. LoxBerry's
  `dietpi-disable_bluetooth.conf`), `dtparam=krnbt=off` and an unloaded Bluetooth stack.
- Plugin page: the LoxBerry broker is also read from `general.json`.

## 2.2.3

- LoxBerry: fixed the gateway not starting after an upgrade from 2.2.1 – the old log file had been created by
  systemd as root. The gateway now moves an unwritable log file aside, the installer hands the log folder to
  `loxberry` and prints the service journal if the service does not come up.
- Plugin page: *Log* tab shows the systemd service status and journal (start-up and crash messages); the status
  card shows the journal when the gateway does not answer.

## 2.2.2

- Gateway logging with levels **error / warning / info / debug** (plugin page *Logging*, HA option `log_level`,
  `--log-level`). Debug shows scan results, GATT connect, every request/reply (method, msgId, code), MQTT commands
  and WebSocket clients. MAC addresses are shortened in the log. Rotating log file (3 × 512 KiB, LoxBerry keeps
  logs in RAM). Repeated connect failures escalate to *error*.
- **Bluetooth diagnosis** (`python -m ggs_gateway.diag`): adapters, rfkill, bluetoothd, Raspberry Pi
  `dtoverlay=disable-bt`, with a concrete hint per problem – in the log, on the plugin status page and in the
  installation log. Typical BlueZ/bleak errors are explained (e.g. *org.bluez not activated → bluetoothd not running*).
- LoxBerry: on a Raspberry Pi the installer enables `hciuart` (installs `pi-bluetooth` if missing) and restarts
  BlueZ; the scan logs which controller was found and its signal strength.

## 2.2.1

- LoxBerry plugin: installation no longer depends on the Debian package `python3-venv`. If `ensurepip` is
  missing (or apt cannot install packages), the venv is created without pip and uses the system pip or
  `get-pip.py`. Only `bluez` is requested from apt, so outdated Python packages are no longer upgraded during the
  installation. Clear `<FAIL>` messages and an import check after `pip install`.
- Gateway: compatible with paho-mqtt 1.5 (Debian bullseye system package) when stopping; the gateway test runs
  against paho-mqtt 1.5.1 and 2.x.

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
