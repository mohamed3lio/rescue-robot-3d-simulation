import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Sky } from 'three/examples/jsm/objects/Sky.js';

const $ = (id) => document.getElementById(id);
const { clamp, lerp, smoothstep } = THREE.MathUtils;
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];

/* ---------- state ---------- */
const S = { waveH: 1, waveTarget: 1, storm: false, speed: 16, slow: false, auto: true, overlay: true, view: 'cine', elev: 38, crowd: 46, pendingCrowd: null, flash: 0 };
const M = { state: 'IDLE', t: 0, victim: null, prog: 0, startDist: 1, cam: 0, rescued: 0, last: null };

/* ---------- renderer ---------- */
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.6;
$('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x9cc9e8, 0.0012);
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.5, 8000);
camera.position.set(60, 30, 70);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 2, -5);
controls.maxPolarAngle = Math.PI * 0.49;
controls.enableDamping = true;
controls.enabled = false;

/* ---------- sky + light ---------- */
const sky = new Sky();
sky.scale.setScalar(5000);
scene.add(sky);
const sunDir = new THREE.Vector3();
const hemi = new THREE.HemisphereLight(0xbfe0ff, 0xd9c08a, 0.6);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff2d8, 2.5);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -90, right: 90, top: 70, bottom: -70, near: 1, far: 400 });
sun.shadow.bias = -0.0004;
scene.add(sun, sun.target);
const pmrem = new THREE.PMREMGenerator(renderer);
let envT = 0, envRT = null;
function updateEnv() {
  const s = new THREE.Scene();
  const sk = new Sky(); sk.scale.setScalar(5000);
  for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG', 'sunPosition']) sk.material.uniforms[k].value = sky.material.uniforms[k].value;
  s.add(sk);
  if (envRT) envRT.dispose();
  envRT = pmrem.fromScene(s);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.35;
}
const stars = (() => {
  const g = new THREE.BufferGeometry(); const p = [];
  for (let i = 0; i < 1800; i++) { const u = Math.random() * Math.PI * 2, v = Math.random() * 1.4; p.push(Math.cos(u) * Math.cos(v) * 3500, Math.sin(v) * 3500, Math.sin(u) * Math.cos(v) * 3500); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  const m = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 6, transparent: true, opacity: 0, fog: false, depthWrite: false }));
  scene.add(m); return m;
})();
const lamps = [];
let nightF = 0;
function setSun(elev) {
  S.elev = elev;
  const az = 0.5, e = THREE.MathUtils.degToRad(elev);
  sunDir.set(Math.sin(az) * Math.cos(e), Math.sin(e), -Math.cos(az) * Math.cos(e));
  const u = sky.material.uniforms;
  u.sunPosition.value.copy(sunDir);
  u.turbidity.value = S.storm ? 20 : 6; u.rayleigh.value = S.storm ? 0.5 : 1.6 - clamp(1 - elev / 30, 0, 1) * 0.6;
  u.mieCoefficient.value = 0.005; u.mieDirectionalG.value = 0.8;
  const day = clamp((elev + 4) / 20, 0, 1);
  nightF = 1 - clamp((elev + 8) / 14, 0, 1);
  sun.position.copy(sunDir).multiplyScalar(200);
  sun.target.position.set(0, 0, 0);
  const warm = new THREE.Color(0xffe2b8).lerp(new THREE.Color(0xff8a4a), clamp(1 - elev / 18, 0, 1));
  sun.color.copy(warm);
  sun.intensity = (S.storm ? 0.5 : 2.6) * clamp(elev / 12, 0, 1);
  hemi.intensity = (0.08 + 0.55 * day) * (S.storm ? 0.7 : 1);
  renderer.toneMappingExposure = lerp(0.3, 0.46, day) * (S.storm ? 0.85 : 1);
  const fogDay = new THREE.Color(S.storm ? 0x6c7883 : 0x9cc9e8), fogSet = new THREE.Color(0xe39a6a), fogNight = new THREE.Color(0x060b1c);
  const f = fogNight.clone().lerp(fogSet, clamp((elev + 6) / 10, 0, 1)).lerp(fogDay, clamp((elev - 6) / 18, 0, 1));
  scene.fog.color.copy(f); scene.fog.density = S.storm ? 0.006 : 0.0012 + nightF * 0.0006;
  stars.material.opacity = nightF * (S.storm ? 0.2 : 1);
  lamps.forEach((l) => (l.material.emissiveIntensity = nightF * 3 + 0.05));
  rbSpot.intensity = (nightF * 400 + (S.storm ? 150 : 0));
  envT = 0.001;
}

/* ---------- terrain ---------- */
function sandH(z) {
  if (z > 2) return 0.35 + (z > 70 ? (z - 70) * 0.04 : 0);
  if (z > -20) return -2 + ((z + 20) / 22) * 2.35;
  return Math.max(-9, -2 - (-20 - z) * 0.18);
}
function gh(x, z) { return sandH(z) + Math.sin(x * 0.3 + z * 0.2) * 0.02 * (z > 2 ? 1 : 0); }
const sandGeo = new THREE.PlaneGeometry(420, 280, 84, 280);
sandGeo.rotateX(-Math.PI / 2); sandGeo.translate(0, 0, 10);
{
  const p = sandGeo.attributes.position, col = []; const dry = new THREE.Color(0xe8d3a2), wet = new THREE.Color(0xa88f66), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i); p.setY(i, gh(x, z));
    c.copy(wet).lerp(dry, smoothstep(z, -1, 6)); const n = 0.94 + Math.random() * 0.1; c.multiplyScalar(n);
    if (z > 62) c.lerp(new THREE.Color(0x6a8f4a), smoothstep(z, 62, 78));
    col.push(c.r, c.g, c.b);
  }
  sandGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); sandGeo.computeVertexNormals();
}
const sandMesh = new THREE.Mesh(sandGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
sandMesh.receiveShadow = true; scene.add(sandMesh);

/* ---------- water ---------- */
function wave(x, z, t) {
  const k = clamp((-z - 1) / 12, 0, 1), A = 0.38 * S.waveH * k;
  return A * (Math.sin(x * 0.13 + t * 1.1) + Math.sin(z * 0.21 + t * 1.5) * 0.8 + Math.sin((x * 0.7 + z) * 0.31 + t * 2.1) * 0.45);
}
const waterGeo = new THREE.PlaneGeometry(500, 300, 150, 90);
waterGeo.rotateX(-Math.PI / 2); waterGeo.translate(0, 0, -148);
const wp = waterGeo.attributes.position, wBase = wp.array.slice();
const water = new THREE.Mesh(waterGeo, new THREE.MeshPhysicalMaterial({ color: 0x0c6a92, roughness: 0.12, metalness: 0.0, transparent: true, opacity: 0.86, clearcoat: 0.6, envMapIntensity: 1.2 }));
water.receiveShadow = true; scene.add(water);
function updateWater(t) {
  for (let i = 0; i < wp.count; i++) wp.setY(i, wave(wBase[i * 3], wBase[i * 3 + 2], t));
  wp.needsUpdate = true; waterGeo.computeVertexNormals();
}
const foam = new THREE.Mesh(new THREE.PlaneGeometry(420, 3, 1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false, fog: true }));
foam.position.set(0, 0.06, -1.5); scene.add(foam);

/* ---------- scenery ---------- */
function windowsTex() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 256; const g = c.getContext('2d');
  g.fillStyle = '#26303d'; g.fillRect(0, 0, 128, 256);
  for (let y = 8; y < 250; y += 16) for (let x = 8; x < 120; x += 16) { g.fillStyle = Math.random() < 0.55 ? '#ffd68a' : '#35404e'; g.fillRect(x, y, 8, 9); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const wTex = windowsTex();
for (let i = 0; i < 34; i++) {
  const w = rnd(10, 22), h = rnd(18, 70), x = -220 + i * 13 + rnd(-4, 4);
  const m = new THREE.MeshStandardMaterial({ map: wTex, emissiveMap: wTex, emissive: 0xffffff, emissiveIntensity: 0.05, roughness: 0.8 });
  const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), m); b.position.set(x, h / 2 + 1.5, rnd(112, 140)); b.castShadow = true; scene.add(b); lamps.push(b);
}
for (let i = 0; i < 6; i++) { const h = new THREE.Mesh(new THREE.ConeGeometry(rnd(60, 110), rnd(40, 90), 7), new THREE.MeshStandardMaterial({ color: 0x4d6b57, roughness: 1, flatShading: true })); h.position.set(-300 + i * 120, 20, 230); scene.add(h); }
const promenade = new THREE.Mesh(new THREE.BoxGeometry(420, 0.3, 7), new THREE.MeshStandardMaterial({ color: 0x8c8c92, roughness: 0.9 }));
promenade.position.set(0, 0.5, 66); promenade.receiveShadow = true; scene.add(promenade);
const glowTex = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); const r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(255,230,160,1)'); r.addColorStop(1, 'rgba(255,200,100,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c); })();
for (let x = -80; x <= 80; x += 20) {
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 6, 8), new THREE.MeshStandardMaterial({ color: 0x333a44 })); pole.position.set(x, 3.5, 63); pole.castShadow = true;
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.4, 12, 12), new THREE.MeshStandardMaterial({ color: 0xfff1c9, emissive: 0xffd88a, emissiveIntensity: 0.05 })); bulb.position.set(x, 6.6, 63);
  const gl = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })); gl.scale.setScalar(7); gl.position.copy(bulb.position);
  lamps.push(bulb); bulb.userData.gl = gl; scene.add(pole, bulb, gl);
}
function palm(x, z) {
  const g = new THREE.Group(); const h = rnd(7, 10);
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.4, h, 8), new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 1 })); trunk.position.y = h / 2; trunk.rotation.z = rnd(-0.12, 0.12); trunk.castShadow = true; g.add(trunk);
  for (let i = 0; i < 9; i++) {
    const l = new THREE.Mesh(new THREE.ConeGeometry(0.7, 5, 4), new THREE.MeshStandardMaterial({ color: 0x2f7d3a, roughness: 0.8, flatShading: true }));
    l.geometry.translate(0, 2.5, 0); l.position.y = h; l.rotation.set(0, (i / 9) * Math.PI * 2, 1.15); l.scale.set(1, 1, 0.3); l.castShadow = true; g.add(l);
  }
  g.position.set(x, gh(x, z), z); scene.add(g);
}
for (let i = 0; i < 16; i++) palm(-90 + i * 12 + rnd(-3, 3), rnd(55, 60));
const umbCols = [0xe74c3c, 0x3498db, 0xf1c40f, 0x1abc9c, 0xff8fb1, 0xffffff];
for (let i = 0; i < 14; i++) {
  const x = rnd(-65, 65), z = rnd(14, 46), g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.6, 6), new THREE.MeshStandardMaterial({ color: 0xdddddd })); pole.position.y = 1.3;
  const top = new THREE.Mesh(new THREE.ConeGeometry(1.7, 0.7, 12), new THREE.MeshStandardMaterial({ color: pick(umbCols), roughness: 0.7 })); top.position.y = 2.7; top.castShadow = true;
  const towel = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.03, 1.9), new THREE.MeshStandardMaterial({ color: pick(umbCols) })); towel.position.set(0.5, 0.05, 1.2); towel.receiveShadow = true;
  g.add(pole, top, towel); g.position.set(x, gh(x, z), z); g.rotation.y = rnd(0, 6); scene.add(g);
}
// lifeguard towers
for (const x of [-52, 52]) {
  const g = new THREE.Group(); const wood = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.8 }), red = new THREE.MeshStandardMaterial({ color: 0xd62828 });
  const legs = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.6, 2.4), new THREE.MeshStandardMaterial({ color: 0xcfcfcf, wireframe: true })); legs.position.y = 1.3;
  const cab = new THREE.Mesh(new THREE.BoxGeometry(3, 2.2, 3), wood); cab.position.y = 3.7; cab.castShadow = true;
  const roof = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.3, 3.6), red); roof.position.y = 5; roof.castShadow = true;
  g.add(legs, cab, roof); g.position.set(x, gh(x, 12), 12); scene.add(g);
}

/* ---------- people ---------- */
const skins = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac];
const cols = [0xe63946, 0x457b9d, 0xf4a261, 0x2a9d8f, 0xe9c46a, 0x9b5de5, 0xff5d8f, 0x00bbf9, 0xffffff, 0x222222];
const people = [];
const boxG = new THREE.CapsuleGeometry(0.2, 0.5, 4, 8), headG = new THREE.SphereGeometry(0.15, 12, 10), limbG = new THREE.CapsuleGeometry(0.06, 0.55, 3, 6), legG = new THREE.CapsuleGeometry(0.08, 0.65, 3, 6);
function makePerson(color = pick(cols)) {
  const g = new THREE.Group(); g.rotation.order = 'YXZ';
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.7 }), sk = new THREE.MeshStandardMaterial({ color: pick(skins), roughness: 0.8 }), sh = new THREE.MeshStandardMaterial({ color: pick(cols), roughness: 0.8 });
  const torso = new THREE.Mesh(boxG, mat); torso.position.y = 1.2;
  const head = new THREE.Mesh(headG, sk); head.position.y = 1.72;
  const mk = (geo, m, x, y, py) => { const p = new THREE.Group(); p.position.set(x, py, 0); const me = new THREE.Mesh(geo, m); me.position.y = y; me.castShadow = true; p.add(me); g.add(p); return p; };
  const armL = mk(limbG, sk, -0.3, -0.3, 1.5), armR = mk(limbG, sk, 0.3, -0.3, 1.5), legL = mk(legG, sh, -0.1, -0.45, 0.9), legR = mk(legG, sh, 0.1, -0.45, 0.9);
  torso.castShadow = head.castShadow = true; g.add(torso, head);
  scene.add(g);
  const p = { g, armL, armR, legL, legR, mode: 'walk', target: new THREE.Vector3(), speed: rnd(0.7, 1.3), ph: rnd(0, 6), splash: 0 };
  people.push(p); return p;
}
function setPose(p, mode) {
  p.mode = mode; const g = p.g; g.rotation.set(0, g.rotation.y, 0);
  for (const l of [p.armL, p.armR, p.legL, p.legR]) l.rotation.set(0, 0, 0);
  if (mode === 'swim') g.rotation.x = 1.3;
  if (mode === 'sun' || mode === 'rest') g.rotation.x = -Math.PI / 2;
}
function newTarget(p) {
  if (p.mode === 'swim') p.target.set(rnd(-60, 60), 0, rnd(-32, -6));
  else p.target.set(rnd(-65, 65), 0, Math.random() < 0.2 ? rnd(-1, 3) : rnd(4, 52));
}
function clearCrowd() { for (let i = people.length - 1; i >= 0; i--) { if (people[i].mode === 'medic' || people[i] === M.victim || people[i] === M.last) continue; scene.remove(people[i].g); people.splice(i, 1); } }
function createCrowd(n) {
  clearCrowd();
  for (let i = 0; i < n; i++) {
    const r = Math.random(), p = makePerson();
    if (r < 0.55) { setPose(p, 'walk'); p.g.position.set(rnd(-65, 65), 0, rnd(4, 52)); newTarget(p); }
    else if (r < 0.85) { setPose(p, 'swim'); p.g.position.set(rnd(-60, 60), 0, rnd(-32, -6)); newTarget(p); }
    else { setPose(p, 'sun'); const x = rnd(-65, 65), z = rnd(10, 50); p.g.position.set(x, gh(x, z) + 0.14, z); p.g.rotation.y = rnd(0, 6.28); }
  }
}
// medics + ambulance + stretcher
const STRETCH = new THREE.Vector3(13, 0, 12);
const amb = new THREE.Group();
{
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.1, 5.2), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 })); body.position.y = 1.5; body.castShadow = true;
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.45, 0.35, 5.25), new THREE.MeshStandardMaterial({ color: 0xd62828 })); stripe.position.y = 1.4;
  const cross = new THREE.Mesh(new THREE.BoxGeometry(2.46, 0.9, 0.3), new THREE.MeshStandardMaterial({ color: 0xd62828 })); cross.position.set(0, 2, 0);
  amb.add(body, stripe, cross);
  for (const [x, z] of [[-1.1, 1.7], [1.1, 1.7], [-1.1, -1.7], [1.1, -1.7]]) { const w = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.35, 14), new THREE.MeshStandardMaterial({ color: 0x111111 })); w.rotation.z = Math.PI / 2; w.position.set(x, 0.45, z); amb.add(w); }
  amb.userData.l1 = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.25, 0.4), new THREE.MeshStandardMaterial({ color: 0xff0000, emissive: 0xff0000, emissiveIntensity: 2 })); amb.userData.l1.position.set(-0.5, 2.7, 1.5);
  amb.userData.l2 = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.25, 0.4), new THREE.MeshStandardMaterial({ color: 0x0066ff, emissive: 0x0066ff, emissiveIntensity: 2 })); amb.userData.l2.position.set(0.5, 2.7, 1.5);
  amb.add(amb.userData.l1, amb.userData.l2);
  amb.position.set(22, gh(22, 15) , 15); amb.rotation.y = -0.6; scene.add(amb);
  const st = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.12, 0.8), new THREE.MeshStandardMaterial({ color: 0xdfe6ee })); st.position.set(12.1, gh(13, 12) + 0.5, 12); st.castShadow = true; scene.add(st);
  for (const dx of [-0.9, 0.9]) for (const dz of [-0.3, 0.3]) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.5, 6), new THREE.MeshStandardMaterial({ color: 0x777777 })); l.position.set(12.1 + dx, gh(13, 12) + 0.25, 12 + dz); scene.add(l); }
}
for (const [x, z] of [[14.5, 10.8], [10.5, 13.5]]) { const m = makePerson(0xff7b00); setPose(m, 'medic'); m.g.position.set(x, gh(x, z), z); m.g.rotation.y = x > 12 ? -2.4 : 0.8; }

/* ---------- cameras on poles ---------- */
const CAMS = [];
[-48, -16, 16, 48].forEach((x, i) => {
  const g = new THREE.Group(); g.position.set(x, gh(x, 10), 10);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 10, 10), new THREE.MeshStandardMaterial({ color: 0x4a5560, metalness: 0.7, roughness: 0.4 })); pole.position.y = 5; pole.castShadow = true;
  const head = new THREE.Group(); head.position.y = 10.4; head.rotation.order = 'YXZ';
  const cam = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.55, 1.3), new THREE.MeshStandardMaterial({ color: 0xe8edf2, metalness: 0.4, roughness: 0.3 })); cam.castShadow = true;
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.25, 0.25, 14), new THREE.MeshStandardMaterial({ color: 0x050505, metalness: 1, roughness: 0.1 })); lens.rotation.x = Math.PI / 2; lens.position.z = -0.7;
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.07), new THREE.MeshBasicMaterial({ color: 0x00ff66 })); led.position.set(0.25, 0.3, -0.5);
  const cg = new THREE.ConeGeometry(14, 44, 28, 1, true); cg.translate(0, -22, 0); cg.rotateX(Math.PI / 2);
  const cone = new THREE.Mesh(cg, new THREE.MeshBasicMaterial({ color: 0x35ff9a, transparent: true, opacity: 0.05, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
  cone.position.z = -0.7;
  head.add(cam, lens, led, cone); head.rotation.x = -0.2; g.add(pole, head); scene.add(g);
  CAMS.push({ g, head, cone, led, base: i * 1.3, lock: null, pos: new THREE.Vector3(x, gh(x, 10) + 10.4, 10) });
});

/* ---------- rescue robot ---------- */
const robot = new THREE.Group(); robot.rotation.order = 'YXZ';
const rb = {};
{
  const white = new THREE.MeshStandardMaterial({ color: 0xf4f6f8, metalness: 0.3, roughness: 0.25 }), org = new THREE.MeshStandardMaterial({ color: 0xff6a00, metalness: 0.2, roughness: 0.4 }), dark = new THREE.MeshStandardMaterial({ color: 0x1a1d22, metalness: 0.6, roughness: 0.4 });
  const hull = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.6, 4.2), white); hull.position.y = 0.55;
  const nose = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 1.0, 1.2, 4, 1), white); nose.rotation.set(Math.PI / 2, 0, Math.PI / 4); nose.scale.set(1, 1, 0.3); nose.position.set(0, 0.55, 2.55); nose.scale.set(1, 1, 0.3);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.8, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshPhysicalMaterial({ color: 0x66d9ff, transmission: 0.3, roughness: 0.05, metalness: 0.1 })); dome.position.set(0, 0.85, 0.2); dome.scale.set(1, 0.8, 1.4);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.18, 4.25), org); stripe.position.y = 0.6;
  robot.add(hull, dome, stripe);
  for (const s of [-1, 1]) {
    const pon = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 4, 6, 14), org); pon.rotation.x = Math.PI / 2; pon.position.set(s * 1.3, 0.4, 0); pon.castShadow = true; robot.add(pon);
    const nz = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, 0.5, 14), dark); nz.rotation.x = Math.PI / 2; nz.position.set(s * 0.55, 0.5, -2.3); robot.add(nz);
    const fl = new THREE.Mesh(new THREE.ConeGeometry(0.28, 1.2, 14), new THREE.MeshBasicMaterial({ color: 0x55c8ff, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false })); fl.rotation.x = -Math.PI / 2; fl.position.set(s * 0.55, 0.5, -3.1); robot.add(fl); (rb.flames ||= []).push(fl);
  }
  rb.wheels = [];
  for (const [x, z] of [[-1.75, 1.4], [1.75, 1.4], [-1.75, -1.4], [1.75, -1.4]]) {
    const w = new THREE.Group(); w.position.set(x, 0.5, z);
    const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.4, 16), dark); tire.rotation.z = Math.PI / 2; tire.castShadow = true;
    const hub = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.7, 0.14), org); w.add(tire, hub); robot.add(w); rb.wheels.push(w);
  }
  rb.bar1 = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.2, 0.3), new THREE.MeshStandardMaterial({ color: 0xff0000, emissive: 0xff0000, emissiveIntensity: 3 })); rb.bar1.position.set(-0.3, 1.5, -0.4);
  rb.bar2 = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.2, 0.3), new THREE.MeshStandardMaterial({ color: 0x0066ff, emissive: 0x0066ff, emissiveIntensity: 3 })); rb.bar2.position.set(0.3, 1.5, -0.4);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.8), dark); mast.position.set(0, 1.5, -1.2);
  const dish = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), white); dish.position.set(0, 1.95, -1.2);
  robot.add(rb.bar1, rb.bar2, mast, dish);
  // cradle arm
  rb.pivot = new THREE.Group(); rb.pivot.position.set(0, 0.9, 2.0); rb.pivot.rotation.order = 'XYZ';
  for (const s of [-1, 1]) { const arm = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 2.0), org); arm.position.set(s * 0.85, -0.3, 0.95); arm.castShadow = true; rb.pivot.add(arm); }
  rb.plat = new THREE.Group(); rb.plat.position.set(0, -0.35, 1.9); rb.pivot.add(rb.plat);
  const net = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.08, 2.0), new THREE.MeshStandardMaterial({ color: 0xff6a00, roughness: 0.6 })); net.castShadow = true; rb.plat.add(net);
  for (const s of [-1, 1]) { const rail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.18, 2.0), white); rail.position.set(s * 0.95, 0.12, 0); rb.plat.add(rail); }
  const frontBar = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.18, 0.08), white); frontBar.position.set(0, 0.12, 1.0); rb.plat.add(frontBar);
  rb.marker = new THREE.Object3D(); rb.plat.add(rb.marker);
  robot.add(rb.pivot);
  rb.spotT = new THREE.Object3D(); rb.spotT.position.set(0, 0, 30); robot.add(rb.spotT);
}
const rbSpot = new THREE.SpotLight(0xdff3ff, 0, 90, 0.5, 0.5, 1.2); rbSpot.position.set(0, 1.6, 2.4); rbSpot.target = rb.spotT; robot.add(rbSpot);
const HOME = new THREE.Vector3(0, 0, 9);
robot.position.set(HOME.x, gh(0, 9) + 0.5, HOME.z); robot.rotation.y = Math.PI;
scene.add(robot);
const pad = new THREE.Mesh(new THREE.RingGeometry(3.2, 3.8, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x00e0ff, transparent: true, opacity: 0.7 }));
pad.position.set(0, gh(0, 9) + 0.06, 9); scene.add(pad);
const padDisc = new THREE.Mesh(new THREE.CircleGeometry(3.2, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x2a3340, roughness: 0.6 }));
padDisc.position.set(0, gh(0, 9) + 0.04, 9); padDisc.receiveShadow = true; scene.add(padDisc);
const rState = { heading: Math.PI, speed: 0, cradle: 0, lit: false };
let rbDist = 0;

/* victim beacon */
const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 40, 20, 1, true), new THREE.MeshBasicMaterial({ color: 0xff2030, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
beacon.visible = false; scene.add(beacon);
const ring = new THREE.Mesh(new THREE.RingGeometry(1.2, 1.5, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xff2030, transparent: true, opacity: 0.8, depthWrite: false }));
ring.visible = false; scene.add(ring);
const trail = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x00e0ff }));

/* ---------- particles ---------- */
const NP = 700, pPos = new Float32Array(NP * 3), pVel = new Float32Array(NP * 3), pLife = new Float32Array(NP); let pi = 0;
const pGeo = new THREE.BufferGeometry(); pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
for (let i = 0; i < NP; i++) pPos[i * 3 + 1] = -999;
const pts = new THREE.Points(pGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.45, transparent: true, opacity: 0.7, depthWrite: false })); pts.frustumCulled = false; scene.add(pts);
function emit(x, y, z, vx, vy, vz, n = 1, spread = 1) {
  for (let k = 0; k < n; k++) { const i = pi++ % NP; pPos.set([x, y, z], i * 3); pVel.set([vx + rnd(-spread, spread), vy + rnd(0, spread * 1.5), vz + rnd(-spread, spread)], i * 3); pLife[i] = rnd(0.6, 1.4); }
}
function updateParticles(dt) {
  for (let i = 0; i < NP; i++) {
    if (pLife[i] <= 0) { pPos[i * 3 + 1] = -999; continue; }
    pLife[i] -= dt; pVel[i * 3 + 1] -= 9 * dt;
    pPos[i * 3] += pVel[i * 3] * dt; pPos[i * 3 + 1] += pVel[i * 3 + 1] * dt; pPos[i * 3 + 2] += pVel[i * 3 + 2] * dt;
    if (pPos[i * 3 + 1] < 0 && pVel[i * 3 + 1] < 0) pLife[i] = 0;
  }
  pGeo.attributes.position.needsUpdate = true;
}
// rain
const NR = 4000, rainG = new THREE.BufferGeometry(), rp = new Float32Array(NR * 6);
for (let i = 0; i < NR; i++) { const x = rnd(-120, 120), y = rnd(0, 60), z = rnd(-100, 80); rp.set([x, y, z, x, y - 1.2, z], i * 6); }
rainG.setAttribute('position', new THREE.BufferAttribute(rp, 3));
const rain = new THREE.LineSegments(rainG, new THREE.LineBasicMaterial({ color: 0xaac4dd, transparent: true, opacity: 0.45 })); rain.visible = false; rain.frustumCulled = false; scene.add(rain);

/* ---------- log / HUD ---------- */
let clock = 0;
function log(msg, cls = '') {
  const d = document.createElement('div'); d.className = 'ln ' + cls;
  const t = clock; d.textContent = `[${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}] ${msg}`;
  const L = $('log'); L.prepend(d); while (L.children.length > 7) L.lastChild.remove();
}
const STAGES = { IDLE: 'SCANNING BEACH', DETECT: 'AI: DROWNING DETECTED', DISPATCH: 'ROBOT DISPATCHED', APPROACH: 'APPROACHING VICTIM', LIFT: 'LIFTING VICTIM', RETURN: 'RETURNING TO SHORE', DELIVER: 'HANDOVER TO MEDICS', HOME: 'RETURNING TO DOCK' };
function setState(s) { M.state = s; M.t = 0; $('stage').textContent = STAGES[s]; $('stage').className = s === 'IDLE' ? 'ok' : 'alert'; }
const ov = $('ov'), octx = ov.getContext('2d'), mm = $('mm'), mctx = mm.getContext('2d');

/* ---------- mission ---------- */
function nearestCam(p) { let b = 0, bd = 1e9; CAMS.forEach((c, i) => { const d = c.pos.distanceTo(p); if (d < bd) { bd = d; b = i; } }); return b; }
function trigger() {
  if (M.state !== 'IDLE') return;
  if (M.last) { setPose(M.last, 'walk'); M.last.g.position.y = gh(M.last.g.position.x, M.last.g.position.z); M.last.g.rotation.x = 0; newTarget(M.last); M.last = null; }
  const sw = people.filter((p) => p.mode === 'swim'); if (!sw.length) return;
  const v = sw.sort((a, b) => Math.abs(a.g.position.x) - Math.abs(b.g.position.x))[Math.floor(Math.random() * Math.min(sw.length, 6))];
  v.g.position.set(clamp(v.g.position.x, -40, 40), 0, clamp(v.g.position.z, -28, -16));
  setPose(v, 'drown'); v.g.rotation.y = rnd(0, 6); M.victim = v;
  M.cam = nearestCam(v.g.position); CAMS[M.cam].lock = v;
  beacon.visible = ring.visible = true; M.prog = 0;
  setState('DETECT');
  log(`CAM-${M.cam + 1}: anomaly in water, drowning confidence 97%`, 'bad');
}
function turnTo(cur, want, rate, dt) { let d = Math.atan2(Math.sin(want - cur), Math.cos(want - cur)); return cur + clamp(d, -rate * dt, rate * dt); }
const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3();
function moveRobot(tx, tz, speed, dt, rate = 3) {
  const dx = tx - robot.position.x, dz = tz - robot.position.z, d = Math.hypot(dx, dz);
  rState.heading = turnTo(rState.heading, Math.atan2(dx, dz), rate, dt);
  const turnPenalty = Math.abs(Math.atan2(Math.sin(Math.atan2(dx, dz) - rState.heading), Math.cos(Math.atan2(dx, dz) - rState.heading)));
  const sp = Math.min(speed * (1 - clamp(turnPenalty / 1.2, 0, 0.8)), d / Math.max(dt, 0.001));
  rState.speed = lerp(rState.speed, sp, clamp(dt * 3, 0, 1));
  robot.position.x += Math.sin(rState.heading) * rState.speed * dt; robot.position.z += Math.cos(rState.heading) * rState.speed * dt;
  return d;
}
function cradleWorld(out) { rb.marker.getWorldPosition(out); return out; }
function updateMission(dt, t) {
  M.t += dt;
  const v = M.victim, vp = v ? v.g.position : null;
  switch (M.state) {
    case 'IDLE': if (S.auto && M.t > 7) trigger(); break;
    case 'DETECT': if (M.t > 2.8) { rState.lit = true; M.startDist = Math.hypot(vp.x - robot.position.x, vp.z - robot.position.z); setState('DISPATCH'); log('RESCUE-1 launched, autonomous route computed', 'ok'); } M.prog = M.t / 2.8 * 10; break;
    case 'DISPATCH': {
      const ux = vp.x - robot.position.x, uz = vp.z - robot.position.z, d = Math.hypot(ux, uz);
      const stop = 7; const k = (d - stop) / d;
      const dd = moveRobot(robot.position.x + ux * k, robot.position.z + uz * k, S.speed, dt, 2.5);
      M.prog = 10 + 40 * clamp(1 - (d - 3) / M.startDist, 0, 1);
      if (d < 8) { setState('APPROACH'); log('Victim in range, deploying rescue cradle', 'ok'); }
      break; }
    case 'APPROACH': {
      const fx = Math.sin(rState.heading), fz = Math.cos(rState.heading);
      rState.heading = turnTo(rState.heading, Math.atan2(vp.x - robot.position.x, vp.z - robot.position.z), 2, dt);
      const tx = vp.x - fx * 3.4, tz = vp.z - fz * 3.4;
      const d = moveRobot(tx, tz, 5, dt, 2);
      rState.cradle = lerp(rState.cradle, 1, clamp(dt * 1.2, 0, 1));
      M.prog = 50 + 10 * clamp(M.t / 3, 0, 1);
      if ((d < 0.6 && rState.cradle > 0.9) || M.t > 9) { setState('LIFT'); log('Victim aligned, lifting', 'ok'); }
      break; }
    case 'LIFT': {
      rState.speed = lerp(rState.speed, 0, dt * 3); robot.position.x += Math.sin(rState.heading) * rState.speed * dt; robot.position.z += Math.cos(rState.heading) * rState.speed * dt;
      const k = smoothstep(M.t, 0.8, 2.6);
      if (v.mode === 'drown') { v.carryFrom = vp.clone(); }
      cradleWorld(tmp); const fx = Math.sin(rState.heading), fz = Math.cos(rState.heading);
      const tgt = tmp2.set(tmp.x + fx * 0.85, tmp.y + 0.14, tmp.z + fz * 0.85);
      if (k > 0) { v.mode = 'carried'; vp.lerpVectors(v.carryFrom, tgt, k); v.g.rotation.set(-Math.PI / 2 * k, rState.heading, 0); if (k > 0.05) { for (const l of [v.armL, v.armR]) l.rotation.set(0, 0, 0); } }
      if (M.t > 2.6) rState.cradle = lerp(rState.cradle, 0.0, clamp(dt * 1.6, 0, 1));
      M.prog = 60 + 15 * clamp(M.t / 4, 0, 1);
      if (M.t > 4.2) { setState('RETURN'); log('Victim secured, heading to shore', 'ok'); CAMS[M.cam].lock = null; beacon.material.color.set(0x35ff9a); ring.material.color.set(0x35ff9a); }
      break; }
    case 'RETURN': {
      const d = moveRobot(STRETCH.x - 1.2, STRETCH.z - 4.2, S.speed * 0.85, dt, 2.5);
      M.prog = 75 + 20 * clamp(1 - d / 40, 0, 1);
      if (d < 1) { setState('DELIVER'); log('Arrived at medic point', 'ok'); v.dp = vp.clone(); }
      rState.heading = turnTo(rState.heading, Math.atan2(STRETCH.x - robot.position.x, STRETCH.z - robot.position.z), 1, dt * 0.0 + dt * (d < 6 ? 1 : 0));
      break; }
    case 'DELIVER': {
      rState.speed = lerp(rState.speed, 0, dt * 4); rState.cradle = lerp(rState.cradle, 0.35, clamp(dt, 0, 1));
      const k = smoothstep(M.t, 0.3, 2.6);
      const tgt = tmp2.set(STRETCH.x + 0.9, gh(13, 12) + 0.64, STRETCH.z);
      vp.lerpVectors(v.dp, tgt, k); v.g.rotation.set(-Math.PI / 2, lerp(rState.heading, Math.PI / 2, k), 0);
      M.prog = 95 + 5 * clamp(M.t / 3, 0, 1);
      if (M.t > 3.4) { v.mode = 'rest'; M.last = v; M.rescued++; rState.cradle = 0; setState('HOME'); log('Victim handed over, breathing normally. MISSION COMPLETE', 'ok'); beacon.visible = ring.visible = false; beacon.material.color.set(0xff2030); ring.material.color.set(0xff2030); M.prog = 100; M.victim = null; }
      break; }
    case 'HOME': {
      const d = moveRobot(HOME.x, HOME.z, S.speed * 0.6, dt, 2.5);
      if (d < 3) rState.heading = turnTo(rState.heading, Math.PI, 2, dt);
      if (d < 0.2) { rState.lit = false; rState.speed = 0; setState('IDLE'); }
      break; }
  }
}

/* ---------- robot / people update ---------- */
let sprayT = 0;
function updateRobot(dt, t) {
  const x = robot.position.x, z = robot.position.z, g = gh(x, z);
  const inWater = g < -0.15;
  const wy = wave(x, z, t) + 0.28;
  const targetY = inWater ? wy : g + 0.5;
  robot.position.y = lerp(robot.position.y, Math.max(targetY, inWater ? wy : targetY), clamp(dt * 8, 0, 1));
  const f = 2.2, wf = wave(x + Math.sin(rState.heading) * f, z + Math.cos(rState.heading) * f, t) - wave(x - Math.sin(rState.heading) * f, z - Math.cos(rState.heading) * f, t);
  const gf = gh(x + Math.sin(rState.heading) * f, z + Math.cos(rState.heading) * f) - gh(x - Math.sin(rState.heading) * f, z - Math.cos(rState.heading) * f);
  const pitch = -Math.atan((inWater ? wf : gf) / (2 * f));
  robot.rotation.set(lerp(robot.rotation.x, pitch + (inWater ? Math.sin(t * 2) * 0.01 : 0), clamp(dt * 6, 0, 1)), rState.heading, Math.sin(t * 1.3) * (inWater ? 0.02 : 0), 'YXZ');
  rb.pivot.rotation.x = rState.cradle * 0.55; rb.plat.rotation.x = -rState.cradle * 0.55;
  rb.wheels.forEach((w) => (w.rotation.x += rState.speed * dt * (inWater ? 0.4 : 2)));
  const on = rState.lit, fl = Math.floor(t * 6) % 2;
  rb.bar1.material.emissiveIntensity = on && fl ? 6 : 0.2; rb.bar2.material.emissiveIntensity = on && !fl ? 6 : 0.2;
  rb.flames.forEach((f2) => { f2.visible = inWater; f2.scale.set(1, 0.5 + Math.min(rState.speed / 10, 1.5) + Math.random() * 0.2, 1); f2.material.opacity = 0.35 + Math.min(rState.speed / 20, 0.5); });
  if (inWater && rState.speed > 1.5) {
    const fx = Math.sin(rState.heading), fz = Math.cos(rState.heading), n = Math.ceil(rState.speed / 5);
    emit(x - fx * 3 + rnd(-0.6, 0.6), 0.2, z - fz * 3, -fx * 2, 1.5 + rState.speed * 0.15, -fz * 2, n, 1.5);
    emit(x + fx * 2.2 + 1.2, 0.1, z + fz * 2.2, fz * 3, 1.2, -fx * 3, 1, 0.8); emit(x + fx * 2.2 - 1.2, 0.1, z + fz * 2.2, -fz * 3, 1.2, fx * 3, 1, 0.8);
  }
  if (!inWater && rState.speed > 2) emit(x - Math.sin(rState.heading) * 2, g + 0.2, z - Math.cos(rState.heading) * 2, 0, 0.5, 0, 1, 0.6);
  rbDist += rState.speed * dt;
}
function updatePeople(dt, t) {
  for (const p of people) {
    const g = p.g, pos = g.position; p.ph += dt * 4 * p.speed;
    switch (p.mode) {
      case 'walk': {
        const dx = p.target.x - pos.x, dz = p.target.z - pos.z, d = Math.hypot(dx, dz);
        if (d < 1) newTarget(p); else { pos.x += (dx / d) * p.speed * dt; pos.z += (dz / d) * p.speed * dt; g.rotation.y = turnTo(g.rotation.y, Math.atan2(dx, dz), 5, dt); }
        pos.y = gh(pos.x, pos.z); const s = Math.sin(p.ph) * 0.7; p.armL.rotation.x = s; p.armR.rotation.x = -s; p.legL.rotation.x = -s; p.legR.rotation.x = s; break; }
      case 'swim': {
        const dx = p.target.x - pos.x, dz = p.target.z - pos.z, d = Math.hypot(dx, dz);
        if (d < 1) newTarget(p); else { pos.x += (dx / d) * 0.8 * dt; pos.z += (dz / d) * 0.8 * dt; g.rotation.y = turnTo(g.rotation.y, Math.atan2(dx, dz), 2, dt); }
        pos.y = wave(pos.x, pos.z, t) - 0.12; p.armL.rotation.x = -2.2 + Math.sin(p.ph) * 1; p.armR.rotation.x = -2.2 + Math.cos(p.ph) * 1; p.legL.rotation.x = Math.sin(p.ph * 2) * 0.4; p.legR.rotation.x = -Math.sin(p.ph * 2) * 0.4; break; }
      case 'drown': {
        const dive = Math.max(0, Math.sin(t * 0.8)) * 0.75;
        pos.x += Math.sin(t * 0.3) * 0.1 * dt; pos.z += 0.05 * dt;
        pos.y = wave(pos.x, pos.z, t) - 1.12 + Math.sin(t * 2.1) * 0.12 - dive;
        p.armL.rotation.z = -(2.4 + Math.sin(t * 9) * 0.5); p.armR.rotation.z = 2.4 + Math.sin(t * 8 + 1) * 0.5; p.armL.rotation.x = Math.sin(t * 7) * 0.5; p.armR.rotation.x = Math.cos(t * 6) * 0.5;
        g.rotation.y += dt * 0.8; g.rotation.x = Math.sin(t * 1.5) * 0.15;
        p.splash -= dt; if (p.splash <= 0) { p.splash = 0.12; emit(pos.x + rnd(-0.5, 0.5), 0.1, pos.z + rnd(-0.5, 0.5), 0, 2.5, 0, 2, 1); }
        beacon.position.set(pos.x, 20, pos.z); ring.position.set(pos.x, 0.15, pos.z); ring.scale.setScalar(1 + (t % 1.2) * 1.2); ring.material.opacity = 0.9 - (t % 1.2) / 1.5; break; }
      case 'carried': beacon.position.set(pos.x, 20, pos.z); ring.position.set(pos.x, pos.y, pos.z); break;
      case 'medic': g.position.y = gh(pos.x, pos.z) + Math.abs(Math.sin(t * 1.5 + pos.x)) * 0.02; break;
    }
  }
}

/* ---------- cameras ---------- */
const look = new THREE.Vector3(0, 2, -5), camGoal = new THREE.Vector3(), lookGoal = new THREE.Vector3();
let cineT = 0;
function aimCams(t, dt) {
  CAMS.forEach((c, i) => {
    let yaw, pitch = -0.2;
    if (c.lock) { const p = c.lock.g.position; const dx = p.x - c.pos.x, dz = p.z - c.pos.z; yaw = Math.atan2(-dx, -dz); pitch = Math.atan2(p.y - c.pos.y, Math.hypot(dx, dz)); c.cone.material.color.set(0xff3050); c.cone.material.opacity = 0.07; c.led.material.color.set(0xff2030); }
    else { yaw = Math.sin(t * 0.5 + c.base) * 0.7; c.cone.material.color.set(0x35ff9a); c.cone.material.opacity = 0.05; c.led.material.color.set(Math.floor(t * 2) % 2 ? 0x00ff66 : 0x004418); }
    c.head.rotation.y = turnTo(c.head.rotation.y, yaw, 3, dt); c.head.rotation.x = lerp(c.head.rotation.x, pitch, clamp(dt * 4, 0, 1));
  });
}
function updateCamera(dt) {
  const rp = robot.position, fx = Math.sin(rState.heading), fz = Math.cos(rState.heading), v = M.victim;
  const mode = S.view;
  controls.enabled = mode === 'orbit';
  if (mode === 'orbit') { controls.update(); return; }
  let key = mode;
  if (mode === 'cine') {
    cineT += dt;
    const st = M.state;
    if (st === 'IDLE') key = 'idle'; else if (st === 'DETECT') key = 'detect'; else if (st === 'DISPATCH') key = 'chase'; else if (st === 'APPROACH' || st === 'LIFT') key = 'close'; else if (st === 'RETURN') key = 'aerial'; else if (st === 'DELIVER') key = 'deliver'; else key = 'idle';
  }
  switch (key) {
    case 'idle': { const a = cineT * 0.08; camGoal.set(Math.sin(a) * 75, 22 + Math.sin(a * 1.7) * 6, Math.cos(a) * 30 + 22); lookGoal.set(0, 1, -2); break; }
    case 'detect': { const c = CAMS[M.cam].pos, p = v ? v.g.position : rp; camGoal.set(c.x + 3, c.y + 1.5, c.z + 4); lookGoal.copy(p); break; }
    case 'chase': camGoal.set(rp.x - fx * 13 + fz * 5, rp.y + 5.5, rp.z - fz * 13 - fx * 5); lookGoal.set(rp.x + fx * 8, rp.y + 0.5, rp.z + fz * 8); break;
    case 'close': camGoal.set(rp.x + fz * 7 + fx * 3, rp.y + 2.6, rp.z - fx * 7 + fz * 3); lookGoal.set(rp.x + fx * 3.5, rp.y + 0.3, rp.z + fz * 3.5); break;
    case 'aerial': camGoal.set(rp.x - fx * 12 - fz * 12, rp.y + 18, rp.z - fz * 12 + fx * 12); lookGoal.set(rp.x + fx * 6, rp.y, rp.z + fz * 6); break;
    case 'deliver': camGoal.set(STRETCH.x - 8, 4.5, STRETCH.z + 9); lookGoal.set(STRETCH.x, 1, STRETCH.z); break;
    case 'top': camGoal.set(0, 150, 14); lookGoal.set(0, 0, -6); break;
    case 'pov': { const c = CAMS[S.povCam ?? (v ? M.cam : 1)]; camGoal.copy(c.pos); camGoal.y += 0.2; const dir = tmp.set(0, 0, -1).applyEuler(new THREE.Euler(c.head.rotation.x, c.head.rotation.y, 0, 'YXZ')); lookGoal.copy(camGoal).addScaledVector(dir, 30); break; }
  }
  const k = key === 'pov' ? 1 : clamp(dt * (key === 'chase' ? 3 : 1.6), 0, 1);
  camera.position.lerp(camGoal, k); look.lerp(lookGoal, key === 'pov' ? 1 : clamp(dt * 3, 0, 1)); camera.lookAt(look);
  camera.fov = key === 'pov' ? 70 : 55; camera.updateProjectionMatrix();
}

/* ---------- overlay ---------- */
const v3 = new THREE.Vector3();
function drawOverlay(t) {
  const W = ov.width = innerWidth * Math.min(devicePixelRatio, 2), H = ov.height = innerHeight * Math.min(devicePixelRatio, 2); const sc = W / innerWidth;
  octx.clearRect(0, 0, W, H); octx.lineWidth = 2 * sc; octx.font = `${11 * sc}px ui-monospace,Menlo,monospace`;
  if (S.overlay) {
    let n = 0;
    for (const p of people) {
      if (p.mode === 'medic') continue;
      const pos = p.g.position; let cy, hw, hh;
      if (p.mode === 'walk') { cy = pos.y + 0.9; hw = 0.45; hh = 0.95; } else if (p.mode === 'sun' || p.mode === 'rest') { cy = pos.y + 0.2; hw = 1; hh = 0.4; }
      else if (p.mode === 'carried') { cy = pos.y + 0.3; hw = 1; hh = 0.5; } else { cy = Math.max(pos.y + 1.2, 0.3); hw = 0.8; hh = 0.55; }
      v3.set(pos.x, cy, pos.z).project(camera); if (v3.z > 1 || Math.abs(v3.x) > 1.1 || Math.abs(v3.y) > 1.1) continue;
      const dist = camera.position.distanceTo(pos); if (dist > 130) continue; n++;
      const ppm = (H / 2) / (Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * dist), w = hw * 2 * ppm, h = hh * 2 * ppm, x = (v3.x * 0.5 + 0.5) * W - w / 2, y = (-v3.y * 0.5 + 0.5) * H - h / 2;
      const bad = p.mode === 'drown' || p.mode === 'carried'; const blink = Math.floor(t * 4) % 2;
      octx.strokeStyle = bad ? (p.mode === 'carried' ? '#35ff9a' : blink ? '#ff2a45' : '#ff9aa6') : '#35ff9a'; octx.lineWidth = (bad ? 3 : 1.5) * sc;
      if (!bad && Math.max(w, h) < 5 * sc) continue;
      octx.strokeRect(x, y, w, h);
      if (bad || dist < 45) { const lab = p.mode === 'drown' ? 'DROWNING 0.97' : p.mode === 'carried' ? 'RESCUED' : `PERSON 0.${88 + (Math.floor(p.ph * 3) % 10)}`; octx.fillStyle = octx.strokeStyle; octx.fillRect(x, y - 14 * sc, octx.measureText(lab).width + 8 * sc, 14 * sc); octx.fillStyle = '#04120a'; octx.fillText(lab, x + 4 * sc, y - 3 * sc); }
    }
    $('cnt').textContent = people.filter((p) => p.mode !== 'medic').length;
  }
  // minimap
  const mw = mm.width, mh = mm.height; mctx.clearRect(0, 0, mw, mh);
  const X = (x) => (x + 75) / 150 * mw, Z = (z) => (z + 45) / 90 * mh; // z up=sea
  mctx.fillStyle = '#0b4d6b'; mctx.fillRect(0, 0, mw, Z(-1.5)); mctx.fillStyle = '#7d6e4f'; mctx.fillRect(0, Z(-1.5), mw, mh);
  mctx.strokeStyle = 'rgba(0,255,160,0.15)'; for (let i = 1; i < 6; i++) { mctx.beginPath(); mctx.moveTo(i * mw / 6, 0); mctx.lineTo(i * mw / 6, mh); mctx.stroke(); }
  const sw = (t * 1.6) % (Math.PI * 2); mctx.fillStyle = 'rgba(0,255,160,0.1)'; CAMS.forEach((c) => { const y = c.head.rotation.y; mctx.beginPath(); mctx.moveTo(X(c.pos.x), Z(10)); mctx.arc(X(c.pos.x), Z(10), 55, -Math.PI / 2 + y - 0.5 + Math.PI, -Math.PI / 2 + y + 0.5 + Math.PI); mctx.closePath(); mctx.fill(); });
  for (const p of people) { const q = p.g.position; mctx.fillStyle = p.mode === 'drown' ? '#ff2a45' : p.mode === 'medic' ? '#ff9a00' : '#7bffc4'; mctx.fillRect(X(q.x) - 1.5, Z(q.z) - 1.5, 3, 3); if (p.mode === 'drown') { mctx.strokeStyle = '#ff2a45'; mctx.beginPath(); mctx.arc(X(q.x), Z(q.z), 5 + (t % 1) * 8, 0, 7); mctx.stroke(); } }
  CAMS.forEach((c) => { mctx.fillStyle = '#fff'; mctx.fillRect(X(c.pos.x) - 3, Z(10) - 3, 6, 6); });
  mctx.fillStyle = '#00e0ff'; mctx.beginPath(); mctx.arc(X(robot.position.x), Z(robot.position.z), 4.5, 0, 7); mctx.fill();
}
function updateHud() {
  $('bar').style.width = M.prog + '%'; $('pct').textContent = Math.round(M.prog) + '%';
  $('spd').textContent = (rState.speed * 3.6).toFixed(0) + ' km/h';
  const v = M.victim; const d = v ? Math.hypot(v.g.position.x - robot.position.x, v.g.position.z - robot.position.z) : 0;
  $('dst').textContent = v && M.state !== 'IDLE' ? d.toFixed(0) + ' m' : '--';
  $('eta').textContent = v && ['DISPATCH', 'APPROACH'].includes(M.state) ? Math.max(1, d / Math.max(rState.speed, 4)).toFixed(0) + ' s' : '--';
  $('resc').textContent = M.rescued; $('wv').textContent = (S.waveH * 0.38 * 3).toFixed(1) + ' m';
  $('wx').textContent = S.storm ? 'STORM' : 'CLEAR';
}

/* ---------- loop ---------- */
let last = performance.now(), fpsA = 60, envTimer = 0, time = 0;
function step(dt) {
  if (S.slow) dt *= 0.25;
  S.waveH = lerp(S.waveH, S.waveTarget, clamp(dt, 0, 1)); time += dt; clock += dt;
  updateWater(time); foam.material.opacity = 0.35 + Math.sin(time * 1.2) * 0.15; foam.position.z = -1.5 + Math.sin(time * 0.9) * 0.6;
  updateMission(dt, time); updateRobot(dt, time); updatePeople(dt, time); aimCams(time, dt); updateParticles(dt);
  if (M.state === 'IDLE' && S.pendingCrowd != null) { createCrowd(S.pendingCrowd); S.pendingCrowd = null; }
  const l1 = Math.floor(time * 4) % 2; amb.userData.l1.material.emissiveIntensity = l1 ? 4 : 0.2; amb.userData.l2.material.emissiveIntensity = l1 ? 0.2 : 4;
  lamps.forEach((l) => l.userData.gl && (l.userData.gl.material.opacity = nightF * 0.9));
  if (S.storm) {
    rain.visible = true; const a = rainG.attributes.position.array;
    for (let i = 0; i < NR; i++) { const o = i * 6; a[o + 1] -= 55 * dt; a[o + 4] -= 55 * dt; a[o] -= 6 * dt; a[o + 3] -= 6 * dt; if (a[o + 1] < 0) { const y = rnd(40, 60), x = camera.position.x + rnd(-100, 100), z = camera.position.z + rnd(-100, 60); a.set([x, y, z, x - 0.12, y - 1.2, z], o); } }
    rainG.attributes.position.needsUpdate = true;
    if (Math.random() < dt * 0.15) S.flash = 1; S.flash = Math.max(0, S.flash - dt * 4); hemi.intensity += S.flash * 4;
  } else rain.visible = false;
  envTimer += dt; if (envT > 0 && envTimer > 0.4) { envT = 0; envTimer = 0; updateEnv(); }
}
function frame() {
  const now = performance.now(); let dt = Math.min((now - last) / 1000, 0.05); last = now; fpsA = lerp(fpsA, 1 / Math.max(dt, 0.001), 0.05);
  step(dt); updateCamera(dt); renderer.render(scene, camera); drawOverlay(time); updateHud(); $('fps').textContent = fpsA.toFixed(0);
  requestAnimationFrame(frame);
}

/* ---------- UI ---------- */
function setView(v) { S.view = v; document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === v)); if (v === 'orbit') { controls.target.set(0, 2, -5); } }
document.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => setView(b.dataset.view)));
document.querySelectorAll('[data-time]').forEach((b) => (b.onclick = () => { setSun(+b.dataset.time); $('tod').value = b.dataset.time; }));
$('tod').oninput = (e) => setSun(+e.target.value);
$('wave').oninput = (e) => (S.waveTarget = +e.target.value);
$('crowd').oninput = (e) => { S.pendingCrowd = +e.target.value; $('crowdv').textContent = e.target.value; };
$('speed').oninput = (e) => (S.speed = +e.target.value);
$('auto').onchange = (e) => (S.auto = e.target.checked);
$('aiov').onchange = (e) => { S.overlay = e.target.checked; };
$('slow').onchange = (e) => (S.slow = e.target.checked);
$('storm').onchange = (e) => { S.storm = e.target.checked; if (S.storm) S.waveTarget = Math.max(S.waveTarget, 2.4); else S.waveTarget = +$('wave').value; $('wave').value = S.waveTarget; setSun(S.elev); };
$('go').onclick = trigger;
if (innerWidth < 700) document.body.classList.add('mob');
$('hide').onclick = () => document.body.classList.toggle(innerWidth < 700 ? 'showctl' : 'min');
addEventListener('keydown', (e) => { const m = { 1: 'cine', 2: 'orbit', 3: 'chase', 4: 'pov', 5: 'top', 6: 'close' }; if (m[e.key]) setView(m[e.key]); if (e.code === 'Space') { e.preventDefault(); trigger(); } });
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });

createCrowd(S.crowd); setSun(S.elev); updateEnv(); updateWater(0);
log('System online. 4 AI cameras scanning the beach', 'ok');
window.__sim = { S, M, step, trigger, setView, setSun, render: () => { updateCamera(0.016); renderer.render(scene, camera); drawOverlay(time); updateHud(); }, robot, people, camera };
frame();
