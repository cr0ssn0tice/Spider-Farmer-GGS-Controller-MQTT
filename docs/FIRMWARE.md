# Firmware – ESP32-C6 bridge

## Hardware

| Board | Notes |
|---|---|
| **Seeed Studio XIAO ESP32-C6** (recommended) | 4 MB flash, external antenna option – place it within a few metres of the controller |
| Espressif ESP32-C6-DevKitC-1 | same firmware (`esp32c6_devkitc` environment) |

Any 5 V USB supply works. The ESP32-C6 is required for Zigbee (802.15.4 radio); the MQTT-only path would also run
on other ESP32 variants with BLE, but only the C6 is built and tested here.

## Build and flash

### PlatformIO (recommended)

```bash
pip install "platformio>=6.2.0"
cd firmware
pio run -e xiao_esp32c6 -t upload
pio device monitor
```

The `pioarduino` platform (Arduino core 4.x, ESP-IDF 6) is pulled automatically. On Windows run PlatformIO from
PowerShell or cmd – the ESP-IDF tool installer refuses MSYS/Git-Bash shells.

### Arduino IDE

1. Board manager: *esp32 by Espressif* ≥ 4.0.
2. Libraries: *NimBLE-Arduino* (h2zero) ≥ 2.3, *PubSubClient*, *ArduinoJson* ≥ 7.
3. Open `firmware/GGS_Bridge/GGS_Bridge.ino`, board *XIAO_ESP32C6* or *ESP32C6 Dev Module*,
   **Partition scheme: Custom** (uses `partitions.csv` from the sketch folder),
   **Zigbee mode: Zigbee ED (end device)**.

Without a Zigbee mode the firmware still builds; the Zigbee link is then disabled.

## First start – configuration without secrets in the code

Open the serial monitor (115200 baud) and type:

```
set wifi.ssid  <your-wifi>
set wifi.pass  <your-password>
set mqtt.host  <broker-ip>
set mqtt.user  <user>          (optional)
set mqtt.pass  <password>      (optional)
set links      mqtt            (mqtt | zigbee | mqtt,zigbee)
save
reboot
```

Values are stored in the ESP32's NVS. `show` prints them with passwords masked. Alternatively copy
`secrets.example.h` to `secrets.h` (git-ignored) before building.

The controller is found automatically by its advertised name `SF-GGS-CB`. You never need to enter its MAC
address; `set ggs.address …` exists only for setups with several controllers in range (one bridge per controller).

## Console commands

| Command | Meaning |
|---|---|
| `help`, `show`, `status` | help, settings, link status + live state |
| `set <key> <value>`, `save`, `reboot` | configuration (`ggs.proto auto\|v1\|v2` selects the request encoding, default `auto`) |
| `zigbee-leave` | leave the Zigbee network (re-pair) |
| `erase-settings` | delete the bridge settings (the controller is not touched) |
| `power light on`, `level fan 6`, `get device.fan`, `set target.temp.targetDay 25` … | controller commands, see [COMMANDS.md](COMMANDS.md) |

## The BLE link is exclusive

The controller accepts **one** BLE connection. While the bridge is connected, the vendor app cannot connect.
Release the link temporarily with `ble pause 30` (console, MQTT `…/ble/set` ← `30`, or Zigbee tunnel), or
permanently with `ble off`.

## Architecture

```
GGS_Bridge.ino      setup/loop, serial console
ggs_protocol.*      framing v1/v2, CRC-16/Modbus, stream reassembler, method block list
ggs_aes.*           AES-128-CBC + static product keys for protocol v2
ggs_client.*        NimBLE central, request queue (1 in flight, writes ≤ 1/s), safe write, caches
ggs_commands.*      command language shared by MQTT, Zigbee and console
mqtt_bridge.*       Wi-Fi, MQTT topics, Home Assistant discovery, NTP → controller clock
zigbee_bridge.*     Zigbee end device, 26 endpoints, tunnel cluster 0xFC00
settings.*          NVS configuration (+ optional secrets.h defaults)
partitions.csv      4 MB layout: 3.4 MB app, Zigbee storage, core dump
```

Resource use (XIAO ESP32-C6, all links compiled in): ~1.8 MB flash (52 % of the app partition), ~66 KB static RAM.
