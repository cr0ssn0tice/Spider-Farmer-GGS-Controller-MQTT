// scene.js – photorealistic 3D grow tent (Master tent 120 × 60 × 180 cm) with the GGS device family, three.js r170.
// Looks modelled after the vendor's product photos (matte graphite + orange accents); no logos or lettering.
// Rendering: PBR materials with procedural normal/roughness maps, soft shadows, rect-area LED light,
// GTAO ambient occlusion, bloom, SMAA, ACES tone mapping. Quality steps: high / medium / low (auto-downgrade).
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RectAreaLightUniformsLib } from "three/addons/lights/RectAreaLightUniformsLib.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const W = 1.2, D = 0.6, H = 1.8;
const ORANGE = 0xf26a21, GRAPHITE = 0x1c1d1f;
const rnd = (a = 0, b = 1) => a + Math.random() * (b - a);

// =============================================================== procedural textures
function canvas(w, h = w) { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
function tex(c, { repeat = [1, 1], srgb = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function normalFrom(hc, strength = 2) {
  const w = hc.width, h = hc.height, src = hc.getContext("2d").getImageData(0, 0, w, h).data;
  const out = canvas(w, h), ctx = out.getContext("2d"), img = ctx.createImageData(w, h), d = img.data;
  const H = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (H(x + 1, y) - H(x - 1, y)) * strength, dy = (H(x, y + 1) - H(x, y - 1)) * strength;
    const l = Math.hypot(dx, dy, 1), i = (y * w + x) * 4;
    d[i] = (-dx / l * 0.5 + 0.5) * 255; d[i + 1] = (dy / l * 0.5 + 0.5) * 255; d[i + 2] = (1 / l * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}
function noise(ctx, w, h, n, alpha, sizeMin, sizeMax, light = true) {
  for (let i = 0; i < n; i++) {
    const v = light ? 255 : 0;
    ctx.fillStyle = `rgba(${v},${v},${v},${Math.random() * alpha})`;
    const s = rnd(sizeMin, sizeMax); ctx.fillRect(rnd(0, w), rnd(0, h), s, s);
  }
}
function blurPass(g, s, px) {
  const tmp = canvas(s); tmp.getContext("2d").drawImage(g.canvas, 0, 0);
  g.filter = `blur(${px}px)`; g.drawImage(tmp, 0, 0); g.filter = "none";
}
function texSet(size, drawColor, drawHeight, { repeat = [1, 1], normal = 2, drawRough } = {}) {
  const c = canvas(size); drawColor(c.getContext("2d"), size);
  const hc = canvas(size); drawHeight(hc.getContext("2d"), size);
  const set = { map: tex(c, { repeat }), normalMap: tex(normalFrom(hc, normal), { repeat, srgb: false }) };
  if (drawRough) { const rc = canvas(size); drawRough(rc.getContext("2d"), size); set.roughnessMap = tex(rc, { repeat, srgb: false }); }
  return set;
}
const withRepeat = (set, rx, ry) => Object.fromEntries(Object.entries(set).map(([k, t]) => { const c = t.clone(); c.repeat.set(rx, ry); c.needsUpdate = true; return [k, c]; }));

const TEX = {};
function buildTextures() {
  // tent exterior: grey woven anti-scratch fabric
  TEX.weave = texSet(256, (g, s) => {
    g.fillStyle = "#5d6063"; g.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 4) for (let x = 0; x < s; x += 4) { const v = 80 + ((x + y) / 4 % 2) * 18 + rnd(-8, 8); g.fillStyle = `rgb(${v},${v + 2},${v + 5})`; g.fillRect(x, y, 3, 3); }
    noise(g, s, s, 600, 0.05, 1, 3);
  }, (g, s) => {
    g.fillStyle = "#000"; g.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 4) for (let x = 0; x < s; x += 4) { g.fillStyle = (x + y) / 4 % 2 ? "#bbb" : "#888"; g.fillRect(x, y, 3, 3); }
  }, { normal: 3 });
  // interior: square-grid reflective mylar
  TEX.mylar = texSet(512, (g, s) => {
    g.fillStyle = "#9da3a8"; g.fillRect(0, 0, s, s);
    const n = 16, q = s / n;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const v = 205 + rnd(-22, 22); g.fillStyle = `rgb(${v},${v + 2},${v + 6})`; g.fillRect(x * q + 1.5, y * q + 1.5, q - 3, q - 3); }
  }, (g, s) => {
    g.fillStyle = "#000"; g.fillRect(0, 0, s, s); const n = 16, q = s / n;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const gr = g.createRadialGradient(x * q + q / 2, y * q + q / 2, 1, x * q + q / 2, y * q + q / 2, q * 0.7); gr.addColorStop(0, "#fff"); gr.addColorStop(1, "#777"); g.fillStyle = gr; g.fillRect(x * q + 2, y * q + 2, q - 4, q - 4); }
  }, { normal: 1.6, drawRough: (g, s) => { g.fillStyle = "#5a5a5a"; g.fillRect(0, 0, s, s); noise(g, s, s, 3000, 0.25, 2, 12); } });
  // perforated stainless (carbon filter)
  TEX.perf = texSet(256, (g, s) => {
    const gr = g.createLinearGradient(0, 0, s, 0); gr.addColorStop(0, "#9ea3a7"); gr.addColorStop(0.5, "#d4d8db"); gr.addColorStop(1, "#9ea3a7"); g.fillStyle = gr; g.fillRect(0, 0, s, s);
    g.fillStyle = "#08090a"; for (let y = 6; y < s; y += 12) for (let x = (y / 12) % 2 ? 6 : 12; x < s; x += 12) { g.beginPath(); g.arc(x, y, 3.6, 0, 7); g.fill(); }
  }, (g, s) => {
    g.fillStyle = "#fff"; g.fillRect(0, 0, s, s); g.fillStyle = "#000";
    for (let y = 6; y < s; y += 12) for (let x = (y / 12) % 2 ? 6 : 12; x < s; x += 12) { g.beginPath(); g.arc(x, y, 3.6, 0, 7); g.fill(); }
  }, { normal: 5, repeat: [5, 3] });
  // felt (fabric pots, water bag)
  TEX.felt = texSet(256, (g, s) => { g.fillStyle = "#1b1c1d"; g.fillRect(0, 0, s, s); noise(g, s, s, 9000, 0.06, 1, 2); noise(g, s, s, 2000, 0.08, 1, 2, false); },
    (g, s) => { g.fillStyle = "#808080"; g.fillRect(0, 0, s, s); noise(g, s, s, 12000, 0.3, 1, 2); noise(g, s, s, 4000, 0.3, 1, 2, false); }, { normal: 2, repeat: [3, 2] });
  // dark concrete floor
  TEX.concrete = texSet(512, (g, s) => {
    g.fillStyle = "#3b3c3e"; g.fillRect(0, 0, s, s);
    for (let i = 0; i < 160; i++) { const v = rnd(40, 78); g.fillStyle = `rgba(${v},${v},${v + 2},.35)`; g.beginPath(); g.arc(rnd(0, s), rnd(0, s), rnd(30, 140), 0, 7); g.fill(); }
    blurPass(g, s, 10); noise(g, s, s, 9000, 0.06, 1, 2); noise(g, s, s, 2500, 0.08, 1, 2, false);
  }, (g, s) => { g.fillStyle = "#808080"; g.fillRect(0, 0, s, s); noise(g, s, s, 20000, 0.2, 1, 3); }, {
    normal: 1.2, repeat: [4, 4],
    drawRough: (g, s) => { g.fillStyle = "#a8a8a8"; g.fillRect(0, 0, s, s); for (let i = 0; i < 90; i++) { const v = rnd(120, 200); g.fillStyle = `rgba(${v},${v},${v},.5)`; g.beginPath(); g.arc(rnd(0, s), rnd(0, s), rnd(40, 160), 0, 7); g.fill(); } blurPass(g, s, 30); },
  });
  // plaster wall
  TEX.plaster = texSet(512, (g, s) => { g.fillStyle = "#2e3033"; g.fillRect(0, 0, s, s); noise(g, s, s, 900, 0.05, 8, 40); blurPass(g, s, 6); noise(g, s, s, 12000, 0.03, 1, 2); },
    (g, s) => { g.fillStyle = "#808080"; g.fillRect(0, 0, s, s); noise(g, s, s, 6000, 0.25, 2, 6); noise(g, s, s, 6000, 0.25, 2, 6, false); blurPass(g, s, 2); }, { normal: 1.5, repeat: [5, 2] });
  // corrugated duct
  TEX.duct = texSet(64, (g, s) => { for (let x = 0; x < s; x++) { const v = 22 + Math.sin((x / s) * Math.PI * 2) * 10; g.fillStyle = `rgb(${v},${v},${v + 1})`; g.fillRect(x, 0, 1, s); } },
    (g, s) => { for (let x = 0; x < s; x++) { const v = 128 + Math.sin((x / s) * Math.PI * 2) * 127; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x, 0, 1, s); } }, { normal: 6, repeat: [120, 1] });
  // LED dots (emissive)
  const lc = canvas(1024, 32), lg = lc.getContext("2d");
  lg.fillStyle = "#000"; lg.fillRect(0, 0, 1024, 32);
  for (let row = 0; row < 2; row++) for (let x = 4; x < 1024; x += 8) {
    const red = (x / 8 + row * 3) % 9 === 0; lg.fillStyle = red ? "#ff3b2f" : "#fff6ea";
    lg.beginPath(); lg.arc(x + (row ? 4 : 0), 9 + row * 14, 2.6, 0, 7); lg.fill();
  }
  TEX.led = tex(lc);
  // leaf: veins + colour variation
  const vc = canvas(128, 256), vg = vc.getContext("2d");
  const lgr = vg.createLinearGradient(0, 0, 128, 0); lgr.addColorStop(0, "#2f6d24"); lgr.addColorStop(0.5, "#4f9a35"); lgr.addColorStop(1, "#2f6d24");
  vg.fillStyle = lgr; vg.fillRect(0, 0, 128, 256);
  vg.strokeStyle = "rgba(190,230,140,.55)"; vg.lineWidth = 3; vg.beginPath(); vg.moveTo(64, 0); vg.lineTo(64, 256); vg.stroke();
  vg.lineWidth = 1; vg.strokeStyle = "rgba(170,220,120,.3)";
  for (let y = 10; y < 256; y += 16) { vg.beginPath(); vg.moveTo(64, y + 10); vg.lineTo(4, y); vg.moveTo(64, y + 10); vg.lineTo(124, y); vg.stroke(); }
  TEX.leaf = tex(vc);
  const vh = canvas(128, 256), vhg = vh.getContext("2d"); vhg.fillStyle = "#888"; vhg.fillRect(0, 0, 128, 256);
  vhg.strokeStyle = "#333"; vhg.lineWidth = 4; vhg.beginPath(); vhg.moveTo(64, 0); vhg.lineTo(64, 256); vhg.stroke();
  vhg.lineWidth = 2; for (let y = 10; y < 256; y += 16) { vhg.beginPath(); vhg.moveTo(64, y + 10); vhg.lineTo(4, y); vhg.moveTo(64, y + 10); vhg.lineTo(124, y); vhg.stroke(); }
  TEX.leafN = tex(normalFrom(vh, 3), { srgb: false });
  // sensor vent slits
  const sc = canvas(64, 128), sg = sc.getContext("2d"); sg.fillStyle = "#eef0f1"; sg.fillRect(0, 0, 64, 128); sg.fillStyle = "#9aa0a4";
  for (let y = 54; y < 124; y += 7) sg.fillRect(10, y, 44, 3);
  sg.fillStyle = "#f26a21"; sg.beginPath(); sg.arc(32, 26, 6, 0, 7); sg.fill();
  TEX.sensor = tex(sc);
}

// =============================================================== material library
const M = {};
function buildMaterials() {
  const std = (o) => new THREE.MeshStandardMaterial(o), phys = (o) => new THREE.MeshPhysicalMaterial(o);
  M.matte = std({ color: GRAPHITE, roughness: 0.62, metalness: 0.05 });
  M.plastic = phys({ color: 0x202124, roughness: 0.42, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.5 });
  M.gloss = phys({ color: 0x050506, roughness: 0.08, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03 });
  M.orange = phys({ color: ORANGE, roughness: 0.38, clearcoat: 0.4, clearcoatRoughness: 0.3 });
  M.alu = std({ color: 0xd9dcdf, roughness: 0.32, metalness: 0.85 });
  M.aluDark = std({ color: 0x3a3d41, roughness: 0.38, metalness: 0.8 });
  M.steel = std({ color: 0xb9bec2, roughness: 0.22, metalness: 1 });
  M.white = phys({ color: 0xf1f2f3, roughness: 0.35, clearcoat: 0.25 });
  M.rubber = std({ color: 0x0e0e0f, roughness: 0.85 });
  M.perf = std({ ...TEX.perf, color: 0xffffff, metalness: 0.9, roughness: 0.32 });
  M.duct = std({ ...TEX.duct, color: 0xffffff, roughness: 0.5, metalness: 0.15 });
  M.felt = std({ ...TEX.felt, color: 0xffffff, roughness: 0.95 });
  M.soil = std({ color: 0x2d2119, roughness: 1, normalMap: TEX.felt.normalMap });
  M.glass = phys({ color: 0x9fb7c9, roughness: 0.05, transmission: 0.85, thickness: 0.004, transparent: true, opacity: 0.6 });
  M.water = phys({ color: 0x3e8fd8, roughness: 0.1, transmission: 0.5, transparent: true, opacity: 0.75, emissive: 0x0a3a66, emissiveIntensity: 0.5 });
  M.blueLed = std({ color: 0x113355, emissive: 0x3fa9ff, emissiveIntensity: 2 });
}

// =============================================================== geometry helpers
const shadow = (m) => { m.castShadow = m.receiveShadow = true; return m; };
const rbox = (w, h, d, r, mat, seg = 3) => shadow(new THREE.Mesh(new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2, h / 2, d / 2)), mat));
const cyl = (rt, rb, h, mat, seg = 40, open = false) => shadow(new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg, 1, open), mat));
const torus = (r, t, mat, seg = 48) => shadow(new THREE.Mesh(new THREE.TorusGeometry(r, t, 12, seg), mat));
function rod(a, b, r, mat, seg = 10) {
  const v = new THREE.Vector3().subVectors(b, a), m = cyl(r, r, v.length(), mat, seg);
  m.position.copy(a).addScaledVector(v, 0.5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.normalize()); return m;
}
function tubeAlong(points, r, mat, closed = false, seg = 64) {
  const c = new THREE.CatmullRomCurve3(points, closed, "centripetal");
  const m = shadow(new THREE.Mesh(new THREE.TubeGeometry(c, seg, r, 16, closed), mat)); m.userData.curve = c; return m;
}
function duct(points, r) {
  const m = tubeAlong(points, r, M.duct, false, 160);
  const len = m.userData.curve.getLength(); const mat = M.duct.clone();
  for (const k of ["map", "normalMap"]) { mat[k] = M.duct[k].clone(); mat[k].repeat.set(len / 0.012, 1); mat[k].needsUpdate = true; }
  m.material = mat; return m;
}
function roundedRectShape(x0, y0, x1, y1, r) {
  const s = new THREE.Path();
  s.moveTo(x0 + r, y0); s.lineTo(x1 - r, y0); s.quadraticCurveTo(x1, y0, x1, y0 + r); s.lineTo(x1, y1 - r);
  s.quadraticCurveTo(x1, y1, x1 - r, y1); s.lineTo(x0 + r, y1); s.quadraticCurveTo(x0, y1, x0, y1 - r); s.lineTo(x0, y0 + r); s.quadraticCurveTo(x0, y0, x0 + r, y0);
  return s;
}

// Merges static meshes below root into one mesh per material (fewer draw calls, incl. shadow passes).
// Subtrees flagged userData.dynamic stay untouched (they move on their own).
function mergeStatic(root) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), buckets = new Map(), rel = new THREE.Matrix4();
  const walk = (o) => {
    for (const c of [...o.children]) {
      if (c.userData.dynamic) continue;
      if (c.isMesh && !c.children.length && !Array.isArray(c.material)) {
        rel.multiplyMatrices(inv, c.matrixWorld);
        const gm = c.geometry.index ? c.geometry.toNonIndexed() : c.geometry.clone();
        gm.applyMatrix4(rel);
        for (const k of Object.keys(gm.attributes)) if (!["position", "normal", "uv"].includes(k)) gm.deleteAttribute(k);
        if (!gm.attributes.uv) gm.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(gm.attributes.position.count * 2), 2));
        if (!gm.attributes.normal) gm.computeVertexNormals();
        const b = buckets.get(c.material) || { list: [], cast: false }; b.list.push(gm); b.cast ||= c.castShadow; buckets.set(c.material, b);
        c.removeFromParent();
      } else walk(c);
    }
  };
  walk(root);
  for (const [mat, b] of buckets) {
    const merged = new THREE.Mesh(b.list.length > 1 ? mergeGeometries(b.list, false) : b.list[0], mat);
    merged.castShadow = b.cast; merged.receiveShadow = true; root.add(merged);
  }
}
const dyn = (o) => { o.userData.dynamic = true; return o; };

// =============================================================== particles (soft, growing, fading sprites)
class Particles {
  constructor(n, { color = 0xffffff, size = 0.05, grow = 2, opacity = 0.3, additive = false, decay = 0.5, lift = 0, drag = 0 } = {}) {
    Object.assign(this, { n, decay, lift, drag, rate: 0, acc: 0 });
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.life = new Float32Array(n).fill(0); this.seed = new Float32Array(n).map(() => Math.random());
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute("life", new THREE.BufferAttribute(this.life, 1));
    g.setAttribute("seed", new THREE.BufferAttribute(this.seed, 1));
    this.material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { uColor: { value: new THREE.Color(color) }, uSize: { value: size }, uGrow: { value: grow }, uOpacity: { value: opacity }, uScale: { value: 800 } },
      vertexShader: `attribute float life; attribute float seed; uniform float uSize, uGrow, uScale; varying float vA; varying float vSeed;
        void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); float l = clamp(life,0.0,1.0);
          vA = l > 0.0 ? smoothstep(0.0,0.35,l) * (1.0 - smoothstep(0.8,1.0,l)) : 0.0; vSeed = seed;
          gl_PointSize = l > 0.0 ? uSize * (1.0 + uGrow * (1.0 - l)) * (0.7 + seed * 0.6) * uScale / -mv.z : 0.0;
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying float vA; varying float vSeed;
        void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c);
          float n = 0.85 + 0.15 * sin((c.x + vSeed) * 23.0) * sin((c.y - vSeed) * 19.0);
          float a = smoothstep(0.5, 0.0, d) * n; gl_FragColor = vec4(uColor, a * a * vA * uOpacity); }`,
    });
    this.points = new THREE.Points(g, this.material); this.points.frustumCulled = false; this.points.renderOrder = 5;
  }
  step(dt, spawn) {
    this.acc = Math.min(this.acc + this.rate * dt, 40);
    const p = this.pos, v = this.vel;
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { if (this.acc >= 1) { this.acc--; spawn(p, v, i); this.life[i] = 1; } continue; }
      this.life[i] -= dt * this.decay * (0.8 + this.seed[i] * 0.4);
      const k = i * 3, f = Math.max(0, 1 - this.drag * dt);
      v[k] *= f; v[k + 1] = v[k + 1] * f + this.lift * dt; v[k + 2] *= f;
      p[k] += v[k] * dt; p[k + 1] += v[k + 1] * dt; p[k + 2] += v[k + 2] * dt;
    }
    this.points.geometry.attributes.position.needsUpdate = true; this.points.geometry.attributes.life.needsUpdate = true;
  }
}

// =============================================================== scene
export class TentScene {
  constructor(el, { onSelect } = {}) {
    this.el = el; this.onSelect = onSelect;
    this.state = { light: 0, light2: 0, fan: 0, shake: 0, blower: 0, humid: 0, dehum: 0, heater: 0, outlets: [] };
    this.present = new Set(); this.showAll = true; this.showLabels = true; this.devices = {}; this.labels = {}; this.particles = [];
    this.clock = new THREE.Clock(); this.t = 0; this.fps = { n: 0, t: 0 };
    this.quality = localStorage.getItem("ggs.quality") || "high";

    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" }));
    r.setPixelRatio(Math.min(devicePixelRatio, 2)); r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.0; r.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(r.domElement);
    RectAreaLightUniformsLib.init();
    buildTextures(); buildMaterials();

    const s = (this.scene = new THREE.Scene());
    s.background = new THREE.Color(0x141517);
    const pm = new THREE.PMREMGenerator(r); s.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; s.environmentIntensity = 0.42;

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.03, 40);
    const c = (this.controls = new OrbitControls(this.camera, r.domElement));
    c.enableDamping = true; c.maxPolarAngle = Math.PI * 0.52; c.minDistance = 0.4; c.maxDistance = 7; c.autoRotateSpeed = 0.5;
    this.view("iso");

    this.hemi = new THREE.HemisphereLight(0xc8d4e6, 0x2a221c, 0.55); s.add(this.hemi);
    const key = (this.key = new THREE.DirectionalLight(0xdfe6f2, 0.7)); key.position.set(-2.5, 3.6, 3); key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048); Object.assign(key.shadow.camera, { left: -2.2, right: 2.2, top: 2.6, bottom: -0.6, near: 0.5, far: 9 });
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02; key.shadow.radius = 4; s.add(key);

    this._room(); this._tent(); this._plants();
    this._light(); this._light2(); this._clipFan(); this._inline(); this._humidifier(); this._dehumidifier();
    this._heater(); this._powerStrip(); this._controller(); this._sensors(); this._dust();

    this._composer();
    this.ray = new THREE.Raycaster(); this.mouse = new THREE.Vector2();
    r.domElement.addEventListener("pointermove", (e) => this._pick(e, false));
    r.domElement.addEventListener("click", (e) => this._pick(e, true));
    new ResizeObserver(() => this._resize()).observe(el); this._resize();
    r.setAnimationLoop(() => this._frame());
  }

  // --------------------------------------------------------------- post-processing
  _composer() {
    const r = this.renderer, comp = (this.composer = new EffectComposer(r, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 0 })));
    comp.addPass(new RenderPass(this.scene, this.camera));
    this.gtao = new GTAOPass(this.scene, this.camera, 1, 1); this.gtao.blendIntensity = 0.85;
    this.gtao.updateGtaoMaterial({ radius: 0.18, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: 16 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
    comp.addPass(this.gtao);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.32, 0.45, 0.98); comp.addPass(this.bloom);
    this.smaa = new SMAAPass(1, 1); comp.addPass(this.smaa);
    comp.addPass(new OutputPass());
    this.setQuality(this.quality);
  }
  setQuality(q) {
    this.quality = q; localStorage.setItem("ggs.quality", q);
    if (!this.composer) return;
    this.gtao.enabled = q === "high"; this.bloom.enabled = q !== "low"; this.smaa.enabled = q !== "low";
    this.renderer.shadowMap.type = q === "low" ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(q === "high" ? Math.min(devicePixelRatio, 2) : q === "medium" ? Math.min(devicePixelRatio, 1.5) : 1);
    this.spot.shadow.mapSize.setScalar(q === "low" ? 512 : 1024); if (this.spot.shadow.map) { this.spot.shadow.map.dispose(); this.spot.shadow.map = null; }
    this._resize();
  }

  // --------------------------------------------------------------- room
  _room() {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.MeshStandardMaterial({ ...TEX.concrete, color: 0xffffff, metalness: 0.0 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; this.scene.add(floor);
    const wm = new THREE.MeshStandardMaterial({ ...TEX.plaster, color: 0xffffff, roughness: 0.95 });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(12, 3.2), wm); back.position.set(0, 1.6, -0.9); back.receiveShadow = true; this.scene.add(back);
    const side = new THREE.Mesh(new THREE.PlaneGeometry(12, 3.2), wm); side.rotation.y = Math.PI / 2; side.position.set(-2.1, 1.6, 0); side.receiveShadow = true; this.scene.add(side);
    const sk = rbox(12, 0.07, 0.015, 0.004, new THREE.MeshStandardMaterial({ color: 0x1f2022, roughness: 0.5 })); sk.position.set(0, 0.035, -0.893); this.scene.add(sk);
    // curtain on the left like in a living room
    const cg = new THREE.PlaneGeometry(1.1, 2.7, 60, 1), pos = cg.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setZ(i, Math.sin(pos.getX(i) * 28) * 0.035 + Math.sin(pos.getX(i) * 9) * 0.02);
    cg.computeVertexNormals();
    const curtain = shadow(new THREE.Mesh(cg, new THREE.MeshStandardMaterial({ ...TEX.felt, color: 0x3a3c3f, roughness: 1, side: THREE.DoubleSide })));
    curtain.position.set(-1.6, 1.4, -0.82); this.scene.add(curtain);
    const pole = rod(new THREE.Vector3(-2.1, 2.78, -0.8), new THREE.Vector3(-1.0, 2.78, -0.8), 0.012, M.rubber); this.scene.add(pole);
  }

  // --------------------------------------------------------------- tent
  _tent() {
    const g = (this.tent = new THREE.Group()); this.scene.add(g);
    const outer = (w, h) => new THREE.MeshStandardMaterial({ ...withRepeat(TEX.weave, w / 0.06, h / 0.06), color: 0xffffff, roughness: 0.9, side: THREE.FrontSide });
    const inner = (w, h) => new THREE.MeshStandardMaterial({ ...withRepeat(TEX.mylar, w / 0.32, h / 0.32), color: 0xffffff, metalness: 0.9, roughness: 0.42, envMapIntensity: 1.1, side: THREE.FrontSide });
    this.panels = {};
    const panel = (name, w, h, pos, rot) => {
      const grp = new THREE.Group(), geo = new THREE.PlaneGeometry(w, h);
      const o = new THREE.Mesh(geo, outer(w, h)); o.receiveShadow = true; o.castShadow = true;
      const i = new THREE.Mesh(geo, inner(w, h)); i.rotation.y = Math.PI; i.position.z = -0.004; i.receiveShadow = true;
      grp.add(o, i); grp.position.copy(pos); grp.rotation.copy(rot); g.add(grp); this.panels[name] = grp; return grp;
    };
    panel("back", W, H, new THREE.Vector3(0, H / 2, -D / 2), new THREE.Euler(0, Math.PI, 0));
    panel("left", D, H, new THREE.Vector3(-W / 2, H / 2, 0), new THREE.Euler(0, -Math.PI / 2, 0));
    panel("right", D, H, new THREE.Vector3(W / 2, H / 2, 0), new THREE.Euler(0, Math.PI / 2, 0));
    panel("top", W, D, new THREE.Vector3(0, H, 0), new THREE.Euler(-Math.PI / 2, 0, 0));
    panel("bottom", W, D, new THREE.Vector3(0, 0.003, 0), new THREE.Euler(Math.PI / 2, 0, 0));
    for (const p of Object.values(this.panels)) dyn(p);
    // front with a large rounded door opening
    const shape = new THREE.Shape(); shape.moveTo(-W / 2, 0); shape.lineTo(W / 2, 0); shape.lineTo(W / 2, H); shape.lineTo(-W / 2, H); shape.lineTo(-W / 2, 0);
    const dx0 = -W / 2 + 0.075, dx1 = W / 2 - 0.075, dy0 = 0.11, dy1 = H - 0.12;
    const hole = roundedRectShape(dx0, dy0, dx1, dy1, 0.16); shape.holes.push(hole);
    const fg = new THREE.ShapeGeometry(shape, 24);
    const fo = new THREE.Mesh(fg, new THREE.MeshStandardMaterial({ ...withRepeat(TEX.weave, 1 / 0.06, 1 / 0.06), color: 0xffffff, roughness: 0.9 })); fo.castShadow = fo.receiveShadow = true;
    const fi = new THREE.Mesh(fg, new THREE.MeshStandardMaterial({ ...withRepeat(TEX.mylar, 1 / 0.32, 1 / 0.32), color: 0xffffff, metalness: 0.9, roughness: 0.42, side: THREE.BackSide })); fi.position.z = -0.004;
    const front = dyn(new THREE.Group()); front.add(fo, fi); front.position.set(0, 0, D / 2); g.add(front); this.panels.front = front;
    // zipper binding around the door + black edge piping
    const hp = hole.getPoints(30).map((p) => new THREE.Vector3(p.x, p.y, D / 2 + 0.004));
    g.add(tubeAlong(hp, 0.009, M.rubber, true, 300));
    const hp2 = roundedRectShape(dx0 - 0.03, dy0 - 0.03, dx1 + 0.03, dy1 + 0.03, 0.19).getPoints(30).map((p) => new THREE.Vector3(p.x, p.y, D / 2 + 0.003));
    g.add(tubeAlong(hp2, 0.004, M.rubber, true, 300));
    const e = 0.012, P = (x, y, z) => new THREE.Vector3(x, y, z);
    for (const [a, b] of [[P(-W / 2, 0, D / 2), P(-W / 2, H, D / 2)], [P(W / 2, 0, D / 2), P(W / 2, H, D / 2)], [P(-W / 2, 0, -D / 2), P(-W / 2, H, -D / 2)], [P(W / 2, 0, -D / 2), P(W / 2, H, -D / 2)],
      [P(-W / 2, H, D / 2), P(W / 2, H, D / 2)], [P(-W / 2, H, -D / 2), P(W / 2, H, -D / 2)], [P(-W / 2, H, -D / 2), P(-W / 2, H, D / 2)], [P(W / 2, H, -D / 2), P(W / 2, H, D / 2)],
      [P(-W / 2, 0.004, D / 2), P(W / 2, 0.004, D / 2)], [P(-W / 2, 0.004, -D / 2), P(-W / 2, 0.004, D / 2)], [P(W / 2, 0.004, -D / 2), P(W / 2, 0.004, D / 2)]]) g.add(rod(a, b, e, M.rubber, 12));
    // internal frame (visible through the door)
    const poleM = new THREE.MeshStandardMaterial({ color: 0xcfd3d6, metalness: 0.9, roughness: 0.3 });
    for (const x of [-W / 2 + 0.025, W / 2 - 0.025]) for (const z of [-D / 2 + 0.025, D / 2 - 0.025]) g.add(rod(P(x, 0.01, z), P(x, H - 0.02, z), 0.0095, poleM));
    for (const z of [-D / 2 + 0.025, D / 2 - 0.025]) g.add(rod(P(-W / 2 + 0.025, H - 0.03, z), P(W / 2 - 0.025, H - 0.03, z), 0.0095, poleM));
    for (const x of [-0.2, 0.2]) g.add(rod(P(x, H - 0.03, -D / 2 + 0.025), P(x, H - 0.03, D / 2 - 0.025), 0.0095, poleM));
    // rolled-up door (mylar outward) with straps
    const roll = cyl(0.05, 0.05, dy1 - dy0 + 0.05, new THREE.MeshStandardMaterial({ ...withRepeat(TEX.mylar, 0.9, 5), color: 0xffffff, metalness: 0.95, roughness: 0.3 }), 48);
    roll.position.set(-W / 2 + 0.055, (dy0 + dy1) / 2, D / 2 + 0.055); g.add(roll);
    for (const y of [dy1 - 0.12, dy0 + 0.25]) { const strap = torus(0.052, 0.006, M.rubber); strap.rotation.x = Math.PI / 2; strap.position.set(roll.position.x, y, roll.position.z); g.add(strap); }
    // label patch top front (orange framed, no lettering)
    const tag = rbox(0.28, 0.065, 0.006, 0.004, M.rubber); tag.position.set(-0.18, H - 0.06, D / 2 + 0.006); g.add(tag);
    const tagLine = rbox(0.26, 0.004, 0.002, 0.001, M.orange); tagLine.position.set(-0.18, H - 0.083, D / 2 + 0.01); g.add(tagLine);
    // side pocket + cord ports
    const pocket = rbox(0.03, 0.36, 0.3, 0.01, new THREE.MeshStandardMaterial({ ...withRepeat(TEX.weave, 5, 6), color: 0x8a8d90, roughness: 0.95 }));
    pocket.position.set(W / 2 + 0.015, 0.95, -0.1); g.add(pocket);
    const flap = rbox(0.034, 0.05, 0.305, 0.008, M.rubber); flap.position.set(W / 2 + 0.017, 1.13, -0.1); g.add(flap);
    this.ports = {};
    // hoseR > 0: a hose passes through – open grommet (annulus + short rubber sleeve on both sides of the wall)
    const port = (name, pos, normal, r = 0.075, hoseR = 0) => {
      const look = (m, off) => { m.position.copy(pos).addScaledVector(normal, off); m.lookAt(m.position.clone().add(normal)); g.add(m); };
      look(torus(r, 0.008, M.rubber), 0.002);
      if (!hoseR) { look(new THREE.Mesh(new THREE.CircleGeometry(r, 40), M.rubber), 0.001); }
      else {
        // the wall is outer fabric + mylar 4 mm behind it: cover both faces, mirror the ring on the mylar side
        look(new THREE.Mesh(new THREE.RingGeometry(hoseR + 0.002, r, 48), M.rubber), 0.0015);
        const inner = new THREE.Mesh(new THREE.RingGeometry(hoseR + 0.002, r, 48), M.rubber);
        inner.position.copy(pos).addScaledVector(normal, -0.0055); inner.lookAt(inner.position.clone().sub(normal)); g.add(inner);
        look(torus(r, 0.007, M.rubber), -0.0065);
        // tight drawstring collar on the inside
        const collar = cyl(hoseR + 0.005, hoseR + 0.007, 0.018, M.rubber, 32, true);
        collar.position.copy(pos).addScaledVector(normal, -0.015); collar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal); g.add(collar);
        look(torus(hoseR + 0.006, 0.0025, M.rubber), -0.024);
      }
      this.ports[name] = pos;
    };
    port("humid", P(W / 2, H - 0.22, 0.17), P(1, 0, 0), 0.06, 0.018);
    port("rightLow", P(W / 2, 0.42, -0.12), P(1, 0, 0));
    port("dehum", P(-W / 2, 0.5, 0.04), P(-1, 0, 0), 0.08, 0.05);
    port("exhaust", P(0.38, H - 0.2, -D / 2), P(0, 0, -1), 0.085);
    mergeStatic(g);
  }

  setWallsTransparent(on) {
    for (const k of ["left", "right", "top", "front"]) for (const m of this.panels[k].children) {
      m.material.transparent = on; m.material.opacity = on ? 0.14 : 1; m.material.depthWrite = !on; m.material.needsUpdate = true; m.castShadow = !on;
    }
  }

  // --------------------------------------------------------------- plants
  _leafletGeo(len, wid, curl) {
    const su = 14, sv = 4, pos = [], uv = [], idx = [];
    for (let i = 0; i <= su; i++) {
      const u = i / su, saw = 1 + 0.18 * (1 - ((u * 13) % 1)) * Math.sin(u * Math.PI);
      const w = Math.pow(Math.sin(Math.PI * Math.min(1, u * 1.08)), 0.75) * wid * saw;
      for (let j = 0; j <= sv; j++) {
        const v = j / sv - 0.5, x = v * 2 * w, y = u * len;
        const z = -curl * u * u * len + Math.abs(v) * w * 0.6;
        pos.push(x, y, z); uv.push(j / sv, u);
      }
    }
    for (let i = 0; i < su; i++) for (let j = 0; j < sv; j++) { const a = i * (sv + 1) + j, b = a + sv + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    return g;
  }
  _plants() {
    this.leafMats = [0x3f8d34, 0x4a9a3a, 0x357f2e, 0x56a544].map((c) => new THREE.MeshStandardMaterial({ map: TEX.leaf, normalMap: TEX.leafN, color: c, roughness: 0.55, side: THREE.DoubleSide, emissive: 0x0c2a06, emissiveIntensity: 0 }));
    const stemM = new THREE.MeshStandardMaterial({ color: 0x6b8f3e, roughness: 0.7 });
    const leafGeos = [this._leafletGeo(0.11, 0.013, 0.35), this._leafletGeo(0.09, 0.011, 0.5), this._leafletGeo(0.07, 0.009, 0.3)];
    this.leaves = [];
    const fanLeaf = (parent, scale, matI) => {
      const fan = new THREE.Group(); parent.add(fan);
      const n = 7;
      for (let k = 0; k < n; k++) {
        const a = (k / (n - 1) - 0.5) * 2.4, s = Math.cos(a * 0.55) * scale;
        const lf = new THREE.Mesh(leafGeos[k % 3 === 0 ? 0 : k % 2 ? 1 : 2], this.leafMats[matI % 4]); lf.castShadow = true; lf.receiveShadow = true;
        lf.rotation.set(0, 0, a); lf.scale.setScalar(s); fan.add(lf);
      }
      mergeStatic(fan); dyn(fan); this.leaves.push(fan); return fan;
    };
    for (const [px, pz, sc, seed] of [[-0.27, -0.06, 1.0, 1], [0.27, -0.05, 0.94, 2]]) {
      const pot = new THREE.Group(); pot.position.set(px, 0, pz); this.scene.add(pot);
      const body = cyl(0.135, 0.12, 0.26, new THREE.MeshStandardMaterial({ ...withRepeat(TEX.felt, 3, 1.5), color: 0xffffff, roughness: 0.97 }), 48, true); body.position.y = 0.13; pot.add(body);
      const rim = torus(0.135, 0.008, M.felt); rim.rotation.x = Math.PI / 2; rim.position.y = 0.26; pot.add(rim);
      const base = cyl(0.12, 0.12, 0.01, M.felt); base.position.y = 0.005; pot.add(base);
      for (const s of [-1, 1]) { const handle = rbox(0.012, 0.05, 0.06, 0.004, M.felt); handle.position.set(s * 0.138, 0.24, 0); pot.add(handle); }
      const soil = cyl(0.13, 0.13, 0.02, M.soil, 40); soil.position.y = 0.235; pot.add(soil);
      const plant = new THREE.Group(); plant.position.y = 0.245; plant.scale.setScalar(sc); pot.add(plant);
      // main stem (slight bend) with nodes, LST-style wide canopy
      const pts = [], hgt = 0.62;
      for (let i = 0; i <= 8; i++) pts.push(new THREE.Vector3(Math.sin(i * 0.6 + seed) * 0.015, (i / 8) * hgt, Math.cos(i * 0.5 + seed) * 0.012));
      const stem = tubeAlong(pts, 0.0075, stemM, false, 40); plant.add(stem);
      const curve = stem.userData.curve;
      for (let nI = 0; nI < 9; nI++) {
        const t = 0.12 + nI * 0.1, p = curve.getPointAt(Math.min(t, 1)), rot = nI * 1.57 + seed;
        for (const side of [0, Math.PI]) {
          const len = 0.1 + Math.sin((nI / 9) * Math.PI) * 0.12;
          const br = new THREE.Group(); br.position.copy(p); br.rotation.y = rot + side; plant.add(br);
          const tip = new THREE.Vector3(len, 0.05 + nI * 0.006, 0);
          br.add(rod(new THREE.Vector3(0, 0, 0), tip, 0.0032, stemM, 6));
          const fan = fanLeaf(br, 0.95 + Math.sin(nI) * 0.12, nI + seed); fan.position.copy(tip); fan.rotation.set(-1.15 + nI * 0.04, 0, -Math.PI / 2); fan.userData.base = fan.rotation.clone();
          if (nI > 3) { const s2 = fanLeaf(br, 0.55, nI + 2); s2.position.set(len * 0.45, 0.03, 0); s2.rotation.set(-0.9, 0.8, -Math.PI / 2); s2.userData.base = s2.rotation.clone(); }
        }
      }
      // tops
      const top = fanLeaf(plant, 0.75, seed); top.position.copy(curve.getPointAt(1)); top.rotation.set(-0.3, 0, 0); top.userData.base = top.rotation.clone();
      mergeStatic(plant);
    }
  }

  // --------------------------------------------------------------- device registration
  _device(key, group, label, anchor) {
    group.userData.key = key; this.scene.add(group); this.devices[key] = group;
    group.traverse((o) => { if (o.isMesh) o.userData.key = key; });
    const el = document.createElement("div"); el.className = "label3d"; el.innerHTML = `<b>${label}</b><span></span>`;
    el.addEventListener("click", () => this.onSelect?.(key)); this.el.appendChild(el);
    this.labels[key] = { el, anchor, group };
  }

  // --------------------------------------------------------------- LED light (SE-style bar fixture)
  _light() {
    const g = new THREE.Group(); g.position.set(0, H - 0.44, 0.02);
    this.ledMat = new THREE.MeshStandardMaterial({ color: 0xf4f2ee, emissive: 0xfff2e0, emissiveMap: TEX.led, emissiveIntensity: 0, roughness: 0.4 });
    const bars = 4, len = 0.98;
    for (let i = 0; i < bars; i++) {
      const z = -0.2 + (i * 0.4) / (bars - 1);
      const bar = rbox(len, 0.014, 0.042, 0.005, M.alu); bar.position.z = z; g.add(bar);
      const led = new THREE.Mesh(new THREE.PlaneGeometry(len - 0.02, 0.03), this.ledMat); led.rotation.x = Math.PI / 2; led.position.set(0, -0.0075, z); g.add(led);
    }
    for (const x of [-0.38, 0.38]) { const cross = rbox(0.03, 0.022, 0.47, 0.004, M.aluDark); cross.position.set(x, 0.018, 0); g.add(cross); }
    const driver = rbox(0.23, 0.045, 0.085, 0.008, M.plastic); driver.position.set(0, 0.052, 0); g.add(driver);
    const dimmer = cyl(0.008, 0.008, 0.012, M.orange, 16); dimmer.rotation.z = Math.PI / 2; dimmer.position.set(0.12, 0.052, 0); g.add(dimmer);
    for (const x of [-0.38, 0.38]) for (const z of [-0.2, 0.2]) {
      g.add(rod(new THREE.Vector3(x, 0.03, z), new THREE.Vector3(x * 0.9, 0.38, z * 1.1), 0.0018, M.rubber, 6));
      const hanger = cyl(0.012, 0.012, 0.03, M.matte, 16); hanger.position.set(x * 0.95, 0.2, z * 1.05); g.add(hanger);
    }
    // lights
    this.spot = new THREE.SpotLight(0xfff1df, 0, 3.4, 1.05, 0.95, 1.6); this.spot.position.set(0, -0.03, 0); this.spot.castShadow = true;
    this.spot.shadow.mapSize.set(1024, 1024); this.spot.shadow.bias = -0.0006; this.spot.shadow.normalBias = 0.02; this.spot.shadow.radius = 6;
    this.spot.target.position.set(0, -1.4, 0); g.add(this.spot, this.spot.target);
    this.rect = new THREE.RectAreaLight(0xfff0dc, 0, 0.95, 0.42); this.rect.position.set(0, -0.012, 0); this.rect.rotation.x = -Math.PI / 2; g.add(this.rect);
    mergeStatic(g);
    this._lightVolume();
    this._device("light", g, "LED-Licht 1", new THREE.Vector3(0.3, 0.1, 0.2));
  }

  // Volumetric light: the LED bars light a truncated pyramid that fills the tent down to the floor. Rendered as two
  // crossed stacks of soft slices (along x and z) that add up to a volume (weights = slice spacing, so the haze has the
  // same density per metre in every direction); every slice fades out when seen edge-on,
  // so no flat surface or hard edge is visible from any angle.
  _lightVolume() {
    const y0 = H - 0.4475, y1 = 0.03;                                  // LED plane → tent floor
    const top = { x: 0.49, z0: -0.18, z1: 0.22 }, bot = { x: W / 2 - 0.025, z0: -D / 2 + 0.025, z1: D / 2 - 0.025 };
    const pos = [], uv = [], wt = [], nrm = [], idx = [];
    const quad = (a, b, c, d, w) => {                                    // a,b = bottom (u 0→1), c,d = top
      const base = pos.length / 3, n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
      for (const [v, u, t] of [[a, 0, 0], [b, 1, 0], [d, 0, 1], [c, 1, 1]]) { pos.push(v.x, v.y, v.z); uv.push(u, t); wt.push(w); nrm.push(n.x, n.y, n.z); }
      idx.push(base, base + 1, base + 3, base, base + 3, base + 2);
    };
    const V = (x, y, z) => new THREE.Vector3(x, y, z), lerp = THREE.MathUtils.lerp;
    const nZ = 12, nX = 16;
    for (let i = 0; i < nZ; i++) {                                     // slices across the depth (planes ~ parallel to the front)
      const s = (i + 0.5) / nZ, w = Math.pow(Math.sin(Math.PI * s), 0.8) * ((bot.z1 - bot.z0 + top.z1 - top.z0) / 2 / nZ);
      const zt = lerp(top.z0, top.z1, s), zb = lerp(bot.z0, bot.z1, s);
      quad(V(-bot.x, y1, zb), V(bot.x, y1, zb), V(top.x, y0, zt), V(-top.x, y0, zt), w);
    }
    for (let i = 0; i < nX; i++) {                                     // slices across the width (planes ~ parallel to the sides)
      const s = (i + 0.5) / nX, w = Math.pow(Math.sin(Math.PI * s), 0.8) * ((bot.x + top.x) / nX);
      const xt = lerp(-top.x, top.x, s), xb = lerp(-bot.x, bot.x, s);
      quad(V(xb, y1, bot.z0), V(xb, y1, bot.z1), V(xt, y0, top.z1), V(xt, y0, top.z0), w);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute("weight", new THREE.Float32BufferAttribute(wt, 1));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
    geo.setIndex(idx);
    this.beamMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      uniforms: { uI: { value: 0 }, uTime: { value: 0 }, uColor: { value: new THREE.Color(0xfff0dc) } },
      vertexShader: `attribute float weight; varying vec2 vUv; varying float vW; varying vec3 vPos; varying vec3 vN;
        void main(){ vUv = uv; vW = weight; vec4 wp = modelMatrix * vec4(position,1.0); vPos = wp.xyz;
          vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * wp; }`,
      fragmentShader: `uniform float uI, uTime; uniform vec3 uColor; varying vec2 vUv; varying float vW; varying vec3 vPos; varying vec3 vN;
        float h(vec3 p){ return fract(sin(dot(p, vec3(127.1,311.7,74.7))) * 43758.5453); }
        float vnoise(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x), mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x), f.y),
                     mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x), mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x), f.y), f.z); }
        void main(){
          float v = vUv.y;                                                  // 0 floor … 1 LED plane
          float vert = mix(0.28, 1.0, pow(v, 1.6)) * smoothstep(0.0, 0.12, v) * (1.0 - 0.35 * smoothstep(0.93, 1.0, v));
          float edge = smoothstep(0.0, 0.3, vUv.x) * smoothstep(1.0, 0.7, vUv.x);
          float shafts = 0.72 + 0.28 * vnoise(vec3(vPos.x * 9.0, vPos.y * 1.4 - uTime * 0.035, vPos.z * 9.0));
          float dust = 0.9 + 0.1 * vnoise(vPos * 26.0 + vec3(0.0, uTime * 0.05, 0.0));
          vec3 V = normalize(cameraPosition - vPos);
          float facing = smoothstep(0.08, 0.55, abs(dot(normalize(vN), V)));
          float a = uI * vW * vert * edge * shafts * dust * facing;
          gl_FragColor = vec4(uColor, a); }`,
    });
    this.beam = new THREE.Mesh(geo, this.beamMat); this.beam.renderOrder = 4; this.beam.frustumCulled = false;
    this.scene.add(this.beam);
  }

  _light2() {
    const g = new THREE.Group(); g.position.set(0, H - 0.47, -0.25);
    this.uvMat = new THREE.MeshStandardMaterial({ color: 0x2a1f33, emissive: 0xa45cff, emissiveMap: TEX.led, emissiveIntensity: 0, roughness: 0.4 });
    const b = rbox(0.9, 0.016, 0.03, 0.005, M.aluDark); g.add(b);
    const led = new THREE.Mesh(new THREE.PlaneGeometry(0.88, 0.02), this.uvMat); led.rotation.x = Math.PI / 2; led.position.y = -0.0085; g.add(led);
    this.uvLight = new THREE.RectAreaLight(0xa060ff, 0, 0.88, 0.03); this.uvLight.rotation.x = -Math.PI / 2; this.uvLight.position.y = -0.01; g.add(this.uvLight);
    mergeStatic(g);
    this._device("light2", g, "LED-Licht 2 (UV/IR-Bar)", new THREE.Vector3(-0.32, 0.03, 0));
  }

  // --------------------------------------------------------------- 6" clip fan (spiral grille, orange hub)
  _clipFan() {
    const g = new THREE.Group(); g.position.set(-W / 2 + 0.025, 0.98, D / 2 - 0.025);
    const clamp = rbox(0.045, 0.06, 0.05, 0.008, M.plastic); clamp.position.set(0.012, 0, 0); g.add(clamp);
    const lever = rbox(0.06, 0.014, 0.04, 0.005, new THREE.MeshStandardMaterial({ color: 0x55595d, roughness: 0.5 })); lever.position.set(0.035, -0.035, 0); g.add(lever);
    const arm = rbox(0.022, 0.1, 0.02, 0.006, M.plastic); arm.position.set(0.04, 0.05, -0.02); arm.rotation.z = -0.5; g.add(arm);
    const head = (this.fanHead = new THREE.Group()); head.position.set(0.075, 0.1, -0.06); head.rotation.y = Math.PI * 0.78; g.add(head);
    const R = 0.095;
    const band = cyl(R + 0.004, R + 0.004, 0.052, M.plastic, 64, true); band.rotation.x = Math.PI / 2; head.add(band);
    const bandIn = cyl(R, R, 0.052, M.matte, 64, true); bandIn.rotation.x = Math.PI / 2; bandIn.material = M.matte.clone(); bandIn.material.side = THREE.BackSide; head.add(bandIn);
    for (let i = 0; i < 64; i++) { const a = (i / 64) * Math.PI * 2, fin = rbox(0.004, 0.006, 0.03, 0.001, M.plastic, 1); fin.position.set(Math.cos(a) * (R + 0.007), Math.sin(a) * (R + 0.007), -0.008); fin.rotation.z = a; head.add(fin); }
    for (const z of [0.026, -0.026]) { const ring = torus(R, 0.0045, M.plastic, 64); ring.position.z = z; head.add(ring); }
    // spiral front grille
    const ribs = 30;
    for (let i = 0; i < ribs; i++) {
      const a0 = (i / ribs) * Math.PI * 2, pts = [];
      for (let k = 0; k <= 8; k++) { const t = k / 8, r = 0.022 + t * (R - 0.024), a = a0 + t * 1.3; pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0.026 + (1 - t) * 0.006)); }
      head.add(tubeAlong(pts, 0.0017, M.plastic, false, 12));
    }
    for (const r of [0.045, 0.07]) { const rr = torus(r, 0.0016, M.plastic, 48); rr.position.z = 0.028; head.add(rr); }
    for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; head.add(rod(new THREE.Vector3(Math.cos(a) * 0.03, Math.sin(a) * 0.03, -0.026), new THREE.Vector3(Math.cos(a) * R, Math.sin(a) * R, -0.026), 0.0016, M.plastic, 5)); }
    // blades
    const blades = (this.fanBlades = dyn(new THREE.Group())); blades.position.z = 0.002; head.add(blades);
    const bs = new THREE.Shape(); bs.moveTo(0.018, -0.008); bs.quadraticCurveTo(0.06, -0.03, 0.085, -0.012); bs.quadraticCurveTo(0.09, 0.02, 0.06, 0.03); bs.quadraticCurveTo(0.03, 0.02, 0.018, 0.008);
    const bladeM = new THREE.MeshPhysicalMaterial({ color: 0x1a1b1d, roughness: 0.35, clearcoat: 0.4, side: THREE.DoubleSide });
    for (let i = 0; i < 5; i++) { const piv = new THREE.Group(); piv.rotation.z = (i / 5) * Math.PI * 2; const bl = shadow(new THREE.Mesh(new THREE.ShapeGeometry(bs, 10), bladeM)); bl.rotation.x = 0.35; piv.add(bl); blades.add(piv); }
    this.blurDisc = new THREE.Mesh(new THREE.RingGeometry(0.02, 0.088, 48), new THREE.MeshBasicMaterial({ color: 0x1a1b1d, transparent: true, opacity: 0, depthWrite: false }));
    this.blurDisc.position.z = 0.004; dyn(this.blurDisc); head.add(this.blurDisc);
    const hub = cyl(0.022, 0.022, 0.03, M.plastic, 32); hub.rotation.x = Math.PI / 2; hub.position.z = 0.012; head.add(hub);
    const badge = cyl(0.017, 0.017, 0.004, M.gloss, 32); badge.rotation.x = Math.PI / 2; badge.position.z = 0.029; head.add(badge);
    const oRing = torus(0.017, 0.0028, M.orange, 40); oRing.position.z = 0.031; head.add(oRing);
    const motor = cyl(0.032, 0.036, 0.04, M.plastic, 32); motor.rotation.x = Math.PI / 2; motor.position.z = -0.045; head.add(motor);
    mergeStatic(blades); mergeStatic(head); dyn(head); mergeStatic(g);
    this.fanAir = new Particles(220, { color: 0xe6eef7, size: 0.028, grow: 2.5, opacity: 0.12, decay: 0.85, drag: 0.6 }); this.scene.add(this.fanAir.points);
    this._device("fan", g, "Clip Fan 6\"", new THREE.Vector3(0.08, 0.22, -0.06));
  }

  // --------------------------------------------------------------- inline fan + carbon filter + ducting
  _inline() {
    const g = new THREE.Group(), y = H - 0.17, z = -0.11;
    // carbon filter: perforated stainless body, black flanges
    const fil = new THREE.Group(); fil.position.set(-0.27, y, z); fil.rotation.z = Math.PI / 2; g.add(fil);
    const body = cyl(0.085, 0.085, 0.34, M.perf, 64, true); fil.add(body);
    const core = cyl(0.083, 0.083, 0.338, M.rubber, 32); fil.add(core);
    for (const s of [-1, 1]) { const cap = cyl(0.09, 0.09, 0.022, M.matte, 64); cap.position.y = s * 0.18; fil.add(cap); const rim = torus(0.09, 0.004, M.matte); rim.rotation.x = Math.PI / 2; rim.position.y = s * 0.19; fil.add(rim); }
    const collar = cyl(0.055, 0.055, 0.06, M.matte, 48); collar.position.y = -0.22; fil.add(collar);
    // inline fan: mixed-flow body (lathe) with orange clamp bands
    const prof = [[0.052, -0.15], [0.055, -0.13], [0.07, -0.11], [0.088, -0.07], [0.09, 0], [0.088, 0.07], [0.07, 0.11], [0.055, 0.13], [0.052, 0.15]].map(([r, h]) => new THREE.Vector2(r, h));
    const fanBody = shadow(new THREE.Mesh(new THREE.LatheGeometry(prof, 64), M.plastic)); fanBody.material = M.plastic.clone(); fanBody.material.side = THREE.DoubleSide;
    const fan = new THREE.Group(); fan.position.set(0.12, y, z); fan.rotation.z = -Math.PI / 2; fan.add(fanBody); g.add(fan); this.fanUnit = fan;
    for (const h of [-0.06, 0.06]) { const b = torus(0.092, 0.006, M.orange, 64); b.rotation.x = Math.PI / 2; b.position.y = h; fan.add(b); const tab = rbox(0.02, 0.02, 0.02, 0.004, M.orange); tab.position.set(0, h, 0.096); fan.add(tab); }
    const motorBox = rbox(0.06, 0.07, 0.03, 0.008, M.plastic); motorBox.position.set(0, 0, 0.095); fan.add(motorBox);
    for (const [a, b] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) { const sc = cyl(0.003, 0.003, 0.003, M.steel, 10); sc.rotation.x = Math.PI / 2; sc.position.set(a * 0.022, b * 0.026, 0.111); fan.add(sc); }
    this.impeller = dyn(new THREE.Group()); this.impeller.position.y = 0.145; fan.add(this.impeller);
    for (let i = 0; i < 9; i++) { const pv = new THREE.Group(); pv.rotation.y = (i / 9) * Math.PI * 2; const bl = rbox(0.045, 0.012, 0.004, 0.001, M.matte, 1); bl.position.x = 0.024; bl.rotation.x = 0.5; pv.add(bl); this.impeller.add(pv); }
    const hubI = cyl(0.016, 0.016, 0.014, M.matte); this.impeller.add(hubI); mergeStatic(this.impeller); mergeStatic(fan); dyn(fan);
    // ducting: filter→fan short sleeve, fan→exhaust port in the back wall
    g.add(duct([new THREE.Vector3(-0.07, y, z), new THREE.Vector3(-0.02, y, z)], 0.056));
    const ex = this.ports.exhaust;
    g.add(duct([new THREE.Vector3(0.27, y, z), new THREE.Vector3(0.34, y, z - 0.02), new THREE.Vector3(0.38, y - 0.02, z - 0.1), new THREE.Vector3(ex.x, ex.y, ex.z + 0.04), new THREE.Vector3(ex.x, ex.y, ex.z - 0.3), new THREE.Vector3(ex.x + 0.3, ex.y + 0.3, ex.z - 0.45)], 0.058));
    for (const x of [-0.42, 0.2]) { g.add(rod(new THREE.Vector3(x, y + 0.09, z), new THREE.Vector3(x, H - 0.03, z), 0.0016, M.steel, 5)); }
    mergeStatic(g);
    this.exhaust = new Particles(160, { color: 0xdfe6ee, size: 0.05, grow: 3, opacity: 0.1, decay: 0.6, drag: 0.4 }); this.scene.add(this.exhaust.points);
    this.intake = new Particles(90, { color: 0xffffff, size: 0.006, grow: 0, opacity: 0.25, decay: 0.9, additive: true }); this.scene.add(this.intake.points);
    this.exhaustOrigin = new THREE.Vector3(ex.x + 0.3, ex.y + 0.3, ex.z - 0.45); this.filterPos = new THREE.Vector3(-0.27, y, z);
    this._device("blower", g, "Inline-Abluft + Aktivkohlefilter", new THREE.Vector3(0.12, y + 0.11, z));
  }

  // --------------------------------------------------------------- humidifier (outside right, water bag, hose into tent)
  _humidifier() {
    const g = new THREE.Group(); g.position.set(W / 2 + 0.2, 0, 0.24);
    const unit = rbox(0.14, 0.22, 0.12, 0.025, M.plastic); unit.position.set(-0.03, 0.11, 0.06); g.add(unit);
    const win = rbox(0.022, 0.13, 0.004, 0.006, M.glass); win.position.set(-0.03, 0.13, 0.121); g.add(win);
    this.humLevel = rbox(0.012, 0.09, 0.003, 0.004, M.blueLed.clone()); this.humLevel.position.set(-0.03, 0.115, 0.123); g.add(this.humLevel);
    const sock = cyl(0.022, 0.022, 0.006, M.matte, 32); sock.rotation.x = Math.PI / 2; sock.position.set(-0.03, 0.04, 0.122); g.add(sock);
    const neck = cyl(0.025, 0.03, 0.03, M.plastic, 32); neck.position.set(-0.03, 0.235, 0.06); g.add(neck);
    // hose: up along the tent, horizontally through the grommet and ~12 cm into the tent
    const hp = this.ports.humid, V = (x, y, z) => new THREE.Vector3(x, y, z);
    const tip = V(hp.x - 0.12, hp.y - 0.012, hp.z);
    const hose = duct([V(W / 2 + 0.17, 0.25, 0.3), V(W / 2 + 0.22, 0.6, 0.3), V(W / 2 + 0.2, 1.2, 0.25), V(W / 2 + 0.13, hp.y + 0.02, hp.z + 0.01),
      V(hp.x + 0.05, hp.y, hp.z), V(hp.x - 0.03, hp.y - 0.002, hp.z), tip], 0.018);
    hose.position.set(-g.position.x, 0, -g.position.z); g.add(hose);
    this._hoseEnd(g, hose, 0.018);
    this.mist = new Particles(340, { color: 0xf4f8fb, size: 0.045, grow: 4, opacity: 0.16, decay: 0.32, drag: 0.8, lift: -0.01 }); this.scene.add(this.mist.points);
    this.mistOrigin = tip.clone().add(V(-0.012, 0, 0));
    mergeStatic(g);
    this._device("humidifier", g, "Luftbefeuchter", new THREE.Vector3(-0.03, 0.33, 0.06));
  }

  // open end of a duct: slightly wider rubber cuff, dark inner wall and a recessed dark disc so the hose looks hollow
  _hoseEnd(g, hose, r) {
    const c = hose.userData.curve, end = c.getPoint(1), dir = c.getTangent(1).normalize();
    const place = (m, back) => { m.position.copy(end).addScaledVector(dir, -back).add(hose.position); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir); g.add(m); };
    const dark = new THREE.MeshBasicMaterial({ color: 0x08090a, side: THREE.BackSide });
    place(shadow(new THREE.Mesh(new THREE.CylinderGeometry(r * 1.05, r * 1.05, Math.max(0.008, r * 0.32), 40, 1, true), M.rubber)), r * 0.55);   // hose clamp
    place(new THREE.Mesh(new THREE.TorusGeometry(r * 0.985, r * 0.05, 10, 48).rotateX(Math.PI / 2), M.rubber), 0);                           // rim
    place(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.94, r * 0.94, r * 3, 40, 1, true), dark), r * 1.5);                                 // inner wall
    place(new THREE.Mesh(new THREE.CircleGeometry(r * 0.95, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x040405 })), r * 3);
  }

  // --------------------------------------------------------------- dehumidifier (outside left, castors, hose)
  _dehumidifier() {
    const g = new THREE.Group(); g.position.set(-W / 2 - 0.3, 0, 0.12);
    const body = rbox(0.3, 0.46, 0.25, 0.03, M.plastic); body.position.y = 0.26; g.add(body);
    const top = rbox(0.26, 0.012, 0.2, 0.004, M.matte); top.position.y = 0.492; g.add(top);
    for (let i = 0; i < 12; i++) { const slat = rbox(0.24, 0.004, 0.006, 0.001, M.rubber, 1); slat.position.set(0, 0.499, -0.085 + i * 0.0155); g.add(slat); }
    this.dehLevel = rbox(0.006, 0.12, 0.004, 0.002, M.blueLed.clone()); this.dehLevel.position.set(0, 0.16, 0.127); g.add(this.dehLevel);
    const tankLine = rbox(0.28, 0.003, 0.004, 0.001, M.rubber); tankLine.position.set(0, 0.24, 0.126); g.add(tankLine);
    const accent = rbox(0.06, 0.004, 0.003, 0.001, M.orange); accent.position.set(-0.09, 0.44, 0.127); g.add(accent);
    for (const [x, z] of [[-0.11, -0.09], [0.11, -0.09], [-0.11, 0.09], [0.11, 0.09]]) { const w = cyl(0.018, 0.018, 0.014, M.rubber, 20); w.rotation.z = Math.PI / 2; w.position.set(x, 0.018, z); g.add(w); }
    const handle = rbox(0.1, 0.018, 0.01, 0.005, M.rubber); handle.position.set(0, 0.47, -0.126); g.add(handle);
    // hose: from the top outlet, horizontally through the grommet and ~14 cm into the tent
    const dp = this.ports.dehum, V = (x, y, z) => new THREE.Vector3(x, y, z);
    const tip = V(dp.x + 0.14, dp.y - 0.01, dp.z);
    const hose = duct([V(-W / 2 - 0.3, 0.5, 0.12), V(-W / 2 - 0.3, 0.72, 0.1), V(-W / 2 - 0.16, 0.76, 0.06), V(dp.x - 0.07, dp.y + 0.01, dp.z),
      V(dp.x, dp.y, dp.z), V(dp.x + 0.07, dp.y - 0.003, dp.z), tip], 0.05);
    hose.position.set(-g.position.x, 0, -g.position.z); g.add(hose);
    this._hoseEnd(g, hose, 0.05);
    this.dryAir = new Particles(140, { color: 0xeef3f8, size: 0.04, grow: 2.5, opacity: 0.08, decay: 0.7, drag: 0.9 }); this.scene.add(this.dryAir.points);
    this.dryOrigin = tip.clone().add(V(0.015, 0, 0));
    mergeStatic(g);
    this._device("dehumidifier", g, "Luftentfeuchter", new THREE.Vector3(0, 0.56, 0));
  }

  // --------------------------------------------------------------- heater (matte tower, glowing grille)
  _heater() {
    const g = new THREE.Group(); g.position.set(0.0, 0, 0.17);
    const body = rbox(0.13, 0.27, 0.11, 0.02, M.plastic); body.position.y = 0.14; g.add(body);
    const ring = torus(0.03, 0.003, M.orange, 40); ring.rotation.x = Math.PI / 2; ring.position.set(0.03, 0.277, 0); g.add(ring);
    const knob = cyl(0.026, 0.026, 0.008, M.matte, 32); knob.position.set(0.03, 0.276, 0); g.add(knob);
    this.heatMat = new THREE.MeshStandardMaterial({ color: 0x2a1a12, emissive: 0xff5410, emissiveIntensity: 0, roughness: 0.5 });
    for (let i = 0; i < 9; i++) { const s = rbox(0.09, 0.007, 0.006, 0.002, this.heatMat, 1); s.position.set(0, 0.06 + i * 0.019, 0.056); g.add(s); }
    this.heatLight = new THREE.PointLight(0xff6a2a, 0, 0.9, 2); this.heatLight.position.set(0, 0.14, 0.12); g.add(this.heatLight);
    this.heatAir = new Particles(90, { color: 0xffa070, size: 0.03, grow: 2, opacity: 0.08, decay: 0.9, additive: true, lift: 0.25 }); this.scene.add(this.heatAir.points);
    mergeStatic(g);
    this._device("heater", g, "Heizung", new THREE.Vector3(0, 0.36, 0));
  }

  // --------------------------------------------------------------- power strip AC10 (sockets with switches + LEDs)
  _powerStrip() {
    const g = new THREE.Group(); g.position.set(0.0, 0.022, -D / 2 + 0.06);
    const body = rbox(0.76, 0.04, 0.085, 0.012, M.plastic); g.add(body);
    this.outletLeds = [];
    for (let i = 0; i < 10; i++) {
      const x = -0.33 + i * 0.0735;
      const socket = cyl(0.022, 0.022, 0.006, M.rubber, 32); socket.position.set(x, 0.019, 0.006); g.add(socket);
      for (const s of [-1, 1]) { const pin = cyl(0.0025, 0.0025, 0.004, M.steel, 8); pin.position.set(x + s * 0.0095, 0.021, 0.006); g.add(pin); }
      const sw = rbox(0.016, 0.006, 0.01, 0.002, new THREE.MeshStandardMaterial({ color: 0x3a3d41, roughness: 0.4 })); sw.position.set(x, 0.021, -0.031); g.add(sw);
      const led = new THREE.Mesh(new THREE.CircleGeometry(0.0028, 12), new THREE.MeshStandardMaterial({ color: 0x111, emissive: ORANGE, emissiveIntensity: 0 }));
      led.rotation.x = -Math.PI / 2; led.position.set(x + 0.022, 0.0205, -0.031); g.add(led); this.outletLeds.push(led);
    }
    const cord = tubeAlong([new THREE.Vector3(0.38, 0, 0), new THREE.Vector3(0.45, -0.02, 0.02), new THREE.Vector3(0.55, -0.02, -0.02)], 0.004, M.rubber); g.add(cord);
    mergeStatic(g);
    this._device("outlet", g, "Steckdosenleiste AC10", new THREE.Vector3(0.25, 0.08, 0));
  }

  // --------------------------------------------------------------- GGS controller (display + orange knob) on the front panel
  _controller() {
    const g = new THREE.Group(); g.position.set(W / 2 + 0.022, 1.42, 0.15); g.rotation.y = Math.PI / 2;
    const body = rbox(0.165, 0.105, 0.036, 0.014, M.plastic, 5); g.add(body);
    this.screenCanvas = canvas(320, 220);
    this.screenTex = tex(this.screenCanvas);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.084, 0.058), new THREE.MeshBasicMaterial({ map: this.screenTex, toneMapped: false }));
    scr.position.set(-0.028, 0.006, 0.0185); g.add(scr);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.064), new THREE.MeshPhysicalMaterial({ color: 0x000000, roughness: 0.05, transparent: true, opacity: 0.25, clearcoat: 1 }));
    glass.position.set(-0.028, 0.006, 0.0188); g.add(glass);
    const knob = new THREE.Group(); knob.position.set(0.052, 0.018, 0.018); g.add(knob);
    const kb = cyl(0.019, 0.02, 0.016, M.plastic, 48); kb.rotation.x = Math.PI / 2; kb.position.z = 0.008; knob.add(kb);
    for (let i = 0; i < 36; i++) { const a = (i / 36) * Math.PI * 2, k = rbox(0.003, 0.003, 0.012, 0.0008, M.plastic, 1); k.position.set(Math.cos(a) * 0.0195, Math.sin(a) * 0.0195, 0.006); knob.add(k); }
    const oring = torus(0.0185, 0.0022, M.orange, 48); oring.position.z = 0.0165; knob.add(oring);
    const cap = cyl(0.016, 0.016, 0.002, M.gloss, 40); cap.rotation.x = Math.PI / 2; cap.position.z = 0.017; knob.add(cap);
    for (const [x, y] of [[0.035, -0.03], [0.068, -0.03]]) { const b = rbox(0.022, 0.014, 0.006, 0.003, M.plastic); b.position.set(x, y, 0.019); g.add(b); }
    const cable = tubeAlong([new THREE.Vector3(0, -0.05, 0), new THREE.Vector3(0.01, -0.12, 0.005), new THREE.Vector3(0.03, -0.2, 0.003)], 0.003, M.rubber); g.add(cable);
    const hub = rbox(0.09, 0.025, 0.035, 0.006, M.plastic); hub.position.set(0.03, -0.22, 0); g.add(hub);
    const hubLine = rbox(0.05, 0.003, 0.002, 0.001, M.orange); hubLine.position.set(0.03, -0.22, 0.018); g.add(hubLine);
    mergeStatic(g);
    this._device("controller", g, "GGS Controller", new THREE.Vector3(0, 0.08, 0));
    this.drawScreen({});
  }

  _sensors() {
    const g = new THREE.Group(); g.position.set(0.06, 1.08, 0.02);
    const sMat = new THREE.MeshPhysicalMaterial({ map: TEX.sensor, roughness: 0.4, clearcoat: 0.3 });
    const sensor = rbox(0.03, 0.068, 0.018, 0.008, sMat); g.add(sensor);
    g.add(rod(new THREE.Vector3(0, 0.034, 0), new THREE.Vector3(0.02, H - 1.08 - 0.03, -0.05), 0.0016, M.rubber, 6));
    const pro = rbox(0.06, 0.024, 0.06, 0.012, M.white); pro.position.set(0.1, -0.02, 0); g.add(pro);
    const dome = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.018, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.15, transmission: 0.7, thickness: 0.01 })));
    dome.position.set(0.1, -0.008, 0); g.add(dome);
    g.add(rod(new THREE.Vector3(0.1, -0.008, 0), new THREE.Vector3(0.12, H - 1.08 - 0.03, -0.08), 0.0016, M.rubber, 6));
    mergeStatic(g);
    this._device("sensor", g, "Sensoren", new THREE.Vector3(-0.03, -0.06, 0));
    const s = new THREE.Group();
    for (const [x, z] of [[-0.27, -0.06], [0.27, -0.05]]) {
      const box = rbox(0.05, 0.034, 0.022, 0.006, M.plastic); box.position.set(x + 0.075, 0.31, z + 0.06); s.add(box);
      const line = rbox(0.03, 0.002, 0.001, 0.0005, M.orange); line.position.set(x + 0.075, 0.31, z + 0.0715); s.add(line);
      for (const dx of [-0.013, 0, 0.013]) s.add(rod(new THREE.Vector3(x + 0.075 + dx, 0.293, z + 0.06), new THREE.Vector3(x + 0.075 + dx, 0.19, z + 0.06), 0.0012, M.steel, 6));
    }
    mergeStatic(s);
    this._device("soil", s, "Bodensensoren", new THREE.Vector3(0.35, 0.37, 0.01));
  }

  _dust() {
    const n = 260, pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { pos[i * 3] = rnd(-0.55, 0.55); pos[i * 3 + 1] = rnd(0.3, 1.3); pos[i * 3 + 2] = rnd(-0.28, 0.28); }
    const gm = new THREE.BufferGeometry(); gm.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const dc = canvas(32), dg = dc.getContext("2d"), dgr = dg.createRadialGradient(16, 16, 0, 16, 16, 16); dgr.addColorStop(0, "rgba(255,255,255,1)"); dgr.addColorStop(1, "rgba(255,255,255,0)"); dg.fillStyle = dgr; dg.fillRect(0, 0, 32, 32);
    this.dust = new THREE.Points(gm, new THREE.PointsMaterial({ map: tex(dc), color: 0xfff4e0, size: 0.004, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.scene.add(this.dust); this.dustPos = pos;
  }

  // --------------------------------------------------------------- state from the app
  update(st) {
    Object.assign(this.state, st);
    for (const [k, g] of Object.entries(this.devices)) {
      const here = this.present.has(k) || k === "controller";
      g.visible = here || this.showAll;
      g.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        if (!o.userData.realMat) o.userData.realMat = o.material;
        if (here) { o.material = o.userData.realMat; return; }
        if (!o.userData.ghost) { const m = o.userData.realMat.clone(); m.transparent = true; m.opacity = 0.22; m.depthWrite = false; if (m.emissiveIntensity != null) m.emissiveIntensity = 0; o.userData.ghost = m; }
        o.material = o.userData.ghost;
      });
      this.labels[k].el.classList.toggle("absent", !here);
      this.labels[k].el.style.display = g.visible && this.showLabels !== false ? "" : "none";
    }
  }
  setLabel(key, text) { const l = this.labels[key]; if (l) l.el.querySelector("span").textContent = text; }
  setPresent(set) { this.present = set; this.update({}); }

  drawScreen(sn) {
    const g = this.screenCanvas.getContext("2d"), w = 320, h = 220;
    g.fillStyle = "#0b0c0e"; g.fillRect(0, 0, w, h);
    g.fillStyle = "#e9edf1"; g.font = "600 22px system-ui"; g.fillText(new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }), 14, 30);
    g.fillStyle = "#f26a21"; g.beginPath(); g.arc(w - 22, 22, 6, 0, 7); g.fill();
    const tile = (x, y, label, val, col) => {
      g.fillStyle = "#1a1c20"; g.beginPath(); g.roundRect(x, y, 140, 76, 10); g.fill();
      g.fillStyle = "#8b96a2"; g.font = "15px system-ui"; g.fillText(label, x + 10, y + 22);
      g.fillStyle = col; g.font = "600 30px system-ui"; g.fillText(val, x + 10, y + 60);
    };
    tile(14, 46, "Temp °C", sn.temp ?? "–", "#ffb35c"); tile(166, 46, "rF %", sn.humi ?? "–", "#5cc8ff");
    tile(14, 130, "VPD kPa", sn.vpd ?? "–", "#9ad36a"); tile(166, 130, sn.co2 != null ? "CO₂ ppm" : "Licht", sn.co2 ?? `${Math.round(this.state.light)}%`, "#f26a21");
    this.screenTex.needsUpdate = true;
  }

  // --------------------------------------------------------------- loop
  _resize() {
    const w = Math.max(1, this.el.clientWidth), h = Math.max(1, this.el.clientHeight), pr = this.renderer.getPixelRatio();
    this.renderer.setSize(w, h, false); this.renderer.domElement.style.width = w + "px"; this.renderer.domElement.style.height = h + "px";
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    if (this.composer) { this.composer.setPixelRatio(pr); this.composer.setSize(w, h); }
    const scale = (h * pr) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    for (const p of [this.fanAir, this.exhaust, this.intake, this.mist, this.dryAir, this.heatAir]) if (p) p.material.uniforms.uScale.value = scale;
  }

  _pick(e, click) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.mouse, this.camera);
    const hit = this.ray.intersectObjects(Object.values(this.devices).filter((g) => g.visible), true)[0];
    const key = hit?.object.userData.key || null;
    this.renderer.domElement.style.cursor = key ? "pointer" : "";
    for (const [k, l] of Object.entries(this.labels)) l.el.classList.toggle("hover", k === key);
    if (click && key) this.onSelect?.(key);
  }

  _frame() {
    const dt = Math.min(0.05, this.clock.getDelta()); this.t += dt;
    const S = this.state, on = (k) => (this.present.has(k) || this.showAll ? 1 : 0);

    // auto quality: downgrade if the GPU cannot keep up
    this.fps.n++; this.fps.t += dt;
    if (this.fps.t > 4) { const f = this.fps.n / this.fps.t; this.fps = { n: 0, t: 0 }; this.lastFps = f;
      if (!localStorage.getItem("ggs.qualityFixed") && f < 24 && this.quality !== "low") this.setQuality(this.quality === "high" ? "medium" : "low"); }

    // LEDs: smooth fade like the controller's sunrise
    this.l1 = (this.l1 ?? 0) + ((S.light / 100) * on("light") - (this.l1 ?? 0)) * Math.min(1, dt * 2.5);
    const l1 = this.l1, l2 = (S.light2 / 100) * on("light2");
    this.ledMat.emissiveIntensity = l1 * 4;
    this.spot.intensity = l1 * 11; this.rect.intensity = l1 * 3.5; const cp = this.camera.position, inTent = Math.abs(cp.x) < W / 2 && Math.abs(cp.z) < D / 2 && cp.y < H;   // camera inside the volume → thinner haze
    this.beamMat.uniforms.uI.value = l1 * (inTent ? 0.28 : 0.6); this.beamMat.uniforms.uTime.value = this.t;
    this.uvMat.emissiveIntensity = l2 * 5; this.uvLight.intensity = l2 * 6;
    for (const m of this.leafMats) m.emissiveIntensity = l1 * 0.15;
    this.dust.material.opacity = l1 * 0.35;
    for (let i = 0; i < this.dustPos.length; i += 3) {
      this.dustPos[i] += Math.sin(this.t * 0.3 + i) * 0.0004; this.dustPos[i + 1] += Math.cos(this.t * 0.21 + i * 0.7) * 0.0003; this.dustPos[i + 2] += Math.sin(this.t * 0.17 + i * 1.3) * 0.0003;
    }
    this.dust.geometry.attributes.position.needsUpdate = true;

    // clip fan
    const fanSpd = (S.fan / 10) * on("fan");
    this.fanRot = (this.fanRot ?? 0) + (fanSpd - (this.fanRot ?? 0)) * Math.min(1, dt * 1.5);
    this.fanBlades.rotation.z -= this.fanRot * 55 * dt; this.blurDisc.material.opacity = Math.min(0.55, this.fanRot * 0.65);
    const amp = (S.shake / 10) * 0.8 * (fanSpd > 0 ? 1 : 0);
    this.swing = (this.swing ?? 0) + dt * 0.7 * (amp > 0 ? 1 : 0);
    this.fanHead.rotation.y = Math.PI * 0.78 + Math.sin(this.swing) * amp;
    this.fanAir.rate = this.fanRot * 110;
    const head = this.fanHead.getWorldPosition(new THREE.Vector3()), dir = new THREE.Vector3(0, 0, 1).applyQuaternion(this.fanHead.getWorldQuaternion(new THREE.Quaternion()));
    this.fanAir.step(dt, (p, v, i) => { const k = i * 3, a = rnd(0, 6.3), r = rnd(0, 0.08); p[k] = head.x + Math.cos(a) * r * 0.3 + dir.x * 0.04; p[k + 1] = head.y + Math.sin(a) * r; p[k + 2] = head.z + Math.cos(a) * r * 0.3 + dir.z * 0.04; const s = 0.6 + this.fanRot * 1.3; v[k] = dir.x * s + rnd(-0.1, 0.1); v[k + 1] = dir.y * s + rnd(-0.08, 0.08); v[k + 2] = dir.z * s + rnd(-0.1, 0.1); });

    // inline fan
    const bl = (S.blower / 100) * on("blower");
    this.blRot = (this.blRot ?? 0) + (bl - (this.blRot ?? 0)) * Math.min(1, dt * 1.2);
    this.impeller.rotation.y += this.blRot * 60 * dt;
    this.fanUnit.position.y = H - 0.17 + Math.sin(this.t * 90) * 0.0003 * this.blRot;
    this.exhaust.rate = this.blRot * 60;
    const eo = this.exhaustOrigin;
    this.exhaust.step(dt, (p, v, i) => { const k = i * 3; p[k] = eo.x; p[k + 1] = eo.y + rnd(-0.03, 0.03); p[k + 2] = eo.z; v[k] = 0.5 + this.blRot; v[k + 1] = 0.4 + this.blRot * 0.5; v[k + 2] = rnd(-0.3, -0.05); });
    this.intake.rate = this.blRot * 45; const fp = this.filterPos;
    this.intake.step(dt, (p, v, i) => { const k = i * 3, a = rnd(0, 6.3); p[k] = fp.x + rnd(-0.15, 0.15); p[k + 1] = fp.y + Math.sin(a) * 0.2; p[k + 2] = fp.z + Math.cos(a) * 0.2; v[k] = 0; v[k + 1] = -Math.sin(a) * 0.17; v[k + 2] = -Math.cos(a) * 0.17; });

    // humidifier mist through the hose into the tent
    const hu = Math.min(1, S.humid / 4) * on("humidifier");
    this.mist.rate = hu * 140; this.humLevel.material.emissiveIntensity = 1.2 + hu * 1.5;
    const mo = this.mistOrigin;
    this.mist.step(dt, (p, v, i) => { const k = i * 3; p[k] = mo.x; p[k + 1] = mo.y + rnd(-0.015, 0.015); p[k + 2] = mo.z + rnd(-0.015, 0.015); v[k] = -rnd(0.25, 0.45); v[k + 1] = rnd(-0.08, 0.02); v[k + 2] = rnd(-0.06, 0.06) - this.fanRot * 0.05; });

    // dehumidifier: dry air into the tent
    const de = (S.dehum > 0 ? 1 : 0) * on("dehumidifier");
    this.dryAir.rate = de * 50; this.dehLevel.material.emissiveIntensity = de ? 2 : 0.4;
    const dO = this.dryOrigin;
    this.dryAir.step(dt, (p, v, i) => { const k = i * 3; p[k] = dO.x; p[k + 1] = dO.y + rnd(-0.03, 0.03); p[k + 2] = dO.z + rnd(-0.03, 0.03); v[k] = rnd(0.3, 0.5); v[k + 1] = rnd(-0.02, 0.06); v[k + 2] = rnd(-0.08, 0.08); });

    // heater
    const he = (S.heater > 0 ? 1 : 0) * on("heater");
    this.heatMat.emissiveIntensity += (he * (3.2 + Math.sin(this.t * 6) * 0.2) - this.heatMat.emissiveIntensity) * Math.min(1, dt * 0.8);
    this.heatLight.intensity = this.heatMat.emissiveIntensity * 0.5; this.heatAir.rate = he * 40;
    const hp = this.devices.heater.position;
    this.heatAir.step(dt, (p, v, i) => { const k = i * 3; p[k] = hp.x + rnd(-0.04, 0.04); p[k + 1] = rnd(0.08, 0.22); p[k + 2] = hp.z + 0.065; v[k] = rnd(-0.02, 0.02); v[k + 1] = 0.05; v[k + 2] = 0.12; });

    // outlets
    this.outletLeds.forEach((l, i) => { l.material.emissiveIntensity = S.outlets[i] && on("outlet") ? 4 : 0; });

    // leaves in the airflow
    const wind = this.fanRot * 0.22 + this.blRot * 0.05;
    for (let i = 0; i < this.leaves.length; i++) {
      const f = this.leaves[i], b = f.userData.base; if (!b) continue;
      const gust = Math.sin(this.t * (1.8 + wind * 9) + i * 1.7) * (0.015 + wind * 0.22) + Math.sin(this.t * 0.6 + i) * 0.01;
      f.rotation.x = b.x + gust; f.rotation.y = b.y + Math.cos(this.t * 1.3 + i) * (0.01 + wind * 0.12);
    }

    this.controls.update();
    if (this.quality === "low") this.renderer.render(this.scene, this.camera); else this.composer.render(dt);
    this._labels();
  }

  _labels() {
    const w = this.el.clientWidth, h = this.el.clientHeight, v = new THREE.Vector3();
    for (const l of Object.values(this.labels)) {
      if (!l.group.visible) continue;
      v.copy(l.anchor); l.group.localToWorld(v); v.project(this.camera);
      l.el.style.transform = `translate(-50%,-100%) translate(${((v.x + 1) / 2) * w}px,${((1 - v.y) / 2) * h}px)`;
      l.el.style.opacity = v.z > 1 ? 0 : "";
    }
  }

  view(name) {
    const views = { front: [[0, 1.05, 3.3], [0, 0.95, 0]], iso: [[1.15, 1.3, 2.95], [0, 0.9, 0]], top: [[0.01, 4.0, 0.5], [0, 0.6, 0]], inside: [[0.3, 0.95, 0.75], [-0.1, 1.1, -0.2]] };
    const [p, t] = views[name] || views.iso; this.camera.position.set(...p); this.controls.target.set(...t); this.controls.update();
  }
}
