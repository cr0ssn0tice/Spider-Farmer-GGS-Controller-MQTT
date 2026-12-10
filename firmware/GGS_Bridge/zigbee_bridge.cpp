#include "zigbee_bridge.h"
#include "settings.h"

#if !defined(ZIGBEE_MODE_ED) && !defined(ZIGBEE_MODE_ZCZR)
// Built without Zigbee support (Arduino IDE: Tools -> Zigbee mode). MQTT keeps working.
void ZigbeeBridge::begin() { Serial.println("[zb] firmware built without Zigbee mode – Zigbee disabled"); }
void ZigbeeBridge::loop() {}
bool ZigbeeBridge::connected() { return false; }
void ZigbeeBridge::leave() {}
void ZigbeeBridge::onBle(bool) {}
void ZigbeeBridge::publishState() {}
void ZigbeeBridge::publishConfig(const String&) {}
#else

#include "Zigbee.h"
#include "ezbee/zcl/cluster/custom.h"
#include <sys/time.h>

using namespace ggs;

static constexpr uint16_t kTunnelCluster = 0xFC00;
static constexpr uint8_t kTunnelEp = 40;
static constexpr uint8_t kCmdRequest = 0x00;   // coordinator -> bridge   [seq][idx][count][zcl string]
static constexpr uint8_t kCmdResponse = 0x01;  // bridge -> coordinator   [seq][idx][count][zcl string]
static constexpr size_t kChunk = 60;           // bytes of text per frame (fits a non-fragmented APS frame)

// ------------------------------------------------------------------ endpoints
static ZigbeeTempSensor zbClimate(10);
static ZigbeeAnalog zbVpd(11);
static ZigbeeCarbonDioxideSensor zbCo2(12);
static ZigbeeAnalog zbPpfd(13);
static ZigbeeAnalog zbSoilTemp(14);
static ZigbeeAnalog zbSoilHumi(15);
static ZigbeeAnalog zbSoilEc(16);
static ZigbeeBinary zbDay(17);
static ZigbeeDimmableLight zbLight(20);
static ZigbeeDimmableLight zbLight2(21);
static ZigbeeAnalog zbFan(22);
static ZigbeeAnalog zbBlower(23);
static ZigbeeAnalog zbHumid(24);
static ZigbeePowerOutlet zbDehum(25);
static ZigbeePowerOutlet zbHeater(26);
static ZigbeePowerOutlet* zbOutlet[10];

// endpoint with Basic + Identify + the manufacturer tunnel cluster
class ZigbeeTunnel : public ZigbeeEP {
 public:
  explicit ZigbeeTunnel(uint8_t ep) : ZigbeeEP(ep) {
    _device_id = EZB_ZHA_SIMPLE_SENSOR_DEVICE_ID;
    _ep_config = {.ep_id = ep, .app_profile_id = EZB_AF_HA_PROFILE_ID, .app_device_id = EZB_ZHA_SIMPLE_SENSOR_DEVICE_ID, .app_device_version = 0, .reserved = 0};
    _ep_desc = ezb_af_create_endpoint_desc(&_ep_config);
    ezb_af_endpoint_add_cluster_desc(_ep_desc, ezb_zcl_basic_create_cluster_desc(nullptr, EZB_ZCL_CLUSTER_SERVER));
    ezb_af_endpoint_add_cluster_desc(_ep_desc, ezb_zcl_identify_create_cluster_desc(nullptr, EZB_ZCL_CLUSTER_SERVER));
    ezb_zcl_custom_cluster_config_t cfg = {.cluster_id = kTunnelCluster, .init_func = nullptr, .deinit_func = nullptr};
    ezb_zcl_cluster_desc_t tunnel = ezb_zcl_custom_create_cluster_desc(&cfg, EZB_ZCL_CLUSTER_SERVER);
    static char version[] = "\x05" "2.0.0";   // attr 0x0000: protocol/firmware version (ZCL char string)
    ezb_zcl_custom_cluster_desc_add_attr(tunnel, 0x0000, EZB_ZCL_ATTR_TYPE_STRING, EZB_ZCL_ATTR_ACCESS_READ_ONLY, version);
    ezb_af_endpoint_add_cluster_desc(_ep_desc, tunnel);
  }
};
static ZigbeeTunnel zbTunnel(kTunnelEp);

// ------------------------------------------------------------------ cross-task event queue
// Zigbee callbacks run in the Zigbee task; the GGS client must only be used from loop().
enum EvType : uint8_t { EV_LIGHT, EV_LEVEL, EV_POWER, EV_OUTLET, EV_TUNNEL };
struct Ev { EvType type; uint8_t a; int16_t b; bool on; };
static QueueHandle_t g_events;
static volatile bool g_applying = false;   // true while we mirror controller state -> no echo commands
static void post(const Ev& e) { if (!g_applying && g_events) xQueueSend(g_events, &e, 0); }

// tunnel request reassembly (Zigbee task) -> completed lines (loop task)
struct TunnelLine { uint8_t seq; uint8_t srcEp; uint16_t srcAddr; char text[1024]; };
static QueueHandle_t g_lines;
static TunnelLine g_rx;
static uint8_t g_rxSeq = 0xFF, g_rxGot = 0;

static ezb_zcl_status_t tunnelProcess(const ezb_zcl_cmd_hdr_t* h, const uint8_t* p, uint16_t n) {
  if (!h || h->cluster_id != kTunnelCluster || h->cmd_id != kCmdRequest || n < 4) return EZB_ZCL_STATUS_SUCCESS;
  const uint8_t seq = p[0], idx = p[1], cnt = p[2], len = p[3];
  if (4 + len > n || cnt == 0 || idx >= cnt) return EZB_ZCL_STATUS_MALFORMED_CMD;
  if (seq != g_rxSeq || idx == 0) { g_rxSeq = seq; g_rxGot = 0; memset(&g_rx, 0, sizeof g_rx); }
  const size_t off = size_t(idx) * kChunk;
  if (off + len >= sizeof(g_rx.text)) return EZB_ZCL_STATUS_INSUFFICIENT_SPACE;
  memcpy(g_rx.text + off, p + 4, len);
  g_rxGot++;
  if (g_rxGot == cnt) {
    g_rx.seq = seq; g_rx.srcEp = h->src_ep; g_rx.srcAddr = h->src_addr.u.short_addr;
    xQueueSend(g_lines, &g_rx, 0);
    g_rxSeq = 0xFF;
  }
  return EZB_ZCL_STATUS_SUCCESS;
}

static void tunnelSend(uint8_t seq, uint8_t dstEp, uint16_t dstAddr, const String& text) {
  const size_t total = text.length();
  const uint8_t cnt = std::max<size_t>(1, (total + kChunk - 1) / kChunk);
  for (uint8_t i = 0; i < cnt; i++) {
    const size_t off = size_t(i) * kChunk, len = std::min(kChunk, total - std::min(total, off));
    uint8_t buf[4 + kChunk];
    buf[0] = seq; buf[1] = i; buf[2] = cnt; buf[3] = uint8_t(len);
    memcpy(buf + 4, text.c_str() + off, len);
    ezb_zcl_custom_cluster_cmd_t req = {};
    req.cmd_ctrl.dst_addr.addr_mode = EZB_ADDR_MODE_SHORT;
    req.cmd_ctrl.dst_addr.u.short_addr = dstAddr;
    req.cmd_ctrl.dst_ep = dstEp;
    req.cmd_ctrl.src_ep = kTunnelEp;
    req.cmd_ctrl.cluster_id = kTunnelCluster;
    req.cmd_ctrl.fc.direction = 1;          // server -> client
    req.cmd_ctrl.fc.dis_default_rsp = 1;
    req.cmd_id = kCmdResponse;
    req.data_length = 4 + len;
    req.data = buf;
    if (esp_zigbee_lock_acquire(portMAX_DELAY)) {
      ezb_err_t r = ezb_zcl_custom_cluster_cmd_req(&req);
      esp_zigbee_lock_release();
      if (r != EZB_ERR_NONE) log_w("tunnel send failed 0x%x", r);
    }
    delay(15);
  }
}

// ------------------------------------------------------------------ callbacks (Zigbee task)
static void cbLight(bool on, uint8_t lvl) { post({EV_LIGHT, 0, int16_t(lroundf(lvl * 100.0f / 254.0f)), on}); }
static void cbLight2(bool on, uint8_t lvl) { post({EV_LIGHT, 1, int16_t(lroundf(lvl * 100.0f / 254.0f)), on}); }
static void cbFan(float v) { post({EV_LEVEL, 2, int16_t(lroundf(v)), v > 0}); }
static void cbBlower(float v) { post({EV_LEVEL, 3, int16_t(lroundf(v)), v > 0}); }
static void cbHumid(float v) { post({EV_LEVEL, 4, int16_t(lroundf(v)), v > 0}); }
static void cbDehum(bool on) { post({EV_POWER, 5, 0, on}); }
static void cbHeater(bool on) { post({EV_POWER, 6, 0, on}); }
#define OUTLET_CB(n) static void cbOutlet##n(bool on) { post({EV_OUTLET, n, 0, on}); }
OUTLET_CB(1) OUTLET_CB(2) OUTLET_CB(3) OUTLET_CB(4) OUTLET_CB(5) OUTLET_CB(6) OUTLET_CB(7) OUTLET_CB(8) OUTLET_CB(9) OUTLET_CB(10)
static void (*const kOutletCb[10])(bool) = {cbOutlet1, cbOutlet2, cbOutlet3, cbOutlet4, cbOutlet5, cbOutlet6, cbOutlet7, cbOutlet8, cbOutlet9, cbOutlet10};

static void analogIn(ZigbeeAnalog& ep, const char* desc, float mn, float mx, float res, float delta) {
  ep.addAnalogInput();
  ep.setAnalogInputDescription(desc);
  ep.setAnalogInputResolution(res);
  ep.setAnalogInputMinMax(mn, mx);
  ep.setAnalogInputReporting(5, 300, delta);
}
static void analogOut(ZigbeeAnalog& ep, const char* desc, float mn, float mx, void (*cb)(float)) {
  ep.addAnalogOutput();
  ep.setAnalogOutputDescription(desc);
  ep.setAnalogOutputResolution(1);
  ep.setAnalogOutputMinMax(mn, mx);
  ep.onAnalogOutputChange(cb);
}

void ZigbeeBridge::begin() {
  g_events = xQueueCreate(32, sizeof(Ev));
  g_lines = xQueueCreate(2, sizeof(TunnelLine));
  for (int i = 0; i < 10; i++) zbOutlet[i] = new ZigbeePowerOutlet(30 + i);

  if (!Zigbee.role(ZIGBEE_END_DEVICE)) { Serial.println("[zb] role init failed"); return; }
  const char* mf = "cr0";
  const char* model = "GGS-Bridge";
  ZigbeeEP* all[] = {&zbClimate, &zbVpd, &zbCo2, &zbPpfd, &zbSoilTemp, &zbSoilHumi, &zbSoilEc, &zbDay, &zbLight, &zbLight2,
                     &zbFan, &zbBlower, &zbHumid, &zbDehum, &zbHeater, &zbTunnel};
  for (auto* ep : all) { ep->setManufacturerAndModel(mf, model); ep->setPowerSource(ZB_POWER_SOURCE_MAINS); }
  for (auto* ep : zbOutlet) { ep->setManufacturerAndModel(mf, model); ep->setPowerSource(ZB_POWER_SOURCE_MAINS); }

  zbClimate.setMinMaxValue(-20, 80); zbClimate.setTolerance(0.1); zbClimate.addHumiditySensor(0, 100, 0.1);
  zbClimate.setReporting(5, 300, 0.1); zbClimate.setHumidityReporting(5, 300, 0.5);
  analogIn(zbVpd, "VPD kPa", 0, 10, 0.01, 0.02);
  zbCo2.setMinMaxValue(0, 10000); zbCo2.setReporting(10, 300, 10);
  analogIn(zbPpfd, "PPFD umol/m2s", 0, 3000, 1, 5);
  analogIn(zbSoilTemp, "Soil temperature C", -20, 80, 0.1, 0.1);
  analogIn(zbSoilHumi, "Soil moisture %", 0, 100, 0.1, 0.5);
  analogIn(zbSoilEc, "Soil EC mS/cm", 0, 20, 0.01, 0.05);
  zbDay.addBinaryInput(); zbDay.setBinaryInputDescription("Daytime");
  zbLight.onLightChange(cbLight);
  zbLight2.onLightChange(cbLight2);
  analogOut(zbFan, "Clip fan level 0-10", 0, 10, cbFan);
  analogOut(zbBlower, "Inline fan 0-100 %", 0, 100, cbBlower);
  analogOut(zbHumid, "Humidifier level 0-10", 0, 10, cbHumid);
  zbDehum.onPowerOutletChange(cbDehum);
  zbHeater.onPowerOutletChange(cbHeater);
  for (int i = 0; i < 10; i++) zbOutlet[i]->onPowerOutletChange(kOutletCb[i]);
  zbClimate.addTimeCluster();

  for (auto* ep : all) Zigbee.addEndpoint(ep);
  for (auto* ep : zbOutlet) Zigbee.addEndpoint(ep);

  ezb_zcl_custom_cluster_handlers_t h = {};
  h.cluster_id = kTunnelCluster;
  h.cluster_role = EZB_ZCL_CLUSTER_SERVER;
  h.process_cmd_cb = tunnelProcess;

  Zigbee.setTimeout(10000);   // do not block BLE/MQTT start-up; network steering continues in the background
  const bool joined = Zigbee.begin();
  ezb_zcl_custom_cluster_handlers_register(&h);
  Serial.println(joined ? "[zb] joined the Zigbee network"
                        : "[zb] not joined yet – enable 'permit join' in Zigbee2MQTT/ZHA, pairing continues in the background");
}

bool ZigbeeBridge::connected() { return Zigbee.connected(); }
void ZigbeeBridge::leave() { Zigbee.factoryReset(true); }

void ZigbeeBridge::onBle(bool up) { if (up) publishState(); }

// ------------------------------------------------------------------ controller state -> Zigbee attributes
static float num(JsonVariantConst v, float def = NAN) { return v.isNull() ? def : v.as<float>(); }

void ZigbeeBridge::publishState() {
  if (!Zigbee.connected()) return;
  JsonVariantConst s = c_.devsta["sensor"];
  g_applying = true;
  float v;
  if (!isnan(v = num(s["temp"]))) zbClimate.setTemperature(v);
  if (!isnan(v = num(s["humi"]))) zbClimate.setHumidity(v);
  if (!isnan(v = num(s["vpd"]))) zbVpd.setAnalogInput(v);
  if (!isnan(v = num(s["co2"]))) zbCo2.setCarbonDioxide(v);
  if (!isnan(v = num(s["ppfd"]))) zbPpfd.setAnalogInput(v);
  if (!isnan(v = num(s["tempSoil"]))) zbSoilTemp.setAnalogInput(v);
  if (!isnan(v = num(s["humiSoil"]))) zbSoilHumi.setAnalogInput(v);
  if (!isnan(v = num(s["ECSoil"]))) zbSoilEc.setAnalogInput(v);
  if (!s["isDaySensor"].isNull()) zbDay.setBinaryInput(s["isDaySensor"].as<int>() != 0);

  auto lvl = [&](const char* m) { return cmd_.statusOn(m) ? cmd_.statusLevel(m) : 0; };
  if (cmd_.present("light")) zbLight.setLight(cmd_.statusOn("light"), uint8_t(lroundf(cmd_.statusLevel("light") * 2.54f)));
  if (cmd_.present("light2")) zbLight2.setLight(cmd_.statusOn("light2"), uint8_t(lroundf(cmd_.statusLevel("light2") * 2.54f)));
  if (cmd_.present("fan")) zbFan.setAnalogOutput(lvl("fan"));
  if (cmd_.present("blower")) zbBlower.setAnalogOutput(lvl("blower"));
  if (cmd_.present("humidifier")) zbHumid.setAnalogOutput(lvl("humidifier"));
  if (cmd_.present("dehumidifier")) zbDehum.setState(cmd_.statusOn("dehumidifier"));
  if (cmd_.present("heater")) zbHeater.setState(cmd_.statusOn("heater"));
  JsonObjectConst out = c_.devsta["outlet"];
  for (JsonPairConst kv : out) {
    const String k = kv.key().c_str(); const int n = k.substring(1).toInt();
    if (k.startsWith("O") && n >= 1 && n <= 10) zbOutlet[n - 1]->setState((kv.value()["on"] | (kv.value()["mOnOff"] | 0)) != 0);
  }
  g_applying = false;

  zbClimate.report();
  for (auto* ep : {&zbVpd, &zbPpfd, &zbSoilTemp, &zbSoilHumi, &zbSoilEc}) ep->reportAnalogInput();
  zbFan.reportAnalogOutput(); zbBlower.reportAnalogOutput(); zbHumid.reportAnalogOutput();
  zbDay.reportBinaryInput();
}

void ZigbeeBridge::publishConfig(const String& block) {
  if (!block.startsWith("outlet.O") || !Zigbee.connected()) return;
  const int n = block.substring(8).toInt();
  if (n < 1 || n > 10) return;
  g_applying = true;
  zbOutlet[n - 1]->setState((c_.config["outlet"]["O" + String(n)]["mOnOff"] | 0) != 0);
  g_applying = false;
}

static time_t utcEpoch(const struct tm& t) {   // timegm() without touching the TZ environment
  int y = t.tm_year + 1900, m = t.tm_mon + 1;
  y -= m <= 2;
  const int era = (y >= 0 ? y : y - 399) / 400, yoe = y - era * 400;
  const int doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + t.tm_mday - 1;
  const int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  const long days = long(era) * 146097 + doe - 719468;
  return time_t(days) * 86400 + t.tm_hour * 3600 + t.tm_min * 60 + t.tm_sec;
}

// ------------------------------------------------------------------ loop: execute Zigbee commands on the controller
void ZigbeeBridge::loop() {
  static const char* kMod[] = {"light", "light2", "fan", "blower", "humidifier", "dehumidifier", "heater"};
  auto done = [](bool ok, const String& r) { Serial.println("[zb] " + r); };
  Ev e;
  while (g_events && xQueueReceive(g_events, &e, 0) == pdTRUE) {
    switch (e.type) {
      case EV_LIGHT:
        if (!e.on) cmd_.power(kMod[e.a], false, done);
        else cmd_.level(kMod[e.a], std::max<int>(1, e.b), done);
        break;
      case EV_LEVEL: cmd_.level(kMod[e.a], e.b, done); break;
      case EV_POWER: cmd_.power(kMod[e.a], e.on, done); break;
      case EV_OUTLET: cmd_.outlet(e.a, e.on, done); break;
      default: break;
    }
  }
  TunnelLine l;
  while (g_lines && xQueueReceive(g_lines, &l, 0) == pdTRUE) {
    const uint8_t seq = l.seq, ep = l.srcEp; const uint16_t addr = l.srcAddr;
    Serial.printf("[zb] tunnel #%u: %s\n", seq, l.text);
    cmd_.run(String(l.text), [seq, ep, addr](bool, const String& r) { tunnelSend(seq, ep, addr, r); });
  }
  // time from the coordinator (Zigbee2MQTT/ZHA answer Time cluster reads) -> controller clock, every 6 h
  if (Zigbee.connected() && settings.autoTimeSync && (lastTime_ == 0 || millis() - lastTime_ > 6UL * 3600UL * 1000UL) && c_.connected() && millis() > 20000) {
    lastTime_ = millis();
    if (time(nullptr) < 1700000000) {
      struct tm t = zbClimate.getTime();
      time_t epoch = utcEpoch(t);   // coordinator time is UTC
      if (epoch > 1700000000) { struct timeval tv = {epoch, 0}; settimeofday(&tv, nullptr); }
    }
    if (time(nullptr) > 1700000000) cmd_.timeSync(0, done);
  }
}

#endif
