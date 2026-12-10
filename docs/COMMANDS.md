# Command reference (firmware 3.11)

✔ = verified live · PA = from prior art (vendor app traffic), not verified on 3.11 · ? = unconfirmed

## Read

| Method | params | `data` |
|---|---|---|
| `getDevSta` ✔ | – | `sensor{temp,humi,vpd,co2?,ppfd?,tempSoil?,humiSoil?,ECSoil?,isDayEnvTarget,isDaySensor}`, `light{modeType,on,level}`, `light2`, `fan{on,level}`, `blower{on,level}`, `humidifier{modeType,on,level}`, `dehumidifier`, `heater`, `outlet{O1..O10}`, `alarmLast`, `oplogLast` – only connected modules appear |
| `getSysSta` ✔ | – | `sys{ver,hwver,hwcode,buildTime,localtime,timezone,TZ,gmtoff,upCount,upTime,mem,UTC,tzoff,verUpdateNum,verUpdateTime,verUpdateWho,wifi{…},eth{…},mqtt{isConnect},bluetooth{isConnect}}` |
| `getConfigFile` ✔ | – | `configFile{device,alarm,system,target,plan}` (≈ 6 KB, ~15 frames) |
| `getConfigField` ✔ | `{"keyPath":[…]}` | sub-tree, e.g. `["device","fan"]` → `{"fan":{…}}`; unknown path → `{}`; list indices are **not** supported |
| `getAlarmLog` ✔ | `{"limit":n,"id":start}` | `{count, list[{id,epoch,devType,alarmType?}]}`; `{"limit":200}` returns the whole log |

Valid `getConfigField` key paths: `["device"]`, `["device",<module>]`, `["alarm"]`, `["target"]`, `["system"]`,
`["plan"]`, `["plan","stage"]`, `["outlet"]`, `["outlet","O<n>"]` and any deeper object path such as
`["target","temp"]` or `["device","light","mLevel"]`.

## Write

| Method | params | Effect |
|---|---|---|
| `setConfigField` ✔ | `{"keyPath":["device",M], M:{full block}}` | module configuration – **replaces the block** |
| `setConfigField` ✔ | `{"keyPath":[K], K:{full block}}`, K ∈ `alarm`,`target`,`system` | flat blocks |
| `setConfigField` PA | `{"keyPath":["outlet","O<n>"], "O<n>":{"modeType":0,"mOnOff":1}}` | smart outlet strip (AC5/AC10) |
| `setDevTimezone` ✔ | `{"timezone":"Europe/Berlin","TZ":"CET-1CEST,M3.5.0,M10.5.0/3","UTC":<unix>,"gmtoff":0}` | sets time zone **and** clock |
| `setSensorHeating` PA | `{"on":0|1}` | sensor cleaning cycle (heats for ~2 h) – not exposed by the bridge |

Methods that this project **never** sends (blocked in all three implementations): firmware update/OTA, reset,
bind/unbind/pairing, Wi-Fi provisioning (`setWifi`), activation (`setDevActive`, `setDevDeactive`), debug, erase.

## Modules (`device.<module>`)

| Module | Fields (✔ live, PA prior art) | Manual level |
|---|---|---|
| `light`, `light2` | `modeType`, `mOnOff` PA, `mLevel`, `lastAutoModeType`, `timePeriod[{enabled,weekmask,startTime,endTime,brightness,fadeTime}]`, `ppfdPeriod[…]`, `ppfdMinBrightness`, `ppfdMaxBrightness`, `darkTemp`, `offTemp` | 0–100 % (schedule brightness 11–100, PPFD target 20–2000) |
| `fan` (clip fan) | `modeType`, `mOnOff`, `mLevel`, `maxSpeed`, `minSpeed`, `shakeLevel` (oscillation 0–10), `natural`, `timePeriod[…]`, `cycleTime{weekmask,startTime,openDur,closeDur,times}` | 1–10 |
| `blower` (inline fan) | `modeType`, `mOnOff`, `mLevel`, `maxSpeed`, `minSpeed` (0 or 25–39), `closeCO2`, `timePeriod[…]`, `cycleTime{…}` | 25–100 % |
| `humidifier` | `modeType`, `mOnOff`, `mLevel`, `timePeriod[…]` | 0–10 |
| `dehumidifier` | `modeType`, `mOnOff`, `mLevel`, `timePeriod[…]` | 0–10 |
| `heater` | `modeType`, `mOnOff`, `mLevel`, `timePeriod[…]` (PA) | 0–10 |

Times are seconds since midnight (`startTime`, `endTime`), durations in seconds, `weekmask` bit 0 = Monday … bit 6 = Sunday (127 = every day).

### Mode codes (`modeType`)

| Code | Light | Fan / inline fan | Humidifier / dehumidifier / heater |
|---|---|---|---|
| 0 | manual | manual | manual |
| 1 | schedule | schedule | schedule |
| 2 | – | cycle | cycle |
| 3 | – | climate: temperature only | climate: temperature |
| 4 | – | climate: humidity only | climate: humidity (seen live on a humidifier) |
| 7 | – | climate: temperature first | – |
| 8 | – | climate: humidity first | – |
| 12 | PPFD control (SensorPro) | – | – |
| 13 | – | climate: temperature and humidity | – |

## Other blocks

| Block | Fields |
|---|---|
| `target` | `dayTime{startTime,endTime}`, `temp{targetDay,targetNight,deadband}`, `humi{…}`, `co2{…}` |
| `alarm` | `temp`, `humi`, `co2`, `tempSoil`, `humiSoil`, `ECSoil`, `vpd` each `{vmin,vmax}`; `ppfd{vmax}`; `devOffline`, `lightTemp`, `dehumiWaterFull`, `humiWaterLess` |
| `system` | `buzzer`, `lan`, `hour`, `verUpdateNum`, `verUpdateTime`, `verUpdateWho` – always write all six |
| `plan` | grow plan, five stages (~4 KB) – read only in this project |

## Bridge command language (MQTT `cmd`, Zigbee `ggs_command`, serial console)

```
power  <module> on|off            level  <module> <n>          mode <module> <code>|auto
outlet <1-10> on|off              outlet <1-10> mode <code>
set    <dotted.path> <json>       get    <dotted.path>         (state.<path> / sys.<path> read the cache)
time   [unix_utc]                 refresh                      raw {"method":"…","params":{…}}
ble    on|off|pause <minutes>
```

`power`/`level` switch the module to manual mode (0) in the same write; `mode <module> auto` returns to the
last automatic mode. Examples: `set target.temp.targetDay 25.5`, `set device.light.timePeriod.0.brightness 80`,
`get device.fan`, `get state.sensor.vpd`.
