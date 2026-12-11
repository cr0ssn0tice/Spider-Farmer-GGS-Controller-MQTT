# Host gateway – LoxBerry plugin, Home Assistant app, any Linux box

The **GGS Gateway** does what the ESP32-C6 bridge does, but runs on a computer that is already close to the grow
tent and has Bluetooth: a LoxBerry, a Home Assistant server, a Raspberry Pi, a NAS, a PC.

* holds the BLE link to the controller (protocol v2 AES with v1 fallback, reconnects on its own),
* bridges it to the MQTT broker **of the host system** – same topics as the ESP32 bridge ([MQTT.md](MQTT.md)),
  including Home Assistant discovery,
* serves the complete **GGS Local web app with the 3D view**. The page talks to the gateway over a WebSocket, so
  any browser works – no Web Bluetooth needed, also on phones and tablets.

```mermaid
flowchart LR
    GGS["GGS controller<br/>SF-GGS-CB"] <-- "BLE (v2 AES / v1)" --> GW["GGS Gateway<br/>python -m ggs_gateway"]
    GW <-- "MQTT" --> Broker[("host broker<br/>LoxBerry MQTT Gateway / Mosquitto app")]
    GW <-- "HTTP + WebSocket" --> Browser["GGS Local web app<br/>(3D, every setting)"]
    Broker --> MS["Loxone Miniserver<br/>(via LoxBerry MQTT Gateway)"]
    Broker --> HA["Home Assistant<br/>(MQTT discovery)"]
```

Code: [`gateway/ggs_gateway`](../gateway/ggs_gateway) (uses the BLE library in [`tools/ggs`](../tools/ggs)).
Packages: [`loxberry/`](../loxberry) and [`ha-addon/ggs_gateway`](../ha-addon/ggs_gateway), both assembled by
`python scripts/build_packages.py`.

> **One BLE link.** The controller accepts a single Bluetooth connection. While the gateway is connected, the
> vendor app cannot connect. Use **BLE freigeben** in the web app, the *Release BLE* button entity, or MQTT
> `…/ble/set` ← `30` to release the link for 30 minutes. Do not run the ESP32 bridge or another integration for
> the same controller at the same time.

---

## 1. LoxBerry plugin

Requirements: LoxBerry **3.0 or newer** with a Bluetooth adapter (Raspberry Pi 3/4/5 built-in or a USB dongle)
within ~5–10 m of the controller. The MQTT Gateway of LoxBerry is used automatically.

**Install**

1. Download `loxberry-ggsgateway-<version>.zip` from the
   [releases](https://github.com/cr0ssn0tice/Spider-Farmer-GGS-Controller-MQTT/releases) (or build it:
   `python scripts/build_packages.py` → `dist/`).
2. LoxBerry → *Plugin Management* → *Install new plugin* → select the ZIP. Installation installs `bluez`,
   creates a Python environment (bleak, paho-mqtt, aiohttp) and the service `ggsgateway` (user `loxberry`,
   group `bluetooth`). Allow a few minutes on a Raspberry Pi.
3. Open the plugin page *GGS Gateway*. Status shows the BLE and MQTT state. Without a configured address the
   gateway connects to the first controller advertising `SF-GGS-CB`.

**Troubleshooting the installation**

If the installation log shows `Error updating apt database` / `404 Not Found`, the LoxBerry has package sources that
no longer exist (typical on Debian 11 *bullseye*: `bullseye-backports`, old `nodesource node_18`). The plugin
installs anyway since 2.2.1 (it needs nothing from apt except `bluez`, usually already installed), but to repair
the system via SSH:

```bash
grep -rl "bullseye-backports" /etc/apt/sources.list /etc/apt/sources.list.d/ \
  | xargs -r sudo sed -i 's#deb.debian.org/debian bullseye-backports#archive.debian.org/debian bullseye-backports#'
sudo mv /etc/apt/sources.list.d/nodesource.list /root/nodesource.list.disabled 2>/dev/null
sudo apt update
```

**Bluetooth does not connect („connecting“ forever)**

The status page shows a *Bluetooth diagnosis*; the same appears in the log. Typical causes on a Raspberry Pi:

| Log / diagnosis | Fix (SSH) |
|---|---|
| `Failed to activate service 'org.bluez'` / *bluetoothd NOT running* | BlueZ is not running – usually because there is no adapter (next rows) |
| *Bluetooth is disabled in /boot/config.txt (dtoverlay=disable-bt)* | `sudo nano /boot/config.txt` (or `/boot/firmware/config.txt`), put `#` before the line, reboot |
| *Bluetooth kernel modules are blocked in /etc/modprobe.d* (LoxBerry images ship `dietpi-disable_bluetooth.conf`) | as root: `mv /etc/modprobe.d/dietpi-disable_bluetooth.conf /root/` and `reboot` |
| *no Bluetooth adapter*, Raspberry Pi | `sudo apt install pi-bluetooth && sudo systemctl enable --now hciuart bluetooth`, or use a USB dongle |
| *soft-blocked* | `sudo rfkill unblock bluetooth` |
| *no controller found in the scan* | controller out of range, or the phone app / ESP32 bridge holds the only BLE link |

Quick check: `ls /sys/class/bluetooth; systemctl status hciuart bluetooth --no-pager; rfkill list`.
For an issue report set the log level to **debug**, reproduce and copy the *Log* tab (MAC addresses are shortened).

**Plugin page**

| Tab | Content |
|---|---|
| Einstellungen / Settings | controller address, adapter, protocol, poll interval, MQTT (LoxBerry broker or own), base topic, HA discovery, web port, clock sync |
| Web-App (3D) | the full GGS Local web app, embedded; *Open in new tab* for full screen |
| Log | last 300 lines of `log/plugins/ggsgateway/ggsgateway.log`, restart button |

The web app runs on its own port (default **8642**). It is protected by a random token created at
installation; the plugin page passes it on and the browser keeps it as a cookie. If LoxBerry itself is opened via
HTTPS, the browser blocks the embedded HTTP page – use *Open in new tab*.

**Loxone Miniserver**

The plugin ships `mqtt_subscriptions.cfg` with `ggs/#`, so the LoxBerry MQTT Gateway subscribes to everything the
gateway publishes and forwards it to the Miniserver. Topics and JSON are flattened with `_`:

| MQTT | Miniserver virtual input (MQTT Gateway naming) |
|---|---|
| `ggs/<id>/sensor/temp` = `25.4` | `ggs_<id>_sensor_temp` |
| `ggs/<id>/light/level` = `85` | `ggs_<id>_light_level` |
| `ggs/<id>/state` = `{"sensor":{"humi":58.7}}` | `ggs_<id>_state_sensor_humi` |
| `ggs/<id>/ble` = `online` | `ggs_<id>_ble` |

Text values (`ON`/`OFF`, `online`/`offline`, mode names) can be turned into numbers with *MQTT Gateway →
Conversions*, one per line, e.g. `ON=1`, `OFF=0`, `online=1`, `offline=0`. Conversions apply to all incoming
data of the MQTT Gateway, not only to this plugin.

Commands from the Miniserver go through the MQTT Gateway's UDP input (default port **11884** on the LoxBerry):
create a *virtual UDP output* to the LoxBerry with that port and a command such as

```
publish ggs/<id>/heater/power/set <v>          (<v> 0/1 works: 0 = off, 1 = on)
publish ggs/<id>/light/level/set <v>
publish ggs/<id>/set/target/temp/targetDay <v>
```

Every command of [MQTT.md](MQTT.md#commands) works (power, level, mode, outlets, any config field via `…/set/<path>`).
The MQTT Gateway also offers an HTTP interface; see its plugin page for the exact URL.

**Files**

| Path (relative to `$LBHOMEDIR`) | Content |
|---|---|
| `config/plugins/ggsgateway/ggsgateway.json` | settings (mode 600 – contains the MQTT password if set and the web token) |
| `data/plugins/ggsgateway/venv` | Python environment |
| `data/plugins/ggsgateway/backups` | configuration backups saved from the web app |
| `log/plugins/ggsgateway/ggsgateway.log` | gateway log |
| `/etc/systemd/system/ggsgateway.service` | service (removed on uninstall) |

---

## 2. Home Assistant app (add-on)

Requirements: Home Assistant OS or Supervised, a Bluetooth adapter usable by BlueZ, the **Mosquitto broker**
app (or any external broker) and the **MQTT** integration.

1. *Settings → Apps (Add-ons) → App store → ⋮ → Repositories* → add
   `https://github.com/cr0ssn0tice/Spider-Farmer-GGS-Controller-MQTT`.
2. Install **GGS Gateway**, start it. The broker credentials come from the Supervisor (`services: mqtt`), the
   entities appear through MQTT discovery under the device *GGS Gateway*.
3. *Open web UI* (or the **GGS** side panel) shows the 3D web app through ingress – login and TLS are handled by
   Home Assistant, no port is opened.

Options: controller address, adapter, protocol (`auto`/`v1`/`v2`), poll interval, base topic and id (default
`ggs/ha/…`), discovery on/off, optional external broker, clock sync, time zone, log level.

The app needs `host_dbus` to reach BlueZ on the host. Home Assistant's own Bluetooth integration may use the same
adapter for passive scanning, that is fine; but do not let another integration *connect* to the controller.

---

## 3. Standalone (any computer)

```bash
pip install -r gateway/requirements.txt          # bleak, paho-mqtt, aiohttp
cp gateway/config.example.json gateway/config.json   # edit broker and port
cd gateway && python -m ggs_gateway --config config.json
# web app: http://127.0.0.1:8642/   ·   without hardware: add --simulate
```

| Option | Meaning |
|---|---|
| `--mode standalone\|loxberry\|homeassistant` | where MQTT credentials come from (`mqtt.source: auto`) |
| `--simulate` | simulated controller (whole-block replace like the real one) – for tests and demos |
| `--no-mqtt`, `--no-web` | disable one side |
| `--webroot`, `--data` | web app directory, data directory for backups |

`web.host` defaults to `0.0.0.0` in the example; set a `web.token` before exposing the port in a network.

---

## 4. Web app in gateway mode

The page detects the gateway (`gw/info`) and connects automatically. Differences to Web Bluetooth mode:

* Status pill: *Gateway · GGS verbunden* / *Gateway · BLE verbindet …*; footer shows *über GGS Gateway*.
* **BLE freigeben / BLE übernehmen** releases the link for the phone app and takes it back.
* State, system and configuration reads are answered from the gateway cache when fresh – the controller handles
  one request at a time, so several open browsers do not multiply the BLE traffic.
* Writes still follow the safe-write pattern (read → change → whole block → read back) and the method blocklist is
  enforced in the gateway as well (OTA, reset, pairing, Wi-Fi, activation, debug, erase).
* Backups are stored on the host (`api.php` endpoints implemented by the gateway).

WebSocket protocol (`gw/ws`, JSON): client → `{"id":1,"op":"request","method":"getDevSta","params":…}`,
`{"op":"ble","action":"pause|on|off","minutes":30}`, `{"op":"proto","value":"auto|v1|v2"}`, `{"op":"cmd","line":"level fan 5"}`;
server → `hello`/`status` (link state), `message` (state pushes), `reply`, `proto`, `log`.

## 5. Tests

`tools/tests/test_gateway.py` runs the gateway against the simulator with an in-process MQTT broker (amqtt) and
checks discovery, every command type, the blocklist, the web token, static file confinement, the backup API, the
WebSocket requests, BLE release/resume and reconnecting after a lost link. `test_gateway_config.py` covers the
LoxBerry `general.json` and Home Assistant option handling.

```bash
pip install bleak paho-mqtt aiohttp amqtt pytest && python -m pytest tools/tests
```
