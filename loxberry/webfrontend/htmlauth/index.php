<?php
// GGS Gateway – LoxBerry plugin page: settings, status, embedded GGS Local web app (3D), log.
require_once "loxberry_system.php";
require_once "loxberry_web.php";
require_once "loxberry_io.php";

$cfgfile = LBPCONFIGDIR . "/ggsgateway.json";
$logfile = LBPLOGDIR . "/ggsgateway.log";
$lang = LBSystem::lblanguage() == "de" ? "de" : "en";
$T = [
  "de" => ["settings" => "Einstellungen", "app" => "Web-App (3D)", "log" => "Log", "save" => "Speichern & Gateway neu starten",
    "saved" => "Gespeichert – Gateway wird neu gestartet.", "status" => "Status", "ble" => "Bluetooth / Controller",
    "addr" => "Controller-Adresse (leer = automatisch suchen)", "adapter" => "Bluetooth-Adapter (leer = Standard, z. B. hci0)",
    "proto" => "Protokoll", "poll" => "Abfrageintervall (s)", "mqtt" => "MQTT", "source" => "Broker",
    "src_lb" => "LoxBerry MQTT Gateway (automatisch)", "src_cfg" => "eigener Broker", "host" => "Host", "port" => "Port",
    "user" => "Benutzer", "pass" => "Passwort (leer = unverändert)", "base" => "Basis-Topic", "id" => "Geräte-ID im Topic",
    "disc" => "Home-Assistant-Discovery senden", "web" => "Web-App", "wport" => "Port der Web-App", "time" => "Uhrzeit",
    "tsync" => "Controller-Uhr täglich stellen", "tz" => "Zeitzone", "tzp" => "POSIX-TZ", "restart" => "Gateway neu starten",
    "pause" => "BLE 30 min für die Handy-App freigeben", "resume" => "BLE wieder übernehmen", "open" => "In neuem Tab öffnen",
    "running" => "läuft", "stopped" => "nicht erreichbar", "topics" => "Topics", "lbgw" => "LoxBerry-Broker",
    "lox" => "Werte an den Miniserver: Das LoxBerry MQTT Gateway abonniert ggs/# (mqtt_subscriptions.cfg) und leitet alle Werte als virtuelle Eingänge weiter. Befehle: virtueller UDP-Ausgang an den LoxBerry, Port 11884, z. B. <code>publish ggs/&lt;id&gt;/light/level/set &lt;v&gt;</code>.",
    "https" => "Hinweis: Ist LoxBerry per HTTPS geöffnet, blockiert der Browser die eingebettete HTTP-App – dann „In neuem Tab öffnen“.",
    "logging" => "Logging", "loglevel" => "Log-Level", "lv_error" => "nur Fehler", "lv_warning" => "Warnungen und Fehler",
    "lv_info" => "Info (Standard)", "lv_debug" => "Debug (ausführlich, zur Fehleranalyse)", "lasterr" => "Letzter Fehler",
    "diag" => "Bluetooth-Diagnose", "adapters" => "Adapter", "none" => "keiner", "bluetoothd" => "bluetoothd",
    "yes" => "läuft", "no" => "läuft NICHT", "noprob" => "keine Probleme gefunden",
    "svc" => "Dienst ggsgateway (systemd)", "journal" => "systemd-Journal (Start- und Absturzmeldungen)",
    "down" => "Das Gateway antwortet nicht. Letzte Meldungen des Dienstes:",
    "loghint" => "Für eine Fehleranalyse Log-Level „Debug“ wählen, speichern, das Problem nachstellen und den Log-Tab kopieren. MAC-Adressen werden im Log gekürzt."],
  "en" => ["settings" => "Settings", "app" => "Web app (3D)", "log" => "Log", "save" => "Save & restart gateway",
    "saved" => "Saved – restarting the gateway.", "status" => "Status", "ble" => "Bluetooth / controller",
    "addr" => "Controller address (empty = discover)", "adapter" => "Bluetooth adapter (empty = default, e.g. hci0)",
    "proto" => "Protocol", "poll" => "Poll interval (s)", "mqtt" => "MQTT", "source" => "Broker",
    "src_lb" => "LoxBerry MQTT Gateway (automatic)", "src_cfg" => "custom broker", "host" => "Host", "port" => "Port",
    "user" => "User", "pass" => "Password (empty = unchanged)", "base" => "Base topic", "id" => "Device id in topic",
    "disc" => "Publish Home Assistant discovery", "web" => "Web app", "wport" => "Web app port", "time" => "Time",
    "tsync" => "Sync the controller clock daily", "tz" => "Time zone", "tzp" => "POSIX TZ", "restart" => "Restart gateway",
    "pause" => "Release BLE for the phone app (30 min)", "resume" => "Take BLE back", "open" => "Open in new tab",
    "running" => "running", "stopped" => "not reachable", "topics" => "Topics", "lbgw" => "LoxBerry broker",
    "lox" => "Values to the Miniserver: the LoxBerry MQTT Gateway subscribes to ggs/# (mqtt_subscriptions.cfg) and forwards everything as virtual inputs. Commands: virtual UDP output to the LoxBerry, port 11884, e.g. <code>publish ggs/&lt;id&gt;/light/level/set &lt;v&gt;</code>.",
    "https" => "Note: when LoxBerry is opened via HTTPS the browser blocks the embedded HTTP app – use “Open in new tab”.",
    "logging" => "Logging", "loglevel" => "Log level", "lv_error" => "errors only", "lv_warning" => "warnings and errors",
    "lv_info" => "info (default)", "lv_debug" => "debug (verbose, for troubleshooting)", "lasterr" => "Last error",
    "diag" => "Bluetooth diagnosis", "adapters" => "Adapters", "none" => "none", "bluetoothd" => "bluetoothd",
    "yes" => "running", "no" => "NOT running", "noprob" => "no problems found",
    "svc" => "Service ggsgateway (systemd)", "journal" => "systemd journal (start-up and crash messages)",
    "down" => "The gateway does not answer. Last messages of the service:",
    "loghint" => "For troubleshooting choose log level “debug”, save, reproduce the problem and copy the Log tab. MAC addresses are shortened in the log."],
][$lang];
function e($s) { return htmlspecialchars((string)$s, ENT_QUOTES, "UTF-8"); }

$cfg = json_decode(@file_get_contents($cfgfile), true);
if (!is_array($cfg)) $cfg = [];
foreach (["ble", "mqtt", "web", "time"] as $k) if (!isset($cfg[$k]) || !is_array($cfg[$k])) $cfg[$k] = [];
$port = intval($cfg["web"]["port"] ?? 8642) ?: 8642;
$token = $cfg["web"]["token"] ?? "";

function sh($cmd) {
  $out = [];
  @exec($cmd . " 2>&1", $out);
  return implode("\n", $out);
}
function gw($path, $post = null) {
  global $port, $token;
  $opts = ["http" => ["timeout" => 3, "ignore_errors" => true, "header" => "X-GGS-Token: $token\r\n"]];
  $r = @file_get_contents("http://127.0.0.1:$port/$path", false, stream_context_create($opts));
  return $r === false ? null : json_decode($r, true);
}

$msg = "";
if ($_SERVER["REQUEST_METHOD"] === "POST") {
  $a = $_POST["action"] ?? "";
  if ($a === "save") {
    $s = fn($k, $d = "") => trim((string)($_POST[$k] ?? $d));
    $cfg["ble"]["address"] = $s("ble_address");
    $cfg["ble"]["adapter"] = $s("ble_adapter");
    $cfg["ble"]["proto"] = in_array($s("ble_proto"), ["auto", "v1", "v2"]) ? $s("ble_proto") : "auto";
    $cfg["ble"]["poll"] = max(3, min(300, intval($s("ble_poll", "10"))));
    $cfg["mqtt"]["enabled"] = isset($_POST["mqtt_enabled"]);
    $cfg["mqtt"]["source"] = $s("mqtt_source") === "config" ? "config" : "loxberry";
    $cfg["mqtt"]["host"] = $s("mqtt_host", "localhost");
    $cfg["mqtt"]["port"] = intval($s("mqtt_port", "1883")) ?: 1883;
    $cfg["mqtt"]["user"] = $s("mqtt_user");
    if ($s("mqtt_password") !== "") $cfg["mqtt"]["password"] = $s("mqtt_password");
    $cfg["mqtt"]["base"] = preg_replace('/[^A-Za-z0-9_\-\/]/', "", $s("mqtt_base", "ggs")) ?: "ggs";
    $cfg["mqtt"]["id"] = preg_replace('/[^A-Za-z0-9_\-]/', "", $s("mqtt_id"));
    $cfg["mqtt"]["ha_discovery"] = isset($_POST["ha_discovery"]);
    $cfg["web"]["port"] = max(1024, min(65535, intval($s("web_port", "8642"))));
    $cfg["time"]["auto_sync"] = isset($_POST["time_sync"]);
    $cfg["time"]["tz_name"] = $s("tz_name", "Europe/Berlin");
    $cfg["time"]["tz_posix"] = $s("tz_posix", "CET-1CEST,M3.5.0,M10.5.0/3");
    $cfg["log_level"] = in_array($s("log_level"), ["error", "warning", "info", "debug"]) ? $s("log_level") : "info";
    file_put_contents($cfgfile, json_encode($cfg, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    @chmod($cfgfile, 0600);
    // keep the MQTT Gateway subscription in step with the base topic
    file_put_contents(LBPCONFIGDIR . "/mqtt_subscriptions.cfg", explode("/", $cfg["mqtt"]["base"])[0] . "/#\n");
    exec("sudo -n /bin/systemctl restart ggsgateway 2>&1");
    $port = $cfg["web"]["port"];
    $msg = $T["saved"];
  } elseif ($a === "restart") {
    exec("sudo -n /bin/systemctl restart ggsgateway 2>&1");
    $msg = $T["restart"] . " ✓";
  }
}

$tab = $_GET["tab"] ?? "settings";
$navbar[1]["Name"] = $T["settings"]; $navbar[1]["URL"] = "index.php?tab=settings";
$navbar[2]["Name"] = $T["app"];      $navbar[2]["URL"] = "index.php?tab=app";
$navbar[3]["Name"] = $T["log"];      $navbar[3]["URL"] = "index.php?tab=log";
$navbar[$tab === "app" ? 2 : ($tab === "log" ? 3 : 1)]["active"] = true;

LBWeb::lbheader("GGS Gateway " . LBSystem::pluginversion(), "https://github.com/cr0ssn0tice/Spider-Farmer-GGS-Controller-MQTT", "");
$info = gw("gw/info");
$mq = function_exists("mqtt_connectiondetails") ? mqtt_connectiondetails() : null;
if (empty($mq["brokerhost"])) {   // LoxBerry 3/4: read general.json directly
  $gj = @json_decode(@file_get_contents((defined("LBHOMEDIR") ? LBHOMEDIR : (getenv("LBHOMEDIR") ?: "/opt/loxberry")) . "/config/system/general.json"), true);
  if (!empty($gj["Mqtt"]["Brokerhost"])) {
    $mq = ["brokerhost" => $gj["Mqtt"]["Brokerhost"], "brokerport" => $gj["Mqtt"]["Brokerport"] ?? "1883",
           "brokeruser" => $gj["Mqtt"]["Brokeruser"] ?? ""];
  }
}
?>
<style>
  .ggs-grid { display: grid; grid-template-columns: minmax(220px, 34%) 1fr; gap: 6px 14px; align-items: center; max-width: 900px; }
  .ggs-grid label { font-weight: 600; } .ggs-grid input[type=text], .ggs-grid input[type=number], .ggs-grid input[type=password], .ggs-grid select { width: 100%; box-sizing: border-box; }
  .ggs-card { border: 1px solid #ccc; border-radius: 8px; padding: 10px 16px 14px; margin: 12px 0; max-width: 940px; }
  .ggs-card h3 { margin: 4px 0 10px; } .ggs-ok { color: #2a8a2a; font-weight: 700; } .ggs-bad { color: #b33; font-weight: 700; }
  .ggs-msg { background: #e8f5e0; border: 1px solid #8c8; padding: 8px 12px; border-radius: 6px; max-width: 914px; }
  .ggs-app { width: 100%; height: calc(100vh - 190px); min-height: 640px; border: 0; border-radius: 8px; background: #111; }
  .ggs-log { background: #111; color: #ddd; padding: 10px; border-radius: 6px; max-height: 70vh; overflow: auto; font-size: 12px; white-space: pre-wrap; }
  .ggs-hint { color: #666; font-size: 90%; max-width: 940px; }
</style>
<?php if ($msg): ?><p class="ggs-msg"><?= e($msg) ?></p><?php endif; ?>

<?php if ($tab === "app"): ?>
  <p><a id="ggsOpen" href="#" target="_blank" rel="noopener"><?= e($T["open"]) ?> ↗</a> &nbsp; <span class="ggs-hint"><?= e($T["https"]) ?></span></p>
  <iframe id="ggsApp" class="ggs-app" allow="fullscreen"></iframe>
  <script>
    (function () {
      var u = "http://" + location.hostname + ":<?= intval($port) ?>/?token=<?= rawurlencode($token) ?>";
      document.getElementById("ggsApp").src = u;
      document.getElementById("ggsOpen").href = u;
    })();
  </script>

<?php elseif ($tab === "log"): ?>
  <form method="post"><input type="hidden" name="action" value="restart"><button type="submit" data-role="none"><?= e($T["restart"]) ?></button></form>
  <p class="ggs-hint"><?= e($T["loglevel"]) ?>: <b><?= e($T["lv_" . ($cfg["log_level"] ?? "info")] ?? "") ?></b> · <?= e($T["loghint"]) ?></p>
  <h3><?= e($T["svc"]) ?></h3>
  <div class="ggs-log" style="max-height:30vh"><?= e(sh("sudo -n /bin/systemctl status ggsgateway --no-pager -l")) ?: "–" ?></div>
  <h3><?= e($T["journal"]) ?></h3>
  <div class="ggs-log" style="max-height:30vh"><?= e(sh("sudo -n /bin/journalctl -u ggsgateway -n 60 --no-pager")) ?: "–" ?></div>
  <h3><?= e($T["log"]) ?> (ggsgateway.log)</h3>
  <div class="ggs-log"><?php
    $lines = @file($logfile);
    if (!$lines) { echo "–"; }
    else foreach (array_slice($lines, -400) as $ln) {
      $c = preg_match('/ (ERROR|CRITICAL) /', $ln) ? "#ff7b72" : (preg_match('/ WARNING /', $ln) ? "#f0b429" : (preg_match('/ DEBUG /', $ln) ? "#8b949e" : "#ddd"));
      echo '<span style="color:' . $c . '">' . e($ln) . '</span>';
    }
  ?></div>

<?php else: ?>
  <div class="ggs-card">
    <h3><?= e($T["status"]) ?></h3>
    <div class="ggs-grid">
      <label>Gateway</label>
      <div><?= $info ? '<span class="ggs-ok">' . e($T["running"]) . "</span> · v" . e($info["version"] ?? "") : '<span class="ggs-bad">' . e($T["stopped"]) . "</span>" ?></div>
      <label>Bluetooth</label>
      <div id="ggsBle"><?= $info ? e($info["ble"]) . " · Protokoll v" . e($info["version_active"] ?? "?") : "–" ?></div>
      <label>MQTT</label>
      <div><?= $info ? ($info["mqtt"] ? '<span class="ggs-ok">OK</span>' : '<span class="ggs-bad">–</span>') . " · " . e($T["topics"]) . ": <code>" . e(($info["mqttBase"] ?? "") . "/…") . "</code>" : "–" ?></div>
      <label><?= e($T["lbgw"]) ?></label>
      <div><?= !empty($mq["brokerhost"]) ? e($mq["brokerhost"] . ":" . ($mq["brokerport"] ?? "")) . (($mq["brokeruser"] ?? "") !== "" ? " (" . e($mq["brokeruser"]) . ")" : "") : "–" ?></div>
      <?php if ($info && !empty($info["lastError"]) && ($info["ble"] ?? "") !== "connected"): ?>
      <label><?= e($T["lasterr"]) ?></label><div class="ggs-bad" style="font-weight:normal"><?= e($info["lastError"]) ?></div>
      <?php endif; ?>
      <?php if ($info && !empty($info["diag"])): $d = $info["diag"]; ?>
      <label><?= e($T["diag"]) ?></label>
      <div>
        <?= e($T["adapters"]) ?>: <b><?= e(implode(", ", $d["adapters"] ?? []) ?: $T["none"]) ?></b> ·
        <?= e($T["bluetoothd"]) ?>: <b><?= !empty($d["bluetoothd"]) ? e($T["yes"]) : '<span class="ggs-bad">' . e($T["no"]) . '</span>' ?></b>
        <?= !empty($d["raspberry"]) ? " · " . e($d["raspberry"]) : "" ?>
        <?php if (empty($d["problems"])): ?><br><span class="ggs-ok"><?= e($T["noprob"]) ?></span>
        <?php else: foreach ($d["problems"] as $p): ?><br><span class="ggs-bad">⚠ <?= e($p["text"]) ?></span><?php endforeach; endif; ?>
      </div>
      <?php endif; ?>
    </div>
    <?php if (!$info): ?>
    <p class="ggs-bad" style="font-weight:normal"><?= e($T["down"]) ?></p>
    <div class="ggs-log" style="max-height:40vh"><?= e(sh("sudo -n /bin/journalctl -u ggsgateway -n 60 --no-pager")) ?: "–" ?></div>
    <?php endif; ?>
    <p class="ggs-hint"><?= $T["lox"] ?></p>
  </div>

  <form method="post">
    <input type="hidden" name="action" value="save">
    <div class="ggs-card"><h3><?= e($T["ble"]) ?></h3><div class="ggs-grid">
      <label for="ble_address"><?= e($T["addr"]) ?></label><input data-role="none" type="text" id="ble_address" name="ble_address" value="<?= e($cfg["ble"]["address"] ?? "") ?>" placeholder="AA:BB:CC:DD:EE:FF">
      <label for="ble_adapter"><?= e($T["adapter"]) ?></label><input data-role="none" type="text" id="ble_adapter" name="ble_adapter" value="<?= e($cfg["ble"]["adapter"] ?? "") ?>" placeholder="hci0">
      <label for="ble_proto"><?= e($T["proto"]) ?></label>
      <select data-role="none" id="ble_proto" name="ble_proto"><?php foreach (["auto" => "auto (v2 AES, Fallback v1)", "v2" => "v2 (AES)", "v1" => "v1 (Klartext / plain)"] as $k => $v): ?>
        <option value="<?= $k ?>" <?= ($cfg["ble"]["proto"] ?? "auto") === $k ? "selected" : "" ?>><?= e($v) ?></option><?php endforeach; ?></select>
      <label for="ble_poll"><?= e($T["poll"]) ?></label><input data-role="none" type="number" min="3" max="300" id="ble_poll" name="ble_poll" value="<?= intval($cfg["ble"]["poll"] ?? 10) ?>">
    </div></div>

    <div class="ggs-card"><h3><?= e($T["mqtt"]) ?></h3><div class="ggs-grid">
      <label for="mqtt_enabled">MQTT</label><input data-role="none" type="checkbox" id="mqtt_enabled" name="mqtt_enabled" <?= ($cfg["mqtt"]["enabled"] ?? true) ? "checked" : "" ?>>
      <label for="mqtt_source"><?= e($T["source"]) ?></label>
      <select data-role="none" id="mqtt_source" name="mqtt_source">
        <option value="loxberry" <?= ($cfg["mqtt"]["source"] ?? "loxberry") !== "config" ? "selected" : "" ?>><?= e($T["src_lb"]) ?></option>
        <option value="config" <?= ($cfg["mqtt"]["source"] ?? "") === "config" ? "selected" : "" ?>><?= e($T["src_cfg"]) ?></option>
      </select>
      <label for="mqtt_host"><?= e($T["host"]) ?></label><input data-role="none" type="text" id="mqtt_host" name="mqtt_host" value="<?= e($cfg["mqtt"]["host"] ?? "localhost") ?>">
      <label for="mqtt_port"><?= e($T["port"]) ?></label><input data-role="none" type="number" id="mqtt_port" name="mqtt_port" value="<?= intval($cfg["mqtt"]["port"] ?? 1883) ?>">
      <label for="mqtt_user"><?= e($T["user"]) ?></label><input data-role="none" type="text" id="mqtt_user" name="mqtt_user" value="<?= e($cfg["mqtt"]["user"] ?? "") ?>" autocomplete="off">
      <label for="mqtt_password"><?= e($T["pass"]) ?></label><input data-role="none" type="password" id="mqtt_password" name="mqtt_password" value="" autocomplete="new-password">
      <label for="mqtt_base"><?= e($T["base"]) ?></label><input data-role="none" type="text" id="mqtt_base" name="mqtt_base" value="<?= e($cfg["mqtt"]["base"] ?? "ggs") ?>">
      <label for="mqtt_id"><?= e($T["id"]) ?></label><input data-role="none" type="text" id="mqtt_id" name="mqtt_id" value="<?= e($cfg["mqtt"]["id"] ?? "") ?>" placeholder="auto">
      <label for="ha_discovery"><?= e($T["disc"]) ?></label><input data-role="none" type="checkbox" id="ha_discovery" name="ha_discovery" <?= !empty($cfg["mqtt"]["ha_discovery"]) ? "checked" : "" ?>>
    </div></div>

    <div class="ggs-card"><h3><?= e($T["web"]) ?> / <?= e($T["time"]) ?></h3><div class="ggs-grid">
      <label for="web_port"><?= e($T["wport"]) ?></label><input data-role="none" type="number" min="1024" max="65535" id="web_port" name="web_port" value="<?= intval($port) ?>">
      <label for="time_sync"><?= e($T["tsync"]) ?></label><input data-role="none" type="checkbox" id="time_sync" name="time_sync" <?= ($cfg["time"]["auto_sync"] ?? true) ? "checked" : "" ?>>
      <label for="tz_name"><?= e($T["tz"]) ?></label><input data-role="none" type="text" id="tz_name" name="tz_name" value="<?= e($cfg["time"]["tz_name"] ?? "Europe/Berlin") ?>">
      <label for="tz_posix"><?= e($T["tzp"]) ?></label><input data-role="none" type="text" id="tz_posix" name="tz_posix" value="<?= e($cfg["time"]["tz_posix"] ?? "CET-1CEST,M3.5.0,M10.5.0/3") ?>">
    </div></div>
    <div class="ggs-card"><h3><?= e($T["logging"]) ?></h3><div class="ggs-grid">
      <label for="log_level"><?= e($T["loglevel"]) ?></label>
      <select data-role="none" id="log_level" name="log_level"><?php foreach (["error", "warning", "info", "debug"] as $lv): ?>
        <option value="<?= $lv ?>" <?= ($cfg["log_level"] ?? "info") === $lv ? "selected" : "" ?>><?= e($T["lv_" . $lv]) ?></option><?php endforeach; ?></select>
    </div><p class="ggs-hint"><?= e($T["loghint"]) ?></p></div>
    <button type="submit" data-role="none" class="ui-btn ui-btn-inline"><?= e($T["save"]) ?></button>
  </form>
<?php endif; ?>
<?php LBWeb::lbfooter(); ?>
