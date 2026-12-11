# MQTT interface

Topic root: `<mqtt.base>/<bridge-id>` – default `ggs/<6 hex digits of the ESP32's own MAC>`. The host gateway
([HOST_GATEWAY.md](HOST_GATEWAY.md)) uses the same topics; its id is configurable (default: hash of the host name, `ha` in Home Assistant).
The bridge id is derived from the **ESP32**, never from the controller.

## State (retained)

| Topic | Payload |
|---|---|
| `…/status` | `online` / `offline` (last will) |
| `…/ble` | `online` / `offline` – BLE link to the controller |
| `…/state` | full `getDevSta` data as JSON |
| `…/sys` | `getSysSta` system object as JSON |
| `…/sensor/<key>` | `temp`, `humi`, `vpd`, `co2`, `ppfd`, `tempSoil`, `humiSoil`, `ECSoil`, `isDaySensor`, … |
| `…/<module>/power` | `ON` / `OFF` – module ∈ light, light2, fan, blower, humidifier, dehumidifier, heater |
| `…/<module>/level` | current level |
| `…/<module>/mode` | `manual`, `schedule`, `cycle`, `ppfd`, `temp_only`, `humi_only`, `temp_priority`, `humi_priority`, `temp_and_humi`, `climate_temp`, `climate_humi` |
| `…/outlet/<n>` | `ON` / `OFF` |
| `…/config/<block>` | configuration blocks as JSON, e.g. `…/config/device/fan`, `…/config/target`, `…/config/alarm` |
| `…/link` | host gateway only: `connecting`, `connected`, `disconnected`, `paused`, `disabled` |
| `…/protocol` | host gateway only: active BLE protocol `v1` / `v2` |
| `…/gateway` | host gateway only: `{"version":…,"name":…}` |

## Commands

| Topic | Payload | Action |
|---|---|---|
| `…/<module>/power/set` | `ON` / `OFF` | manual on/off |
| `…/<module>/level/set` | number | manual level (0 = off) |
| `…/<module>/mode/set` | mode name, code or `auto` | change mode |
| `…/outlet/<n>/set` | `ON` / `OFF` | outlet 1–10 |
| `…/outlet/<n>/mode/set` | code | outlet mode (0 manual, 1 schedule, 2 cycle) |
| `…/set/<path>` | JSON value | safe write of any config field, e.g. `…/set/target/temp/targetDay` ← `25.5`, `…/set/device/fan/shakeLevel` ← `6`, `…/set/alarm/temp` ← `{"vmin":18,"vmax":32}` |
| `…/cmd` | text command | anything from the [command language](COMMANDS.md#bridge-command-language-mqtt-cmd-zigbee-ggs_command-serial-console) |
| `…/raw` | `{"method":"…","params":{…}}` | any non-blocked method |
| `…/backup/get` | anything | publishes `getConfigFile` to `…/backup` |
| `…/restore` | backup JSON | writes `device.*`, `alarm`, `target`, `system` block by block (safe write) |
| `…/time/set` | empty or unix time | sync the controller clock (default: bridge NTP time) |
| `…/refresh/set` | anything | re-read state, system and configuration |
| `…/ble/set` | `on`, `off` or minutes | release the BLE link (e.g. `30` = 30 min) so the phone app can connect |

Every command answers on `…/result` (not retained):

```json
{"ok":true,"cmd":"set target.temp.targetDay 25.5","result":{"target":{…}}}
{"ok":false,"cmd":"power heater on","error":"block device.heater is empty on the controller (module not connected?)"}
```

## Home Assistant

With `ha.discovery on` (default) the bridge announces, for every module the controller reports:

- sensors: temperature, humidity, VPD, CO₂, PPFD, soil temperature/moisture/EC, controller firmware
- binary sensors: daytime, BLE link
- `light` entities with brightness for light and light2, `fan` entities with percentage for the clip and inline fan
- switches (+ level numbers) for humidifier, dehumidifier, heater, outlets 1–10
- selects for every module's mode, numbers for day/night targets and fan oscillation
- buttons: sync clock, refresh

Entities become *unavailable* when the bridge or the BLE link is down.

## Examples

```bash
mosquitto_sub -h <broker> -t 'ggs/#' -v
mosquitto_pub -h <broker> -t ggs/<id>/light/level/set -m 70
mosquitto_pub -h <broker> -t ggs/<id>/fan/mode/set -m temp_and_humi
mosquitto_pub -h <broker> -t ggs/<id>/set/target/humi/targetNight -m 55
mosquitto_pub -h <broker> -t ggs/<id>/cmd -m 'get device.blower'
```
