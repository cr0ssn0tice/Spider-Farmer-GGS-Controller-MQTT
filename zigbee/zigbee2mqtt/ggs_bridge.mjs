// Zigbee2MQTT external converter for the GGS Bridge (ESP32-C6) – Spider Farmer GGS controller over Zigbee.
// (c) cr0' – MIT. Install: copy to <z2m data>/external_converters/ggs_bridge.mjs and restart Zigbee2MQTT.
//
// Standard clusters give you sensors, lights, fan levels, climate devices and outlets.
// The "ggs_command" entity tunnels ANY bridge command to the controller (cluster 0xFC00), e.g.
//   set target.temp.targetDay 25.5      get device.fan      mode light 1      time      raw {"method":"getSysSta"}
// and the answer appears in "ggs_result".
import * as m from "zigbee-herdsman-converters/lib/modernExtend";
import * as exposes from "zigbee-herdsman-converters/lib/exposes";
import { Zcl } from "zigbee-herdsman";

const e = exposes.presets;
const ea = exposes.access;

const TUNNEL_EP = 40;
const CHUNK = 60;
const pending = new Map(); // ieee -> {seq, parts[], count}
let seqCounter = 0;

const tunnelCluster = m.deviceAddCustomCluster("ggsTunnel", {
    name: "ggsTunnel",
    ID: 0xfc00,
    attributes: {
        version: { name: "version", ID: 0x0000, type: Zcl.DataType.CHAR_STR },
    },
    commands: {
        request: {
            name: "request",
            ID: 0x00,
            parameters: [
                { name: "seq", type: Zcl.DataType.UINT8 },
                { name: "idx", type: Zcl.DataType.UINT8 },
                { name: "count", type: Zcl.DataType.UINT8 },
                { name: "text", type: Zcl.DataType.CHAR_STR },
            ],
        },
    },
    commandsResponse: {
        response: {
            name: "response",
            ID: 0x01,
            parameters: [
                { name: "seq", type: Zcl.DataType.UINT8 },
                { name: "idx", type: Zcl.DataType.UINT8 },
                { name: "count", type: Zcl.DataType.UINT8 },
                { name: "text", type: Zcl.DataType.CHAR_STR },
            ],
        },
    },
});

const fzTunnel = {
    cluster: "ggsTunnel",
    type: ["commandResponse"],
    convert: (model, msg, publish, options, meta) => {
        const { seq, idx, count, text } = msg.data;
        const key = meta.device.ieeeAddr;
        let p = pending.get(key);
        if (!p || p.seq !== seq || idx === 0) {
            p = { seq, count, parts: new Array(count).fill(undefined) };
            pending.set(key, p);
        }
        p.parts[idx] = text ?? "";
        if (p.parts.some((x) => x === undefined)) return;
        pending.delete(key);
        const full = p.parts.join("");
        let parsed;
        try {
            parsed = JSON.parse(full);
        } catch {
            parsed = { ok: false, error: "unparsable reply", raw: full };
        }
        return { ggs_result: parsed };
    },
};

const tzTunnel = {
    key: ["ggs_command"],
    convertSet: async (entity, key, value, meta) => {
        const text = String(value).trim();
        if (!text) throw new Error("empty command");
        const ep = meta.device.getEndpoint(TUNNEL_EP);
        if (!ep) throw new Error("tunnel endpoint 40 missing – re-pair the bridge");
        const seq = (seqCounter = (seqCounter + 1) & 0xff);
        const count = Math.max(1, Math.ceil(Buffer.byteLength(text) / CHUNK));
        if (count > 16) throw new Error("command too long (max ~960 bytes)");
        const bytes = Buffer.from(text);
        for (let i = 0; i < count; i++) {
            const part = bytes.subarray(i * CHUNK, (i + 1) * CHUNK).toString();
            await ep.command("ggsTunnel", "request", { seq, idx: i, count, text: part }, { disableDefaultResponse: true });
        }
        return { state: { ggs_command: text } };
    },
};

// Analog/binary endpoints with clean property names (one property per endpoint).
const ANALOG_IN = { 11: ["vpd", "kPa", 2, "Vapour pressure deficit"], 13: ["ppfd", "µmol/m²/s", 0, "PPFD (SensorPro)"],
    14: ["soil_temperature", "°C", 1, "Soil temperature"], 15: ["soil_moisture", "%", 1, "Soil moisture"], 16: ["soil_ec", "mS/cm", 2, "Soil EC"] };
const ANALOG_OUT = { 22: ["fan_level", 0, 10, undefined, "Clip fan level (0 = off; switches the fan to manual mode)"],
    23: ["blower_level", 0, 100, "%", "Inline fan speed (0 = off, 25-100 %; manual mode)"],
    24: ["humidifier_level", 0, 10, undefined, "Humidifier level (0 = off; manual mode)"] };
const byName = (table) => Object.fromEntries(Object.entries(table).map(([ep, v]) => [v[0], Number(ep)]));
const round = (v, p) => Math.round(v * 10 ** p) / 10 ** p;

const ggsAnalog = {
    isModernExtend: true,
    fromZigbee: [
        {
            cluster: "genAnalogInput",
            type: ["attributeReport", "readResponse"],
            convert: (model, msg) => {
                const d = ANALOG_IN[msg.endpoint.ID];
                if (d && msg.data.presentValue !== undefined) return { [d[0]]: round(msg.data.presentValue, d[2]) };
            },
        },
        {
            cluster: "genAnalogOutput",
            type: ["attributeReport", "readResponse"],
            convert: (model, msg) => {
                const d = ANALOG_OUT[msg.endpoint.ID];
                if (d && msg.data.presentValue !== undefined) return { [d[0]]: Math.round(msg.data.presentValue) };
            },
        },
        {
            cluster: "genBinaryInput",
            type: ["attributeReport", "readResponse"],
            convert: (model, msg) => {
                if (msg.endpoint.ID === 17 && msg.data.presentValue !== undefined) return { daytime: !!msg.data.presentValue };
            },
        },
    ],
    toZigbee: [
        {
            key: Object.values(ANALOG_OUT).map((v) => v[0]),
            convertSet: async (entity, key, value, meta) => {
                const id = byName(ANALOG_OUT)[key];
                const [, min, max] = ANALOG_OUT[id];
                const v = Math.max(min, Math.min(max, Math.round(Number(value))));
                await meta.device.getEndpoint(id).write("genAnalogOutput", { presentValue: v });
                return { state: { [key]: v } };
            },
            convertGet: async (entity, key, meta) => {
                await meta.device.getEndpoint(byName(ANALOG_OUT)[key]).read("genAnalogOutput", ["presentValue"]);
            },
        },
        {
            key: [...Object.values(ANALOG_IN).map((v) => v[0]), "daytime"],
            convertGet: async (entity, key, meta) => {
                if (key === "daytime") await meta.device.getEndpoint(17).read("genBinaryInput", ["presentValue"]);
                else await meta.device.getEndpoint(byName(ANALOG_IN)[key]).read("genAnalogInput", ["presentValue"]);
            },
        },
    ],
    exposes: [
        ...Object.values(ANALOG_IN).map(([n, unit, , desc]) => e.numeric(n, ea.STATE_GET).withUnit(unit).withDescription(desc)),
        ...Object.values(ANALOG_OUT).map(([n, min, max, unit, desc]) => {
            const x = e.numeric(n, ea.ALL).withValueMin(min).withValueMax(max).withValueStep(1).withDescription(desc);
            return unit ? x.withUnit(unit) : x;
        }),
        e.binary("daytime", ea.STATE_GET, true, false).withDescription("Controller day/night phase"),
    ],
    configure: [
        async (device, coordinatorEndpoint) => {
            const jobs = [
                ...Object.keys(ANALOG_IN).map((id) => [Number(id), "genAnalogInput"]),
                ...Object.keys(ANALOG_OUT).map((id) => [Number(id), "genAnalogOutput"]),
                [17, "genBinaryInput"],
            ];
            for (const [id, cluster] of jobs) {
                const ep = device.getEndpoint(id);
                if (!ep) continue;
                try {
                    await ep.bind(cluster, coordinatorEndpoint);
                    await ep.configureReporting(cluster, [
                        { attribute: "presentValue", minimumReportInterval: 5, maximumReportInterval: 300, reportableChange: 0 },
                    ]);
                } catch (err) {
                    // reporting is optional – the bridge also pushes reports on every controller update
                }
            }
            const tunnel = device.getEndpoint(TUNNEL_EP);
            if (tunnel) await tunnel.bind("ggsTunnel", coordinatorEndpoint).catch(() => {});
        },
    ],
};

const outlets = Array.from({ length: 10 }, (_, i) => `outlet${i + 1}`);

export default {
    zigbeeModel: ["GGS-Bridge"],
    model: "GGS-Bridge",
    vendor: "cr0",
    description: "GGS controller bridge (ESP32-C6): sensors, lights, fans, climate devices, outlets and full command tunnel",
    extend: [
        m.deviceEndpoints({
            endpoints: {
                climate: 10, vpd: 11, co2: 12, ppfd: 13, soil_temp: 14, soil_humi: 15, soil_ec: 16, day: 17,
                light: 20, light2: 21, fan: 22, blower: 23, humidifier: 24, dehumidifier: 25, heater: 26,
                ...Object.fromEntries(outlets.map((o, i) => [o, 30 + i])),
                tunnel: TUNNEL_EP,
            },
            multiEndpointSkip: ["temperature", "humidity", "co2"],
        }),
        m.temperature(),
        m.humidity(),
        m.co2(),
        ggsAnalog,
        m.light({ endpointNames: ["light", "light2"], powerOnBehavior: false, configureReporting: true }),
        m.onOff({ endpointNames: ["dehumidifier", "heater", ...outlets], powerOnBehavior: false }),
        tunnelCluster,
    ],
    fromZigbee: [fzTunnel],
    toZigbee: [tzTunnel],
    exposes: [
        e.text("ggs_command", ea.SET).withDescription(
            "Bridge command, e.g. 'set target.temp.targetDay 25.5', 'get device.fan', 'mode light 1', 'time', 'refresh'",
        ),
        e.text("ggs_result", ea.STATE).withDescription("JSON reply of the last command"),
    ],
};
