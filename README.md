<p align="center">
  <img src="docs/assets/banner.svg" alt="GGS Bridge – local BLE, MQTT and Zigbee control for the Spider Farmer GGS controller" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/ESP32--C6-BLE%20%7C%20Wi--Fi%20%7C%20Zigbee-f26a21?style=flat-square" alt="ESP32-C6">
  <img src="https://img.shields.io/badge/MQTT-Home%20Assistant%20discovery-6cc24a?style=flat-square" alt="MQTT">
  <img src="https://img.shields.io/badge/Zigbee-Z2M%20%7C%20ZHA-ffb347?style=flat-square" alt="Zigbee">
  <img src="https://img.shields.io/badge/LoxBerry-plugin-2a8a2a?style=flat-square" alt="LoxBerry plugin">
  <img src="https://img.shields.io/badge/Home%20Assistant-app-41bdf5?style=flat-square" alt="Home Assistant app">
  <img src="https://img.shields.io/badge/cloud-not%20required-1d242b?style=flat-square" alt="no cloud">
  <img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT">
</p>

<p align="center">
  <b>Read and control every value of the Spider Farmer GGS controller and all devices connected to it –<br>
  locally over Bluetooth, from MQTT, Zigbee, Home Assistant, a browser or the command line.</b><br>
  No vendor app. No cloud. No account.
</p>

---

## Contents

- [What you get](#what-you-get)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [Interfaces](#interfaces) – [MQTT](#mqtt--home-assistant) · [Zigbee](#zigbee) · [Host gateway (LoxBerry / Home Assistant)](#host-gateway-loxberry--home-assistant) · [Web app](#web-app) · [CLI](#python-cli)
- [Supported devices](#supported-devices)
- [Protocol in a nutshell](#protocol-in-a-nutshell)
- [Privacy and security](#privacy-and-security)
- [Repository layout](#repository-layout)
- [Disclaimer](#disclaimer)

## What you get

| Component | What it does |
|---|---|
| **ESP32-C6 firmware** | BLE central for the controller + **MQTT** (with Home Assistant auto-discovery) + **Zigbee 3.0** end device – in one board |
| **Host gateway** | the same bridge as software on a computer with Bluetooth: **LoxBerry plugin**, **Home Assistant app**, or `python -m ggs_gateway` – MQTT of the host system + the 3D web app for any browser |
| **Zigbee2MQTT converter** | sensors, lights, fans, climate devices, 10 outlets and a command tunnel for everything else |
| **3D web app** | runs locally in Chrome/Edge via Web Bluetooth; reads/writes every setting, animated grow-tent visualisation, backups |
| **Python CLI / library** | scan, sniff, read, safe-write, backup/restore – Windows, macOS, Linux |
| **Protocol documentation** | frame format, every method and field, write rules, security observations, RE methodology |

Every write uses the **safe-write** pattern (read block → change → write the full block → read back), because the
controller silently replaces whole configuration blocks. Dangerous methods (firmware update, reset, pairing, Wi-Fi
provisioning, debug, erase) are blocked in every component.

## Architecture

```mermaid
flowchart LR
    GGS["GGS controller<br/>SF-GGS-CB"] <-- "BLE GATT 0x00FF<br/>JSON frames (v2 AES / v1)" --> C6["ESP32-C6<br/>GGS Bridge"]
    C6 <-- "Wi-Fi / MQTT" --> Broker[(MQTT broker)]
    C6 <-- "802.15.4 / Zigbee 3.0" --> Coord["Zigbee coordinator<br/>Z2M / ZHA"]
    Broker --> HA[Home Assistant / Node-RED / Loxone]
    Coord --> HA
    GGS <-- "BLE" --> GW["Host gateway<br/>LoxBerry plugin / HA app"]
    GW <-- "MQTT (host broker)" --> Broker
    GW <-- "WebSocket" --> WB["3D web app<br/>any browser"]
    PC["Browser web app<br/>Python CLI"] <-. "BLE (when the bridge is paused)" .-> GGS
```

The controller accepts **one** BLE connection at a time – use **either** the ESP32 bridge **or** the host gateway.
Both can release it on demand (`ble pause 30`) so the vendor app, the web app or the CLI can connect.

## Quick start

**1. Flash** a Seeed XIAO ESP32-C6 (or ESP32-C6-DevKitC):

```bash
pip install "platformio>=6.2.0"
cd firmware
pio run -e xiao_esp32c6 -t upload && pio device monitor
```

**2. Configure** in the serial console (stored in NVS – no secrets in the code):

```
set wifi.ssid <your-wifi>
set wifi.pass <your-password>
set mqtt.host <broker-ip>
set links mqtt,zigbee        # or just mqtt / zigbee
save
reboot
```

**3. Done.** The bridge finds the controller by name (no MAC needed), Home Assistant shows the device under
*MQTT*, and Zigbee2MQTT pairs it after *permit join*. Details: [docs/FIRMWARE.md](docs/FIRMWARE.md).

## Interfaces

### MQTT + Home Assistant

```
ggs/<id>/sensor/temp                 24.6
ggs/<id>/light/level/set          ←  70
ggs/<id>/fan/mode/set             ←  temp_and_humi
ggs/<id>/set/target/temp/targetDay ← 25.5
ggs/<id>/cmd                      ←  get device.blower
ggs/<id>/result                      {"ok":true,"cmd":"get device.blower","result":{…}}
```

Home Assistant gets sensors, lights, fans, switches, mode selects, target numbers and buttons automatically.
Full topic list: [docs/MQTT.md](docs/MQTT.md).

### Zigbee

26 endpoints with standard clusters (temperature/humidity, CO₂, analog VPD/PPFD/soil, dimmable lights,
analog fan levels, on/off outlets) plus the manufacturer cluster `0xFC00` that tunnels any command:

```bash
mosquitto_pub -t zigbee2mqtt/GGS/set -m '{"ggs_command":"set target.humi.targetDay 60"}'
```

Converter: [zigbee/zigbee2mqtt/ggs_bridge.mjs](zigbee/zigbee2mqtt/ggs_bridge.mjs) · ZHA: [zigbee/zha](zigbee/zha) ·
Details: [docs/ZIGBEE.md](docs/ZIGBEE.md).

### Host gateway (LoxBerry / Home Assistant)

No ESP32 needed when a LoxBerry or Home Assistant server with Bluetooth is close to the tent: the gateway holds the
BLE link, publishes to the host's MQTT broker (same topics, HA discovery) and serves the full 3D web app.

| Host | Install |
|---|---|
| **LoxBerry 3.x/4.x** | install `loxberry-ggsgateway-<version>.zip` from the releases in *Plugin Management*; uses the LoxBerry MQTT Gateway, values reach the Miniserver via `ggs/#` |
| **Home Assistant** | add this repository URL under *Apps → Repositories*, install **GGS Gateway**; Mosquitto credentials and ingress are automatic |
| **anything else** | `pip install -r gateway/requirements.txt && cd gateway && python -m ggs_gateway --config config.json` |

Details, Loxone examples and options: [docs/HOST_GATEWAY.md](docs/HOST_GATEWAY.md).

### Web app

<p align="center"><img src="docs/assets/webapp-3d.jpg" alt="3D web app in demo mode" width="90%"></p>

A local single-page app (HTML/JS + optional PHP or Python helper for backups) that connects straight from the
browser over Web Bluetooth. It reads and writes every value, shows a photorealistic 3D grow tent with animated
devices and has a demo mode with a full simulator. Start: `webapp/start-windows.bat` or `webapp/start-mac.command`
→ `http://localhost:8642`. Details (German): [webapp/README.md](webapp/README.md).

### Python CLI

```bash
cd tools && pip install -r requirements.txt
python -m ggs state
python -m ggs set device.fan.shakeLevel 6
python -m ggs backup my_backup.json
```

More: [docs/REVERSE_ENGINEERING.md](docs/REVERSE_ENGINEERING.md#4-tooling-in-this-repository).

## Supported devices

Everything the controller exposes is supported; the bridge announces only what is actually connected.

| Module | Read | Control |
|---|---|---|
| Climate sensor (temperature, humidity, VPD), CO₂, PPFD (SensorPro), soil sensor (temp, moisture, EC) | ✔ | targets & alarms |
| LED light 1 / light 2 (incl. schedule, sunrise, PPFD mode, heat protection) | ✔ | on/off, brightness, mode, every field |
| Clip fan (level, oscillation, natural wind, schedule, cycle, climate modes) | ✔ | ✔ |
| Inline fan (speed, standby, CO₂ cut-off, schedule, cycle, climate modes) | ✔ | ✔ |
| Humidifier, dehumidifier, heater | ✔ | on/off, level, mode, schedule |
| AC5 / AC10 smart outlet strip (O1–O10) | ✔ | on/off, mode |
| Day/night targets, alarms, buzzer, clock & time zone, alarm log, full backup/restore | ✔ | ✔ |

## Protocol in a nutshell

```
AA AA | 00 03 | len | ver (1 plain / 2 AES) | CRC16(payload) | total | offset | chunk_len | chunk | CRC16(frame)
```

- GATT service `0x00FF`: write `FF02`, notify `FF01`; no pairing; one connection at a time
- requests are sent like the vendor app (**v2, AES-128-CBC with the public static product key**) with automatic fallback
  to plaintext v1 – both verified on firmware 3.11, so newer firmware that might insist on encryption stays controllable
- `getDevSta`, `getSysSta`, `getConfigFile`, `getConfigField`, `getAlarmLog`, `setConfigField`, `setDevTimezone`
- `setConfigField` **replaces whole blocks** → always read-modify-write-verify

Full specification: [docs/PROTOCOL.md](docs/PROTOCOL.md) · [docs/COMMANDS.md](docs/COMMANDS.md)

## Privacy and security

- **No personal data in this repository.** No MAC addresses, device or account ids, personal
  credentials, captures or backups (the only key in the code is the vendor's public, product-wide v2 key).
  `.gitignore`, a pre-commit hook and a CI job (`scripts/leak_scan.py`) guard against accidental leaks.
- **Credentials live only on the ESP32** (NVS) or in a git-ignored `secrets.h`.
- The controller itself has no BLE authentication – anyone in radio range can control it. Read
  [docs/SECURITY_FINDINGS.md](docs/SECURITY_FINDINGS.md) and [SECURITY.md](SECURITY.md).

## Repository layout

```
firmware/            ESP32-C6 bridge (PlatformIO + Arduino IDE)
  GGS_Bridge/        sources, partitions.csv, secrets.example.h
zigbee/
  zigbee2mqtt/       external converter ggs_bridge.mjs
  zha/               notes for ZHA
webapp/              local Web Bluetooth app with 3D visualisation
tools/               Python library + CLI (ggs) and offline tests
gateway/             host gateway (BLE ⇄ MQTT ⇄ web app), python -m ggs_gateway
loxberry/            LoxBerry plugin (plugin.cfg, install scripts, PHP page) – ZIP via scripts/build_packages.py
ha-addon/            Home Assistant app (repository.yaml in the root); app/ is generated by scripts/build_packages.py
docs/                protocol, commands, MQTT, Zigbee, firmware, RE methodology, security observations
scripts/             leak scanner, pre-commit hook, package builder
```

## Disclaimer

Independent community project, **not affiliated with, endorsed or supported by Spider Farmer**. Product names are
used only to describe compatibility. The protocol was reverse engineered on the author's own hardware for
interoperability. Controller firmware updates may change the behaviour. Climate devices such as heaters and
humidifiers can cause damage if misconfigured – automate responsibly. Use at your own risk.

---

<p align="center">
  <img src="docs/assets/logo.svg" width="64" alt="logo"><br>
  Developed by <b>cr0'</b> · MIT License · Happy growing 🌱
</p>
