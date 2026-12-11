# GGS Gateway

## Requirements

- Bluetooth adapter on the Home Assistant host (built-in or USB), within ~5–10 m of the controller
- **Mosquitto broker** app (or an external broker in the options) and the **MQTT** integration

## Use

Start the app. It connects to the first controller advertising `SF-GGS-CB` (or to *Controller address*), publishes
under `ggs/ha/…` and creates the entities of the device *GGS Gateway*. **Open web UI** or the **GGS** side panel
shows the web app with the 3D view and every setting.

The controller accepts only **one** Bluetooth connection. To use the vendor app, press *Release BLE for phone
app (30 min)* (button entity) or **BLE freigeben** in the web app. Do not connect other integrations or the ESP32
bridge to the same controller at the same time.

## Options

| Option | Default | Meaning |
|---|---|---|
| `ble_address` | empty | controller address; empty = discover |
| `ble_adapter` | empty | `hci0`, `hci1` …; empty = default |
| `protocol` | `auto` | `auto` (v2 AES with v1 fallback), `v1`, `v2` |
| `poll_seconds` | 10 | state poll interval |
| `mqtt_base` / `mqtt_id` | `ggs` / `ha` | topics `<base>/<id>/…` (see docs/MQTT.md) |
| `ha_discovery` | true | create entities |
| `mqtt_host` … `mqtt_password` | empty | only for an external broker |
| `time_sync`, `timezone`, `timezone_posix` | on, Europe/Berlin | daily clock sync of the controller |

More: https://github.com/cr0ssn0tice/Spider-Farmer-GGS-Controller-MQTT/blob/main/docs/HOST_GATEWAY.md
