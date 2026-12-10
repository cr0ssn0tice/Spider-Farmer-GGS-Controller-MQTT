<?php
// api.php – local backup store for GGS Local (optional; server.py offers the same API without PHP).
//   GET  api.php?action=list            -> [{name,size,mtime}]
//   GET  api.php?action=get&name=X      -> backup JSON
//   POST api.php?action=save&name=X     -> body = JSON, stored in ./backups
// Only reachable from this computer.
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');

$remote = $_SERVER['REMOTE_ADDR'] ?? '';
if (!in_array($remote, ['127.0.0.1', '::1'], true)) { http_response_code(403); echo '{"error":"local only"}'; exit; }

$dir = __DIR__ . DIRECTORY_SEPARATOR . 'backups';
if (!is_dir($dir)) mkdir($dir, 0700, true);
$action = $_GET['action'] ?? '';
$name = basename((string)($_GET['name'] ?? ''));
$valid = (bool)preg_match('/^[A-Za-z0-9._-]{1,120}\.json$/', $name);

switch ($action) {
  case 'list':
    $out = [];
    foreach (glob($dir . '/*.json') ?: [] as $f) $out[] = ['name' => basename($f), 'size' => filesize($f), 'mtime' => filemtime($f)];
    usort($out, fn($a, $b) => $b['mtime'] <=> $a['mtime']);
    echo json_encode($out);
    break;
  case 'get':
    if (!$valid || !is_file("$dir/$name")) { http_response_code(404); echo '{"error":"not found"}'; break; }
    readfile("$dir/$name");
    break;
  case 'save':
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' || !$valid) { http_response_code(400); echo '{"error":"bad request"}'; break; }
    $body = file_get_contents('php://input', false, null, 0, 2_000_000);
    if (json_decode($body) === null) { http_response_code(400); echo '{"error":"invalid json"}'; break; }
    file_put_contents("$dir/$name", $body, LOCK_EX);
    echo json_encode(['saved' => $name]);
    break;
  default:
    http_response_code(400); echo '{"error":"unknown action"}';
}
