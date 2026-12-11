# GGS Local – Growzelt-Steuerung per Bluetooth im Browser

Lokale Web-App für den **Spider Farmer GGS Controller (SF-GGS-CB)**: Verbindung direkt per Bluetooth aus dem
Browser, alle Werte lesen, alle Geräte steuern, 3D-Growzelt (120 × 60 × 180 cm) mit animierten Geräten.
Keine App, keine Cloud, kein Konto, keine Internetverbindung nötig (three.js liegt lokal in `vendor/`).

## Starten
| System | Schritt |
|---|---|
| Windows | `start-windows.bat` doppelklicken → öffnet `http://localhost:8642` |
| macOS | `start-mac.command` (einmal: Rechtsklick → Öffnen) |
| manuell | `python server.py` **oder** `php -S 127.0.0.1:8642` im Ordner |

Dann in **Chrome oder Edge** auf **Verbinden** klicken und `SF-GGS-CB` wählen.
- Web Bluetooth gibt es nur in Chromium-Browsern (Chrome, Edge, Opera, Brave). Safari und Firefox können es nicht;
  dort funktioniert nur der **Demo-Modus**.
- Die Seite muss über `http://localhost` laufen (sicherer Kontext); `file://` reicht nicht.
- macOS: Systemeinstellungen → Datenschutz → Bluetooth → Browser erlauben.
- Der GGS erlaubt **nur eine** BLE-Verbindung. Solange die Web-App verbunden ist, sieht die Spider-Farmer-App
  den Controller nicht (und umgekehrt).
- `http://localhost:8642/?demo` startet direkt den Demo-Modus mit allen Geräten des Ökosystems.

### Über das GGS Gateway (LoxBerry, Home Assistant, Raspberry Pi …)

Liefert das [GGS Gateway](../docs/HOST_GATEWAY.md) die Seite aus, erkennt die App das automatisch und verbindet
sich per WebSocket mit dem Gateway, das die BLE-Verbindung auf dem Host hält. Dann funktioniert **jeder Browser**
(auch Safari, Firefox, Handy, Tablet), ohne Web Bluetooth. **BLE freigeben** gibt die Verbindung 30 min für die
Spider-Farmer-App frei, **BLE übernehmen** holt sie zurück. Backups landen auf dem Host.

## Funktionen
- **3D-Zelt**: Licht (Helligkeit, Lichtkegel), UV-/Zusatzleiste, Clip-Fan (Drehzahl, Schwenken), Inline-Abluft
  mit Aktivkohlefilter (Laufrad, Abluftstrom), Befeuchter (Nebel), Entfeuchter, Heizung (Glühen, Wärme),
  Steckdosenleiste (LED je Dose), Controller mit Live-Display, Sensoren, Bodensensoren, Pflanzen im Luftstrom.
  Gerät oder Beschriftung anklicken → Steuerung. Nicht angeschlossene Geräte erscheinen halbtransparent.
- **Fotorealistisches Rendering**: PBR-Materialien mit prozeduralen Texturen (Zeltgewebe, Mylar-Raster, Lochblech,
  Filz, Beton), weiche Schatten, Flächenlicht der LED-Leisten, Umgebungsverdeckung (GTAO), Bloom, SMAA, ACES-Tonemapping.
  Geräteoptik an die Produktfotos angelehnt (Graphit + Orange), ohne Logos. Auswahl **Qualität: hoch/mittel/niedrig**
  in der Leiste über dem 3D-Bild; ohne manuelle Wahl wird bei < 24 FPS automatisch heruntergestuft.
- **Geräte**: Schnellbedienung (Ein/Aus, Stufe, Modus) und alle Felder jedes Moduls; zusätzlich Rohdaten-Editor (JSON).
- **Klima & Plan**: Sollwerte Tag/Nacht (Temperatur, Feuchte, CO₂, Hysterese), Tag-Zeitfenster, Grow-Plan (Anzeige).
- **Alarme**: alle Alarmgrenzen, Alarmhistorie (bis 200 Einträge).
- **System**: Firmware, Laufzeit, WLAN-Pegel, Uhrabweichung, **Uhr stellen**, Summer/Zeitformat,
  Backup (Datei oder lokal im Ordner `backups/`) und Wiederherstellung mit Vorschau der abweichenden Blöcke.
- **Konsole**: beliebige Anfragen, Protokoll, Rohframes.

## Geräte (Katalog)
| Modul (keyPath) | Gerät | Status |
|---|---|---|
| `device/light` | LED-Leuchte SE/G/SF-Serie | live verifiziert |
| `device/light2` | 2. Leuchte / Glow-Bar / UVR | Felder wie light, Prior Art |
| `device/fan` | 6" Clip Fan (Umluft, 1–10, Schwenken, Naturwind) | live verifiziert |
| `device/blower` | Inline-Abluft (25–100 %) | live verifiziert |
| `device/humidifier` | 5-L-Cool-Mist-Befeuchter | live verifiziert |
| `device/dehumidifier` | Entfeuchter | live (Zeitfenster) |
| `device/heater` | RJ12-Heizung | Prior Art |
| `outlet/O1…O10` | GGS AC5 / AC10 / S-Station Smart Outlet | Prior Art |
| Sensoren | eingebaut (T/rF/VPD), SensorPro 5-in-1 (CO₂, PPFD), Soil Sensor Pro (T, Feuchte, EC) | Werte aus `getDevSta` |

## Sicherheit beim Schreiben
Der Controller **ersetzt bei jedem Schreibbefehl den ganzen Block** (ein unvollständiger Block löscht die
übrigen Einstellungen). Die App schreibt deshalb immer so:
1. Block frisch vom Gerät lesen,
2. nur die geänderten Felder einsetzen,
3. den vollständigen Block senden (höchstens 1 Schreibbefehl pro Sekunde),
4. zurücklesen und mit dem Gesendeten vergleichen (✓ oder Warnung).

Gesperrt, auch in der Konsole: OTA/Firmware, Reset, Bind/Unbind/Pairing, WLAN-Einrichtung, Debug, Löschen.
Der Grow-Plan wird nur angezeigt, nicht geschrieben.

## Technik
- Protokoll v2 wie die Hersteller-App (AES-128-CBC mit dem öffentlichen, produktweiten Schlüssel, `js/aes.js`)
  mit automatischem Fallback auf v1 (Klartext-JSON). Einstellbar unter *Einstellungen → Protokoll*.
- Fragmentgröße 150 Byte (einstellbar 60/100/150/400). Größere Writes würde der Browser als „Long Write“
  senden, und die ignoriert der Controller.
- Dateien: `js/protocol.js` (Rahmen v1/v2, CRC, Reassembler), `js/aes.js` (AES-128-CBC), `js/ble.js` (Web Bluetooth), `js/gateway.js` (WebSocket zum GGS Gateway), `js/sim.js` (Simulator),
  `js/catalog.js` (Geräte und Felder), `js/scene.js` (3D), `js/app.js` (Oberfläche), `api.php` / `server.py` (Backups).
- three.js r170 (MIT), siehe `vendor/LICENSE-three.txt`.
