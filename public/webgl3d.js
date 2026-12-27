// WebGL 3D view (three.js). Renders the plan as an architect's section model: rooms
// cut open above sill height with the cut inked blueprint blue, real-size furniture,
// world-scaled materials, sun shadows and ambient occlusion, on the dimensioned plot.
// Everything is generated here, no external assets. Exposes window.DFI3D.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const CUT = 1.5;              // height of the section cut above the floor, metres
const PLINTH = 0.18;          // ground floor sits this far above the ground
const T_OUT = 0.2, T_IN = 0.12;
const UP = new THREE.Vector3(0, 1, 0);

let renderer, scene, camera, controls, sun, group, canvas, composer, aoPass;
let inited = false, dirty = true, skeleton = false, lastData = null, lastKey = '';
let modelRadius = 12, tween = null, framedAspect = 1, outline = [];
const modelBox = new THREE.Box3();
let scale = 1, pace = 16, lastDraw = 0;
const MAT = {};               // shared materials, built once
let closed = false;           // outside view: doors shut, dark glazing
let bag = null;               // geometry collected per material, merged into one mesh each

function init(cv) {
  canvas = cv;
  renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // the sun and model only move on rebuild
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.35;

  scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.4;
  scene.background = backdrop();
  buildMaterials();

  // A longer lens than usual keeps verticals calm, as in an architectural drawing.
  camera = new THREE.PerspectiveCamera(28, 1, 0.1, 3000);
  controls = new OrbitControls(camera, cv);
  controls.enableDamping = true; controls.dampingFactor = 0.08;
  controls.autoRotateSpeed = 1.0;
  controls.minPolarAngle = 0; controls.maxPolarAngle = Math.PI * 0.47;
  controls.screenSpacePanning = true; controls.panSpeed = 0.9;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  controls.addEventListener('start', () => { tween = null; });
  controls.addEventListener('change', () => { dirty = true; });

  sun = new THREE.DirectionalLight(0xffedd6, 3.6);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(Math.min(4096, renderer.capabilities.maxTextureSize));
  sun.shadow.bias = -0.0002; sun.shadow.normalBias = 0.02; sun.shadow.radius = 3;
  scene.add(sun, sun.target);
  const sky = new THREE.DirectionalLight(0xb9cdf0, 0.55); sky.position.set(-14, 12, -10); scene.add(sky);

  group = new THREE.Group(); scene.add(group);

  try {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    composer = new EffectComposer(renderer, target);
    composer.addPass(new RenderPass(scene, camera));
    aoPass = new GTAOPass(scene, camera, 1, 1);
    aoPass.blendIntensity = 0.9;
    composer.addPass(aoPass);
    composer.addPass(new OutputPass());
  } catch (e) { composer = null; } // plain rendering still works without the extras

  inited = true;
  window.DFI3D.ready = true;
  resize();
  document.fonts?.load?.('500 40px "IBM Plex Sans"').then(() => { if (lastData) build(lastData); });
  requestAnimationFrame(animate);
}

function backdrop() {
  const c = document.createElement('canvas'); c.width = 2; c.height = 256;
  const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#08090b'); g.addColorStop(1, '#15181c');
  x.fillStyle = g; x.fillRect(0, 0, 2, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

// Draw only when something changed, so an open project does not keep the GPU busy.
function animate(now) {
  requestAnimationFrame(animate);
  if (!canvas.offsetParent || document.hidden) return;
  if (tween) stepTween(now);
  controls.update(); // fires 'change' while orbiting, zooming or settling
  if (!dirty) {
    if (scale === 1 || now - lastDraw < 200) return;
    scale = 1; pace = 16; resize(); // settled: one sharp frame at full resolution
  } else if (now - lastDraw < 120) {
    // On slower devices, trade resolution for smoothness while the view is moving.
    pace += ((now - lastDraw) - pace) * 0.12;
    if (pace > 21 && scale === 1) { scale = 0.6; pace = 16; resize(); }
  } else pace = 16;
  lastDraw = now; dirty = false;
  if (composer) composer.render(); else renderer.render(scene, camera);
}

function resize() {
  if (!inited) return;
  const w = canvas.clientWidth || 480, h = canvas.clientHeight || 380;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * scale);
  renderer.setSize(w, h, false);
  if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); }
  camera.aspect = w / h; camera.updateProjectionMatrix();
  dirty = true;
}

// ---------------------------------------------------------------- materials
// Seeded, so textures look the same on every visit.
let seed = 7;
function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
function paint(w, h, fn) { const c = document.createElement('canvas'); c.width = w; c.height = h; fn(c.getContext('2d'), w, h); return c; }
function tex(cv, metresX, metresY, srgb) {
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1 / metresX, 1 / metresY);
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return t;
}
function grain(x, x0, y0, w, h, n, alpha) {
  for (let i = 0; i < n; i++) {
    const gx = x0 + rnd() * w; x.strokeStyle = (rnd() > 0.5 ? 'rgba(60,35,15,' : 'rgba(255,240,215,') + (alpha * rnd()).toFixed(3) + ')';
    x.lineWidth = 0.6 + rnd() * 1.6; x.beginPath(); x.moveTo(gx, y0); x.bezierCurveTo(gx + rnd() * 8 - 4, y0 + h * 0.3, gx + rnd() * 8 - 4, y0 + h * 0.7, gx + rnd() * 6 - 3, y0 + h); x.stroke();
  }
}
// Staggered floorboards. Returns the colour map and a matching relief map.
function boards(across, long, count, tones) {
  const W = 1024, H = 2048, bw = W / count, relief = document.createElement('canvas'); relief.width = W; relief.height = H;
  const r = relief.getContext('2d'); r.fillStyle = '#fff'; r.fillRect(0, 0, W, H);
  const map = paint(W, H, x => {
    for (let i = 0; i < count; i++) {
      const cuts = [0, H * (0.25 + rnd() * 0.25), H * (0.62 + rnd() * 0.25), H];
      for (let k = 0; k < 3; k++) {
        const y = cuts[k], h = cuts[k + 1] - y;
        x.save(); x.beginPath(); x.rect(i * bw, y, bw, h); x.clip();
        x.fillStyle = tones[Math.floor(rnd() * tones.length)]; x.fillRect(i * bw, y, bw, h);
        grain(x, i * bw, y, bw, h, 26, 0.13); x.restore();
        x.fillStyle = 'rgba(40,24,12,.55)'; x.fillRect(i * bw, y, 1.6, h); x.fillRect(i * bw, y, bw, 1.6);
        r.fillStyle = '#555'; r.fillRect(i * bw - 1, y, 3, h); r.fillRect(i * bw, y - 1, bw, 3);
      }
    }
  });
  return { map: tex(map, across, long, true), bumpMap: tex(relief, across, long, false) };
}
function tiles(size, n, base, joint, vary) {
  const S = 1024, s = S / n, relief = document.createElement('canvas'); relief.width = relief.height = S;
  const r = relief.getContext('2d'); r.fillStyle = '#fff'; r.fillRect(0, 0, S, S);
  const map = paint(S, S, x => {
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const l = base + (rnd() - 0.5) * vary; x.fillStyle = `hsl(38 9% ${l}%)`; x.fillRect(i * s, j * s, s, s);
      for (let k = 0; k < 60; k++) { x.fillStyle = `rgba(${rnd() > 0.5 ? '255,255,255' : '70,66,60'},${(rnd() * 0.05).toFixed(3)})`; const q = 4 + rnd() * 26; x.fillRect(i * s + rnd() * (s - q), j * s + rnd() * (s - q), q, q * rnd()); }
    }
    x.strokeStyle = joint; x.lineWidth = 4; r.strokeStyle = '#444'; r.lineWidth = 5;
    [x, r].forEach(q => { for (let i = 0; i <= n; i++) { q.beginPath(); q.moveTo(i * s, 0); q.lineTo(i * s, S); q.moveTo(0, i * s); q.lineTo(S, i * s); q.stroke(); } });
  });
  return { map: tex(map, size * n, size * n, true), bumpMap: tex(relief, size * n, size * n, false) };
}
function speckle(lo, hi) {
  return paint(512, 512, (x, w, h) => { const d = x.createImageData(w, h); for (let i = 0; i < d.data.length; i += 4) { const v = lo + rnd() * (hi - lo); d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255; } x.putImageData(d, 0, 0); });
}
function weave() {
  return paint(256, 256, (x, s) => { x.fillStyle = '#999'; x.fillRect(0, 0, s, s); for (let i = 0; i < s; i += 8) for (let j = 0; j < s; j += 8) { x.fillStyle = (i + j) / 8 % 2 ? '#c8c8c8' : '#6e6e6e'; x.fillRect(i + 1, j + 1, 6, 6); } });
}
function buildMaterials() {
  const std = o => new THREE.MeshStandardMaterial(Object.assign({ roughness: 0.85, metalness: 0 }, o));
  const plaster = tex(speckle(150, 255), 0.7, 0.7), cloth = tex(weave(), 0.12, 0.12);
  const oakGrain = tex(paint(512, 1024, (x, w, h) => { x.fillStyle = '#c9a274'; x.fillRect(0, 0, w, h); grain(x, 0, 0, w, h, 240, 0.14); }), 0.6, 1.2, true);
  const darkGrain = tex(paint(512, 1024, (x, w, h) => { x.fillStyle = '#6d4a33'; x.fillRect(0, 0, w, h); grain(x, 0, 0, w, h, 240, 0.16); }), 0.6, 1.2, true);
  Object.assign(MAT, {
    wall: std({ color: '#f1efe9', roughness: 0.94, bumpMap: plaster, bumpScale: 0.25 }),
    outer: std({ color: '#dedbd2', roughness: 0.94, bumpMap: plaster, bumpScale: 0.4 }),
    cut: new THREE.MeshBasicMaterial({ color: '#1c3a6e' }), // flat ink, unlit
    slab: std({ color: '#b9b7b0', roughness: 0.95, bumpMap: plaster, bumpScale: 0.4 }),
    f_wood: std(Object.assign({ roughness: 0.55, bumpScale: 0.6 }, boards(1.12, 2.8, 8, ['#c39a6b', '#b98f60', '#cba577', '#bf9566', '#b4895a']))),
    f_deck: std(Object.assign({ roughness: 0.8, bumpScale: 1.5 }, boards(1.12, 2.8, 8, ['#8d7358', '#85694e', '#957b60']))),
    f_tile: std(Object.assign({ roughness: 0.3, bumpScale: 0.5 }, tiles(0.3, 4, 86, '#b4b2ac', 3))),
    f_stone: std(Object.assign({ roughness: 0.5, bumpScale: 0.4 }, tiles(0.6, 3, 76, '#a19d95', 5))),
    f_paver: std(Object.assign({ roughness: 0.95, bumpScale: 1.2 }, tiles(0.4, 4, 56, '#6d6a65', 7))),
    f_grass: std({ color: '#5d8048', roughness: 1, bumpMap: plaster, bumpScale: 2 }),
    oak: std({ map: oakGrain, roughness: 0.5 }),
    walnut: std({ map: darkGrain, roughness: 0.48 }),
    linen: std({ color: '#e9e4d9', roughness: 0.95, bumpMap: cloth, bumpScale: 0.5 }),
    sheet: std({ color: '#f7f5f0', roughness: 0.92 }),
    sofa: std({ color: '#a9a59b', roughness: 0.97, bumpMap: cloth, bumpScale: 0.9 }),
    blue: std({ color: '#47699a', roughness: 0.95, bumpMap: cloth, bumpScale: 0.8 }),
    rug: std({ color: '#cfc8ba', roughness: 1, bumpMap: cloth, bumpScale: 1.6 }),
    joinery: std({ color: '#e4e1d8', roughness: 0.6 }),
    counter: std({ color: '#4b4f55', roughness: 0.28 }),
    ceramic: new THREE.MeshPhysicalMaterial({ color: '#fbfbf9', roughness: 0.16, clearcoat: 1, clearcoatRoughness: 0.08 }),
    steel: std({ color: '#b7bbc0', roughness: 0.32, metalness: 0.9 }),
    dark: std({ color: '#1e2125', roughness: 0.45 }),
    rubber: std({ color: '#17181a', roughness: 0.9 }),
    paint: new THREE.MeshPhysicalMaterial({ color: '#7f8b99', roughness: 0.38, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.06 }),
    leaf: std({ color: '#5f7d58', roughness: 0.8, side: THREE.DoubleSide }),
    pot: std({ color: '#b06f4f', roughness: 0.85 }),
    clay: std({ color: '#eceae4', roughness: 0.92 }),
    claySlab: std({ color: '#cfccc3', roughness: 0.92 }),
    pane: new THREE.MeshPhysicalMaterial({ color: '#27323f', roughness: 0.08, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.6 }),
    glass: new THREE.MeshPhysicalMaterial({ color: '#bcd3e6', roughness: 0.05, transparent: true, opacity: 0.3, clearcoat: 1, side: THREE.DoubleSide, depthWrite: false })
  });
}
const FLOOR = { shop: 'f_tile', yard: 'f_grass', duct: 'f_stone', kitchen: 'f_tile', bath: 'f_tile', parking: 'f_paver', balcony: 'f_deck', passage: 'f_stone', stair: 'f_stone', puja: 'f_stone', store: 'f_stone' };

// ---------------------------------------------------------------- geometry helpers
// Texture coordinates in metres, with the grain along a part's longest side.
function metreUV(geo, sx, sy, sz) {
  const p = geo.attributes.position, n = geo.attributes.normal, uv = new Float32Array(p.count * 2);
  const size = [sx, sy, sz], long = size.indexOf(Math.max(sx, sy, sz));
  for (let i = 0; i < p.count; i++) {
    const a = [Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i))], c = [p.getX(i), p.getY(i), p.getZ(i)];
    const axis = a.indexOf(Math.max(a[0], a[1], a[2])), rest = [0, 1, 2].filter(k => k !== axis);
    const v = rest.includes(long) ? long : rest[1], u = rest[0] === v ? rest[1] : rest[0];
    uv[i * 2] = c[u]; uv[i * 2 + 1] = c[v];
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
function put(key, geo, m) {
  if (geo.index) geo = geo.toNonIndexed();
  for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv'].includes(k)) geo.deleteAttribute(k);
  if (m) geo.applyMatrix4(m);
  (bag[key] || (bag[key] = [])).push(geo);
}
function flush() {
  Object.keys(bag).forEach(key => {
    const geo = mergeGeometries(bag[key], false); bag[key].forEach(g => g.dispose());
    const m = new THREE.Mesh(geo, MAT[key]); m.name = key;
    m.castShadow = key !== 'glass'; m.receiveShadow = key !== 'glass';
    group.add(m);
  });
  bag = {};
}
// A box in a local frame: centred on x and z, standing on y. r softens the edges.
function box(M, key, w, h, d, x, y, z, r, rot) {
  if (w <= 0.001 || h <= 0.001 || d <= 0.001) return;
  const rad = Math.min(r || 0, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001);
  const geo = rad > 0.002 ? new RoundedBoxGeometry(w, h, d, 3, rad) : new THREE.BoxGeometry(w, h, d);
  metreUV(geo, w, h, d);
  const L = new THREE.Matrix4(); if (rot) L.makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
  L.setPosition(x, y + h / 2, z);
  put(key, geo, L.premultiply(M));
}
function cyl(M, key, r0, r1, h, x, y, z, rot, seg) {
  const geo = new THREE.CylinderGeometry(r1, r0, h, seg || 24), L = new THREE.Matrix4();
  if (rot) L.makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
  L.setPosition(x, y + (rot ? 0 : h / 2), z); put(key, geo, L.premultiply(M));
}
function frameAt(x, z, y, deg) { return new THREE.Matrix4().makeRotationY(deg * Math.PI / 180).setPosition(x, y, z); }

// Plan polygon → solid from y0 to y1. Plan y runs along three's +z; rotating by +90°
// keeps that direction (−90° would mirror the shape behind the building).
function prism(poly, y0, y1, key) {
  const s = new THREE.Shape(poly.map(p => new THREE.Vector2(p[0], p[1])));
  const geo = new THREE.ExtrudeGeometry(s, { depth: y1 - y0, bevelEnabled: false });
  geo.rotateX(Math.PI / 2); geo.translate(0, y1, 0);
  metreUV(geo, 0, 0, 1); put(key, geo);
}
function grow(poly, by) { // offset outwards along mitred corners
  let area = 0; poly.forEach((p, i) => { const q = poly[(i + 1) % poly.length]; area += p[0] * q[1] - q[0] * p[1]; });
  const s = area > 0 ? 1 : -1;
  return poly.map((p, i) => {
    const a = poly[(i + poly.length - 1) % poly.length], b = poly[(i + 1) % poly.length];
    const l1 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1, l2 = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const n1 = [(p[1] - a[1]) / l1 * s, -(p[0] - a[0]) / l1 * s], n2 = [(b[1] - p[1]) / l2 * s, -(b[0] - p[0]) / l2 * s];
    const k = by / Math.max(0.35, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
    return [p[0] + (n1[0] + n2[0]) * k, p[1] + (n1[1] + n2[1]) * k];
  });
}

// ---------------------------------------------------------------- walls
function buildWall(w, y0, top, cut) {
  const deg = -Math.atan2(w.uy, w.ux) * 180 / Math.PI, M = frameAt(w.p1[0], w.p1[1], y0, deg);
  if (w.kind === 'rail') return railing(M, w.len);
  if (w.kind === 'gate') return gateway(M, w.len);
  const key = w.outer ? 'outer' : 'wall', th = w.outer ? T_OUT : T_IN, ext = th / 2, H = top - y0;
  const solid = (a, b, lo, hi) => {
    if (b - a < 0.005 || hi - lo < 0.005) return;
    box(M, key, b - a, hi - lo, th, (a + b) / 2, lo, 0);
    if (cut && hi >= H - 0.001) box(M, 'cut', b - a, 0.012, th, (a + b) / 2, hi, 0);
  };
  const holes = w.doors.map(d => ({ a: d.t - d.w / 2, b: d.t + d.w / 2, lo: 0, hi: d.open ? 2.4 : 2.1, door: d }))
    .concat(w.windows.map(n => ({ a: n.t - n.w / 2, b: n.t + n.w / 2, lo: n.sill, hi: n.head, win: n }))).sort((p, q) => p.a - q.a);
  let cur = -ext;
  holes.forEach(o => {
    solid(cur, o.a, 0, H); solid(o.a, o.b, 0, o.lo); solid(o.a, o.b, Math.min(o.hi, H), H); cur = o.b;
    if (o.win) windowIn(M, o, th, Math.min(o.hi, H));
    // A shopfront: the rolled-up shutter in its box above the opening.
    if (o.door && o.door.shutter && H > o.hi) { box(M, 'steel', o.b - o.a, 0.3, th + 0.12, (o.a + o.b) / 2, o.hi - 0.3, 0, 0.03); box(M, 'dark', o.b - o.a, 0.05, 0.05, (o.a + o.b) / 2, o.hi - 0.35, 0); }
    if (o.door && !o.door.open) doorIn(M, o.door, th, Math.min(o.hi, H));
  });
  solid(cur, w.len + ext, 0, H);
}
function windowIn(M, o, th, hi) {
  const w = o.b - o.a, c = (o.a + o.b) / 2, h = hi - o.lo; if (h < 0.1) return;
  box(M, 'joinery', w + 0.08, 0.04, th + 0.08, c, o.lo - 0.005, 0);
  [o.a + 0.025, o.b - 0.025].concat(w > 0.9 ? [c] : []).forEach(x => box(M, 'dark', 0.045, h - 0.035, 0.06, x, o.lo + 0.03, 0));
  box(M, 'dark', w, 0.045, 0.06, c, o.lo + 0.03, 0);
  box(M, closed ? 'pane' : 'glass', w - 0.08, h - 0.05, 0.012, c, o.lo + 0.04, 0);
  if (closed) box(M, 'dark', w, 0.045, 0.06, c, hi - 0.045, 0);
}
function doorIn(M, d, th, hi) {
  const a = d.t - d.w / 2, b = d.t + d.w / 2;
  [a + 0.02, b - 0.02].forEach(x => box(M, 'joinery', 0.04, hi, th + 0.03, x, 0, 0));
  // Leaf hinged beside the corner, standing open at 80° against the wall.
  const dir = d.hingeEnd ? -1 : 1, hx = d.hingeEnd ? b - 0.04 : a + 0.04, side = d.side, ang = (closed ? 0 : 80) * Math.PI / 180, len = d.w - 0.09;
  const dx = Math.cos(ang) * dir, dz = Math.sin(ang) * side, ry = -Math.atan2(dz, dx);
  const hz = closed ? 0 : side * th / 2;
  // A step up to the main door, on the outside.
  if (d.main) box(M, 'slab', d.w + 0.4, PLINTH / 2, 0.4, d.t, -PLINTH, -side * (th / 2 + 0.2), 0.01);
  box(M, d.main ? 'walnut' : 'oak', len, hi - 0.02, 0.04, hx + dx * len / 2, 0.01, hz + dz * len / 2, 0.006, [0, ry, 0]);
  if (hi > 1.05) [-1, 1].forEach(s => box(M, 'steel', 0.11, 0.02, 0.02, hx + dx * (len - 0.1) - Math.sin(ang) * side * 0.045 * s, 1, hz + dz * (len - 0.1) + Math.cos(ang) * dir * 0.045 * s, 0.008, [0, ry, 0]));
}
function railing(M, len) {
  box(M, 'slab', len + 0.1, 0.12, 0.1, len / 2, 0, 0);
  box(M, 'glass', len - 0.06, 0.8, 0.014, len / 2, 0.14, 0);
  box(M, 'steel', len + 0.05, 0.035, 0.05, len / 2, 0.98, 0, 0.012);
  const n = Math.max(1, Math.ceil(len / 1.3));
  for (let i = 0; i <= n; i++) box(M, 'steel', 0.03, 0.88, 0.03, len * i / n, 0.12, 0);
}
function gateway(M, len) { // posts and an open-bar gate, so the parking stays visible
  [0, len].forEach(x => { box(M, 'outer', 0.26, 1.3, 0.26, x, 0, 0); box(M, 'joinery', 0.32, 0.05, 0.32, x, 1.3, 0); });
  const a = 0.2, b = len - 0.2;
  [0.1, 1.1].forEach(y => box(M, 'dark', b - a, 0.045, 0.04, len / 2, y, 0));
  const n = Math.round((b - a) / 0.12);
  for (let i = 0; i <= n; i++) box(M, 'dark', 0.016, 1, 0.016, a + (b - a) * i / n, 0.12, 0);
}

// ---------------------------------------------------------------- furniture
// Each model faces local +z, with its back at z = -d/2. H is the height available.
const MODELS = {
  bed(M, w, d) {
    box(M, 'oak', w + 0.08, 0.22, d - 0.04, 0, 0.08, 0.02, 0.02);
    box(M, 'oak', w + 0.12, 0.95, 0.06, 0, 0.05, -d / 2 + 0.03, 0.02);
    box(M, 'sheet', w, 0.22, d - 0.12, 0, 0.28, 0.03, 0.06);
    box(M, 'linen', w + 0.05, 0.1, d * 0.66, 0, 0.45, d / 2 - d * 0.33 - 0.02, 0.05);
    box(M, 'blue', w + 0.07, 0.03, d * 0.24, 0, 0.54, d / 2 - d * 0.2, 0.014);
    const n = w > 1.3 ? 2 : 1, pw = w / n - 0.12;
    for (let i = 0; i < n; i++) box(M, 'sheet', pw, 0.13, 0.4, (i - (n - 1) / 2) * (w / n), 0.49, -d / 2 + 0.34, 0.06, [-0.16, 0, 0]);
  },
  nightstand(M, w, d) { box(M, 'oak', w, 0.36, d, 0, 0.1, 0, 0.012); box(M, 'dark', w - 0.06, 0.012, 0.02, 0, 0.28, d / 2, 0); cyl(M, 'dark', 0.06, 0.06, 0.015, 0, 0.46, 0); cyl(M, 'steel', 0.008, 0.008, 0.2, 0, 0.47, 0); cyl(M, 'linen', 0.11, 0.075, 0.16, 0, 0.64, 0); },
  wardrobe(M, w, d, H) {
    const h = Math.min(2.1, H); box(M, 'joinery', w, h, d, 0, 0, 0, 0.008);
    const n = Math.max(2, Math.round(w / 0.55));
    for (let i = 0; i < n; i++) { box(M, 'oak', w / n - 0.014, h - 0.1, 0.02, (i + 0.5) * w / n - w / 2, 0.07, d / 2 + 0.008, 0.004); box(M, 'dark', 0.012, 0.28, 0.02, (i + (i % 2 ? 0.1 : 0.9)) * w / n - w / 2, 0.85, d / 2 + 0.024); }
  },
  desk(M, w, d) { box(M, 'oak', w, 0.035, d, 0, 0.71, 0, 0.01); legs(M, 'dark', w, d, 0.71, 0.03); box(M, 'dark', 0.55, 0.32, 0.02, 0, 0.84, -d / 2 + 0.14, 0.006); box(M, 'dark', 0.18, 0.1, 0.02, 0, 0.745, -d / 2 + 0.15); chair(M, 0, d / 2 + 0.1, Math.PI); },
  sofa(M, w, d) {
    legs(M, 'walnut', w, d, 0.12, 0.05);
    box(M, 'sofa', w, 0.2, d, 0, 0.11, 0, 0.05); box(M, 'sofa', w, 0.56, 0.2, 0, 0.24, -d / 2 + 0.1, 0.07);
    [-1, 1].forEach(s => box(M, 'sofa', 0.17, 0.42, d, s * (w / 2 - 0.085), 0.16, 0, 0.06));
    const n = w > 1.8 ? 3 : 2, cw = (w - 0.36) / n;
    for (let i = 0; i < n; i++) { const x = (i - (n - 1) / 2) * cw; box(M, 'sofa', cw - 0.012, 0.15, d - 0.24, x, 0.29, 0.1, 0.05); box(M, 'sofa', cw - 0.02, 0.36, 0.15, x, 0.42, -d / 2 + 0.25, 0.06, [-0.14, 0, 0]); }
    box(M, 'blue', 0.4, 0.36, 0.13, -w / 2 + 0.42, 0.44, -d / 2 + 0.37, 0.06, [-0.24, 0.18, 0]);
  },
  armchair(M, w, d) { legs(M, 'walnut', w, d, 0.14, 0.09); box(M, 'blue', w, 0.18, d, 0, 0.13, 0, 0.06); box(M, 'blue', w, 0.52, 0.17, 0, 0.27, -d / 2 + 0.09, 0.07); [-1, 1].forEach(s => box(M, 'blue', 0.13, 0.34, d - 0.06, s * (w / 2 - 0.065), 0.2, 0.02, 0.05)); box(M, 'linen', w - 0.28, 0.14, d - 0.2, 0, 0.3, 0.07, 0.05); },
  coffee(M, w, d) { box(M, 'walnut', w, 0.035, d, 0, 0.35, 0, 0.012); box(M, 'walnut', w - 0.16, 0.02, d - 0.12, 0, 0.14, 0, 0.006); legs(M, 'walnut', w, d, 0.35, 0.05); box(M, 'joinery', 0.24, 0.03, 0.17, -w * 0.2, 0.385, 0, 0.004); box(M, 'blue', 0.2, 0.025, 0.15, -w * 0.2, 0.415, 0, 0.004, [0, 0.2, 0]); cyl(M, 'ceramic', 0.05, 0.065, 0.09, w * 0.24, 0.385, 0); },
  tv(M, w, d) { box(M, 'oak', w, 0.34, d, 0, 0.12, 0, 0.012); for (let i = 1; i < 3; i++) box(M, 'dark', 0.006, 0.3, 0.01, -w / 2 + w * i / 3, 0.14, d / 2); box(M, 'dark', w * 0.78, 0.62, 0.035, 0, 0.56, -d / 2 + 0.08, 0.006); box(M, 'dark', 0.3, 0.07, 0.14, 0, 0.46, -d / 2 + 0.1); },
  rug(M, w, d) { box(M, 'rug', w, 0.014, d, 0, 0, 0, 0.005); box(M, 'blue', w - 0.16, 0.003, 0.03, 0, 0.0135, d / 2 - 0.1); box(M, 'blue', w - 0.16, 0.003, 0.03, 0, 0.0135, -d / 2 + 0.1); },
  dining(M, w, d) { box(M, 'oak', w, 0.04, d, 0, 0.71, 0, 0.014); legs(M, 'oak', w, d, 0.71, 0.06); const n = w > 1.3 ? 2 : 1; for (let i = 0; i < n; i++) [-1, 1].forEach(s => chair(M, (i - (n - 1) / 2) * w * 0.46, s * (d / 2 + 0.12), s > 0 ? Math.PI : 0)); cyl(M, 'ceramic', 0.1, 0.15, 0.07, 0, 0.75, 0); },
  worktop(M, w, d) { MODELS.counter(M, w, d, 0, true); cyl(M, 'pot', 0.07, 0.09, 0.16, -w * 0.3, 0.9, -0.08); cyl(M, 'ceramic', 0.09, 0.13, 0.07, w * 0.22, 0.9, 0.02); },
  counter(M, w, d, H, plain) {
    box(M, 'dark', w - 0.04, 0.1, d - 0.08, 0, 0, -0.03); box(M, 'joinery', w, 0.76, d - 0.03, 0, 0.1, -0.015);
    const n = Math.max(2, Math.round(w / 0.55)); for (let i = 0; i < n; i++) { box(M, 'oak', w / n - 0.01, 0.72, 0.02, (i + 0.5) * w / n - w / 2, 0.12, d / 2 - 0.02, 0.004); box(M, 'dark', w / n * 0.4, 0.012, 0.02, (i + 0.5) * w / n - w / 2, 0.79, d / 2 - 0.004); }
    box(M, 'counter', w + 0.01, 0.04, d + 0.02, 0, 0.86, 0, 0.006);
    if (plain) return;
    if (w > 1.7) { const x = -w / 4; box(M, 'steel', 0.54, 0.008, 0.4, x, 0.898, 0.02, 0.003); box(M, 'dark', 0.46, 0.004, 0.32, x, 0.904, 0.02); cyl(M, 'steel', 0.012, 0.012, 0.24, x, 0.9, -d / 2 + 0.07); box(M, 'steel', 0.02, 0.02, 0.17, x, 1.13, -d / 2 + 0.15, 0.008); }
    const x = w > 1.7 ? w / 4 : 0; box(M, 'dark', 0.58, 0.008, 0.48, x, 0.9, 0, 0.003); [[-0.14, -0.11], [0.14, -0.11], [-0.14, 0.11], [0.14, 0.11]].forEach(p => cyl(M, 'steel', 0.06, 0.055, 0.02, x + p[0], 0.906, p[1]));
  },
  fridge(M, w, d, H) { const h = Math.min(1.8, H); box(M, 'steel', w, h - 0.03, d, 0, 0.03, 0, 0.02); box(M, 'dark', w - 0.02, 0.008, 0.012, 0, Math.min(1.12, h - 0.2), d / 2); box(M, 'dark', 0.02, 0.4, 0.03, w / 2 - 0.07, 0.62, d / 2 + 0.01, 0.006); },
  shower(M, w, d, H) { box(M, 'ceramic', w, 0.06, d, 0, 0, 0, 0.015); cyl(M, 'steel', 0.05, 0.05, 0.004, 0, 0.061, 0); const h = Math.min(1.9, H); box(M, 'glass', w, h - 0.06, 0.012, 0, 0.06, d / 2 - 0.01); box(M, 'steel', 0.025, h - 0.06, 0.025, w / 2 - 0.012, 0.06, d / 2 - 0.01); box(M, 'steel', 0.025, h - 0.06, 0.025, -w / 2 + 0.012, 0.06, d / 2 - 0.01); cyl(M, 'steel', 0.01, 0.01, h - 0.6, 0, 0.6, -d / 2 + 0.05); },
  wc(M, w, d) {
    box(M, 'ceramic', w, 0.38, 0.17, 0, 0.36, -d / 2 + 0.085, 0.03); box(M, 'ceramic', w * 0.62, 0.36, d * 0.55, 0, 0, -0.03, 0.05);
    const oval = (key, r, h, y) => { const g = new THREE.CylinderGeometry(r, r * 0.8, h, 32); g.scale(1, 1, 1.3); put(key, g, new THREE.Matrix4().setPosition(0, y, d / 2 - r * 1.3).premultiply(M)); };
    oval('ceramic', 0.185, 0.16, 0.32); oval('sheet', 0.19, 0.025, 0.415);
  },
  basin(M, w, d) { box(M, 'oak', w, 0.5, d - 0.03, 0, 0.28, 0, 0.012); box(M, 'ceramic', w + 0.02, 0.09, d, 0, 0.78, 0, 0.025); const g = new THREE.CylinderGeometry(w * 0.3, w * 0.26, 0.004, 32); g.scale(1, 1, 0.62); put('slab', g, new THREE.Matrix4().setPosition(0, 0.872, 0.03).premultiply(M)); cyl(M, 'steel', 0.012, 0.012, 0.14, 0, 0.87, -d / 2 + 0.06); box(M, 'steel', 0.02, 0.018, 0.12, 0, 1, -d / 2 + 0.11, 0.006); },
  washer(M, w, d) { box(M, 'ceramic', w, 0.85, d, 0, 0, 0, 0.02); cyl(M, 'steel', 0.19, 0.19, 0.03, 0, 0.43, d / 2, [Math.PI / 2, 0, 0], 40); cyl(M, 'dark', 0.15, 0.15, 0.04, 0, 0.43, d / 2, [Math.PI / 2, 0, 0], 40); box(M, 'dark', w * 0.4, 0.05, 0.01, w * 0.12, 0.75, d / 2); },
  chair(M) { chair(M, 0, 0, 0, 'blue'); },
  side(M, w) { cyl(M, 'oak', w / 2, w / 2, 0.025, 0, 0.42, 0, null, 36); cyl(M, 'dark', 0.018, 0.018, 0.42, 0, 0, 0); cyl(M, 'dark', w * 0.32, w * 0.32, 0.015, 0, 0, 0, null, 36); cyl(M, 'ceramic', 0.035, 0.045, 0.08, 0.05, 0.445, 0); },
  mandir(M, w, d, H) { box(M, 'oak', w, 0.42, d, 0, 0, 0, 0.01); box(M, 'joinery', w * 0.8, 0.07, d * 0.8, 0, 0.42, -0.02, 0.008); const h = Math.min(0.62, H - 0.7); [-1, 1].forEach(s => [-1, 1].forEach(t => cyl(M, 'oak', 0.022, 0.022, h, s * w * 0.32, 0.49, t * d * 0.28))); box(M, 'oak', w * 0.78, 0.05, d * 0.76, 0, 0.49 + h, 0, 0.01); box(M, 'oak', w * 0.5, 0.05, d * 0.5, 0, 0.54 + h, 0, 0.01); cyl(M, 'steel', 0.05, 0.07, 0.03, 0, 0.49, d * 0.16); },
  plant(M, w) {
    cyl(M, 'pot', w * 0.3, w * 0.42, 0.34, 0, 0, 0, null, 32); cyl(M, 'walnut', w * 0.37, w * 0.37, 0.01, 0, 0.325, 0);
    for (let i = 0; i < 16; i++) { // arching blades
      const a = i * 2.4, tilt = 0.18 + (i % 4) * 0.17, len = 0.62 - (i % 4) * 0.06, g = new THREE.SphereGeometry(1, 10, 8); g.scale(0.055, len / 2, 0.01); g.translate(0, len / 2, 0);
      put('leaf', g, new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tilt, a, 0, 'YXZ')).setPosition(0, 0.32, 0).premultiply(M));
    }
  },
  flight(M, w, d, H) { stairRun(M, w, d, Math.min(H, 3), H, -w / 2, 0, false); },
  dogleg(M, w, d, H) { // up one side, landing at the back, up the other
    const land = Math.min(1, d * 0.34), run = d - land, half = (w - 0.1) / 2, mid = 1.5, L = frameAt(-w / 4 - 0.025, d / 2, 0, 90);
    stairRun(new THREE.Matrix4().multiplyMatrices(M, L), run, half, mid, H, 0, 0, true);
    box(M, 'slab', w, Math.min(mid, H) - 0.04, land, 0, 0, -d / 2 + land / 2); box(M, 'oak', w, 0.04, land, 0, Math.min(mid, H) - 0.04, -d / 2 + land / 2);
    if (H > mid + 0.1) stairRun(new THREE.Matrix4().multiplyMatrices(M, frameAt(w / 4 + 0.025, -d / 2 + land, 0, -90)), run, half, mid, H, 0, mid, true);
  },
  car(M, w, l) {
    // Side profile, extruded with soft shoulders, plus a narrower glasshouse.
    const side = (pts, width, key, bevel) => {
      const s = new THREE.Shape(); pts.forEach((p, i) => i ? (p.length > 2 ? s.quadraticCurveTo(p[2] * l, p[3], p[0] * l, p[1]) : s.lineTo(p[0] * l, p[1])) : s.moveTo(p[0] * l, p[1]));
      const g = new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 5, curveSegments: 16 });
      g.translate(0, 0, -(width - bevel * 2) / 2); g.rotateY(-Math.PI / 2); put(key, toCreasedNormals(g, 0.7), M);
    };
    side([[-0.47, 0.3], [0.47, 0.3], [0.485, 0.62, 0.5, 0.42], [0.45, 0.76, 0.48, 0.74], [0.2, 0.86, 0.32, 0.84], [-0.4, 0.88], [-0.485, 0.7, -0.48, 0.86], [-0.47, 0.3]], w, 'paint', 0.07);
    side([[-0.4, 0.86], [0.2, 0.86], [0.06, 1.3, 0.1, 1.24], [-0.28, 1.32, -0.12, 1.4], [-0.4, 0.86, -0.36, 1.2]], w - 0.24, 'dark', 0.06);
    side([[-0.25, 1.33], [0.03, 1.32], [-0.02, 1.39, 0.0, 1.38], [-0.24, 1.4, -0.12, 1.42], [-0.25, 1.33]], w - 0.34, 'paint', 0.03);
    [-0.31, 0.3].forEach(z => [-1, 1].forEach(s => { cyl(M, 'rubber', 0.31, 0.31, 0.2, s * (w / 2 - 0.09), 0.31, z * l, [0, 0, Math.PI / 2], 36); cyl(M, 'steel', 0.19, 0.19, 0.206, s * (w / 2 - 0.09), 0.31, z * l, [0, 0, Math.PI / 2], 24); }));
    [-1, 1].forEach(s => { box(M, 'ceramic', 0.3, 0.07, 0.04, s * (w / 2 - 0.24), 0.62, l * 0.487, 0.02); box(M, 'pot', 0.24, 0.07, 0.04, s * (w / 2 - 0.2), 0.7, -l * 0.487, 0.02); });
  }
};
function legs(M, key, w, d, h, inset) { [-1, 1].forEach(a => [-1, 1].forEach(b => cyl(M, key, 0.014, 0.02, h, a * (w / 2 - inset - 0.02), 0, b * (d / 2 - inset - 0.02), null, 12))); }
function chair(M, x, z, ry, seat) {
  const C = new THREE.Matrix4().multiplyMatrices(M, new THREE.Matrix4().makeRotationY(ry || 0).setPosition(x, 0, z));
  box(C, seat || 'linen', 0.44, 0.05, 0.43, 0, 0.42, 0, 0.022); box(C, 'oak', 0.42, 0.22, 0.025, 0, 0.62, -0.21, 0.01, [-0.12, 0, 0]);
  legs(C, 'oak', 0.44, 0.43, 0.42, 0.01); [-1, 1].forEach(s => cyl(C, 'oak', 0.013, 0.013, 0.4, s * 0.19, 0.43, -0.2, null, 12));
}
// Steps along +x from x0, rising `rise` over `run`; stops where the section cuts it.
function stairRun(M, run, width, rise, H, x0, base, open) {
  const n = Math.max(4, Math.round(rise / 0.175)), t = run / n, r = rise / n;
  for (let i = 0; i < n; i++) {
    const y = base + r * (i + 1); if (y > H + 0.001) break;
    const x = x0 + t * (i + 0.5), under = base ? Math.max(0.16, r) : y - 0.035;
    box(M, 'slab', t, under, width, x, y - 0.035 - under, 0); box(M, 'oak', t + 0.025, 0.035, width, x - 0.012, y - 0.035, 0, 0.006);
  }
}

// ---------------------------------------------------------------- site
function siteLine(pts, color, opacity, dash) {
  const g = new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(p[0], p[2] || 0.004, p[1])));
  const m = dash ? new THREE.LineDashedMaterial({ color, transparent: true, opacity, dashSize: 0.28, gapSize: 0.16 }) : new THREE.LineBasicMaterial({ color, transparent: true, opacity });
  const l = new THREE.LineSegments(g, m); if (dash) l.computeLineDistances(); l.userData.own = true; group.add(l); return l;
}
function groundLabel(text, x, z, deg, size) {
  const c = document.createElement('canvas'), q = c.getContext('2d'), f = '500 72px "IBM Plex Sans", sans-serif';
  q.font = f; c.width = Math.ceil(q.measureText(text).width) + 24; c.height = 96;
  q.font = f; q.fillStyle = '#c9cdd4'; q.textBaseline = 'middle'; q.fillText(text, 12, 50);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size * c.width / c.height, size), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, toneMapped: false }));
  m.rotation.set(-Math.PI / 2, 0, deg * Math.PI / 180); m.position.set(x, 0.006, z); m.userData.own = true; m.userData.flat = true; group.add(m);
}
// `noPlot`: a flat on its own, so there is no boundary or road to mark.
function buildSite(W, D, showDims, noPlot) {
  // Metre grid that fades out, so there is no horizon edge.
  const R = Math.max(W, D) * 1.9 + 6;
  // The ground only receives shadow, so it stays as dark as the backdrop.
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(R * 2, R * 2), new THREE.ShadowMaterial({ color: '#000000', opacity: 0.55 }));
  ground.rotation.x = -Math.PI / 2; ground.position.set(W / 2, -0.03, D / 2); ground.receiveShadow = true; ground.userData.own = true; ground.visible = !skeleton; group.add(ground);
  const N = Math.ceil(R), pos = [], col = [];
  const base = new THREE.Color('#8fa3c4');
  for (let i = -N; i <= N; i++) for (let k = -N; k < N; k++) {
    const strong = i % 5 === 0 ? 0.34 : 0.12, f = (u, v) => strong * Math.max(0, 1 - Math.hypot(u, v) / (R * 0.8)) ** 1.5;
    const a0 = f(i, k), a1 = f(i, k + 1); if (a0 + a1 < 0.004) continue;
    pos.push(i, 0, k, i, 0, k + 1, k, 0, i, k + 1, 0, i);
    [a0, a1, a0, a1].forEach(v => col.push(base.r, base.g, base.b, v));
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  const grid = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false })); grid.position.y = -0.022; grid.userData.own = true; group.add(grid);

  const c = [[0, 0], [W, 0], [W, D], [0, D]], e = [];
  c.forEach((p, i) => e.push(p, c[(i + 1) % 4])); if (!noPlot) siteLine(e, '#9db8e0', 0.75, true);
  if (!showDims) return;
  // The plot, dimensioned on the ground like the 2D plan.
  const o = 0.7, k = 0.14, z = D + o, x = W + o;
  siteLine([[0, z], [W, z], [-k, z + k], [k, z - k], [W - k, z + k], [W + k, z - k], [x, 0], [x, D], [x - k, k], [x + k, -k], [x - k, D + k], [x + k, D - k]], '#c9cdd4', 0.8);
  const s = Math.min(0.62, Math.max(0.42, Math.max(W, D) * 0.036)), f = v => (Math.round(v * 10) / 10) + ' m';
  groundLabel(f(W), W / 2, z + s * 0.75, 0, s); groundLabel(f(D), x + s * 0.75, D / 2, 90, s); if (!noPlot) groundLabel('Road', W / 2, z + s * 2, 0, s);
}

// ---------------------------------------------------------------- build
function clearGroup() {
  group.children.slice().forEach(o => {
    group.remove(o); if (o.geometry) o.geometry.dispose();
    if (o.userData.own) { ['map', 'alphaMap'].forEach(k => o.material[k] && o.material[k].dispose()); o.material.dispose(); }
  });
}

function build(data) {
  if (!inited) return;
  lastData = data; closed = !!data.shell; clearGroup(); bag = {};
  const W = data.W, D = data.D, rooms = (data.blocks || []).filter(b => b.isRoom), masses = (data.blocks || []).filter(b => !b.isRoom);
  group.position.set(-W / 2, 0, -D / 2);
  let wide = W;

  if (rooms.length && window.DFIInterior) {
    // One storey group per level and position. Only the topmost storey is cut open.
    const topZ = Math.max(...rooms.map(r => r.z0)), sets = {};
    rooms.forEach(r => { (sets[r.level + ':' + r.z0] || (sets[r.level + ':' + r.z0] = [])).push(r); });
    Object.values(sets).forEach(set => {
      const y0 = set[0].z0 + PLINTH, isTop = !data.shell && set[0].z0 >= topZ - 0.01, H = isTop ? Math.min(CUT, set[0].z1 - set[0].z0) : set[0].z1 - set[0].z0 - 0.2;
      const plan = window.DFIInterior.layout(set, { ground: set[0].level === 0, openings: (data.openings || {})[set[0].level] });
      const top = set[0].z0 >= topZ - 0.01, openAir = r => set[r].cat === 'yard' || (set[r].cat === 'parking' && top && !masses.length);
      set.forEach((r, i) => {
        r.poly.forEach(p => { wide = Math.max(wide, p[0]); });
        prism(grow(r.poly, T_OUT / 2 + 0.03), y0 - PLINTH, y0 - 0.012, 'slab');
        prism(r.poly, y0 - 0.012, y0, FLOOR[r.cat] || 'f_wood');
        const outdoor = r.cat === 'balcony' || r.cat === 'parking' || r.cat === 'yard';
        if (data.shell && !outdoor) prism(grow(r.poly, T_OUT / 2 + 0.03), y0 + H, y0 + H + 0.188, 'slab'); // ceiling, or the roof
        if (!data.shell || outdoor) plan.items[i].forEach(it => MODELS[it.type] && MODELS[it.type](frameAt(it.x, it.y, y0 + (it.flat ? 0.001 : 0), it.rot), it.w, it.d, H - 0.01));
      });
      plan.walls.forEach(w => {
        if (data.shell && !w.outer) return; // rooms are hidden behind the facade
        // Open ground has a boundary wall around it, not a storey-high one.
        const low = data.shell && w.rooms.every(openAir);
        buildWall(w, y0, y0 + (low ? Math.min(1.8, H) : H), isTop);
        if (low) return;
        // A low kerb finishes the roof edge.
        if (data.shell && w.kind === 'wall' && set[0].z0 >= topZ - 0.01 && !masses.length && !(w.rooms.length === 1 && set[w.rooms[0]].cat === 'parking')) box(frameAt(w.p1[0], w.p1[1], y0 + H + 0.188, -Math.atan2(w.uy, w.ux) * 180 / Math.PI), 'claySlab', w.len + 0.26, 0.14, 0.26, w.len / 2, 0, 0);
      });
    });
  }
  if (!rooms.length || data.shell) {
    // Massing: plain clay volumes with a shadow line at every floor. No invented facade.
    masses.forEach(b => {
      const n = Math.max(1, b.floors || 1), h = (b.z1 - b.z0) / n;
      for (let i = 0; i < n; i++) {
        prism(b.poly, b.z0 + h * i + (i || b.z0 ? 0.09 : 0), b.z0 + h * (i + 1) - 0.09, 'clay');
        prism(grow(b.poly, 0.07), b.z0 + h * (i + 1) - 0.09, b.z0 + h * (i + 1) + (i < n - 1 ? 0.09 : 0.06), 'claySlab');
      }
    });
  }
  flush();
  modelBox.setFromObject(group);
  outline = [];
  group.children.forEach(m => { if (!/^(wall|outer|slab|clay|claySlab)$/.test(m.name)) return; const p = m.geometry.attributes.position; for (let i = 0; i < p.count; i += 2) outline.push(new THREE.Vector3(p.getX(i) - W / 2, p.getY(i), p.getZ(i) - D / 2)); });

  if (skeleton) {
    // X-ray: structure in clear lines, furniture faint behind it.
    const structure = { wall: 1, outer: 1, slab: 1, clay: 1, claySlab: 1, cut: 1 };
    group.children.slice().forEach(m => {
      const line = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 40), new THREE.LineBasicMaterial({ color: structure[m.name] ? '#9db8e0' : '#7d8694', transparent: true, opacity: structure[m.name] ? 0.8 : 0.22 }));
      line.userData.own = true; m.visible = false; group.add(line);
    });
  }
  const oneColumn = wide < W + 0.5;
  buildSite(W, D, oneColumn, data.noPlot); flush();
  if (oneColumn) [[-W / 2, D / 2 + 2], [W / 2, D / 2 + 2], [W / 2 + 1.5, D / 2], [W / 2 + 1.5, -D / 2], [-W / 2, -D / 2]].forEach(q => outline.push(new THREE.Vector3(q[0], 0, q[1])));

  const sphere = modelBox.getBoundingSphere(new THREE.Sphere()); modelRadius = sphere.radius || 10;
  // Fit the shadow map tightly to the model for crisp, stable shadows.
  sun.target.position.copy(sphere.center); sun.target.updateMatrixWorld();
  sun.position.copy(sphere.center).addScaledVector(new THREE.Vector3(-0.5, 1.15, 0.62).normalize(), modelRadius * 3);
  Object.assign(sun.shadow.camera, { left: -modelRadius, right: modelRadius, top: modelRadius, bottom: -modelRadius, near: modelRadius, far: modelRadius * 5 });
  sun.shadow.camera.updateProjectionMatrix(); renderer.shadowMap.needsUpdate = true;
  if (aoPass) { aoPass.enabled = !skeleton; aoPass.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.4, thickness: 1, scale: 1.1, samples: 16, screenSpaceRadius: false }); }

  // Keep the current view while numbers are edited; reframe when the subject changes.
  const key = [!!data.shell, rooms.length, rooms.map(r => r.level + ':' + r.z0).join(), Math.round(W), Math.round(D)].join('|');
  const reshaped = Math.abs(camera.aspect - framedAspect) > 0.05;
  if (key !== lastKey) frame(isoDir());
  else if (reshaped) frame(camera.position.clone().sub(controls.target).normalize());
  lastKey = key; dirty = true;
}

// ---------------------------------------------------------------- camera
// Closest framing along `dir` that keeps the model's outline in view, centred.
// Long plots are seen more from the side in a wide pane, so the model fills it.
function isoDir() {
  if (lastData && lastData.shell) return new THREE.Vector3(0.95, 0.72, 1.2).normalize(); // lower, to face the road front
  const W = lastData ? lastData.W : 1, D = lastData ? lastData.D : 1, r = THREE.MathUtils.clamp(D / W, 0.6, 1.8);
  const k = camera.aspect > 1.1 ? r : camera.aspect < 0.9 ? 1 / Math.sqrt(r * Math.max(1, r)) : 1; // and more from the end in a tall one
  return new THREE.Vector3(0.95 * k, 1.55, 1.1 / Math.sqrt(k)).normalize();
}
const TOP_DIR = new THREE.Vector3(0, 1, 0.0015).normalize();
function fit(dir) {
  const fwd = dir.clone().negate(), right = new THREE.Vector3().crossVectors(fwd, UP).normalize(), up = new THREE.Vector3().crossVectors(right, fwd);
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), tanH = tanV * (camera.aspect || 1);
  const to = modelBox.getCenter(new THREE.Vector3()), p = new THREE.Vector3(); let d = 1;
  for (let pass = 0; pass < 5; pass++) { // settle distance and centring together
    d = 0; outline.forEach(q => { p.copy(q).sub(to); const z = p.dot(fwd); d = Math.max(d, Math.abs(p.dot(right)) / tanH - z, Math.abs(p.dot(up)) / tanV - z); });
    let x0 = 1, x1 = -1, y0 = 1, y1 = -1;
    outline.forEach(q => { p.copy(q).sub(to); const z = p.dot(fwd) + d, x = p.dot(right) / (z * tanH), y = p.dot(up) / (z * tanV); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); });
    to.addScaledVector(right, (x0 + x1) / 2 * d * tanH).addScaledVector(up, (y0 + y1) / 2 * d * tanV);
  }
  return { to, d: d * 1.07 };
}
function frame(dir, smooth) {
  if (!outline.length) return;
  const { to, d } = fit(dir);
  camera.near = modelRadius / 40; camera.far = modelRadius * 60; camera.updateProjectionMatrix();
  controls.minDistance = modelRadius * 0.25; controls.maxDistance = d * 3;
  framedAspect = camera.aspect; dirty = true; tween = null;
  if (smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const rel = camera.position.clone().sub(controls.target);
    tween = { t0: 0, from: new THREE.Spherical().setFromVector3(rel), to: new THREE.Spherical().setFromVector3(dir.clone().multiplyScalar(d)), a: controls.target.clone(), b: to };
    const turn = tween.to.theta - tween.from.theta; tween.to.theta -= Math.round(turn / (Math.PI * 2)) * Math.PI * 2; // shortest way round
    return;
  }
  controls.target.copy(to); camera.position.copy(to).addScaledVector(dir, d); controls.update();
}
function stepTween(now) {
  if (!tween.t0) tween.t0 = now;
  const k = Math.min(1, (now - tween.t0) / 520), e = 1 - Math.pow(1 - k, 3), mix = (a, b) => a + (b - a) * e;
  const s = new THREE.Spherical(mix(tween.from.radius, tween.to.radius), Math.max(0.0015, mix(tween.from.phi, tween.to.phi)), mix(tween.from.theta, tween.to.theta));
  controls.target.lerpVectors(tween.a, tween.b, e); camera.position.setFromSpherical(s).add(controls.target);
  dirty = true; if (k === 1) tween = null;
}

window.DFI3D = {
  ready: false,
  mount: init,
  build: build,
  resize: resize,
  setAutoRotate: on => { if (controls) { controls.autoRotate = !!on; dirty = true; } },
  // Hand (pan) tool: left-drag and one finger move the view instead of orbiting it.
  setPanMode: on => {
    if (!controls) return;
    controls.mouseButtons.LEFT = on ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    controls.touches.ONE = on ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  },
  setSkeleton: on => { skeleton = !!on; if (lastData) build(lastData); },
  topView: () => { if (controls) frame(TOP_DIR, true); },   // straight down, matching the 2D plan
  isoView: () => { if (controls) frame(isoDir(), true); }
};
window.addEventListener('resize', resize);
