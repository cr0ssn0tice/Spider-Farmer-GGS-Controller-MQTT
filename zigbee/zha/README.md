# ZHA (Home Assistant Zigbee)

The bridge uses standard clusters, so ZHA creates these entities without a quirk:

| Endpoint | Entity |
|---|---|
| 10 | temperature, humidity |
| 11, 13–16 | analog input sensors (VPD, PPFD, soil temperature/moisture/EC) |
| 12 | CO₂ |
| 17 | binary sensor (daytime) |
| 20, 21 | lights with brightness (light, light2) |
| 22–24 | number entities (clip fan, inline fan, humidifier level) |
| 25, 26, 30–39 | switches (dehumidifier, heater, outlets 1–10) |

## Sending tunnel commands from ZHA

Developer tools → Actions → `zha.issue_zigbee_cluster_command`:

```yaml
action: zha.issue_zigbee_cluster_command
data:
  ieee: "<bridge ieee>"
  endpoint_id: 40
  cluster_id: 64512          # 0xFC00
  cluster_type: in
  command: 0                 # request
  command_type: server
  params:
    seq: 1
    idx: 0
    count: 1
    text: "set target.temp.targetDay 25.5"
```

Commands longer than 60 bytes have to be split (`idx`/`count`). ZHA does not decode the `0x01 response`
command without a quirk, so the result is only visible on the bridge's serial console. For readable results
use Zigbee2MQTT ([`../zigbee2mqtt/ggs_bridge.mjs`](../zigbee2mqtt/ggs_bridge.mjs)) or MQTT.
