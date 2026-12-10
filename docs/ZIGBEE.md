# Zigbee interface

The ESP32-C6 joins your Zigbee network as a **Zigbee 3.0 end device** (`cr0` / `GGS-Bridge`) and keeps the BLE
link to the controller at the same time. Standard ZCL clusters make most functions work in any coordinator;
a manufacturer cluster (`0xFC00`) tunnels every other command.

Enable it with `set links zigbee` (or `mqtt,zigbee`), `save`, `reboot`, then *permit join* in your coordinator.
To leave the network type `zigbee-leave` on the serial console.

## Endpoints

| EP | Cluster(s) | Meaning |
|---|---|---|
| 10 | Temperature, Relative humidity, Time (client reads) | climate sensor |
| 11 | Analog Input | VPD (kPa) |
| 12 | CO₂ concentration | CO₂ (ppm) |
| 13 | Analog Input | PPFD (µmol/m²/s) |
| 14 / 15 / 16 | Analog Input | soil temperature / soil moisture / soil EC |
| 17 | Binary Input | daytime |
| 20 / 21 | On/Off + Level (dimmable light) | light / light2 (level 1–254 ↔ 1–100 %) |
| 22 | Analog Output | clip fan level 0–10 |
| 23 | Analog Output | inline fan 0–100 % (25 % minimum when on) |
| 24 | Analog Output | humidifier level 0–10 |
| 25 / 26 | On/Off (outlet) | dehumidifier / heater |
| 30–39 | On/Off (outlet) | outlets 1–10 of an AC5/AC10 strip |
| 40 | Basic, Identify, **0xFC00 GGS tunnel** | any bridge command |

Switching a light, fan or climate device from Zigbee is a *manual override* (the module is set to mode 0).
Send `mode <module> auto` through the tunnel to return to the automatic mode.

## Zigbee2MQTT

1. Copy [`zigbee/zigbee2mqtt/ggs_bridge.mjs`](../zigbee/zigbee2mqtt/ggs_bridge.mjs) to
   `<zigbee2mqtt data>/external_converters/` and restart Zigbee2MQTT.
2. Permit join, power the bridge with `links` containing `zigbee`.
3. Exposed: `temperature`, `humidity`, `co2`, `vpd`, `ppfd`, `soil_*`, `daytime`, `state_light`/`brightness_light`,
   `state_light2`/`brightness_light2`, `fan_level`, `blower_level`, `humidifier_level`, `state_dehumidifier`,
   `state_heater`, `state_outlet1…10`, **`ggs_command`** and **`ggs_result`**.

```bash
# full control through the tunnel
mosquitto_pub -t zigbee2mqtt/GGS/set -m '{"ggs_command":"set target.temp.targetDay 25.5"}'
mosquitto_pub -t zigbee2mqtt/GGS/set -m '{"ggs_command":"get device.fan"}'
# -> zigbee2mqtt/GGS  {"ggs_result":{"ok":true,"cmd":"get device.fan","result":{…}}, …}
```

## ZHA (Home Assistant)

All standard clusters are discovered automatically (sensors, lights, analog outputs as numbers, outlets).
The tunnel cluster can be used with the `zha.issue_zigbee_cluster_command` action – see
[`zigbee/zha/README.md`](../zigbee/zha/README.md). For the full command set with readable replies, use
Zigbee2MQTT or the MQTT interface.

## Tunnel protocol (cluster 0xFC00, endpoint 40)

| Command | Direction | Payload |
|---|---|---|
| `0x00 request` | coordinator → bridge | `seq:uint8, idx:uint8, count:uint8, text:char_str` |
| `0x01 response` | bridge → coordinator | `seq:uint8, idx:uint8, count:uint8, text:char_str` |

Texts are split into chunks of 60 bytes (fits into one APS frame without fragmentation); the receiver
concatenates `count` chunks with the same `seq`. A request is one command line of the
[command language](COMMANDS.md#bridge-command-language-mqtt-cmd-zigbee-ggs_command-serial-console),
the response is the JSON result (`{"ok":…,"cmd":…,"result"|"error":…}`). Attribute `0x0000` (char string)
holds the tunnel version.

## Clock

The bridge reads the time from the coordinator's Time cluster (Zigbee2MQTT and ZHA answer these reads) and
synchronises the controller clock after start and every 6 h (`time.auto on`).

## Radio coexistence

The ESP32-C6 has one 2.4 GHz radio shared by BLE, Wi-Fi and 802.15.4. **BLE + Zigbee** is the recommended
combination. **BLE + Wi-Fi + Zigbee** (`links mqtt,zigbee`) works through software coexistence but with lower
throughput – if you see Zigbee drop-outs, use one of the two links only.
