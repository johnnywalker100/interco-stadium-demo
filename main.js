/* ============================================================
   INTER.CO STADIUM × TERRACOVER — interactive venue demo
   Axes: x = pitch length (goals at ±52.5), z = pitch width.
   The Wall (north) at -x · stage end (south) at +x.
   Bowl is a single chamfered ring — 8 segments per row, so
   stands meet seamlessly at the corners (no colliding parts).
   ============================================================ */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';

// ---------- tiny seeded RNG so layouts are stable ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20260825);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const backOut = (t) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
const fmt = new Intl.NumberFormat('en-US');

// ---------- device profile ----------
// phones/small tablets get a lighter build: lower render scale, smaller
// shadow map, half the crowd. IS_TOUCH alone tunes input, not quality.
const IS_TOUCH = window.matchMedia('(pointer: coarse)').matches;
const IS_MOBILE = IS_TOUCH && Math.min(window.screen.width, window.screen.height) <= 820;

// ============================================================
// Renderer / scene / camera
// ============================================================
const canvas = document.getElementById('scene');
// logarithmic depth: the city spans >1km, and a linear depth buffer
// z-fights the layered ground planes when zoomed far out
const renderer = new THREE.WebGLRenderer({
  canvas, antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance',
});
let pixelRatio = Math.min(window.devicePixelRatio || 1, IS_MOBILE ? 1.5 : 2);
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = IS_MOBILE ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
// every shadow caster is static: re-render the shadow map only while the
// sun is moving or a kit is popping in, not every frame
renderer.shadowMap.autoUpdate = false;
let shadowFrames = 4;
function dirtyShadows(n = 2) { shadowFrames = Math.max(shadowFrames, n); }

const scene = new THREE.Scene();
scene.background = new THREE.Color('#9db8dc');
scene.fog = new THREE.Fog('#9db8dc', 520, 1280);

const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.5, 2400);
camera.position.set(150, 158, 144);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.maxPolarAngle = Math.PI * 0.494;
controls.minDistance = 22;
controls.maxDistance = 560;
controls.target.set(0, 4, 0);
if (IS_TOUCH) {
  controls.enablePan = false; // two fingers = pinch zoom only; camera chips re-frame
  controls.rotateSpeed = 0.8;
}

// ============================================================
// Lights + day/night rig
// ============================================================
const hemi = new THREE.HemisphereLight('#cfe0ff', '#3d2f52', 0.85);
scene.add(hemi);

const sun = new THREE.DirectionalLight('#fff2d9', 2.6);
sun.position.set(140, 180, 80);
sun.castShadow = true;
sun.shadow.mapSize.set(IS_MOBILE ? 1024 : 2048, IS_MOBILE ? 1024 : 2048);
sun.shadow.camera.left = -230; sun.shadow.camera.right = 230;
sun.shadow.camera.top = 230; sun.shadow.camera.bottom = -230;
sun.shadow.camera.far = 600;
sun.shadow.bias = -0.0004;
scene.add(sun);

// stadium floodlights — narrow cones aimed at the near half of the floor so
// they pool on the pitch instead of washing the roof white
const floodRig = [];
[[-55, -40], [-55, 40], [55, -40], [55, 40]].forEach(([x, z]) => {
  const s = new THREE.SpotLight('#e8ecff', 0, 165, 0.42, 0.5, 1.4);
  s.position.set(x, 46, z);
  s.target.position.set(x * 0.22, 0, z * 0.22);
  scene.add(s, s.target);
  floodRig.push(s);
});

// stage spots (concert only)
const stageSpots = [];
[['#e9b23d', -14], ['#8b5cf6', 14]].forEach(([c, z]) => {
  const s = new THREE.SpotLight(c, 0, 130, 0.45, 0.6, 1.1);
  s.position.set(38, 16, z);
  s.target.position.set(-10, 0, z * 0.5);
  scene.add(s, s.target);
  stageSpots.push(s);
});

const DAY = { sky: new THREE.Color('#3fa0c4'), hemi: 0.85, sun: 2.6, sunColor: new THREE.Color('#fff2d9'), sunPos: new THREE.Vector3(140, 180, 80), exposure: 1.05 };
const NIGHT = { sky: new THREE.Color('#0c081a'), hemi: 0.22, sun: 0.14, sunColor: new THREE.Color('#9db4ff'), sunPos: new THREE.Vector3(-80, 60, -140), exposure: 1.15 };
const HEMI_GROUND_DAY = new THREE.Color('#7fb56a');
const HEMI_GROUND_NIGHT = new THREE.Color('#3d2f52');
let nightMix = 0;        // current blended value
let nightTarget = 0;     // where we're heading
let nightOverride = null; // manual sun-button override

// materials whose base color swaps between a daylight and a night palette —
// daytime must read as actual daylight, not a permanently dark city
const blendMats = [];
function dayNight(mat, dayHex, nightHex) {
  blendMats.push({ m: mat, d: new THREE.Color(dayHex), nt: new THREE.Color(nightHex) });
  return mat;
}

// ============================================================
// Canvas texture helpers
// ============================================================
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

// ---- pitch (20 px per metre) ----
function drawPitch(ctx, W, H) {
  const PX = 20, L = 105, Wd = 68;
  ctx.fillStyle = '#38793f';
  ctx.fillRect(0, 0, W, H);
  const stripes = 14, sw = W / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect(i * sw, 0, sw, H);
  }
  const rg = ctx.createRadialGradient(W / 2, H / 2, 60, W / 2, H / 2, W * 0.62);
  rg.addColorStop(0, 'rgba(0,0,0,0)');
  rg.addColorStop(1, 'rgba(0,0,0,0.16)');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 3;
  const m = (v) => v * PX;
  ctx.strokeRect(m(0) + 1.5, m(0) + 1.5, m(L) - 3, m(Wd) - 3);
  ctx.beginPath(); ctx.moveTo(m(L / 2), 0); ctx.lineTo(m(L / 2), H); ctx.stroke();
  ctx.beginPath(); ctx.arc(m(L / 2), m(Wd / 2), m(9.15), 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(m(L / 2), m(Wd / 2), 4, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
  for (const end of [0, 1]) {
    const dir = end ? -1 : 1;
    const x0 = end ? m(L) : 0;
    const bx = (d) => x0 + dir * m(d);
    ctx.strokeRect(Math.min(bx(0), bx(16.5)), m(Wd / 2 - 20.16), m(16.5), m(40.32));
    ctx.strokeRect(Math.min(bx(0), bx(5.5)), m(Wd / 2 - 9.16), m(5.5), m(18.32));
    ctx.beginPath(); ctx.arc(bx(11), m(Wd / 2), 4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath();
    ctx.arc(bx(11), m(Wd / 2), m(9.15), end ? Math.PI * 0.7 : -Math.PI * 0.3, end ? Math.PI * 1.3 : Math.PI * 0.3);
    ctx.stroke();
  }
}
const [pitchCv, pitchCtx] = makeCanvas(2100, 1360);
drawPitch(pitchCtx, 2100, 1360);
const pitchTex = new THREE.CanvasTexture(pitchCv);
pitchTex.colorSpace = THREE.SRGBColorSpace;
pitchTex.anisotropy = IS_MOBILE ? 4 : 8;

// ---- ad board ribbon ----
function drawBoards(ctx, W, H) {
  ctx.fillStyle = '#2a1547';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#e9b23d';
  ctx.font = `700 ${H * 0.44}px Archivo, Arial, sans-serif`;
  ctx.textBaseline = 'middle';
  const msg = 'TERRACOVER   ◆   INTER.CO STADIUM   ◆   BEYOND MATCH DAY   ◆   ORLANDO   ◆   ';
  let x = 8;
  while (x < W) {
    ctx.fillText(msg, x, H / 2 + 2);
    x += ctx.measureText(msg).width;
  }
  ctx.fillStyle = 'rgba(233,178,61,0.5)';
  ctx.fillRect(0, 0, W, 4);
  ctx.fillRect(0, H - 4, W, 4);
}
const [boardCv, boardCtx] = makeCanvas(2048, 96);
drawBoards(boardCtx, 2048, 96);
const boardTex = new THREE.CanvasTexture(boardCv);
boardTex.colorSpace = THREE.SRGBColorSpace;
boardTex.wrapS = THREE.RepeatWrapping;

// ---- The Wall banner ----
function drawWallBanner(ctx, W, H) {
  ctx.fillStyle = '#1d0f38';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#e9b23d';
  ctx.lineWidth = 10;
  ctx.strokeRect(14, 14, W - 28, H - 28);
  ctx.fillStyle = '#f3ede2';
  ctx.textAlign = 'center';
  ctx.font = `900 ${H * 0.42}px Archivo, Arial, sans-serif`;
  ctx.fillText('THE WALL', W / 2, H * 0.52);
  ctx.fillStyle = '#e9b23d';
  ctx.font = `600 ${H * 0.11}px "IBM Plex Mono", monospace`;
  ctx.fillText('SAFE STANDING · NORTH END · EST. 2017', W / 2, H * 0.76);
}
const [wallCv, wallCtx] = makeCanvas(1024, 256);
drawWallBanner(wallCtx, 1024, 256);
const wallTex = new THREE.CanvasTexture(wallCv);
wallTex.colorSpace = THREE.SRGBColorSpace;

// ---- LED stage backdrop ----
function drawLED(ctx, W, H) {
  const g = ctx.createLinearGradient(0, H, W, 0);
  g.addColorStop(0, '#31135e');
  g.addColorStop(0.5, '#7a2ea0');
  g.addColorStop(0.82, '#e9b23d');
  g.addColorStop(1, '#ffd06b');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(10,5,20,0.85)';
  ctx.textAlign = 'center';
  ctx.font = `900 ${H * 0.3}px Archivo, Arial, sans-serif`;
  ctx.fillText('ORLANDO', W / 2, H * 0.45);
  ctx.font = `900 ${H * 0.18}px Archivo, Arial, sans-serif`;
  ctx.fillText('NIGHTS', W / 2, H * 0.68);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  for (let y = 0; y < H; y += 6) ctx.fillRect(0, y, W, 2);
}
const [ledCv, ledCtx] = makeCanvas(1024, 512);
drawLED(ledCtx, 1024, 512);
const ledTex = new THREE.CanvasTexture(ledCv);
ledTex.colorSpace = THREE.SRGBColorSpace;

if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => {
    drawBoards(boardCtx, 2048, 96); boardTex.needsUpdate = true;
    drawWallBanner(wallCtx, 1024, 256); wallTex.needsUpdate = true;
    drawLED(ledCtx, 1024, 512); ledTex.needsUpdate = true;
  });
}

// ============================================================
// Ground / pitch / boards / goals
// ============================================================
const world = new THREE.Group();
scene.add(world);
const dummy = new THREE.Object3D();
dummy.rotation.order = 'YXZ';

const horizon = new THREE.Mesh(
  new THREE.CircleGeometry(1400, 48),
  dayNight(new THREE.MeshStandardMaterial({ roughness: 1 }), '#79ae5f', '#191527')
);
horizon.rotation.x = -Math.PI / 2;
horizon.position.y = -0.08;
world.add(horizon);

const pitch = new THREE.Mesh(
  new THREE.PlaneGeometry(105, 68),
  new THREE.MeshStandardMaterial({ map: pitchTex, roughness: 0.9 })
);
pitch.rotation.x = -Math.PI / 2;
pitch.position.y = 0.08;
pitch.receiveShadow = true;
world.add(pitch);

// ad boards
const boardMatBase = new THREE.MeshStandardMaterial({ map: boardTex, roughness: 0.6, emissive: '#3a2a10', emissiveIntensity: 0.15 });
function addBoard(len, x, z, rotY) {
  const mat = boardMatBase.clone();
  mat.map = boardTex.clone();
  mat.map.repeat.set(len / 34, 1);
  mat.map.needsUpdate = true;
  const b = new THREE.Mesh(new THREE.BoxGeometry(len, 1.1, 0.25), mat);
  b.position.set(x, 0.55, z);
  b.rotation.y = rotY;
  world.add(b);
}
addBoard(108, 0, 36.6, 0);
addBoard(108, 0, -36.6, Math.PI);
addBoard(72, 55.4, 0, -Math.PI / 2);
addBoard(72, -55.4, 0, Math.PI / 2);

// goals + corner flags (match-day only)
const matchKit = new THREE.Group();
world.add(matchKit);
const goalMat = new THREE.MeshStandardMaterial({ color: '#f8f8f8', roughness: 0.4 });
const netMat = new THREE.MeshStandardMaterial({ color: '#ffffff', transparent: true, opacity: 0.16, side: THREE.DoubleSide });
function addGoal(xEnd) {
  const g = new THREE.Group();
  const dir = Math.sign(xEnd);
  const post = new THREE.BoxGeometry(0.14, 2.44, 0.14);
  [-3.66, 3.66].forEach((z) => {
    const p = new THREE.Mesh(post, goalMat);
    p.position.set(0, 1.22, z);
    p.castShadow = true;
    g.add(p);
  });
  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 7.46), goalMat);
  bar.position.set(0, 2.44, 0);
  g.add(bar);
  const net = new THREE.Mesh(new THREE.PlaneGeometry(7.32, 2.9), netMat);
  net.position.set(dir * 0.9, 1.1, 0);
  net.rotation.y = Math.PI / 2;
  net.rotation.z = dir * 0.5;
  g.add(net);
  g.position.set(xEnd, 0, 0);
  matchKit.add(g);
}
addGoal(52.5);
addGoal(-52.5);
const flagGeo = new THREE.CylinderGeometry(0.03, 0.03, 1.6, 5);
const flagMat = new THREE.MeshStandardMaterial({ color: '#e9b23d' });
[[52.5, 34], [52.5, -34], [-52.5, 34], [-52.5, -34]].forEach(([x, z]) => {
  const f = new THREE.Mesh(flagGeo, flagMat);
  f.position.set(x, 0.8, z);
  matchKit.add(f);
});

// ============================================================
// Seating bowl — one continuous chamfered ring
// ============================================================
const seatMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85 });
const wallMat = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.9 }), '#d8d5cc', '#221636');
const roofMat = new THREE.MeshStandardMaterial({ color: '#e2e6ea', roughness: 0.5, metalness: 0.08 });   // silver deck
const steelMat = new THREE.MeshStandardMaterial({ color: '#f4f6f8', roughness: 0.4, metalness: 0.15 });  // white truss steel
const colMat = new THREE.MeshStandardMaterial({ color: '#d9dce0', roughness: 0.65 });
const floodMat = new THREE.MeshStandardMaterial({ color: '#dfe6ff', emissive: '#dfe6ff', emissiveIntensity: 0 });

const PURPLE_A = new THREE.Color('#4b2382');
const PURPLE_B = new THREE.Color('#5f2f9e');
const PURPLE_DEEP = new THREE.Color('#37175f');
const GOLD = new THREE.Color('#e9b23d');

// ring: rect half-extents HX (ends) / HZ (sides) with 45° chamfered corners.
// chamfer grows 0.586/step so every ring row steps outward uniformly.
const HX = 60, HZ = 44, CH = 12, BASE_Y = 1.1;
const LOWER = 26, ROW_H = 0.42, ROW_D = 0.78;
const UPPER = 14, UP_H = 0.5, UP_D = 0.72;

function ringSegs(off) {
  const hx = HX + off, hz = HZ + off, c = CH + off * 0.586;
  const segs = [
    { cx: 0, cz: hz, len: 2 * (hx - c), rot: 0 },
    { cx: 0, cz: -hz, len: 2 * (hx - c), rot: Math.PI },
    { cx: hx, cz: 0, len: 2 * (hz - c), rot: Math.PI / 2 },
    { cx: -hx, cz: 0, len: 2 * (hz - c), rot: -Math.PI / 2, north: true },
  ];
  [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([sx, sz]) => {
    segs.push({
      cx: sx * (hx - c / 2), cz: sz * (hz - c / 2),
      len: Math.SQRT2 * c, rot: Math.atan2(sx, sz),
      north: sx < 0, cham: true,
    });
  });
  return segs;
}

const rowSpots = []; // {x,z,len,rot,y} per placed row segment — phone-light source
{
  const totalInstances = LOWER * 8 + UPPER * 5;
  const bowl = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), seatMat, totalInstances);
  const col = new THREE.Color();
  let idx = 0;
  const place = (s, y, h, d, rowIdx, deep) => {
    dummy.position.set(s.cx + Math.sin(s.rot) * d / 2, y + h / 2, s.cz + Math.cos(s.rot) * d / 2);
    dummy.rotation.set(0, s.rot, 0);
    dummy.scale.set(s.len + 0.12, h, d);
    dummy.updateMatrix();
    bowl.setMatrixAt(idx, dummy.matrix);
    col.copy(PURPLE_A).lerp(PURPLE_B, ((rowIdx * 7) % 10) / 10);
    if (deep) col.lerp(PURPLE_DEEP, 0.55);
    if (rowIdx % 13 === 6) col.lerp(GOLD, 0.05);
    bowl.setColorAt(idx, col);
    idx++;
    rowSpots.push({ x: s.cx, z: s.cz, len: s.len, rot: s.rot, y: y + h + 0.55 });
  };
  for (let i = 0; i < LOWER; i++) {
    const off = i * ROW_D, y = BASE_Y + i * ROW_H;
    ringSegs(off).forEach((s) => place(s, y, ROW_H, ROW_D, i, s.north && !s.cham));
  }
  const OFF_U0 = LOWER * ROW_D + 2.4, Y_U0 = BASE_Y + LOWER * ROW_H + 2.2;
  for (let i = 0; i < UPPER; i++) {
    const off = OFF_U0 + i * UP_D, y = Y_U0 + i * UP_H;
    ringSegs(off).forEach((s) => { if (!s.north) place(s, y, UP_H, UP_D, i + LOWER, false); });
  }
  bowl.instanceColor.needsUpdate = true;
  world.add(bowl);
}

const LOWER_TOP_Y = BASE_Y + LOWER * ROW_H;               // ≈ 12.0
const OFF_OUTER = LOWER * ROW_D + 2.4 + UPPER * UP_D;     // ≈ 32.8
const UPPER_TOP_Y = BASE_Y + LOWER * ROW_H + 2.2 + UPPER * UP_H; // ≈ 21.2

// parapet ring + outer wall ring + roof ring + flood strips + columns
{
  const parapet = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), wallMat, 8);
  ringSegs(-0.6).forEach((s, i) => {
    dummy.position.set(s.cx, BASE_Y / 2, s.cz);
    dummy.rotation.set(0, s.rot, 0);
    dummy.scale.set(s.len + 0.3, BASE_Y, 0.5);
    dummy.updateMatrix();
    parapet.setMatrixAt(i, dummy.matrix);
  });
  world.add(parapet);

  const wallH = UPPER_TOP_Y + 3.5;
  const outerWall = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), wallMat, 8);
  ringSegs(OFF_OUTER + 0.8).forEach((s, i) => {
    dummy.position.set(s.cx, wallH / 2, s.cz);
    dummy.rotation.set(0, s.rot, 0);
    dummy.scale.set(s.len + 0.6, wallH, 1.3);
    dummy.updateMatrix();
    outerWall.setMatrixAt(i, dummy.matrix);
  });
  world.add(outerWall);

  // roof — the real Inter&Co canopy: a white cable-stayed truss ring.
  // Sloped silver deck, white ring beams, a picket of outward-leaning
  // masts along the outer edge with stays fanning down to the deck,
  // and clerestory posts floating the canopy above the back wall.
  const ROOF_IN = 6, ROOF_OUT = OFF_OUTER + 4;
  const roofY = UPPER_TOP_Y + 6.6, roofD = ROOF_OUT - ROOF_IN;
  const TILT = 0.1;                                  // outer edge high, inner dips
  const dropIn = Math.sin(TILT) * roofD / 2;
  const roof = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), roofMat, 8);
  const strips = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), floodMat, 8);
  const rBeams = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), steelMat, 16);
  ringSegs((ROOF_IN + ROOF_OUT) / 2).forEach((s, i) => {
    dummy.position.set(s.cx, roofY, s.cz);
    dummy.rotation.set(-TILT, s.rot, 0);
    dummy.scale.set(s.len + 0.4, 0.45, roofD);
    dummy.updateMatrix();
    roof.setMatrixAt(i, dummy.matrix);
  });
  ringSegs(ROOF_IN).forEach((s, i) => {              // inner edge beam + light strip
    dummy.position.set(s.cx, roofY - dropIn, s.cz);
    dummy.rotation.set(0, s.rot, 0);
    dummy.scale.set(s.len + 0.3, 0.8, 0.5);
    dummy.updateMatrix();
    rBeams.setMatrixAt(i, dummy.matrix);
    dummy.position.set(s.cx, roofY - dropIn - 0.75, s.cz);
    dummy.scale.set(s.len * 0.86, 0.32, 0.5);
    dummy.updateMatrix();
    strips.setMatrixAt(i, dummy.matrix);
  });
  ringSegs(ROOF_OUT).forEach((s, i) => {             // outer ring beam
    dummy.position.set(s.cx, roofY + dropIn + 0.15, s.cz);
    dummy.rotation.set(0, s.rot, 0);
    dummy.scale.set(s.len + 0.6, 1.1, 0.7);
    dummy.updateMatrix();
    rBeams.setMatrixAt(8 + i, dummy.matrix);
  });
  world.add(roof, strips, rBeams);

  // mast picket + stays + clerestory posts
  {
    const spots = [];
    ringSegs(ROOF_OUT).forEach((s) => {
      const n = Math.max(2, Math.round(s.len / 10.5));
      const ax = Math.cos(s.rot), az = -Math.sin(s.rot);
      const nx = Math.sin(s.rot), nz = Math.cos(s.rot);
      for (let i = 0; i < n; i++) {
        const u = ((i + 0.5) / n - 0.5) * (s.len - 3);
        spots.push({ x: s.cx + ax * u, z: s.cz + az * u, nx, nz });
      }
    });
    const yEdge = roofY + dropIn;
    const MAST_H = 7.2, LEAN = 0.15;
    const masts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.13, 0.22, MAST_H, 6), steelMat, spots.length);
    const stays = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.065, 0.065, 1, 5), steelMat, spots.length * 2);
    const up = new THREE.Vector3(0, 1, 0);
    const dir = new THREE.Vector3();
    let si = 0;
    const stayTo = (top, ex, ey, ez) => {
      dir.set(ex - top.x, ey - top.y, ez - top.z);
      const len = dir.length();
      dummy.position.set((top.x + ex) / 2, (top.y + ey) / 2, (top.z + ez) / 2);
      dummy.quaternion.setFromUnitVectors(up, dir.normalize());
      dummy.scale.set(1, len, 1);
      dummy.updateMatrix();
      stays.setMatrixAt(si++, dummy.matrix);
    };
    spots.forEach((m, i) => {
      dir.set(m.nx * LEAN, 1, m.nz * LEAN).normalize();
      const bx = m.x, by = yEdge - 0.8, bz = m.z;
      dummy.position.set(bx + dir.x * MAST_H / 2, by + dir.y * MAST_H / 2, bz + dir.z * MAST_H / 2);
      dummy.quaternion.setFromUnitVectors(up, dir);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      masts.setMatrixAt(i, dummy.matrix);
      const top = { x: bx + dir.x * MAST_H, y: by + dir.y * MAST_H, z: bz + dir.z * MAST_H };
      stayTo(top, m.x - m.nx * (roofD - 1.5), roofY - dropIn + 0.4, m.z - m.nz * (roofD - 1.5));
      stayTo(top, m.x - m.nx * roofD * 0.45, roofY + 0.35, m.z - m.nz * roofD * 0.45);
    });
    world.add(masts, stays);

    const postSpots = [];
    ringSegs(OFF_OUTER + 0.8).forEach((s) => {
      const n = Math.max(2, Math.round(s.len / 5.4));
      const ax = Math.cos(s.rot), az = -Math.sin(s.rot);
      for (let i = 0; i < n; i++) {
        const u = ((i + 0.5) / n - 0.5) * (s.len - 1.5);
        postSpots.push([s.cx + ax * u, s.cz + az * u]);
      }
    });
    const wallTopY = UPPER_TOP_Y + 3.5;
    const postH = yEdge - 0.3 - wallTopY;
    const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.09, 1, 5), steelMat, postSpots.length);
    postSpots.forEach(([px, pz], i) => {
      dummy.position.set(px, wallTopY + postH / 2, pz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, postH, 1);
      dummy.updateMatrix();
      posts.setMatrixAt(i, dummy.matrix);
    });
    world.add(posts);
  }

  // roof support columns around the outer wall
  const colSpots = [];
  ringSegs(OFF_OUTER + 2.4).forEach((s) => {
    const n = Math.max(2, Math.ceil(s.len / 16));
    const dx = Math.cos(s.rot), dz = -Math.sin(s.rot);
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n - 0.5;
      colSpots.push([s.cx + dx * u * s.len, s.cz + dz * u * s.len]);
    }
  });
  const cols = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.42, 0.42, roofY + 0.5, 8), colMat, colSpots.length);
  colSpots.forEach(([x, z], i) => {
    dummy.position.set(x, (roofY + 0.5) / 2, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    cols.setMatrixAt(i, dummy.matrix);
  });
  world.add(cols);
}

// THE WALL — steep safe-standing tier rising behind the north lower bowl
{
  const wallStand = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), seatMat, 12);
  const col = new THREE.Color();
  const X0 = HX + LOWER * ROW_D + 1.6;
  for (let i = 0; i < 12; i++) {
    const x = -(X0 + i * 0.55), y = LOWER_TOP_Y + 0.4 + i * 0.6;
    dummy.position.set(x, y + 0.3, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0.55, 0.6, 44);
    dummy.updateMatrix();
    wallStand.setMatrixAt(i, dummy.matrix);
    col.copy(PURPLE_DEEP).lerp(PURPLE_A, (i % 5) / 10);
    wallStand.setColorAt(i, col);
    rowSpots.push({ x, z: 0, len: 44, rot: -Math.PI / 2, y: y + 1.15 });
  }
  wallStand.instanceColor.needsUpdate = true;
  world.add(wallStand);

  const banner = new THREE.Mesh(
    new THREE.PlaneGeometry(30, 6.5),
    new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.7, emissive: '#ffffff', emissiveMap: wallTex, emissiveIntensity: 0.12 })
  );
  banner.position.set(-(X0 + 12 * 0.55 + 0.6), LOWER_TOP_Y + 11, 0);
  banner.rotation.y = Math.PI / 2;
  world.add(banner);
}

// exterior concourse blocks — the white buildings hugging the real bowl
{
  const conMatA = new THREE.MeshStandardMaterial({ color: '#d8d2c6', roughness: 0.85 });
  const conMatB = new THREE.MeshStandardMaterial({ color: '#c9c3b6', roughness: 0.85 });
  [
    [0, 89, 96, 12, 15, conMatA],     // main concourse block (long side)
    [0, -88, 82, 8.5, 12, conMatB],
    [97, 66, 24, 6.5, 16, conMatB],   // corner pavilions sit fully outside the bowl ring
    [-99, -64, 20, 6.5, 13, conMatA],
  ].forEach(([x, z, w, h, d, m]) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, h / 2, z);
    b.castShadow = true;
    world.add(b);
  });
}

// ============================================================
// Stadium detail — ribbed facade, glass bands, gates, corner
// towers, bowl aisles + walkway + vomitories, the south crest
// wall and a hanging videoboard
// ============================================================
{
  const glowList = [];
  world.userData.stadiumGlow = glowList;
  const wallH = UPPER_TOP_Y + 3.5;

  // --- vertical facade ribs (skip gate + crest zones) ---
  {
    const spots = [];
    ringSegs(OFF_OUTER + 1.55).forEach((s) => {
      const n = Math.max(2, Math.round(s.len / 3.6));
      const ax = Math.cos(s.rot), az = -Math.sin(s.rot);
      for (let i = 0; i < n; i++) {
        const u = ((i + 0.5) / n - 0.5) * (s.len - 1);
        const x = s.cx + ax * u, z = s.cz + az * u;
        if (x > 90 && Math.abs(z) < 14) continue;          // crest wall
        if (x < -90 && Math.abs(z) < 8) continue;          // north gate
        if (Math.abs(x) < 8 && Math.abs(z) > 74) continue; // east/west gates
        spots.push([x, z, s.rot]);
      }
    });
    const ribs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.24, wallH + 0.8, 0.5), steelMat, spots.length);
    spots.forEach(([x, z, r], i) => {
      dummy.position.set(x, (wallH + 0.8) / 2, z);
      dummy.rotation.set(0, r, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      ribs.setMatrixAt(i, dummy.matrix);
    });
    world.add(ribs);
  }

  // --- concourse glass bands: street-level lobby + upper concourse ---
  {
    const bandMat = new THREE.MeshStandardMaterial({
      color: '#3d4e63', roughness: 0.35, metalness: 0.2,
      emissive: '#ffd9a4', emissiveIntensity: 0.04,
    });
    glowList.push({ m: bandMat, base: 0.04, night: 0.85 });
    const bands = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), bandMat, 16);
    ringSegs(OFF_OUTER + 1.45).forEach((s, i) => {
      dummy.position.set(s.cx, 2.1, s.cz);
      dummy.rotation.set(0, s.rot, 0);
      dummy.scale.set(s.len - 2, 2.8, 0.5);
      dummy.updateMatrix();
      bands.setMatrixAt(i, dummy.matrix);
      dummy.position.set(s.cx, 13.4, s.cz);
      dummy.scale.set(s.len - 2, 2.2, 0.5);
      dummy.updateMatrix();
      bands.setMatrixAt(8 + i, dummy.matrix);
    });
    world.add(bands);
  }

  // --- gate portals (N / E / W): gold frame, purple inset, dark doors ---
  {
    const gold = new THREE.MeshStandardMaterial({ color: '#e9b23d', roughness: 0.55 });
    const purple = new THREE.MeshStandardMaterial({ color: '#5f2f9e', roughness: 0.75 });
    const door = new THREE.MeshStandardMaterial({ color: '#170f28', roughness: 0.6 });
    const gateAt = (x, z, ry) => {
      [[15, wallH - 3, 0.7, gold], [13.4, wallH - 4.4, 1.0, purple], [7, 4.6, 1.3, door]].forEach(([w, h, dpt, m]) => {
        const g = new THREE.Mesh(new THREE.BoxGeometry(w, h, dpt), m);
        g.position.set(x, h / 2 + 0.8, z);
        g.rotation.y = ry;
        world.add(g);
      });
    };
    gateAt(0, HZ + OFF_OUTER + 1.35, 0);
    gateAt(0, -(HZ + OFF_OUTER + 1.35), 0);
    gateAt(-(HX + OFF_OUTER + 1.35), 0, Math.PI / 2);
  }

  // --- corner stair towers with purple caps ---
  {
    const towMat = new THREE.MeshStandardMaterial({ color: '#e8e6df', roughness: 0.8 });
    const capMat = new THREE.MeshStandardMaterial({ color: '#5f2f9e', roughness: 0.7 });
    const off = OFF_OUTER + 3;
    const hx = HX + off, hz = HZ + off, c = CH + off * 0.586;
    [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([sx, sz]) => {
      const x = sx * (hx - c / 2), z = sz * (hz - c / 2);
      const rot = Math.atan2(sx, sz);
      const t = new THREE.Mesh(new THREE.BoxGeometry(10, wallH + 2.2, 10), towMat);
      t.position.set(x, (wallH + 2.2) / 2, z);
      t.rotation.y = rot;
      t.castShadow = true;
      world.add(t);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(10.5, 1.1, 10.5), capMat);
      cap.position.set(x, wallH + 2.2 + 0.55, z);
      cap.rotation.y = rot;
      world.add(cap);
    });
  }

  // --- bowl: aisle stairs, mid walkway ring, railing, vomitories ---
  {
    const aisleMat = new THREE.MeshStandardMaterial({ color: '#d8d4c8', roughness: 0.9 });
    const walkMat = new THREE.MeshStandardMaterial({ color: '#cfccc2', roughness: 0.92 });
    const railMat = new THREE.MeshStandardMaterial({ color: '#241d33', roughness: 0.7 });
    const vomMat = new THREE.MeshStandardMaterial({ color: '#170f28', roughness: 0.8 });

    // lower-tier aisles
    const loMid = (LOWER * ROW_D) / 2;
    const loLen = Math.hypot(LOWER * ROW_D, LOWER * ROW_H) + 0.6;
    const loAng = Math.atan2(LOWER * ROW_H, LOWER * ROW_D);
    const loY = BASE_Y + (LOWER * ROW_H) / 2 + 0.22;
    const loSpots = [];
    ringSegs(loMid).forEach((s) => {
      const n = Math.max(1, Math.round(s.len / 14));
      const ax = Math.cos(s.rot), az = -Math.sin(s.rot);
      for (let i = 0; i < n; i++) {
        const u = ((i + 0.5) / n - 0.5) * (s.len - 3);
        loSpots.push([s.cx + ax * u, s.cz + az * u, s.rot]);
      }
    });
    const loAisles = new THREE.InstancedMesh(new THREE.BoxGeometry(1.1, 0.14, loLen), aisleMat, loSpots.length);
    loSpots.forEach(([x, z, r], i) => {
      dummy.position.set(x, loY, z);
      dummy.rotation.set(-loAng, r, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      loAisles.setMatrixAt(i, dummy.matrix);
    });
    world.add(loAisles);

    // upper-tier aisles + vomitories (upper deck doesn't exist behind The Wall)
    const OFF_U0 = LOWER * ROW_D + 2.4, Y_U0 = BASE_Y + LOWER * ROW_H + 2.2;
    const upMid = OFF_U0 + (UPPER * UP_D) / 2;
    const upLen = Math.hypot(UPPER * UP_D, UPPER * UP_H) + 0.6;
    const upAng = Math.atan2(UPPER * UP_H, UPPER * UP_D);
    const upY = Y_U0 + (UPPER * UP_H) / 2 + 0.24;
    const upSpots = [], vomSpots = [];
    ringSegs(upMid).forEach((s) => {
      if (s.north) return;
      const n = Math.max(1, Math.round(s.len / 16));
      const ax = Math.cos(s.rot), az = -Math.sin(s.rot);
      for (let i = 0; i < n; i++) {
        const u = ((i + 0.5) / n - 0.5) * (s.len - 3);
        upSpots.push([s.cx + ax * u, s.cz + az * u, s.rot]);
        if (i < n - 1) {
          const uv = ((i + 1) / n - 0.5) * (s.len - 3);
          vomSpots.push([s.cx + ax * uv, s.cz + az * uv, s.rot]);
        }
      }
    });
    const upAisles = new THREE.InstancedMesh(new THREE.BoxGeometry(1.1, 0.14, upLen), aisleMat, upSpots.length);
    upSpots.forEach(([x, z, r], i) => {
      dummy.position.set(x, upY, z);
      dummy.rotation.set(-upAng, r, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      upAisles.setMatrixAt(i, dummy.matrix);
    });
    world.add(upAisles);

    // scale vomitory ring positions inward to the walkway face
    const vomOff = OFF_U0 - 0.4;
    const voms = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 2.0, 0.5), vomMat, vomSpots.length);
    vomSpots.forEach(([x, z, r], i) => {
      const nx = Math.sin(r), nz = Math.cos(r);
      dummy.position.set(x - nx * (upMid - vomOff), LOWER_TOP_Y + 1.2, z - nz * (upMid - vomOff));
      dummy.rotation.set(0, r, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      voms.setMatrixAt(i, dummy.matrix);
    });
    world.add(voms);

    // walkway ring + front railing between the tiers
    const walk = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), walkMat, 8);
    const rails = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), railMat, 16);
    ringSegs(LOWER * ROW_D + 1.1).forEach((s, i) => {
      dummy.position.set(s.cx, LOWER_TOP_Y + 0.18, s.cz);
      dummy.rotation.set(0, s.rot, 0);
      dummy.scale.set(s.len + 0.2, 0.36, 2.4);
      dummy.updateMatrix();
      walk.setMatrixAt(i, dummy.matrix);
    });
    ringSegs(LOWER * ROW_D - 0.1).forEach((s, i) => {
      dummy.position.set(s.cx, LOWER_TOP_Y + 0.75, s.cz);
      dummy.rotation.set(0, s.rot, 0);
      dummy.scale.set(s.len, 0.7, 0.07);
      dummy.updateMatrix();
      rails.setMatrixAt(i, dummy.matrix);
    });
    ringSegs(-0.55).forEach((s, i) => {          // pitch-side parapet rail
      dummy.position.set(s.cx, BASE_Y + 0.28, s.cz);
      dummy.rotation.set(0, s.rot, 0);
      dummy.scale.set(s.len + 0.2, 0.5, 0.06);
      dummy.updateMatrix();
      rails.setMatrixAt(8 + i, dummy.matrix);
    });
    world.add(walk, rails);
  }

  // --- south crest wall: lion emblem + wordmark facing the city ---
  {
    const [cv, ctx] = makeCanvas(1024, 512);
    function drawCrest() {
      const grd = ctx.createLinearGradient(0, 0, 0, 512);
      grd.addColorStop(0, '#46207a');
      grd.addColorStop(1, '#2c1150');
      ctx.fillStyle = grd;
      ctx.fillRect(0, 0, 1024, 512);
      ctx.strokeStyle = '#e9b23d';
      ctx.lineWidth = 10;
      ctx.strokeRect(18, 18, 988, 476);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#f3ede2';
      ctx.font = '900 66px Archivo, Arial, sans-serif';
      ctx.fillText('INTER.CO STADIUM', 512, 108);
      // gold crest shield
      const cx = 512, cy = 310;
      ctx.fillStyle = '#e9b23d';
      ctx.beginPath();
      ctx.moveTo(cx - 118, cy - 118);
      ctx.lineTo(cx + 118, cy - 118);
      ctx.lineTo(cx + 118, cy + 40);
      ctx.quadraticCurveTo(cx + 118, cy + 118, cx, cy + 160);
      ctx.quadraticCurveTo(cx - 118, cy + 118, cx - 118, cy + 40);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#ffd06b';
      ctx.lineWidth = 7;
      ctx.stroke();
      // purple lion: crown, mane spikes, face
      ctx.fillStyle = '#3a1a66';
      for (let i = 0; i < 3; i++) {
        const tx = cx - 36 + i * 36;
        ctx.beginPath();
        ctx.moveTo(tx - 12, cy - 96);
        ctx.lineTo(tx, cy - 122);
        ctx.lineTo(tx + 12, cy - 96);
        ctx.closePath();
        ctx.fill();
      }
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * 52, cy + 6 + Math.sin(a) * 52);
        ctx.lineTo(cx + Math.cos(a + 0.14) * 84, cy + 6 + Math.sin(a + 0.14) * 84);
        ctx.lineTo(cx + Math.cos(a + 0.28) * 52, cy + 6 + Math.sin(a + 0.28) * 52);
        ctx.closePath();
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(cx, cy + 6, 46, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e9b23d';
      ctx.beginPath();
      ctx.arc(cx - 16, cy - 6, 7, 0, Math.PI * 2);
      ctx.arc(cx + 16, cy - 6, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - 11, cy + 18);
      ctx.lineTo(cx + 11, cy + 18);
      ctx.lineTo(cx, cy + 34);
      ctx.closePath();
      ctx.fill();
    }
    drawCrest();
    const crestTex = new THREE.CanvasTexture(cv);
    crestTex.colorSpace = THREE.SRGBColorSpace;
    crestTex.anisotropy = 8;
    const crestMat = new THREE.MeshStandardMaterial({
      map: crestTex, roughness: 0.7,
      emissive: '#ffffff', emissiveMap: crestTex, emissiveIntensity: 0.06,
    });
    glowList.push({ m: crestMat, base: 0.06, night: 0.5 });
    const crest = new THREE.Mesh(new THREE.PlaneGeometry(26, 13), crestMat);
    crest.position.set(HX + OFF_OUTER + 1.6, 13.2, 0);
    crest.rotation.y = Math.PI / 2;
    world.add(crest);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => { drawCrest(); crestTex.needsUpdate = true; });
    }
  }

  // --- videoboard hung from the south roof, facing the pitch ---
  {
    const [cv, ctx] = makeCanvas(768, 256);
    function drawBoard() {
      ctx.fillStyle = '#0d0a18';
      ctx.fillRect(0, 0, 768, 256);
      ctx.fillStyle = '#e9b23d';
      ctx.fillRect(0, 0, 768, 38);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#1d0f38';
      ctx.font = '900 26px Archivo, Arial, sans-serif';
      ctx.fillText('INTER.CO STADIUM', 384, 28);
      ctx.fillStyle = '#f3ede2';
      ctx.font = '900 84px Archivo, Arial, sans-serif';
      ctx.fillText('ORL 2 : 1 MIA', 384, 150);
      ctx.fillStyle = '#e9b23d';
      ctx.font = '600 40px "IBM Plex Mono", monospace';
      ctx.fillText('78:14', 384, 210);
      ctx.fillStyle = '#5f2f9e';
      ctx.fillRect(0, 236, 768, 20);
    }
    drawBoard();
    const boardTex2 = new THREE.CanvasTexture(cv);
    boardTex2.colorSpace = THREE.SRGBColorSpace;
    const boardMat2 = new THREE.MeshStandardMaterial({
      map: boardTex2, roughness: 0.5,
      emissive: '#ffffff', emissiveMap: boardTex2, emissiveIntensity: 0.45,
    });
    glowList.push({ m: boardMat2, base: 0.45, night: 0.7 });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(21, 7), boardMat2);
    board.position.set(HX + 20.5, 23.2, 0);
    board.rotation.y = -Math.PI / 2;
    world.add(board);
    const strutMat = new THREE.MeshStandardMaterial({ color: '#241d33', roughness: 0.6 });
    [-6, 6].forEach((z) => {
      const st = new THREE.Mesh(new THREE.BoxGeometry(0.26, 1.6, 0.26), strutMat);
      st.position.set(HX + 20.5, 27.4, z);
      world.add(st);
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => { drawBoard(); boardTex2.needsUpdate = true; });
    }
  }
}

// ============================================================
// Twinkle-point shader (phones, windows, street lights)
// ============================================================
function twinkleMaterial(color, size, alpha) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAlpha: { value: alpha },
      uColor: { value: new THREE.Color(color) },
      uSize: { value: size },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute float aPhase;
      varying float vT;
      uniform float uTime; uniform float uSize;
      void main(){
        vT = 0.25 + 0.75 * (0.5 + 0.5 * sin(uTime * 2.4 + aPhase));
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = uSize * (320.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      varying float vT;
      uniform float uAlpha; uniform vec3 uColor;
      void main(){
        #include <logdepthbuf_fragment>
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c);
        if (d > 0.5) discard;
        float a = smoothstep(0.5, 0.08, d) * vT * uAlpha;
        gl_FragColor = vec4(uColor, a);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}
function makePoints(pos, ph, color, size, alpha) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aPhase', new THREE.Float32BufferAttribute(ph, 1));
  const pts = new THREE.Points(g, twinkleMaterial(color, size, alpha));
  pts.frustumCulled = false;
  world.add(pts);
  return pts;
}

// phone-light twinkles scattered across the bowl rows (night)
const phonePts = (() => {
  const pos = [], ph = [];
  for (let i = 0; i < 5400; i++) {
    const s = rowSpots[Math.floor(rng() * rowSpots.length)];
    const u = (rng() - 0.5) * 0.94 * s.len;
    pos.push(s.x + Math.cos(s.rot) * u, s.y, s.z - Math.sin(s.rot) * u);
    ph.push(rng() * Math.PI * 2);
  }
  return makePoints(pos, ph, '#ffe9c4', 1.5, 0);
})();

// ============================================================
// Downtown Orlando — a planned city, not scattered boxes.
// A real street grid with sidewalks and lane dashes; districts
// that change with distance (stadium plaza → midrise street
// walls → downtown towers → suburbs with pitched roofs); the
// elevated I-4 with moving traffic; an Eola-style lake park
// with a fountain; palms, street lamps, parked cars, cranes
// and an arena. Everything instanced.
// ============================================================
const cityLights = [];
const trafficSys = { cars: [], body: null, glowF: null, glowR: null };
const cranes = [];
let fountainJet = null;
{
  const PI = Math.PI;
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];

  // ------------------------------------------------ shared materials
  const matWalk = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.97 }), '#d8d2c2', '#251e3a');
  const matRoad = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.98 }), '#8e8b84', '#2c2745');
  const matLot = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.98 }), '#b0a89a', '#221c36');
  const matUnder = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.98 }), '#98938a', '#1f1a30');
  const matLawn = dayNight(new THREE.MeshStandardMaterial({ roughness: 1 }), '#7db85e', '#1b1731');
  const matPark = dayNight(new THREE.MeshStandardMaterial({ roughness: 1 }), '#6fb254', '#1a1830');
  const matPath = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.95 }), '#d8d0bd', '#2a2340');
  const matDash = new THREE.MeshStandardMaterial({ color: '#f2efe2', roughness: 0.8, emissive: '#f2efe2', emissiveIntensity: 0.16 });
  const roofDark = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.95 }), '#b9b4a9', '#151122');
  const matTrunk = new THREE.MeshStandardMaterial({ color: '#7d5a3e', roughness: 0.95 });
  const matCanopy = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95 });
  const matPalmTrunk = new THREE.MeshStandardMaterial({ color: '#a08862', roughness: 0.9 });
  const matPalmCrown = new THREE.MeshStandardMaterial({ color: '#2f8f4e', roughness: 0.85, side: THREE.DoubleSide });
  const matLamp = new THREE.MeshStandardMaterial({ color: '#3c4046', roughness: 0.6, metalness: 0.3 });
  const matPier = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.9 }), '#b3aea3', '#221c36');
  const matHouse = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 });
  const matRoofP = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85 });
  const matCar = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.45, metalness: 0.25 });
  const matAC = new THREE.MeshStandardMaterial({ color: '#9aa0a6', roughness: 0.8 });

  // ------------------------------------------------ facade textures
  // `map` = daylight facade, `emissiveMap` = only the lit windows, so
  // buildings read as concrete/glass by day and glow window-by-window at night
  function facadePair(draw) {
    const W = 256, H = draw.H;
    const [cv, ctx] = makeCanvas(W, H);
    const [gcv, g] = makeCanvas(W, H);
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    draw.fn(ctx, g, W, H);
    return [cv, gcv].map((c) => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      return t;
    });
  }
  // glass office tower — dark curtain wall, sky-reflection streaks,
  // fine mullions, some fully-lit floors at night
  function towerTex(variant) {
    return facadePair({
      H: 512,
      fn(ctx, g, W, H) {
        const grd = ctx.createLinearGradient(0, 0, 0, H);
        if (variant === 0) {
          grd.addColorStop(0, '#8fb3cc'); grd.addColorStop(0.5, '#63859f'); grd.addColorStop(1, '#4a647c');
        } else {
          grd.addColorStop(0, '#98b0a8'); grd.addColorStop(0.5, '#6e857d'); grd.addColorStop(1, '#566860');
        }
        ctx.fillStyle = grd;
        ctx.fillRect(0, 0, W, H);
        // diagonal sky reflections
        for (const [x0, x1, a] of [[-0.3, 0.5, 0.16], [0.45, 1.15, 0.1]]) {
          const rg = ctx.createLinearGradient(W * x0, 0, W * x1, H);
          rg.addColorStop(0, 'rgba(235,245,252,0)');
          rg.addColorStop(0.5, `rgba(235,245,252,${a})`);
          rg.addColorStop(1, 'rgba(235,245,252,0)');
          ctx.fillStyle = rg;
          ctx.fillRect(0, 0, W, H);
        }
        const FLOORS = 26, fh = H / FLOORS, GCOLS = 8, gw = W / GCOLS;
        for (let f = 0; f < FLOORS; f++) {
          const y = f * fh;
          // spandrel band + slab line
          ctx.fillStyle = 'rgba(22,32,42,0.28)';
          ctx.fillRect(0, y, W, fh * 0.3);
          ctx.fillStyle = 'rgba(14,22,30,0.5)';
          ctx.fillRect(0, y, W, 1.8);
          const litFloor = rng() < 0.12;
          for (let c = 0; c < GCOLS; c++) {
            const x = c * gw;
            const v = rng();
            if (v < 0.3) {
              ctx.fillStyle = `rgba(215,232,244,${(0.05 + rng() * 0.13).toFixed(3)})`;
              ctx.fillRect(x + 1, y + fh * 0.3, gw - 2, fh * 0.7 - 2);
            } else if (v > 0.72) {
              ctx.fillStyle = `rgba(10,20,30,${(0.08 + rng() * 0.14).toFixed(3)})`;
              ctx.fillRect(x + 1, y + fh * 0.3, gw - 2, fh * 0.7 - 2);
            }
            if (litFloor || rng() < 0.26) {
              g.globalAlpha = 0.5 + rng() * 0.5;
              g.fillStyle = rng() < 0.72 ? '#ffe6bb' : '#dce8ff';
              g.fillRect(x + 1.5, y + fh * 0.32, gw - 3, fh * 0.68 - 2.5);
              g.globalAlpha = 1;
            }
          }
        }
        ctx.fillStyle = 'rgba(12,20,28,0.4)';
        for (let c = 0; c <= 16; c++) ctx.fillRect((c * W) / 16 - 0.6, 0, 1.2, H);
      },
    });
  }
  // midrise block — stucco/brick walls, punched windows, glowing storefronts
  function midriseTex(variant, floors) {
    const H = 64 + floors * 54;
    return facadePair({
      H,
      fn(ctx, g, W) {
        ctx.fillStyle = variant === 0 ? '#eee7d8' : '#c9906c';
        ctx.fillRect(0, 0, W, H);
        if (variant === 1) { // brick coursing
          ctx.fillStyle = 'rgba(90,45,25,0.08)';
          for (let y = 0; y < H; y += 5) ctx.fillRect(0, y, W, 1.6);
        }
        const COLS = 7, cw = W / COLS;
        const groundH = 58, floorH = (H - groundH - 10) / floors;
        // upper punched windows
        for (let f = 0; f < floors; f++) {
          for (let c = 0; c < COLS; c++) {
            const x = c * cw + 5, y = 10 + f * floorH + 7, w = cw - 10, h = floorH - 15;
            ctx.fillStyle = 'rgba(70,55,40,0.35)';
            ctx.fillRect(x - 1.5, y - 1.5, w + 3, h + 3);
            ctx.fillStyle = ['#51617a', '#48586e', '#5b6a82'][Math.floor(rng() * 3)];
            ctx.fillRect(x, y, w, h);
            ctx.fillStyle = 'rgba(255,255,255,0.5)';
            ctx.fillRect(x - 2, y + h + 1.5, w + 4, 2.2);
            if (rng() < 0.3) {
              g.globalAlpha = 0.5 + rng() * 0.5;
              g.fillStyle = '#ffe2ae';
              g.fillRect(x, y, w, h);
              g.globalAlpha = 1;
            }
          }
        }
        // parapet cap
        ctx.fillStyle = 'rgba(60,45,30,0.35)';
        ctx.fillRect(0, 0, W, 7);
        // ground floor storefronts (texture bottom = building base)
        const gy = H - groundH;
        ctx.fillStyle = variant === 0 ? '#ddd2bc' : '#b57e5b';
        ctx.fillRect(0, gy, W, groundH);
        const AWN = ['#b0563f', '#3f6f6a', '#a08339', '#5a5f68', '#7a4a6b'];
        for (let c = 0; c < 4; c++) {
          const bx = c * (W / 4) + 6, bw = W / 4 - 12;
          ctx.fillStyle = '#3a4a5e';
          ctx.fillRect(bx, gy + 16, bw, groundH - 22);
          ctx.fillStyle = AWN[Math.floor(rng() * AWN.length)];
          ctx.fillRect(bx - 2, gy + 8, bw + 4, 9);
          g.globalAlpha = 0.75;
          g.fillStyle = '#ffdca8';
          g.fillRect(bx, gy + 16, bw, groundH - 22);
          g.globalAlpha = 1;
        }
      },
    });
  }
  function makeFacadeMat(texPair) {
    return new THREE.MeshStandardMaterial({
      map: texPair[0],
      emissive: '#ffffff', emissiveMap: texPair[1],
      emissiveIntensity: 0, roughness: 0.82,
    });
  }
  const glassMatA = makeFacadeMat(towerTex(0));
  const glassMatB = makeFacadeMat(towerTex(1));
  const midMatLow = makeFacadeMat(midriseTex(0, 2));
  const midMatTall = makeFacadeMat(midriseTex(1, 5));
  const midMatTall2 = makeFacadeMat(midriseTex(0, 5));
  world.userData.cityFacadeMats = [glassMatA, glassMatB, midMatLow, midMatTall, midMatTall2];
  const facMats = (side) => [side, side, roofDark, roofDark, side, side];

  // ------------------------------------------------ geometry helpers
  function buildInstanced(geo, material, items, { shadow = false, receive = false } = {}) {
    if (!items.length) return null;
    const m = new THREE.InstancedMesh(geo, material, items.length);
    const col = new THREE.Color();
    items.forEach((it, i) => {
      dummy.position.set(it.x, it.y || 0, it.z);
      dummy.rotation.set(it.rx || 0, it.ry || 0, it.rz || 0);
      dummy.scale.set(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
      if (it.c) m.setColorAt(i, col.set(it.c));
    });
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.castShadow = shadow;
    m.receiveShadow = receive;
    world.add(m);
    return m;
  }
  const flatGeo = new THREE.PlaneGeometry(1, 1);            // rx:-PI/2 → ground quad
  const blockGeo = new THREE.BoxGeometry(1, 1, 1);          // base sits at y (buildings)
  blockGeo.translate(0, 0.5, 0);
  const prismGeo = (() => {                                  // pitched roof
    const shape = new THREE.Shape();
    shape.moveTo(-0.5, 0); shape.lineTo(0.5, 0); shape.lineTo(0, 1);
    shape.closePath();
    const gg = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
    gg.translate(0, 0, -0.5);
    return gg;
  })();
  const trunkGeo = new THREE.CylinderGeometry(0.13, 0.2, 1.5, 5);
  trunkGeo.translate(0, 0.75, 0);
  const canopyGeo = new THREE.IcosahedronGeometry(1.55, 1);
  canopyGeo.scale(1, 0.82, 1);
  canopyGeo.translate(0, 2.15, 0);
  const palmTrunkGeo = new THREE.CylinderGeometry(0.13, 0.24, 7, 6);
  palmTrunkGeo.translate(0, 3.5, 0);
  const palmCrownGeo = (() => {
    const fronds = [];
    for (let i = 0; i < 9; i++) {
      const f = new THREE.PlaneGeometry(0.55, 3.0);
      f.translate(0, 1.35, 0);
      f.rotateX(1.0 + rng() * 0.5);
      f.rotateY((i / 9) * PI * 2 + rng() * 0.5);
      fronds.push(f);
    }
    return BufferGeometryUtils.mergeGeometries(fronds);
  })();
  const lampGeo = (() => {
    const pole = new THREE.CylinderGeometry(0.07, 0.11, 5.6, 6);
    pole.translate(0, 2.8, 0);
    const arm = new THREE.BoxGeometry(1.6, 0.09, 0.09);
    arm.translate(0.75, 5.52, 0);
    const head = new THREE.BoxGeometry(0.62, 0.15, 0.22);
    head.translate(1.42, 5.44, 0);
    return BufferGeometryUtils.mergeGeometries([pole, arm, head]);
  })();
  const carGeo = (() => {
    const body = new THREE.BoxGeometry(4.3, 0.95, 1.95);
    body.translate(0, 0.68, 0);
    const cab = new THREE.BoxGeometry(2.35, 0.75, 1.75);
    cab.translate(-0.25, 1.5, 0);
    return BufferGeometryUtils.mergeGeometries([body, cab]);
  })();
  const glowFGeo = new THREE.BoxGeometry(0.12, 0.26, 1.55);
  glowFGeo.translate(2.16, 0.72, 0);
  const glowRGeo = new THREE.BoxGeometry(0.12, 0.26, 1.55);
  glowRGeo.translate(-2.16, 0.72, 0);
  const acGeo = new THREE.BoxGeometry(1, 1, 1);
  acGeo.translate(0, 0.5, 0);
  const antennaGeo = new THREE.CylinderGeometry(0.06, 0.16, 1, 5);
  antennaGeo.translate(0, 0.5, 0);
  const poleGeo = new THREE.CylinderGeometry(0.05, 0.08, 8, 5);
  poleGeo.translate(0, 4, 0);
  const flagGeo = new THREE.PlaneGeometry(2.2, 1.3);
  flagGeo.translate(1.16, 0, 0);

  // ------------------------------------------------ palettes
  const wallPal = ['#f6f1e6', '#efe6d8', '#f2ece0',
    '#e5b97a', '#dda05e', '#cf8f66', '#c96f52', '#b96a4e',
    '#8aa6b8', '#9db3c4', '#a9b89a', '#8fae8e', '#d9b06a', '#e0c98f'];
  const padPal = ['#ffffff', '#f4e6cf', '#ecd9c2', '#f1ead9', '#e2e6d4', '#e9d6c8'];
  const glassPal = ['#ffffff', '#f2f6f8', '#e4edf2', '#d8e4ec', '#eef0e9', '#dde8e4'];
  const housePal = ['#fdfaf1', '#f4ead6', '#e9dcc4', '#f6e3d2', '#dce6da', '#e6eef2', '#f3d9b8', '#e8e4da'];
  const roofPal = ['#b65f48', '#a05643', '#8d8f96', '#6f7a82', '#7d5f49', '#93705a', '#a86a50'];
  const canopyPal = ['#3e9e4f', '#55b45f', '#2f8f45', '#6abf6e', '#48a457'];
  const carPal = ['#d6d9de', '#c8ccd2', '#9aa0a8', '#3a3f47', '#7b1f24', '#1f3a63',
    '#b8b39f', '#2e4d3a', '#ded8c9', '#8a8f99', '#5b6673', '#e8e8e8'];

  // ------------------------------------------------ street network
  const RH = 5, SH = 7.25;              // asphalt / sidewalk half-widths
  const GX = [-518, -426, -334, -242, -150, 0, 150, 242, 334, 426, 518];
  const GZ = [-492, -400, -308, -216, -124, 0, 124, 216, 308, 400, 492];
  const HWX = -196;                     // I-4 corridor centreline
  const streets = [];
  for (const z of GZ) {
    if (z === 0) streets.push({ axis: 'x', at: 0, from: 150, to: 560 }, { axis: 'x', at: 0, from: -560, to: -150 });
    else streets.push({ axis: 'x', at: z, from: -560, to: 560 });
  }
  for (const x of GX) {
    if (x === 0) streets.push({ axis: 'z', at: 0, from: 124, to: 560 }, { axis: 'z', at: 0, from: -560, to: -124 });
    else streets.push({ axis: 'z', at: x, from: -560, to: 560 });
  }
  function crossings(st) {
    return streets
      .filter((o) => o.axis !== st.axis
        && o.at > st.from - 1 && o.at < st.to + 1
        && st.at > o.from - 1 && st.at < o.to + 1)
      .map((o) => o.at)
      .sort((a, b) => a - b);
  }
  const roadItems = [], walkItems = [], sqRoadItems = [], sqWalkItems = [], dashItems = [];
  const squares = new Map();
  for (const st of streets) {
    const cuts = crossings(st);
    for (const c of cuts) {
      const [qx, qz] = st.axis === 'x' ? [c, st.at] : [st.at, c];
      squares.set(qx + '|' + qz, [qx, qz]);
    }
    const mkSegs = (half) => {
      const segs = [];
      let cur = st.from;
      for (const c of cuts) {
        if (c - half > cur + 0.5) segs.push([cur, c - half]);
        cur = Math.max(cur, c + half);
      }
      if (st.to > cur + 0.5) segs.push([cur, st.to]);
      return segs;
    };
    for (const [a, b] of mkSegs(RH)) {
      const mid = (a + b) / 2, len = b - a;
      roadItems.push(st.axis === 'x'
        ? { x: mid, y: 0.12, z: st.at, rx: -PI / 2, sx: len, sy: RH * 2 }
        : { x: st.at, y: 0.12, z: mid, rx: -PI / 2, sx: RH * 2, sy: len });
      for (let u = a + 5; u < b - 3; u += 7.5) {  // centre-lane dashes
        dashItems.push(st.axis === 'x'
          ? { x: u, y: 0.16, z: st.at, rx: -PI / 2, sx: 2.4, sy: 0.3 }
          : { x: st.at, y: 0.16, z: u, rx: -PI / 2, sx: 0.3, sy: 2.4 });
      }
    }
    for (const [a, b] of mkSegs(SH)) {
      const mid = (a + b) / 2, len = b - a;
      walkItems.push(st.axis === 'x'
        ? { x: mid, y: 0.06, z: st.at, rx: -PI / 2, sx: len, sy: SH * 2 }
        : { x: st.at, y: 0.06, z: mid, rx: -PI / 2, sx: SH * 2, sy: len });
    }
  }
  for (const [qx, qz] of squares.values()) {
    sqWalkItems.push({ x: qx, y: 0.03, z: qz, rx: -PI / 2, sx: SH * 2, sy: SH * 2 });
    sqRoadItems.push({ x: qx, y: 0.09, z: qz, rx: -PI / 2, sx: RH * 2, sy: RH * 2 });
  }
  // crosswalks where the two grand avenues leave the stadium plaza
  [[158.6, 0, 'x'], [-158.6, 0, 'x'], [0, 132.6, 'z'], [0, -132.6, 'z']].forEach(([cx, cz, ax]) => {
    for (let k = -4; k <= 4; k++) {
      dashItems.push(ax === 'x'
        ? { x: cx, y: 0.19, z: cz + k * 1.05, rx: -PI / 2, sx: 2.7, sy: 0.55 }
        : { x: cx + k * 1.05, y: 0.19, z: cz, rx: -PI / 2, sx: 0.55, sy: 2.7 });
    }
  });

  // ------------------------------------------------ block plan
  const blocks = [];
  for (let i = 0; i < GX.length - 1; i++) {
    for (let j = 0; j < GZ.length - 1; j++) {
      const x0 = GX[i] + SH, x1 = GX[i + 1] - SH;
      const z0 = GZ[j] + SH, z1 = GZ[j + 1] - SH;
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      if (Math.abs(cx) < 150 && Math.abs(cz) < 124) continue;   // stadium grounds
      if (Math.hypot(cx, cz) > 585) continue;
      let kind = 'resi';
      if (GX[i] === -242) kind = 'corridor';
      else if (GX[i] === -334 && GZ[j] === -124) kind = 'arena';
      else if (cx < -242 && cx > -430 && cz > -320 && cz < 130) kind = 'downtown';
      else if (GX[i] === 150 && GZ[j] === 124) kind = 'lakepark';
      else if (GX[i] === -150 && GZ[j] === 124) kind = 'park';
      else if (Math.abs(cx) < 340 && Math.abs(cz) < 300) kind = 'midrise';
      blocks.push({ x0, x1, z0, z1, cx, cz, w: x1 - x0, d: z1 - z0, kind });
    }
  }

  // ------------------------------------------------ item collectors
  const pads = { walk: [], lawn: [], park: [], lot: [], under: [] };
  const slabsLow = [], slabsTall = [], slabsTall2 = [], towersA = [], towersB = [], podiums = [];
  const houses = [], roofItems = [], acItems = [], antennaItems = [], pierItems = [];
  const treeTrunks = [], treeCanopies = [], palmTrunks = [], palmCrowns = [];
  const parkedItems = [], lampItems = [], poleItems = [], flagItems = [], pathItems = [];
  const lampGlow = [], lampGlowPh = [];
  const beaconPos = [], beaconPh = [];
  const crowns = [[], [], [], []], crownPh = [[], [], [], []];
  const CROWN_COLORS = ['#c86bff', '#ff5fd0', '#57cfff', '#ffd06b'];
  const houseWin = [], houseWinPh = [];

  const padItem = (b, extra = 0) => ({
    x: b.cx, y: 0.004, z: b.cz, rx: -PI / 2, sx: b.w + extra, sy: b.d + extra,
  });
  function addTree(x, z, s = 1) {
    const ry = rng() * PI * 2;
    treeTrunks.push({ x, z, ry, sx: s, sy: s, sz: s });
    treeCanopies.push({ x, z, ry, sx: s, sy: s * (0.85 + rng() * 0.4), sz: s, c: pick(canopyPal) });
  }
  function addPalm(x, z, s = 1) {
    const ry = rng() * PI * 2, lean = (rng() - 0.5) * 0.16;
    palmTrunks.push({ x, z, ry, rz: lean, sx: s, sy: s, sz: s });
    palmCrowns.push({
      x: x - Math.sin(lean) * 7 * s * Math.cos(ry),
      y: 6.9 * s,
      z: z + Math.sin(lean) * 7 * s * Math.sin(ry),
      ry: rng() * PI * 2, sx: s, sy: s, sz: s,
    });
  }
  function addAC(x, z, topY, wx, wz) {
    const n = 1 + Math.floor(rng() * 2.4);
    for (let k = 0; k < n; k++) {
      acItems.push({
        x: x + (rng() - 0.5) * wx * 0.55, y: topY, z: z + (rng() - 0.5) * wz * 0.55,
        ry: rng() * PI, sx: 1.3 + rng() * 1.2, sy: 0.7 + rng() * 0.6, sz: 1.1 + rng() * 0.9,
      });
    }
  }
  function towerTop(x, z, topY, wx, wz) {
    if (topY > 58) { beaconPos.push(x, topY + 1.8, z); beaconPh.push(rng() * PI * 2); }
    if (topY > 66) {
      const ci = Math.floor(rng() * 4);
      for (let k = 0; k < 24; k++) {
        const side = Math.floor(rng() * 4);
        const u = (rng() - 0.5) * (side < 2 ? wz : wx) * 0.9;
        const px = side === 0 ? x + wx / 2 + 0.2 : side === 1 ? x - wx / 2 - 0.2 : x + u;
        const pz = side === 2 ? z + wz / 2 + 0.2 : side === 3 ? z - wz / 2 - 0.2 : z + u;
        crowns[ci].push(px, topY - 1.4 - rng() * 3, side < 2 ? z + u : pz);
        crownPh[ci].push(rng() * PI * 2);
      }
    }
    if (topY > 96 && antennaItems.length < 6) {
      antennaItems.push({ x, y: topY, z, sy: 8 + rng() * 6 });
      beaconPos.push(x, topY + 9 + rng() * 4, z);
      beaconPh.push(rng() * PI * 2);
    }
  }
  function parkRow(x, z, ry, n, step, prob = 0.55) {
    // a row of parked cars starting at x,z advancing along ry-right axis
    const dx = Math.cos(ry) * step, dz = -Math.sin(ry) * step;
    for (let i = 0; i < n; i++) {
      if (rng() < prob) {
        parkedItems.push({
          x: x + dx * i, y: 0.01, z: z + dz * i,
          ry: ry + PI / 2 + (rng() - 0.5) * 0.06, c: pick(carPal),
        });
      }
    }
  }
  function curbCars(b) {
    // parallel-parked cars against the block's north/south curbs
    [[b.z0 - 3.4, 0], [b.z1 + 3.4, PI]].forEach(([z, ry]) => {
      for (let x = b.x0 + 5; x < b.x1 - 5; x += 6.6) {
        if (rng() < 0.4) parkedItems.push({ x, y: 0.01, z, ry: ry + (rng() - 0.5) * 0.05, c: pick(carPal) });
      }
    });
  }
  function edgeTrees(b, opts = {}) {
    const step = opts.step || 24;
    [[b.z0 + 1.6, 'x'], [b.z1 - 1.6, 'x']].forEach(([z]) => {
      const streetAt = Math.abs(z - (b.z0 + 1.6)) < 0.1 ? b.z0 - SH : b.z1 + SH;
      const palm = Math.abs(streetAt) < 1;   // Church St axis gets palms
      for (let x = b.x0 + 6 + rng() * 6; x < b.x1 - 5; x += step + rng() * 8) {
        if (rng() < 0.32) continue;
        if (palm) addPalm(x, z, 0.9 + rng() * 0.3);
        else addTree(x, z, 0.75 + rng() * 0.5);
      }
    });
    [[b.x0 + 1.6], [b.x1 - 1.6]].forEach(([x]) => {
      for (let z = b.z0 + 8 + rng() * 6; z < b.z1 - 6; z += step + rng() * 8) {
        if (rng() < 0.45) continue;
        addTree(x, z, 0.7 + rng() * 0.45);
      }
    });
  }

  // ------------------------------------------------ district fills
  function fillResi(b) {
    pads.lawn.push(padItem(b));
    const density = clamp01(1.35 - Math.hypot(b.cx, b.cz) / 520);
    const rows = [
      { z: b.z0 + 7.5, lo: b.x0 + 6, hi: b.x1 - 6, axis: 'x' },
      { z: b.z1 - 7.5, lo: b.x0 + 6, hi: b.x1 - 6, axis: 'x' },
    ];
    if (b.w > 60) {
      rows.push(
        { x: b.x0 + 7.5, lo: b.z0 + 20, hi: b.z1 - 20, axis: 'z' },
        { x: b.x1 - 7.5, lo: b.z0 + 20, hi: b.z1 - 20, axis: 'z' },
      );
    }
    for (const r of rows) {
      for (let u = r.lo + 4; u < r.hi - 8; u += 13.5 + rng() * 4.5) {
        if (rng() > density) continue;
        const w = 6.4 + rng() * 2.6, d = 6.8 + rng() * 2.8, hh = 3 + rng() * 1.5;
        const jitter = (rng() - 0.5) * 2;
        const hx = r.axis === 'x' ? u : r.x + jitter;
        const hz = r.axis === 'x' ? r.z + jitter : u;
        const ry = (rng() - 0.5) * 0.08 + (r.axis === 'z' ? PI / 2 : 0);
        houses.push({ x: hx, z: hz, ry, sx: w, sy: hh, sz: d, c: pick(housePal) });
        roofItems.push({
          x: hx, y: hh, z: hz, ry: ry + (rng() < 0.5 ? PI / 2 : 0),
          sx: w * 1.12, sy: 1.7 + rng() * 1.1, sz: d * 1.12, c: pick(roofPal),
        });
        if (rng() < 0.75) {
          const fz = r.axis === 'x' ? hz + Math.sign(b.cz - hz) * -(d / 2 + 0.3) : hz;
          const fx = r.axis === 'x' ? hx : hx + Math.sign(b.cx - hx) * -(w / 2 + 0.3);
          houseWin.push(fx, 1.7, fz);
          houseWinPh.push(rng() * PI * 2);
        }
      }
    }
    const nT = 2 + Math.floor(rng() * 3);
    for (let k = 0; k < nT; k++) {
      addTree(b.x0 + 14 + rng() * (b.w - 28), b.z0 + 16 + rng() * (b.d - 32), 0.8 + rng() * 0.7);
    }
    edgeTrees(b, { step: 30 });
  }

  function fillMidrise(b) {
    pads.walk.push({ ...padItem(b), c: pick(padPal) });
    const edges = [
      { horiz: true, sign: 1, at: b.z0 },
      { horiz: true, sign: -1, at: b.z1 },
      { horiz: false, sign: 1, at: b.x0 },
      { horiz: false, sign: -1, at: b.x1 },
    ];
    edges.forEach((e) => {
      const lo = (e.horiz ? b.x0 : b.z0) + (e.horiz ? 2 : 17);
      const hi = (e.horiz ? b.x1 : b.z1) - (e.horiz ? 2 : 17);
      if (hi - lo < 16) return;
      let u = lo;
      while (u < hi - 13) {
        const len = Math.min(16 + rng() * 26, hi - u);
        if (rng() < 0.8) {
          const depth = 11 + rng() * 5;
          const h = 8 + Math.pow(rng(), 1.5) * 15;
          const fix = e.at + e.sign * (depth / 2 + 0.4);
          const item = {
            x: e.horiz ? u + len / 2 : fix,
            z: e.horiz ? fix : u + len / 2,
            ry: e.horiz ? 0 : PI / 2,
            sx: len - 2.5, sy: h, sz: depth, c: pick(wallPal),
          };
          (h < 12.5 ? slabsLow : (rng() < 0.5 ? slabsTall : slabsTall2)).push(item);
          const wx = e.horiz ? len - 2.5 : depth, wz = e.horiz ? depth : len - 2.5;
          if (rng() < 0.7) addAC(item.x, item.z, h, wx, wz);
        }
        u += len + 2 + rng() * 5;
      }
    });
    const nT = 2 + Math.floor(rng() * 3);
    for (let k = 0; k < nT; k++) {
      addTree(b.cx + (rng() - 0.5) * b.w * 0.4, b.cz + (rng() - 0.5) * b.d * 0.4, 0.75 + rng() * 0.5);
    }
    edgeTrees(b);
    curbCars(b);
  }

  function fillDowntown(b) {
    pads.walk.push({ ...padItem(b), c: pick(padPal) });
    const pw = b.w * (0.68 + rng() * 0.22), pd = b.d * (0.68 + rng() * 0.22);
    const ph = 6 + rng() * 5;
    const px = b.cx + (rng() - 0.5) * (b.w - pw) * 0.5;
    const pz = b.cz + (rng() - 0.5) * (b.d - pd) * 0.5;
    podiums.push({ x: px, z: pz, sx: pw, sy: ph, sz: pd, c: pick(wallPal) });
    addAC(px, pz, ph, pw, pd);
    const falloff = clamp01(1 - Math.hypot(b.cx + 300, b.cz + 150) / 420);
    const nT = 1 + (rng() < 0.6 ? 1 : 0);
    for (let t = 0; t < nT; t++) {
      const tw = 15 + rng() * 11, td = 15 + rng() * 11;
      const th = Math.min(118, 26 + Math.pow(rng(), 1.15) * 100 * (0.3 + 0.7 * falloff));
      const tx = px + (rng() - 0.5) * Math.max(0, pw - tw) * 0.7;
      const tz = pz + (rng() - 0.5) * Math.max(0, pd - td) * 0.7;
      const list = rng() < 0.5 ? towersA : towersB;
      const tint = pick(glassPal);
      list.push({ x: tx, y: ph, z: tz, sx: tw, sy: th, sz: td, c: tint });
      let topY = ph + th, w2 = tw, d2 = td;
      if (th > 55 && rng() < 0.8) {
        w2 = tw * 0.68; d2 = td * 0.68;
        const h2 = th * 0.24;
        list.push({ x: tx, y: topY, z: tz, sx: w2, sy: h2, sz: d2, c: tint });
        topY += h2;
        if (th > 90 && rng() < 0.7) {
          const h3 = th * 0.11;
          list.push({ x: tx, y: topY, z: tz, sx: tw * 0.42, sy: h3, sz: td * 0.42, c: tint });
          topY += h3;
          w2 = tw * 0.42; d2 = td * 0.42;
        }
      } else {
        addAC(tx, tz, topY, tw, td);
      }
      towerTop(tx, tz, topY, w2, d2);
    }
    curbCars(b);
    if (rng() < 0.6) addTree(b.x0 + 6 + rng() * (b.w - 12), b.z0 + 6 + rng() * (b.d - 12), 0.8);
  }

  function fillCorridor(b) {
    pads.under.push(padItem(b));
    // parked cars + scrub under the elevated deck
    for (let k = 0; k < 5; k++) {
      if (rng() < 0.7) {
        parkedItems.push({
          x: HWX + 12 + rng() * 16, y: 0.01, z: b.z0 + 6 + rng() * (b.d - 12),
          ry: rng() < 0.5 ? PI / 2 : 0, c: pick(carPal),
        });
      }
    }
    for (let k = 0; k < 3; k++) addTree(b.x0 + 3 + rng() * 10, b.z0 + 8 + rng() * (b.d - 16), 0.6 + rng() * 0.5);
    if (rng() < 0.6) {
      const wl = 13 + rng() * 7;
      slabsLow.push({
        x: b.x0 + 9 + rng() * 4, z: b.z0 + 12 + rng() * (b.d - 24),
        sx: wl, sy: 4.5 + rng() * 2, sz: 10 + rng() * 3, ry: 0, c: pick(wallPal),
      });
    }
  }

  function fillArena(b) {
    pads.walk.push({ ...padItem(b), c: pick(padPal) });
    const ax = b.cx, az = b.cz;
    const arenaMat = [glassMatA, roofDark, roofDark];
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.06, 1, 32), arenaMat);
    bowl.scale.set(28, 12, 22);
    bowl.position.set(ax, 6, az);
    world.add(bowl);
    const cap = new THREE.Mesh(
      new THREE.SphereGeometry(1, 24, 10, 0, PI * 2, 0, PI / 2),
      new THREE.MeshStandardMaterial({ color: '#d5d9de', roughness: 0.5, metalness: 0.15 })
    );
    cap.scale.set(28.6, 7, 22.6);
    cap.position.set(ax, 12, az);
    world.add(cap);
    for (let k = 0; k < 20; k++) {
      const a = (k / 20) * PI * 2;
      crowns[3].push(ax + Math.cos(a) * 28.8, 10.5, az + Math.sin(a) * 22.8);
      crownPh[3].push(rng() * PI * 2);
    }
    beaconPos.push(ax, 20.5, az);
    beaconPh.push(rng() * PI * 2);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * PI * 2 + 0.3;
      addPalm(ax + Math.cos(a) * 34, az + Math.sin(a) * 27.5, 0.9 + rng() * 0.25);
    }
    parkRow(b.x0 + 6, b.z1 - 5, 0, Math.floor(b.w / 3.4) - 3, 3.4, 0.6);
  }

  function fillPark(b) {
    pads.park.push(padItem(b));
    pathItems.push(
      { x: b.cx, y: 0.16, z: b.cz, rx: -PI / 2, ry: 0.5, sx: Math.hypot(b.w, b.d) * 0.86, sy: 3.4 },
      { x: b.cx, y: 0.17, z: b.cz, rx: -PI / 2, ry: -0.55, sx: Math.hypot(b.w, b.d) * 0.86, sy: 3.4 },
    );
    for (let k = 0; k < 15; k++) {
      addTree(b.x0 + 5 + rng() * (b.w - 10), b.z0 + 5 + rng() * (b.d - 10), 0.9 + rng() * 0.8);
    }
    // little gold-roofed bandstand where the paths cross
    const bs = new THREE.Mesh(
      new THREE.ConeGeometry(3.4, 2.1, 6),
      new THREE.MeshStandardMaterial({ color: '#e9b23d', roughness: 0.5 })
    );
    bs.position.set(b.cx, 4.1, b.cz);
    world.add(bs);
    const postMat = new THREE.MeshStandardMaterial({ color: '#241a3a' });
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * PI * 2;
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 3.2, 5), postMat);
      p.position.set(b.cx + Math.cos(a) * 2.6, 1.6, b.cz + Math.sin(a) * 2.6);
      world.add(p);
    }
    edgeTrees(b, { step: 20 });
  }

  function fillLakePark(b) {
    pads.park.push(padItem(b));
    const lx = b.cx, lz = b.cz;
    const shore = new THREE.Mesh(new THREE.RingGeometry(0.88, 1, 48), matPath);
    shore.rotation.x = -PI / 2;
    shore.scale.set(38, 31, 1);
    shore.position.set(lx, 0.06, lz);
    world.add(shore);
    const lake = new THREE.Mesh(
      new THREE.CircleGeometry(1, 48),
      dayNight(new THREE.MeshStandardMaterial({ roughness: 0.18, metalness: 0.4 }), '#2f9bc0', '#152a44')
    );
    lake.rotation.x = -PI / 2;
    lake.scale.set(34, 27.5, 1);
    lake.position.set(lx, 0.1, lz);
    world.add(lake);
    // Eola-style fountain
    const basin = new THREE.Mesh(
      new THREE.CylinderGeometry(2.6, 3, 0.8, 20),
      new THREE.MeshStandardMaterial({ color: '#e8e4da', roughness: 0.6 })
    );
    basin.position.set(lx, 0.4, lz);
    world.add(basin);
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(1.7, 18, 8, 0, PI * 2, 0, PI / 2),
      new THREE.MeshStandardMaterial({ color: '#3fae9f', roughness: 0.35, emissive: '#3fae9f', emissiveIntensity: 0.25 })
    );
    dome.position.set(lx, 0.8, lz);
    world.add(dome);
    fountainJet = new THREE.Mesh(
      new THREE.ConeGeometry(0.6, 5.6, 10),
      new THREE.MeshStandardMaterial({
        color: '#dff2ff', emissive: '#bfe6ff', emissiveIntensity: 0.4,
        transparent: true, opacity: 0.75, depthWrite: false,
      })
    );
    fountainJet.position.set(lx, 3.4, lz);
    world.add(fountainJet);
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * PI * 2 + 0.2;
      if (rng() < 0.55) addPalm(lx + Math.cos(a) * 40.5, lz + Math.sin(a) * 33, 0.85 + rng() * 0.3);
      else addTree(lx + Math.cos(a) * 41, lz + Math.sin(a) * 33.5, 1 + rng() * 0.5);
    }
    pathItems.push(
      { x: lx, y: 0.16, z: b.z0 + (lz - 31 - b.z0) / 2, rx: -PI / 2, sx: 3.2, sy: lz - 31 - b.z0 },
      { x: b.x0 + (lx - 38 - b.x0) / 2, y: 0.16, z: lz, rx: -PI / 2, sx: lx - 38 - b.x0, sy: 3.2 },
    );
    edgeTrees(b, { step: 20 });
  }

  for (const b of blocks) {
    if (b.kind === 'resi') fillResi(b);
    else if (b.kind === 'midrise') fillMidrise(b);
    else if (b.kind === 'downtown') fillDowntown(b);
    else if (b.kind === 'corridor') fillCorridor(b);
    else if (b.kind === 'arena') fillArena(b);
    else if (b.kind === 'park') fillPark(b);
    else if (b.kind === 'lakepark') fillLakePark(b);
  }

  // ------------------------------------------------ stadium plaza
  {
    // plaza paving as a frame around the bowl + a small interior apron —
    // never underneath the pitch, so the giant plane can't z-fight the grass
    const plazaMat = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.95 }), '#d3cec1', '#241d38');
    const PW = 142.75, PD = 116.75, HX2 = 68, HZ2 = 52;
    [
      [0, (-PD - HZ2) / 2, PW * 2, PD - HZ2],
      [0, (PD + HZ2) / 2, PW * 2, PD - HZ2],
      [(-PW - HX2) / 2, 0, PW - HX2, HZ2 * 2],
      [(PW + HX2) / 2, 0, PW - HX2, HZ2 * 2],
      [0, 0, 124, 92, 0.002],            // interior apron under the bowl floor
    ].forEach(([px, pz, w, d, py]) => {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(w, d), plazaMat);
      p.rotation.x = -PI / 2;
      p.position.set(px, py || 0.0045, pz);
      p.receiveShadow = true;
      world.add(p);
    });
    // walkway spokes out the four gates
    pathItems.push(
      { x: 118, y: 0.16, z: 0, rx: -PI / 2, sx: 49, sy: 9, c: '#e8cf96' },
      { x: -120, y: 0.16, z: 0, rx: -PI / 2, sx: 45, sy: 9, c: '#e8cf96' },
      { x: 0, y: 0.16, z: 101, rx: -PI / 2, sx: 9, sy: 31, c: '#e8cf96' },
      { x: 0, y: 0.16, z: -101, rx: -PI / 2, sx: 9, sy: 31, c: '#e8cf96' },
    );
    // palm colonnades on the gate walkways
    for (let x = 102; x <= 138; x += 12) { addPalm(x, 8.5, 1); addPalm(x, -8.5, 1); }
    for (let x = -104; x >= -138; x -= 12) { addPalm(x, 8.5, 1); addPalm(x, -8.5, 1); }
    for (let z = 90; z <= 112; z += 11) { addPalm(8.5, z, 0.95); addPalm(-8.5, z, 0.95); }
    for (let z = -90; z >= -112; z -= 11) { addPalm(8.5, z, 0.95); addPalm(-8.5, z, 0.95); }
    // banner poles around the ring road edge
    const perim = [];
    for (let x = -120; x <= 120; x += 30) perim.push([x, 112.5], [x, -112.5]);
    for (let z = -84; z <= 84; z += 28) perim.push([138.5, z], [-138.5, z]);
    perim.forEach(([x, z], i) => {
      poleItems.push({ x, z });
      flagItems.push({
        x, y: 7.15, z, ry: rng() * PI * 2,
        c: i % 2 ? '#e9b23d' : '#5f2f9e',
      });
    });
    // corner parking fields with painted stalls
    [[118, -92, 34, 26], [-118, 92, 34, 26], [118, 92, 30, 22], [-118, -92, 30, 22]].forEach(([x, z, w, d]) => {
      pads.lot.push({ x, y: 0.05, z, rx: -PI / 2, sx: w, sy: d });
      [z - d / 4 - 1, z + d / 4 + 1].forEach((rowZ, ri) => {
        for (let sx = x - w / 2 + 2; sx <= x + w / 2 - 2; sx += 3.3) {
          dashItems.push({ x: sx, y: 0.16, z: rowZ, rx: -PI / 2, sx: 0.18, sy: 4.6 });
        }
        parkRow(x - w / 2 + 3.6, rowZ, 0, Math.floor((w - 6) / 3.3), 3.3, 0.55);
      });
    });
    [[128, -101], [-128, 101], [128, 103], [-128, -103]].forEach(([x, z]) => addPalm(x, z, 0.9 + rng() * 0.2));
  }

  // ------------------------------------------------ I-4 elevated highway
  {
    const deckMat = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.9 }), '#a9a49b', '#2e2947');
    const railMat = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.85 }), '#d2cdc3', '#3a3455');
    const deck = new THREE.Mesh(new THREE.BoxGeometry(16, 1.5, 1240), deckMat);
    deck.position.set(HWX, 9, 0);
    deck.castShadow = true;
    world.add(deck);
    [[-7.8], [7.8]].forEach(([o]) => {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.05, 1240), railMat);
      rail.position.set(HWX + o, 10.2, 0);
      world.add(rail);
    });
    const median = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.9, 1240), railMat);
    median.position.set(HWX, 10.15, 0);
    world.add(median);
    for (let z = -604; z <= 604; z += 27) {
      if (GZ.some((g) => Math.abs(z - g) < 11)) continue;
      pierItems.push({ x: HWX, z, sx: 1.7, sy: 8.3, sz: 8.6 });
    }
    // deck lighting masts
    for (let z = -580; z <= 580; z += 58) {
      lampItems.push({ x: HWX, y: 9.75, z, ry: z % 116 === 0 ? PI / 2 : -PI / 2, sx: 0.9, sy: 0.9, sz: 0.9 });
      lampGlow.push(HWX + (z % 116 === 0 ? 1.28 : -1.28), 14.65, z);
      lampGlowPh.push(rng() * PI * 2);
    }
  }

  // ------------------------------------------------ construction cranes
  function addCrane(x, z, h) {
    const g = new THREE.Group();
    const yellow = new THREE.MeshStandardMaterial({ color: '#e0a63c', roughness: 0.6 });
    const mast = new THREE.Mesh(new THREE.BoxGeometry(1.3, h, 1.3), yellow);
    mast.position.y = h / 2;
    g.add(mast);
    const jib = new THREE.Group();
    jib.position.y = h + 0.5;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(19, 0.85, 0.85), yellow);
    arm.position.x = 6.5;
    const tail = new THREE.Mesh(new THREE.BoxGeometry(4.6, 1.5, 1.3), new THREE.MeshStandardMaterial({ color: '#4a4a52', roughness: 0.7 }));
    tail.position.x = -4;
    const cable = new THREE.Mesh(new THREE.BoxGeometry(0.09, 7.5, 0.09), new THREE.MeshStandardMaterial({ color: '#33333a' }));
    cable.position.set(12.5, -3.9, 0);
    jib.add(arm, tail, cable);
    g.add(jib);
    g.position.set(x, 0, z);
    world.add(g);
    cranes.push(jib);
  }
  addCrane(-262, -212, 36);
  addCrane(-372, -44, 30);

  // ------------------------------------------------ street lamps + trees ring
  for (const st of streets) {
    if (Math.abs(st.at) > 440) continue;
    let side = 1;
    for (let u = st.from + 14; u < st.to - 8; u += 38) {
      side = -side;
      if (crossings(st).some((c) => Math.abs(u - c) < 12)) continue;
      const off = st.at + side * 6.3;
      const [lx, lz] = st.axis === 'x' ? [u, off] : [off, u];
      if (Math.hypot(lx, lz) > 520) continue;
      // arm faces the roadway
      const ry = st.axis === 'x' ? (side > 0 ? PI / 2 : -PI / 2) : (side > 0 ? PI : 0);
      lampItems.push({ x: lx, z: lz, ry });
      lampGlow.push(
        lx + Math.cos(ry) * 1.42, 5.42, lz - Math.sin(ry) * 1.42
      );
      lampGlowPh.push(rng() * PI * 2);
    }
  }
  // soft forest ring so the suburbs end in greenery, not a hard edge
  for (let i = 0; i < 260; i++) {
    const a = rng() * PI * 2, r = 528 + rng() * 62;
    addTree(Math.cos(a) * r, Math.sin(a) * r, 1 + rng() * 1.4);
  }

  // ------------------------------------------------ build the instanced world
  buildInstanced(flatGeo, matWalk, [...walkItems, ...sqWalkItems], { receive: true });
  buildInstanced(flatGeo, matRoad, [...roadItems, ...sqRoadItems], { receive: true });
  buildInstanced(flatGeo, matDash, dashItems);
  buildInstanced(flatGeo, matWalk, pads.walk, { receive: true });
  buildInstanced(flatGeo, matLawn, pads.lawn);
  buildInstanced(flatGeo, matPark, pads.park);
  buildInstanced(flatGeo, matLot, pads.lot, { receive: true });
  buildInstanced(flatGeo, matUnder, pads.under, { receive: true });
  buildInstanced(flatGeo, matPath, pathItems);
  buildInstanced(blockGeo, facMats(midMatLow), slabsLow);
  buildInstanced(blockGeo, facMats(midMatTall), slabsTall);
  buildInstanced(blockGeo, facMats(midMatTall2), slabsTall2);
  buildInstanced(blockGeo, facMats(midMatLow), podiums);
  buildInstanced(blockGeo, facMats(glassMatA), towersA);
  buildInstanced(blockGeo, facMats(glassMatB), towersB);
  buildInstanced(blockGeo, matHouse, houses);
  buildInstanced(prismGeo, matRoofP, roofItems);
  buildInstanced(acGeo, matAC, acItems);
  buildInstanced(antennaGeo, matLamp, antennaItems);
  buildInstanced(blockGeo, matPier, pierItems);
  buildInstanced(trunkGeo, matTrunk, treeTrunks);
  buildInstanced(canopyGeo, matCanopy, treeCanopies);
  buildInstanced(palmTrunkGeo, matPalmTrunk, palmTrunks, { shadow: true });
  buildInstanced(palmCrownGeo, matPalmCrown, palmCrowns, { shadow: true });
  buildInstanced(lampGeo, matLamp, lampItems);
  buildInstanced(poleGeo, matLamp, poleItems, { shadow: true });
  buildInstanced(flagGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8, side: THREE.DoubleSide }), flagItems);
  buildInstanced(carGeo, matCar, parkedItems);

  // ------------------------------------------------ light points
  const lampPts = makePoints(lampGlow, lampGlowPh, '#ffcf8a', 2.6, 0.06);
  lampPts.userData.base = 1;
  cityLights.push(lampPts);
  crowns.forEach((c, i) => {
    if (c.length) {
      const p = makePoints(c, crownPh[i], CROWN_COLORS[i], 3.2, 0.15);
      p.userData.base = 1;
      cityLights.push(p);
    }
  });
  if (houseWin.length) {
    const hw = makePoints(houseWin, houseWinPh, '#ffd9a0', 1.7, 0);
    hw.userData.base = 0.75;
    cityLights.push(hw);
  }
  const bpts = makePoints(beaconPos, beaconPh, '#ff5a4e', 3.4, 0.35);
  bpts.userData.beacon = true;
  cityLights.push(bpts);

  // ------------------------------------------------ moving traffic
  {
    const cars = trafficSys.cars;
    function laneCars(axis, at, from, to, off, dir, speed, n, y) {
      const len = to - from;
      const ry = axis === 'x' ? (dir > 0 ? 0 : PI) : (dir > 0 ? -PI / 2 : PI / 2);
      for (let i = 0; i < n; i++) {
        cars.push({
          axis, off, from, to, len, dir, y,
          speed: speed * (0.85 + rng() * 0.35),
          u0: rng() * len, ry, c: pick(carPal),
        });
      }
    }
    for (const st of streets) {
      if (Math.abs(st.at) > 440) continue;
      const n = Math.max(1, Math.round((st.to - st.from) / 300));
      if (st.axis === 'x') {
        laneCars('x', st.at, st.from, st.to, st.at + 2.6, 1, 11, n, 0.01);
        laneCars('x', st.at, st.from, st.to, st.at - 2.6, -1, 11, n, 0.01);
      } else {
        laneCars('z', st.at, st.from, st.to, st.at - 2.6, 1, 11, n, 0.01);
        laneCars('z', st.at, st.from, st.to, st.at + 2.6, -1, 11, n, 0.01);
      }
    }
    [[2.3, 1], [5.4, 1], [-2.3, -1], [-5.4, -1]].forEach(([o, dir]) => {
      laneCars('z', HWX, -618, 618, HWX + o, dir, 32, 8, 9.76);
    });
    trafficSys.body = new THREE.InstancedMesh(carGeo, matCar, cars.length);
    trafficSys.glowF = new THREE.InstancedMesh(glowFGeo,
      new THREE.MeshStandardMaterial({ color: '#2a2d33', emissive: '#ffe9c0', emissiveIntensity: 0.3 }), cars.length);
    trafficSys.glowR = new THREE.InstancedMesh(glowRGeo,
      new THREE.MeshStandardMaterial({ color: '#2a2226', emissive: '#ff4b3c', emissiveIntensity: 0.15 }), cars.length);
    const col = new THREE.Color();
    [trafficSys.body, trafficSys.glowF, trafficSys.glowR].forEach((m) => {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      world.add(m);
    });
    cars.forEach((c, i) => trafficSys.body.setColorAt(i, col.set(c.c)));
    trafficSys.body.instanceColor.needsUpdate = true;
  }
}

// ============================================================
// Puffy drifting clouds (fade out at night)
// ============================================================
const cloudMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, transparent: true, opacity: 0.95 });
const clouds = new THREE.Group();
world.add(clouds);
{
  const puffGeo = new THREE.SphereGeometry(1, 10, 8);
  for (let i = 0; i < 12; i++) {
    const g = new THREE.Group();
    const puffs = 3 + Math.floor(rng() * 3);
    for (let p = 0; p < puffs; p++) {
      const m = new THREE.Mesh(puffGeo, cloudMat);
      m.position.set((p - puffs / 2) * 11 + (rng() - 0.5) * 5, (rng() - 0.5) * 3.5, (rng() - 0.5) * 8);
      m.scale.set(8 + rng() * 11, 4 + rng() * 3.2, 6.5 + rng() * 5);
      g.add(m);
    }
    // drift runs along +x, so park each cloud in a z-lane clear of the stadium
    g.position.set(
      (rng() - 0.5) * 1240,
      240 + rng() * 95,
      (rng() < 0.5 ? -1 : 1) * (190 + rng() * 380)
    );
    g.userData.speed = 1.5 + rng() * 2.5;
    clouds.add(g);
  }
}

// ============================================================
// TerraCover panel system
// ============================================================
const COLS = 53, ROWS = 35, PANEL = 2.0;
const PANEL_COUNT = COLS * ROWS; // 1855
const coverGeo = new THREE.BoxGeometry(PANEL * 0.965, 0.07, PANEL * 0.965);
const coverMat = new THREE.MeshStandardMaterial({
  color: '#dde6ea', roughness: 0.35, metalness: 0.05,
  transparent: true, opacity: 0.95,
});
const coverMesh = new THREE.InstancedMesh(coverGeo, coverMat, PANEL_COUNT);
coverMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
coverMesh.receiveShadow = true;
coverMesh.visible = false;
world.add(coverMesh);

const panelData = [];
{
  let maxDelay = 0;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const x = (c - (COLS - 1) / 2) * PANEL;
      const z = (r - (ROWS - 1) / 2) * PANEL;
      const delay = c * 1.0 + r * 0.55 + rng() * 0.9;
      maxDelay = Math.max(maxDelay, delay);
      panelData.push({ x, z, delay });
    }
  }
  panelData.forEach((p) => (p.delay = (p.delay / maxDelay) * 0.82));
}

const cover = { p: 0, target: 0, resolvers: [] };
function updateCoverInstances() {
  const p = cover.p;
  for (let i = 0; i < PANEL_COUNT; i++) {
    const d = panelData[i];
    const a = clamp01((p - d.delay) / 0.18);
    const e = easeOutCubic(a);
    if (a <= 0) {
      dummy.position.set(d.x, -5, d.z);
      dummy.scale.setScalar(0.0001);
    } else {
      dummy.position.set(d.x, 0.135 + (1 - e) * 22, d.z);
      dummy.scale.set(e, 1, e);
    }
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    coverMesh.setMatrixAt(i, dummy.matrix);
  }
  coverMesh.instanceMatrix.needsUpdate = true;
  coverMesh.visible = p > 0.001;
}
updateCoverInstances();

function setCover(target) {
  cover.target = target;
  if (Math.abs(cover.p - target) < 0.0001) return Promise.resolve(true);
  return new Promise((res) => cover.resolvers.push(res));
}

const deployFill = document.getElementById('deployFill');
const deployLabel = document.getElementById('deployLabel');
const deployRead = document.getElementById('deployRead');
function updateDeployUI() {
  const placed = Math.round(clamp01(cover.p / 0.82) * PANEL_COUNT);
  const shown = Math.min(PANEL_COUNT, placed);
  deployFill.style.width = `${Math.round(clamp01(cover.p) * 100)}%`;
  deployRead.textContent = `${fmt.format(shown)} / ${fmt.format(PANEL_COUNT)} PANELS`;
  if (cover.p > 0.001 && cover.p < 0.999) {
    deployLabel.textContent = cover.target === 1 ? 'DEPLOYING…' : 'RETRACTING…';
  } else if (cover.p >= 0.999) {
    deployLabel.textContent = 'RETRACT COVER';
  } else {
    deployLabel.textContent = 'DEPLOY TERRACOVER';
  }
}

// ============================================================
// Event kits
// ============================================================
function popGroup(g) {
  g.visible = true;
  g.userData.pop = { t: 0 };
}
function hideGroup(g) {
  g.visible = false;
  g.scale.set(1, 1, 1);
}

// ---------- CONCERT ----------
const concertKit = new THREE.Group();
world.add(concertKit);
{
  const dark = new THREE.MeshStandardMaterial({ color: '#15101f', roughness: 0.7 });
  const truss = new THREE.MeshStandardMaterial({ color: '#0d0913', roughness: 0.5, metalness: 0.4 });

  const deck = new THREE.Mesh(new THREE.BoxGeometry(15, 1.7, 26), dark);
  deck.position.set(43.5, 0.85, 0);
  deck.castShadow = true;
  concertKit.add(deck);

  const roof = new THREE.Mesh(new THREE.BoxGeometry(17, 1.2, 30), truss);
  roof.position.set(43.5, 15, 0);
  roof.castShadow = true;
  concertKit.add(roof);
  [[36.5, -14], [36.5, 14], [50, -14], [50, 14]].forEach(([x, z]) => {
    const c = new THREE.Mesh(new THREE.BoxGeometry(0.9, 14.5, 0.9), truss);
    c.position.set(x, 7.9, z);
    concertKit.add(c);
  });

  const led = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 11),
    new THREE.MeshStandardMaterial({ map: ledTex, emissive: '#ffffff', emissiveMap: ledTex, emissiveIntensity: 0.5, roughness: 0.4 })
  );
  led.rotation.y = -Math.PI / 2;
  led.position.set(50.4, 8.2, 0);
  concertKit.add(led);
  concertKit.userData.led = led;

  [-19, 19].forEach((z) => {
    const s = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 5.5),
      new THREE.MeshStandardMaterial({ color: '#101018', emissive: '#6a5acd', emissiveIntensity: 0.4, roughness: 0.4 })
    );
    s.rotation.y = -Math.PI / 2 + (z > 0 ? -0.3 : 0.3);
    s.position.set(44, 8, z);
    concertKit.add(s);
  });

  [-11.5, 11.5].forEach((z) => {
    for (let i = 0; i < 7; i++) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.55, 1.15), dark);
      sp.position.set(36.8, 13.4 - i * 0.62, z + Math.sin(i * 0.28) * 0.3);
      concertKit.add(sp);
    }
  });

  const foh = new THREE.Mesh(new THREE.BoxGeometry(5.5, 2.3, 6.5), dark);
  foh.position.set(-4, 1.15, 0);
  foh.castShadow = true;
  concertKit.add(foh);
  [-21, 21].forEach((z) => {
    const t = new THREE.Mesh(new THREE.BoxGeometry(1.5, 7, 1.5), truss);
    t.position.set(-2, 3.5, z);
    concertKit.add(t);
  });
  const barr = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.1, 30), dark);
  barr.position.set(34.8, 0.55, 0);
  concertKit.add(barr);

  const beams = new THREE.Group();
  concertKit.add(beams);
  concertKit.userData.beams = beams;
  const beamGeo = new THREE.ConeGeometry(3.4, 36, 14, 1, true);
  const beamCols = ['#e9b23d', '#8b5cf6', '#ffffff'];
  for (let i = 0; i < 8; i++) {
    const m = new THREE.MeshBasicMaterial({
      color: beamCols[i % 3], transparent: true, opacity: 0.09,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    });
    const holder = new THREE.Group();
    holder.position.set(36.8, 14.6, -12 + (24 / 7) * i);
    const cone = new THREE.Mesh(beamGeo, m);
    cone.position.y = -18;
    holder.add(cone);
    holder.userData.phase = i * 0.9;
    beams.add(holder);
  }

  // GA crowd covering the WHOLE floor — barrier line back to the far wall,
  // full width, minus chamfered back corners and the FOH riser.
  const N = IS_MOBILE ? 11000 : 26000;
  const bodies = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.16, 0.26, 1.55, 6),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 }), N);
  const heads = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.16, 5, 4),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8 }), N);
  const bodyPal = ['#2b2b3a', '#3d2f52', '#513a2c', '#23383a', '#4a2440', '#33334a', '#5a4632', '#20242c'];
  const skinPal = ['#8d5a3b', '#c58c60', '#5c3a26', '#e0ac84', '#a9714b', '#3e2a1c'];
  const col = new THREE.Color();
  for (let i = 0; i < N; i++) {
    const x = 34.5 - Math.pow(rng(), 1.15) * 92; // slight front-of-stage bias
    const z = (rng() * 2 - 1) * 41.9;
    if (Math.abs(x) + Math.abs(z) > 89.5) { i--; continue; }          // chamfered corners
    if (x > -7.6 && x < -0.4 && Math.abs(z) < 4.2) { i--; continue; } // FOH riser footprint
    const s = 0.86 + rng() * 0.3;
    dummy.position.set(x, (1.55 * s) / 2 + 0.12, z);
    dummy.scale.set(s, s, s);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.updateMatrix();
    bodies.setMatrixAt(i, dummy.matrix);
    col.set(bodyPal[Math.floor(rng() * bodyPal.length)]);
    if (rng() < 0.05) col.set('#e9b23d');
    bodies.setColorAt(i, col);
    dummy.position.y = 1.55 * s + 0.16;
    dummy.updateMatrix();
    heads.setMatrixAt(i, dummy.matrix);
    heads.setColorAt(i, col.set(skinPal[Math.floor(rng() * skinPal.length)]));
  }
  bodies.instanceColor.needsUpdate = true;
  heads.instanceColor.needsUpdate = true;
  concertKit.add(bodies, heads);

  // seated crowd packing every bowl row shoulder-to-shoulder — sold-out look
  const seatPal = [...bodyPal, '#5f2f9e', '#4b2382', '#3d2f52'];
  const seatSpots = [];
  const SEAT_STEP = IS_MOBILE ? 0.65 : 0.36; // sparser rows on phones
  rowSpots.forEach((sp) => {
    const count = Math.max(2, Math.round((sp.len * 0.95) / SEAT_STEP));
    for (let k = 0; k < count; k++) {
      const u = ((k + 0.5) / count - 0.5) * 0.95 * sp.len + (rng() - 0.5) * 0.2;
      seatSpots.push(sp.x + Math.cos(sp.rot) * u, sp.y - 0.12, sp.z - Math.sin(sp.rot) * u);
    }
  });
  const SEATED = seatSpots.length / 3;
  const seated = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.15, 0.19, 0.85, 5),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 }),
    SEATED
  );
  for (let i = 0; i < SEATED; i++) {
    const sc = 0.85 + rng() * 0.3;
    dummy.position.set(seatSpots[i * 3], seatSpots[i * 3 + 1], seatSpots[i * 3 + 2]);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    seated.setMatrixAt(i, dummy.matrix);
    col.set(rng() < 0.07 ? '#e9b23d' : seatPal[Math.floor(rng() * seatPal.length)]);
    seated.setColorAt(i, col);
  }
  seated.instanceColor.needsUpdate = true;
  concertKit.add(seated);

  // GPU crowd motion — per-instance phase hashed from position, patched into the
  // standard material so 35k+ people animate with zero per-frame CPU work.
  // Pit: beat-synced pogo (bigger near the stage) + idle sway.
  // Bowl: constant bob + a rolling stadium wave circling every ~7s.
  const crowdU = { uTime: { value: 0 }, uEnergy: { value: 1 } };
  concertKit.userData.crowdU = crowdU;
  const HASH = `
    vec2 ip = vec2(instanceMatrix[3].x, instanceMatrix[3].z);
    float h1 = fract(sin(dot(ip, vec2(127.1, 311.7))) * 43758.5453);
    float h2 = fract(sin(dot(ip, vec2(269.5, 183.3))) * 43758.5453);`;
  const PIT_MOVE = HASH + `
    float beat = sin(uTime * 4.6 + h1 * 2.8);
    float amp = (0.10 + h2 * 0.32) * (0.4 + 0.6 * smoothstep(-58.0, 30.0, ip.x)) * uEnergy;
    transformed.y += max(0.0, beat) * amp;
    transformed.x += sin(uTime * 2.1 + h1 * 6.2832) * 0.05;
    transformed.z += cos(uTime * 1.7 + h2 * 6.2832) * 0.05;`;
  const BOWL_MOVE = HASH + `
    float wave = smoothstep(0.90, 0.995, sin(atan(ip.y, ip.x) - uTime * 0.85));
    transformed.y += max(0.0, sin(uTime * 4.6 + h1 * 3.4)) * (0.04 + 0.11 * h2) * uEnergy + wave * 0.55;
    transformed.x += sin(uTime * 1.9 + h1 * 6.2832) * 0.035;
    transformed.z += cos(uTime * 1.6 + h2 * 6.2832) * 0.035;`;
  const animateCrowd = (mat, move) => {
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = crowdU.uTime;
      sh.uniforms.uEnergy = crowdU.uEnergy;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uEnergy;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>' + move);
    };
    mat.customProgramCacheKey = () => move;
  };
  animateCrowd(bodies.material, PIT_MOVE);
  animateCrowd(heads.material, PIT_MOVE);
  animateCrowd(seated.material, BOWL_MOVE);
}
hideGroup(concertKit);

// ============================================================
// Ambient people — shared builders for the daytime event crowds
// ============================================================
const personBodyGeo = new THREE.CylinderGeometry(0.16, 0.24, 1.45, 6);
const personHeadGeo = new THREE.SphereGeometry(0.15, 6, 5);
const SKIN_PAL = ['#8d5a3b', '#c58c60', '#5c3a26', '#e0ac84', '#a9714b', '#3e2a1c'];
const FLOOR = 0.17; // top surface of a deployed TerraCover panel

// walkable-aisle lattice: nodes at every (x, z) intersection, edges along the
// aisles; crossXs restricts north–south links to the given aisle columns
function aisleGraph(xs, zs, crossXs = null) {
  const nodes = [], adj = [];
  for (let zi = 0; zi < zs.length; zi++) {
    for (let xi = 0; xi < xs.length; xi++) { nodes.push({ x: xs[xi], z: zs[zi] }); adj.push([]); }
  }
  const id = (xi, zi) => zi * xs.length + xi;
  const link = (a, b) => { adj[a].push(b); adj[b].push(a); };
  for (let zi = 0; zi < zs.length; zi++)
    for (let xi = 0; xi < xs.length - 1; xi++) link(id(xi, zi), id(xi + 1, zi));
  for (let xi = 0; xi < xs.length; xi++) {
    if (crossXs && !crossXs.includes(xs[xi])) continue;
    for (let zi = 0; zi < zs.length - 1; zi++) link(id(xi, zi), id(xi, zi + 1));
  }
  return { nodes, adj };
}

// crowd wandering node-to-node along the aisle graph, so nobody clips through
// a booth; walkers bob as they go and pause now and then to browse
function makeWalkers(parent, graph, count, palette, sMin = 0.85, sRange = 0.28) {
  const bodies = new THREE.InstancedMesh(
    personBodyGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 }), count);
  const heads = new THREE.InstancedMesh(
    personHeadGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8 }), count);
  const { nodes, adj } = graph;
  const col = new THREE.Color();
  const ppl = [];
  for (let i = 0; i < count; i++) {
    const a = Math.floor(rng() * nodes.length);
    const b = adj[a][Math.floor(rng() * adj[a].length)];
    ppl.push({
      a, b, u: rng(),
      len: Math.hypot(nodes[b].x - nodes[a].x, nodes[b].z - nodes[a].z),
      speed: 1.0 + rng() * 0.9,
      s: sMin + rng() * sRange,
      phase: rng() * Math.PI * 2,
      pause: 0,
    });
    col.set(palette[Math.floor(rng() * palette.length)]);
    bodies.setColorAt(i, col);
    heads.setColorAt(i, col.set(SKIN_PAL[Math.floor(rng() * SKIN_PAL.length)]));
  }
  bodies.instanceColor.needsUpdate = true;
  heads.instanceColor.needsUpdate = true;
  parent.add(bodies, heads);

  return {
    update(t, dt) {
      for (let i = 0; i < ppl.length; i++) {
        const w = ppl[i];
        if (w.pause > 0) w.pause -= dt;
        else {
          w.u += (dt * w.speed) / w.len;
          if (w.u >= 1) {
            const prev = w.a;
            w.a = w.b;
            const nb = adj[w.b];
            let next = nb[Math.floor(Math.random() * nb.length)];
            if (nb.length > 1 && next === prev) next = nb[(nb.indexOf(prev) + 1) % nb.length];
            w.b = next;
            w.len = Math.hypot(nodes[w.b].x - nodes[w.a].x, nodes[w.b].z - nodes[w.a].z);
            w.u = 0;
            if (Math.random() < 0.16) w.pause = 1 + Math.random() * 3;
          }
        }
        const na = nodes[w.a], nb = nodes[w.b];
        const bob = w.pause > 0 ? 0 : Math.sin(t * 5.5 * w.speed + w.phase) * 0.05;
        dummy.position.set(
          na.x + (nb.x - na.x) * w.u,
          (1.45 * w.s) / 2 + FLOOR + bob,
          na.z + (nb.z - na.z) * w.u
        );
        dummy.rotation.set(0, w.phase, 0);
        dummy.scale.set(w.s, w.s, w.s);
        dummy.updateMatrix();
        bodies.setMatrixAt(i, dummy.matrix);
        dummy.position.y = 1.45 * w.s + FLOOR + 0.04 + bob;
        dummy.updateMatrix();
        heads.setMatrixAt(i, dummy.matrix);
      }
      bodies.instanceMatrix.needsUpdate = true;
      heads.instanceMatrix.needsUpdate = true;
    },
  };
}

// static people (vendors behind counters, browsers at booth fronts)
function makeStanders(parent, spots, palette) {
  const bodies = new THREE.InstancedMesh(
    personBodyGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 }), spots.length);
  const heads = new THREE.InstancedMesh(
    personHeadGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8 }), spots.length);
  const col = new THREE.Color();
  spots.forEach((sp, i) => {
    const s = 0.85 + rng() * 0.28;
    dummy.position.set(sp.x, (1.45 * s) / 2 + FLOOR, sp.z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    bodies.setMatrixAt(i, dummy.matrix);
    dummy.position.y = 1.45 * s + FLOOR + 0.04;
    dummy.updateMatrix();
    heads.setMatrixAt(i, dummy.matrix);
    col.set(palette[Math.floor(rng() * palette.length)]);
    bodies.setColorAt(i, col);
    heads.setColorAt(i, col.set(SKIN_PAL[Math.floor(rng() * SKIN_PAL.length)]));
  });
  bodies.instanceColor.needsUpdate = true;
  heads.instanceColor.needsUpdate = true;
  parent.add(bodies, heads);
}

// ---------- EXPO ----------
const expoKit = new THREE.Group();
world.add(expoKit);
{
  const pal = ['#e9b23d', '#6b3fa0', '#2ec4b6', '#ff6b5e', '#4ea8de'];
  const col = new THREE.Color();

  // booth grid — varied heights, branded fascias, welcome desk on the open side
  const spots = [];
  for (let x = -44; x <= 28; x += 8) {
    for (let z = -26; z <= 26; z += 8.6) {
      if (Math.abs(z) < 3.4) continue;
      if (x > -14 && x < 6 && Math.abs(z) < 11) continue;
      spots.push({
        x: x + (rng() - 0.5) * 0.5,
        z: z + (rng() - 0.5) * 0.5,
        h: 2.1 + rng() * (rng() < 0.14 ? 2.3 : 0.9),
        f: rng() < 0.5 ? 1 : -1,
      });
    }
  }
  const boothGeo = new THREE.BoxGeometry(3, 1, 3);
  boothGeo.translate(0, 0.5, 0);
  const bodies = new THREE.InstancedMesh(boothGeo,
    new THREE.MeshStandardMaterial({ color: '#efece4', roughness: 0.8 }), spots.length);
  bodies.castShadow = true;
  const tops = new THREE.InstancedMesh(new THREE.BoxGeometry(3.4, 0.3, 3.4),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6 }), spots.length);
  const desks = new THREE.InstancedMesh(new THREE.BoxGeometry(1.7, 0.85, 0.65),
    new THREE.MeshStandardMaterial({ color: '#f6f3ea', roughness: 0.7 }), spots.length);
  spots.forEach((sp, i) => {
    dummy.position.set(sp.x, 0.14, sp.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, sp.h, 1);
    dummy.updateMatrix();
    bodies.setMatrixAt(i, dummy.matrix);
    dummy.position.set(sp.x, 0.14 + sp.h + 0.15, sp.z);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    tops.setMatrixAt(i, dummy.matrix);
    tops.setColorAt(i, col.set(pal[i % pal.length]));
    dummy.position.set(sp.x + (rng() - 0.5) * 1.2, FLOOR + 0.42, sp.z + sp.f * 2.35);
    dummy.updateMatrix();
    desks.setMatrixAt(i, dummy.matrix);
  });
  tops.instanceColor.needsUpdate = true;
  expoKit.add(bodies, tops, desks);

  // carpet runners along the main circulation aisles
  const runner = new THREE.Mesh(new THREE.BoxGeometry(82, 0.05, 6),
    new THREE.MeshStandardMaterial({ color: '#c9982f', roughness: 0.95 }));
  runner.position.set(-8, FLOOR + 0.03, 0);
  runner.receiveShadow = true;
  expoKit.add(runner);
  const carpetPurple = new THREE.MeshStandardMaterial({ color: '#53357e', roughness: 0.95 });
  [-24, 16].forEach((x) => {
    const r = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.05, 56), carpetPurple);
    r.position.set(x, FLOOR + 0.042, 0);
    r.receiveShadow = true;
    expoKit.add(r);
  });

  // hall banners hung over the gold aisle — they sway gently in the loop
  function hallBannerTex(label, bg) {
    const [cv, ctx] = makeCanvas(192, 288);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 192, 288);
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 5;
    ctx.strokeRect(10, 10, 172, 268);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '600 22px "IBM Plex Mono", monospace';
    ctx.fillText('HALL', 96, 56);
    ctx.font = '900 128px Archivo, Arial, sans-serif';
    ctx.fillText(label, 96, 178);
    ctx.font = '600 17px "IBM Plex Mono", monospace';
    ctx.fillText('INTER.CO EXPO', 96, 254);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  const banners = [];
  const cableMat = new THREE.MeshStandardMaterial({ color: '#241a3a', roughness: 0.6 });
  ['A', 'B', 'C', 'D', 'E'].forEach((L, i) => {
    const g = new THREE.Group();
    g.position.set(-40 + i * 16, 14.2, 0);
    const tex = hallBannerTex(L, pal[i % pal.length]);
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 5.1),
      new THREE.MeshStandardMaterial({
        map: tex, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0.22,
        side: THREE.DoubleSide, roughness: 0.8,
      })
    );
    plane.position.y = -2.55;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.12, 0.12), cableMat);
    g.add(plane, bar);
    [-1.6, 1.6].forEach((cx) => {
      const c = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 8, 4), cableMat);
      c.position.set(cx, 4, 0);
      g.add(c);
    });
    banners.push(g);
    expoKit.add(g);
  });
  expoKit.userData.banners = banners;

  // gold pavilion + rotating show-car turntable at the heart of the floor
  const pav = new THREE.Mesh(new THREE.BoxGeometry(17, 0.6, 11), new THREE.MeshStandardMaterial({ color: '#e9b23d', roughness: 0.5 }));
  pav.position.set(-4, 5.6, 0);
  pav.castShadow = true;
  expoKit.add(pav);
  const pc = new THREE.MeshStandardMaterial({ color: '#241a3a', roughness: 0.7 });
  [[-11, -5.2], [-11, 5.2], [3, -5.2], [3, 5.2]].forEach(([x, z]) => {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 5.4, 8), pc);
    c.position.set(x, 2.7, z);
    expoKit.add(c);
  });

  const turn = new THREE.Group();
  turn.position.set(-4, FLOOR, 0);
  const platter = new THREE.Mesh(new THREE.CylinderGeometry(2.7, 2.9, 0.4, 28),
    new THREE.MeshStandardMaterial({ color: '#1c1428', roughness: 0.4, metalness: 0.3 }));
  platter.position.y = 0.2;
  platter.castShadow = true;
  turn.add(platter);
  // moving parts never cast: the shadow map only re-renders when flagged
  const carBody = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.55, 1.65),
    new THREE.MeshStandardMaterial({ color: '#c33d4e', roughness: 0.25, metalness: 0.55 }));
  carBody.position.y = 0.9;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.5, 1.45),
    new THREE.MeshStandardMaterial({ color: '#141a26', roughness: 0.15, metalness: 0.6 }));
  cabin.position.set(-0.25, 1.35, 0);
  const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 12);
  const wheelMat = new THREE.MeshStandardMaterial({ color: '#101014', roughness: 0.8 });
  [[-1.15, -0.75], [-1.15, 0.75], [1.15, -0.75], [1.15, 0.75]].forEach(([wx, wz]) => {
    const w = new THREE.Mesh(wheelGeo, wheelMat);
    w.rotation.x = Math.PI / 2;
    w.position.set(wx, 0.74, wz);
    turn.add(w);
  });
  turn.add(carBody, cabin);
  expoKit.add(turn);
  expoKit.userData.turn = turn;

  // service forklifts looping the perimeter lane
  const XMIN = -50, XMAX = 34, ZL = 29.4;
  const LX = XMAX - XMIN, LZP = ZL * 2, PERIM = 2 * (LX + LZP);
  const beaconMat = new THREE.MeshStandardMaterial({ color: '#ffb020', emissive: '#ffb020', emissiveIntensity: 1.6 });
  function makeForklift() {
    const g = new THREE.Group();
    const amber = new THREE.MeshStandardMaterial({ color: '#e9a02c', roughness: 0.55 });
    const darkM = new THREE.MeshStandardMaterial({ color: '#1b1626', roughness: 0.7 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.85, 1.6), amber);
    body.position.y = 0.72;
    g.add(body);
    const cageTop = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.08, 1.0), darkM);
    cageTop.position.set(0, 1.95, -0.15);
    g.add(cageTop);
    [[-0.42, 0.35], [0.42, 0.35], [-0.42, -0.65], [0.42, -0.65]].forEach(([px, pz]) => {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.85, 0.07), darkM);
      p.position.set(px, 1.53, pz);
      g.add(p);
    });
    [[-0.36, 0.95], [0.36, 0.95]].forEach(([px, pz]) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.09, 2.0, 0.09), darkM);
      m.position.set(px, 1.0, pz);
      g.add(m);
    });
    const forkP = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.07, 1.0), darkM);
    forkP.position.set(0, 0.28, 1.55);
    g.add(forkP);
    const crate = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.75, 0.9),
      new THREE.MeshStandardMaterial({ color: '#6b3fa0', roughness: 0.8 }));
    crate.position.set(0, 0.7, 1.55);
    g.add(crate);
    const wg = new THREE.CylinderGeometry(0.24, 0.24, 0.2, 10);
    [[-0.62, 0.55], [0.62, 0.55], [-0.62, -0.55], [0.62, -0.55]].forEach(([wx, wz]) => {
      const w = new THREE.Mesh(wg, darkM);
      w.rotation.z = Math.PI / 2;
      w.position.set(wx, 0.24, wz);
      g.add(w);
    });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), beaconMat);
    beacon.position.set(0, 2.05, -0.15);
    g.add(beacon);
    const driver = new THREE.Mesh(personBodyGeo, new THREE.MeshStandardMaterial({ color: '#2f4858', roughness: 0.9 }));
    driver.scale.setScalar(0.62);
    driver.position.set(0, 1.1, -0.3);
    const dh = new THREE.Mesh(personHeadGeo, new THREE.MeshStandardMaterial({ color: '#c58c60', roughness: 0.8 }));
    dh.position.set(0, 1.62, -0.3);
    g.add(driver, dh);
    return g;
  }
  const lifts = [
    { g: makeForklift(), off: 0, speed: 4.4 },
    { g: makeForklift(), off: PERIM * 0.52, speed: 3.7 },
  ];
  lifts.forEach((L) => expoKit.add(L.g));
  expoKit.userData.lifts = lifts;
  expoKit.userData.liftPose = (d, obj) => {
    d = ((d % PERIM) + PERIM) % PERIM;
    if (d < LX) { obj.position.set(XMIN + d, FLOOR, -ZL); obj.rotation.y = Math.PI / 2; }
    else if (d < LX + LZP) { obj.position.set(XMAX, FLOOR, -ZL + (d - LX)); obj.rotation.y = 0; }
    else if (d < LX * 2 + LZP) { obj.position.set(XMAX - (d - LX - LZP), FLOOR, ZL); obj.rotation.y = -Math.PI / 2; }
    else { obj.position.set(XMIN, FLOOR, ZL - (d - LX * 2 - LZP)); obj.rotation.y = Math.PI; }
  };

  // visitors: walkers on the aisle lattice, exhibitors + browsers at booths
  const expoPal = ['#2b3a55', '#3d3d4d', '#6d5b44', '#814d5c', '#274b4d', '#4d4d68', '#8a94a6', '#33415c', '#5c5470', '#7a6a55'];
  const ax = [];
  for (let x = -48; x <= 32; x += 8) ax.push(x);
  const az = [-21.7, -13.1, -4.5, 4.1, 12.7, 21.3];
  expoKit.userData.walkers = makeWalkers(expoKit, aisleGraph(ax, az), 240, expoPal);

  const browserSpots = [];
  spots.forEach((sp) => {
    browserSpots.push({ x: sp.x + (rng() - 0.5) * 1.4, z: sp.z + sp.f * 1.7 }); // staff
    if (rng() < 0.65) {
      const n = rng() < 0.4 ? 2 : 1;
      for (let k = 0; k < n; k++) {
        browserSpots.push({ x: sp.x + (rng() - 0.5) * 2.1, z: sp.z + sp.f * (2.9 + rng() * 0.5) });
      }
    }
  });
  for (let i = 0; i < 13; i++) {
    const a = -1.1 + (i / 12) * 2.2; // arc of onlookers facing the turntable
    browserSpots.push({ x: -4 + Math.cos(a) * 4.3, z: Math.sin(a) * 4.3 });
  }
  makeStanders(expoKit, browserSpots, expoPal);
}
hideGroup(expoKit);

// ---------- FARMERS MARKET ----------
const marketKit = new THREE.Group();
world.add(marketKit);
{
  const awnPal = ['#d94f3d', '#2e8b57', '#e9b23d', '#3a7ca5'];
  const producePal = ['#e8842c', '#c92f2f', '#79b53a', '#f2d038', '#7b4fa6', '#d9526f'];
  const marketPal = ['#c05b4d', '#3a7ca5', '#5b8c5a', '#c9a227', '#7b4fa6', '#4d6a6d', '#b35c7e', '#4a4e69', '#ddd8c9', '#8a5a44'];
  const col = new THREE.Color();

  function awningTex(hex) {
    const [cv, ctx] = makeCanvas(128, 64);
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = i % 2 ? '#f6f1e6' : hex;
      ctx.fillRect(i * 16, 0, 16, 64);
    }
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  // six stall rows in facing pairs, each pair sharing a shopping lane;
  // two stall slots per row stay open as cross aisles
  const rows = [
    { z: -20, f: 1 }, { z: -12, f: -1 },
    { z: -4, f: 1 }, { z: 4, f: -1 },
    { z: 12, f: 1 }, { z: 20, f: -1 },
  ];
  const stalls = [];
  rows.forEach((r) => {
    for (let i = 0; i <= 10; i++) {
      if (i === 3 || i === 8) continue;
      stalls.push({ x: -36 + 4.5 * i, z: r.z, f: r.f, c: Math.floor(rng() * awnPal.length) });
    }
  });

  const tables = new THREE.InstancedMesh(new THREE.BoxGeometry(2.7, 0.8, 1.5),
    new THREE.MeshStandardMaterial({ color: '#a97b50', roughness: 0.85 }), stalls.length);
  tables.castShadow = true;
  const legs = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.05, 0.05, 2.45, 5),
    new THREE.MeshStandardMaterial({ color: '#4a3826', roughness: 0.9 }), stalls.length * 4);
  const crates = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 0.34, 0.42),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85 }), stalls.length * 3);
  let li = 0, ci = 0;
  stalls.forEach((s, i) => {
    dummy.position.set(s.x, FLOOR + 0.4, s.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    tables.setMatrixAt(i, dummy.matrix);
    [[-1.35, -0.95], [1.35, -0.95], [-1.35, 0.95], [1.35, 0.95]].forEach(([lx, lz]) => {
      dummy.position.set(s.x + lx, FLOOR + 1.225, s.z + lz);
      dummy.updateMatrix();
      legs.setMatrixAt(li++, dummy.matrix);
    });
    for (let k = 0; k < 3; k++) {
      dummy.position.set(s.x - 0.8 + k * 0.8 + (rng() - 0.5) * 0.24, FLOOR + 0.97, s.z + (rng() - 0.5) * 0.5);
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.updateMatrix();
      crates.setMatrixAt(ci, dummy.matrix);
      crates.setColorAt(ci, col.set(producePal[Math.floor(rng() * producePal.length)]));
      ci++;
    }
  });
  crates.instanceColor.needsUpdate = true;
  marketKit.add(tables, legs, crates);

  // striped awnings, one instanced mesh per colourway, pitched toward the lane
  const canopyGeo = new THREE.BoxGeometry(3.1, 0.12, 2.3);
  const byColor = awnPal.map(() => []);
  stalls.forEach((s) => byColor[s.c].push(s));
  byColor.forEach((list, cidx) => {
    if (!list.length) return;
    const m = new THREE.InstancedMesh(canopyGeo,
      new THREE.MeshStandardMaterial({ map: awningTex(awnPal[cidx]), roughness: 0.75 }), list.length);
    m.castShadow = true;
    list.forEach((s, i) => {
      dummy.position.set(s.x, FLOOR + 2.48, s.z);
      dummy.rotation.set(s.f * 0.16, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
    });
    marketKit.add(m);
  });

  // food trucks along one touchline, serving flaps out, queues in front
  const trucks = new THREE.InstancedMesh(new THREE.BoxGeometry(5.4, 2.5, 2.3),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.55 }), 7);
  trucks.castShadow = true;
  const flaps = new THREE.InstancedMesh(new THREE.BoxGeometry(3.4, 0.08, 1.1),
    new THREE.MeshStandardMaterial({ map: awningTex('#d94f3d'), roughness: 0.75 }), 7);
  const tpal = ['#e9b23d', '#ff6b5e', '#2ec4b6', '#4ea8de', '#f3ede2', '#6b3fa0', '#d9526f'];
  for (let i = 0; i < 7; i++) {
    dummy.position.set(-30 + i * 10, FLOOR + 1.25, 27.5);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    trucks.setMatrixAt(i, dummy.matrix);
    trucks.setColorAt(i, col.set(tpal[i]));
    dummy.position.set(-30 + i * 10, FLOOR + 2.2, 26.0);
    dummy.rotation.set(-0.35, 0, 0);
    dummy.updateMatrix();
    flaps.setMatrixAt(i, dummy.matrix);
  }
  trucks.instanceColor.needsUpdate = true;
  marketKit.add(trucks, flaps);

  // picnic lawn east of the stalls, market umbrellas over half the tables
  const picnicSpots = [];
  while (picnicSpots.length < 14) {
    const x = 15.5 + rng() * 13, z = -24 + rng() * 48;
    if (Math.abs(z) < 3 || Math.abs(Math.abs(z) - 16) < 3) continue; // keep lanes clear
    picnicSpots.push([x, z]);
  }
  const picnic = new THREE.InstancedMesh(new THREE.BoxGeometry(1.9, 0.5, 1.0),
    new THREE.MeshStandardMaterial({ color: '#8a6b45', roughness: 0.9 }), picnicSpots.length);
  picnic.castShadow = true;
  const umbPoles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6),
    new THREE.MeshStandardMaterial({ color: '#4a3826', roughness: 0.8 }), 8);
  const umbTops = new THREE.InstancedMesh(new THREE.ConeGeometry(1.7, 0.6, 8),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.7, side: THREE.DoubleSide }), 8);
  umbTops.castShadow = true;
  picnicSpots.forEach(([x, z], i) => {
    dummy.position.set(x, FLOOR + 0.25, z);
    dummy.rotation.set(0, rng() * Math.PI, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    picnic.setMatrixAt(i, dummy.matrix);
    if (i < 8) {
      dummy.rotation.set(0, 0, 0);
      dummy.position.set(x, FLOOR + 1.3, z);
      dummy.updateMatrix();
      umbPoles.setMatrixAt(i, dummy.matrix);
      dummy.position.set(x, FLOOR + 2.75, z);
      dummy.updateMatrix();
      umbTops.setMatrixAt(i, dummy.matrix);
      umbTops.setColorAt(i, col.set(awnPal[i % awnPal.length]));
    }
  });
  umbTops.instanceColor.needsUpdate = true;
  marketKit.add(picnic, umbPoles, umbTops);

  // entrance arch at the east end
  function marketBannerTex() {
    const [cv, ctx] = makeCanvas(1024, 168);
    ctx.fillStyle = '#2e6b46';
    ctx.fillRect(0, 0, 1024, 168);
    ctx.strokeStyle = '#f6f1e6';
    ctx.lineWidth = 8;
    ctx.strokeRect(12, 12, 1000, 144);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f6f1e6';
    ctx.font = '900 62px Archivo, Arial, sans-serif';
    ctx.fillText('PARRAMORE FARMERS MARKET', 512, 84);
    ctx.fillStyle = '#e9b23d';
    ctx.font = '600 26px "IBM Plex Mono", monospace';
    ctx.fillText('EVERY WEEKEND · LOCAL GROWERS & MAKERS', 512, 130);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  const archMat = new THREE.MeshStandardMaterial({ color: '#2e6b46', roughness: 0.7 });
  [-6.8, 6.8].forEach((z) => {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 5.4, 10), archMat);
    p.position.set(41, FLOOR + 2.7, z);
    p.castShadow = true;
    marketKit.add(p);
  });
  const mbTex = marketBannerTex();
  const archBanner = new THREE.Mesh(
    new THREE.PlaneGeometry(13.6, 2.23),
    new THREE.MeshStandardMaterial({ map: mbTex, emissive: '#ffffff', emissiveMap: mbTex, emissiveIntensity: 0.2, side: THREE.DoubleSide, roughness: 0.8 })
  );
  archBanner.rotation.y = -Math.PI / 2;
  archBanner.position.set(41, FLOOR + 4.9, 0);
  marketKit.add(archBanner);

  // hay bales + balloon cart by the entrance
  const hay = new THREE.InstancedMesh(new THREE.BoxGeometry(1.15, 0.55, 0.7),
    new THREE.MeshStandardMaterial({ color: '#d8b45a', roughness: 1 }), 7);
  [[38.2, -10.2, 0, 0.3], [38.9, -9.1, 0, -0.2], [38.5, -9.6, 0.55, 0.1],
   [38.4, 9.8, 0, -0.25], [37.8, 11, 0, 0.4], [38.1, 10.4, 0.55, 0], [39.1, 10.9, 0, 1.2]]
    .forEach(([x, z, y, ry], i) => {
      dummy.position.set(x, FLOOR + 0.275 + y, z);
      dummy.rotation.set(0, ry, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      hay.setMatrixAt(i, dummy.matrix);
    });
  marketKit.add(hay);

  const cartG = new THREE.Group();
  cartG.position.set(33, FLOOR, -10);
  const cart = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.85, 0.7),
    new THREE.MeshStandardMaterial({ color: '#f3ede2', roughness: 0.6 }));
  cart.position.y = 0.55;
  cartG.add(cart);
  const balloonPal = ['#d94f3d', '#e9b23d', '#3a7ca5', '#7b4fa6', '#d9526f', '#5b8c5a'];
  const balloons = [];
  const strMat = new THREE.MeshStandardMaterial({ color: '#8c8677', roughness: 0.9 });
  balloonPal.forEach((hex, i) => {
    const b = new THREE.Group();
    b.position.set((rng() - 0.5) * 0.7, 1.0, (rng() - 0.5) * 0.5);
    const L = 1.5 + rng() * 0.9;
    const s = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, L, 3), strMat);
    s.position.y = L / 2;
    const bl = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8),
      new THREE.MeshStandardMaterial({ color: hex, roughness: 0.3 }));
    bl.position.y = L + 0.26;
    bl.scale.y = 1.15;
    b.add(s, bl);
    b.userData.phase = i * 1.1;
    balloons.push(b);
    cartG.add(b);
  });
  marketKit.add(cartG);
  marketKit.userData.balloons = balloons;

  // perimeter poles carry twinkling string lights + pennant bunting
  const polePts = [];
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.09, 6.2, 6);
  const poleMat = new THREE.MeshStandardMaterial({ color: '#241a3a' });
  const R = 12;
  for (let i = 0; i < R; i++) {
    const a = ((i + 0.5) / R) * Math.PI * 2; // half-step keeps poles off the entrance axis
    const px = Math.cos(a) * 40, pz = Math.sin(a) * 25;
    const p = new THREE.Mesh(poleGeo, poleMat);
    p.position.set(px, 3.1, pz);
    marketKit.add(p);
    polePts.push(new THREE.Vector3(px, 6.1, pz));
  }
  const lightPos = [], lightPhase = [];
  for (let i = 0; i < R; i++) {
    const a = polePts[i], b = polePts[(i + 1) % R];
    for (let s = 1; s < 15; s++) {
      const t = s / 15;
      const sag = Math.sin(t * Math.PI) * 1.4;
      lightPos.push(lerp(a.x, b.x, t), lerp(a.y, b.y, t) - sag, lerp(a.z, b.z, t));
      lightPhase.push(rng() * Math.PI * 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(lightPos, 3));
  g.setAttribute('aPhase', new THREE.Float32BufferAttribute(lightPhase, 1));
  const stringLights = new THREE.Points(g, twinkleMaterial('#ffd9a0', 1.15, 1));
  stringLights.frustumCulled = false;
  marketKit.add(stringLights);

  const flagGeo = new THREE.BufferGeometry();
  flagGeo.setAttribute('position', new THREE.Float32BufferAttribute(
    [-0.26, 0, 0, 0.26, 0, 0, 0, -0.6, 0], 3));
  flagGeo.setIndex([0, 1, 2]);
  flagGeo.computeVertexNormals();
  const flags = new THREE.InstancedMesh(flagGeo,
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), R * 9);
  const linePts = [];
  let fi = 0;
  for (let i = 0; i < R; i++) {
    const a = polePts[i], b = polePts[(i + 1) % R];
    const ry = Math.atan2(-(b.z - a.z), b.x - a.x);
    let prev = null;
    for (let s = 0; s <= 10; s++) {
      const tt = s / 10;
      const sag = Math.sin(tt * Math.PI) * 1.9;
      const pt = [lerp(a.x, b.x, tt), lerp(a.y, b.y, tt) - 0.65 - sag, lerp(a.z, b.z, tt)];
      if (prev) linePts.push(...prev, ...pt);
      prev = pt;
      if (s > 0 && s < 10) {
        dummy.position.set(pt[0], pt[1], pt[2]);
        dummy.rotation.set(0, ry, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        flags.setMatrixAt(fi, dummy.matrix);
        flags.setColorAt(fi, col.set(awnPal[fi % awnPal.length]));
        fi++;
      }
    }
  }
  flags.instanceColor.needsUpdate = true;
  marketKit.add(flags);
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePts, 3));
  marketKit.add(new THREE.LineSegments(lineGeo,
    new THREE.LineBasicMaterial({ color: '#4a3826', transparent: true, opacity: 0.5 })));

  // vendors behind every stall, shoppers browsing, queues at the trucks
  const standerSpots = [];
  stalls.forEach((s) => {
    standerSpots.push({ x: s.x + (rng() - 0.5) * 1.4, z: s.z - s.f * 1.45 });
    if (rng() < 0.6) standerSpots.push({ x: s.x + (rng() - 0.5) * 1.8, z: s.z + s.f * (1.6 + rng() * 0.7) });
    if (rng() < 0.25) standerSpots.push({ x: s.x + (rng() - 0.5) * 1.8, z: s.z + s.f * (2.3 + rng() * 0.5) });
  });
  for (let i = 0; i < 7; i++) {
    const nq = 2 + Math.floor(rng() * 3);
    for (let k = 0; k < nq; k++) {
      standerSpots.push({ x: -30 + i * 10 + (rng() - 0.5) * 2.4, z: 25.6 - rng() * 1.4 });
    }
  }
  picnicSpots.slice(0, 10).forEach(([x, z]) => {
    standerSpots.push({ x: x + 1.1 + (rng() - 0.5), z: z + (rng() - 0.5) * 1.6 });
  });
  makeStanders(marketKit, standerSpots, marketPal);

  // strolling shoppers on the three lanes + cross aisles + east plaza
  const mx = [];
  for (let x = -40.5; x <= 13.5; x += 4.5) mx.push(x);
  mx.push(19, 25, 31);
  const crossX = [-40.5, -22.5, 0, 13.5, 31];
  marketKit.userData.walkers = makeWalkers(marketKit, aisleGraph(mx, [-16, 0, 16], crossX), 210, marketPal, 0.66, 0.48);
}
hideGroup(marketKit);

// ============================================================
// Modes: data + state machine
// ============================================================
const MODES = {
  match: {
    num: '01', title: 'Match Day', turf: 'exposed',
    blurb: 'Home of Orlando City SC, the Pride and (from 2026) the UFL’s Orlando Storm — yet the bowl sits dark roughly 325 days a year.',
    stats: [
      ['CAPACITY', '24,453'],
      ['SURFACE', 'NATURAL GRASS'],
      ['EVENT DAYS / YR', '~40', true],
      ['NON-SPORT USE', 'ALMOST NONE'],
    ],
  },
  concert: {
    num: '02', title: 'Concert', turf: 'protected',
    blurb: 'End-stage configuration. TerraCover carries the floor GA crowd, stage steel and truck routes while the grass keeps breathing underneath.',
    stats: [
      ['CAPACITY', '~28,000'],
      ['FLOOR GA', '+9,000 ON COVER'],
      ['EST. GROSS / SHOW', '$1.5–3.5M', true],
      ['CHANGEOVER', '48H IN · 24H OUT'],
    ],
  },
  expo: {
    num: '03', title: 'Expo', turf: 'protected',
    blurb: 'A 7,100 m² climate-open trade floor ringed by 24,000 seats and club spaces. HD drivable panels take forklifts straight to the booth line.',
    stats: [
      ['TRADE FLOOR', '7,100 m²'],
      ['BOOTH SLOTS', 'UP TO ~340'],
      ['VENUE FEE / DAY', '$60–150K', true],
      ['LOAD-IN', '8H · DRIVE-ON'],
    ],
  },
  market: {
    num: '04', title: 'Farmers Market', turf: 'protected',
    blurb: 'Weekend farmers market for Parramore — produce stalls under striped awnings, food trucks on HD lanes, picnic lawn and string lights. Family-priced, high-frequency.',
    stats: [
      ['DAILY VISITORS', '~12,000'],
      ['VENDOR STALLS', '54 + 7 TRUCKS'],
      ['EST. GROSS / DAY', '$150–400K', true],
      ['TURF IMPACT', 'ZERO'],
    ],
  },
};

const kits = { concert: concertKit, expo: expoKit, market: marketKit };
let mode = 'match';
let gen = 0;

async function setMode(next) {
  if (next === mode) return;
  const my = ++gen;
  mode = next;
  document.querySelectorAll('.mode-btn').forEach((b) =>
    b.classList.toggle('is-active', b.dataset.mode === next)
  );
  nightOverride = null;
  nightTarget = next === 'concert' ? 1 : 0;

  Object.entries(kits).forEach(([k, g]) => { if (k !== next) hideGroup(g); });
  dirtyShadows();

  if (next === 'match') {
    await setCover(0);
    if (my !== gen) return;
    matchKit.visible = true;
    dirtyShadows();
  } else {
    matchKit.visible = false;
    dirtyShadows();
    await setCover(1);
    if (my !== gen) return;
    popGroup(kits[next]);
  }
}

document.querySelectorAll('.mode-btn').forEach((b) =>
  b.addEventListener('click', () => setMode(b.dataset.mode))
);

document.getElementById('deployBtn').addEventListener('click', () => {
  if (mode !== 'match') { setMode('match'); return; }
  if (cover.target === 1) {
    setCover(0).then(() => {
      if (mode === 'match') { matchKit.visible = true; dirtyShadows(); }
    });
  } else {
    matchKit.visible = false;
    dirtyShadows();
    setCover(1);
  }
});

document.getElementById('sunBtn').addEventListener('click', () => {
  nightOverride = (nightOverride === null ? nightTarget : nightOverride) > 0.5 ? 0 : 1;
});

// ============================================================
// Camera presets
// ============================================================
const CAMS = {
  aerial: { pos: [150, 158, 144], tgt: [0, 4, 0] },
  broadcast: { pos: [6, 50, 116], tgt: [0, 2, 0] },
  pitch: { pos: [-20, 2.3, 28], tgt: [26, 7, -4] },
  stage: { pos: [-34, 10, 24], tgt: [44, 9, 0] },
};
let camTween = null;
function flyTo(name) {
  const c = CAMS[name];
  camTween = {
    t0: performance.now(),
    dur: 1350,
    fromP: camera.position.clone(),
    toP: new THREE.Vector3(...c.pos),
    fromT: controls.target.clone(),
    toT: new THREE.Vector3(...c.tgt),
  };
  controls.enabled = false;
}
document.querySelectorAll('.cam-chip').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.cam-chip').forEach((x) => x.classList.toggle('is-active', x === b));
    flyTo(b.dataset.cam);
  })
);

// ============================================================
// Resize + loop
// ============================================================
const BASE_FOV = 46;
function applyViewport() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  // portrait: widen the vertical fov so the bowl still fits across the frame
  camera.fov = camera.aspect >= 1
    ? BASE_FOV
    : Math.min(68, THREE.MathUtils.radToDeg(
        2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2)) / camera.aspect)
      ));
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}
applyViewport();
window.addEventListener('resize', applyViewport);
window.addEventListener('orientationchange', () => setTimeout(applyViewport, 60));
if (window.visualViewport) window.visualViewport.addEventListener('resize', applyViewport);

// iOS Safari: pinch must zoom the venue, never the page
['gesturestart', 'gesturechange'].forEach((ev) =>
  document.addEventListener(ev, (e) => e.preventDefault())
);

const clock = new THREE.Clock();
let frames = 0;
let perfAcc = 0, perfN = 0;

renderer.setAnimationLoop(() => {
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);
  const t = clock.elapsedTime;

  // ---- cover animation ----
  const goal = cover.target;
  if (Math.abs(cover.p - goal) > 0.0001) {
    const dir = Math.sign(goal - cover.p);
    cover.p = clamp01(cover.p + dir * dt / 3.4);
    updateCoverInstances();
    updateDeployUI();
    if (Math.abs(cover.p - goal) <= 0.0001) {
      cover.p = goal;
      updateDeployUI();
      cover.resolvers.splice(0).forEach((r) => r(true));
    }
  }

  // ---- kit pop-in ----
  let popping = false;
  Object.values(kits).forEach((g) => {
    if (g.visible && g.userData.pop) {
      popping = true;
      g.userData.pop.t += dt / 0.6;
      const k = clamp01(g.userData.pop.t);
      g.scale.y = Math.max(0.001, backOut(k));
      if (k >= 1) { g.scale.y = 1; delete g.userData.pop; }
    }
  });

  // ---- day / night blend ----
  const targetMix = nightOverride === null ? nightTarget : nightOverride;
  nightMix = lerp(nightMix, targetMix, 1 - Math.exp(-2.6 * dt));
  const n = nightMix;
  scene.background.copy(DAY.sky).lerp(NIGHT.sky, n);
  scene.fog.color.copy(scene.background);
  hemi.intensity = lerp(DAY.hemi, NIGHT.hemi, n);
  hemi.groundColor.copy(HEMI_GROUND_DAY).lerp(HEMI_GROUND_NIGHT, n);
  blendMats.forEach(({ m, d, nt }) => m.color.copy(d).lerp(nt, n));
  sun.intensity = lerp(DAY.sun, NIGHT.sun, n);
  sun.color.copy(DAY.sunColor).lerp(NIGHT.sunColor, n);
  sun.position.lerpVectors(DAY.sunPos, NIGHT.sunPos, n);
  renderer.toneMappingExposure = lerp(DAY.exposure, NIGHT.exposure, n);
  floodMat.emissiveIntensity = n * 2.4;
  floodRig.forEach((s) => (s.intensity = n * (mode === 'concert' ? 180 : 520)));
  stageSpots.forEach((s) => (s.intensity = mode === 'concert' ? n * 900 : 0));
  phonePts.material.uniforms.uAlpha.value = n * (mode === 'concert' ? 1 : 0.25);
  phonePts.material.uniforms.uTime.value = t;
  cityLights.forEach((p) => {
    p.material.uniforms.uTime.value = t;
    p.material.uniforms.uAlpha.value = p.userData.beacon
      ? 0.35 + 0.65 * n
      : lerp(0.06, 1, n) * (p.userData.base ?? 1);
  });
  (world.userData.cityFacadeMats || []).forEach((m) => (m.emissiveIntensity = n * 1.25));
  (world.userData.stadiumGlow || []).forEach((g) => (g.m.emissiveIntensity = g.base + n * g.night));
  cloudMat.opacity = lerp(0.95, 0.06, n);
  clouds.children.forEach((c) => {
    c.position.x += c.userData.speed * dt;
    if (c.position.x > 720) c.position.x = -720;
  });

  // ---- shadow scheduler: casters are static, so the map only re-renders
  // while the sun is moving, a kit is popping in, or a change was flagged ----
  if (shadowFrames > 0 || popping || Math.abs(nightMix - targetMix) > 0.002) {
    renderer.shadowMap.needsUpdate = true;
    if (shadowFrames > 0) shadowFrames--;
  }

  // ---- city life: traffic, fountain, cranes ----
  if (trafficSys.body) {
    const cars = trafficSys.cars;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const prog = (c.u0 + t * c.speed) % c.len;
      const p = c.dir > 0 ? c.from + prog : c.to - prog;
      if (c.axis === 'x') dummy.position.set(p, c.y, c.off);
      else dummy.position.set(c.off, c.y, p);
      dummy.rotation.set(0, c.ry, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      trafficSys.body.setMatrixAt(i, dummy.matrix);
      trafficSys.glowF.setMatrixAt(i, dummy.matrix);
      trafficSys.glowR.setMatrixAt(i, dummy.matrix);
    }
    trafficSys.body.instanceMatrix.needsUpdate = true;
    trafficSys.glowF.instanceMatrix.needsUpdate = true;
    trafficSys.glowR.instanceMatrix.needsUpdate = true;
    trafficSys.glowF.material.emissiveIntensity = 0.3 + n * 2.6;
    trafficSys.glowR.material.emissiveIntensity = 0.15 + n * 1.8;
  }
  if (fountainJet) {
    fountainJet.scale.y = 1 + Math.sin(t * 2.2) * 0.1;
    fountainJet.material.emissiveIntensity = 0.35 + n * 0.9;
  }
  cranes.forEach((cr, i) => { cr.rotation.y = t * 0.05 + i * 2.1; });
  if (concertKit.userData.led) {
    concertKit.userData.led.material.emissiveIntensity = lerp(0.35, 1.5, n);
  }

  // ---- crowd motion (GPU) — energy ramps up at night ----
  if (concertKit.userData.crowdU) {
    concertKit.userData.crowdU.uTime.value = t;
    concertKit.userData.crowdU.uEnergy.value = 0.55 + 0.45 * n;
  }

  // ---- concert beams sway ----
  const beams = concertKit.userData.beams;
  if (beams) {
    beams.visible = mode === 'concert' && n > 0.4;
    if (beams.visible) {
      beams.children.forEach((h) => {
        h.rotation.x = Math.sin(t * 0.9 + h.userData.phase) * 0.38;
        h.rotation.z = Math.cos(t * 0.7 + h.userData.phase * 1.3) * 0.3;
      });
    }
  }

  // ---- expo life: visitors, forklift loops, show-car turntable, banner sway ----
  if (expoKit.visible) {
    expoKit.userData.walkers.update(t, dt);
    expoKit.userData.turn.rotation.y = t * 0.42;
    expoKit.userData.banners.forEach((b, i) => {
      b.rotation.z = Math.sin(t * 0.6 + i * 1.7) * 0.05;
      b.rotation.x = Math.cos(t * 0.45 + i * 1.1) * 0.03;
    });
    expoKit.userData.lifts.forEach((L) => {
      expoKit.userData.liftPose(L.off + t * L.speed, L.g);
    });
  }

  // ---- market life: shoppers stroll, balloons sway, lights twinkle ----
  if (marketKit.visible) {
    marketKit.userData.walkers.update(t, dt);
    marketKit.userData.balloons.forEach((b) => {
      b.rotation.z = Math.sin(t * 0.8 + b.userData.phase) * 0.11;
      b.rotation.x = Math.cos(t * 0.62 + b.userData.phase) * 0.09;
    });
  }
  marketKit.children.forEach((ch) => {
    if (ch.isPoints) ch.material.uniforms.uTime.value = t;
  });

  // ---- camera tween ----
  if (camTween) {
    const k = clamp01((performance.now() - camTween.t0) / camTween.dur);
    const e = easeInOut(k);
    camera.position.lerpVectors(camTween.fromP, camTween.toP, e);
    controls.target.lerpVectors(camTween.fromT, camTween.toT, e);
    if (k >= 1) { camTween = null; controls.enabled = true; }
  }

  controls.update();
  renderer.render(scene, camera);

  if (++frames === 2) document.getElementById('loader').classList.add('done');

  // ---- adaptive render scale: sustained < ~38 fps steps the pixel ratio
  // down (never back up, to avoid oscillating) ----
  if (t < 4 || rawDt > 0.25) {
    perfAcc = 0; perfN = 0;   // ignore warm-up, tab switches, hiccups
  } else {
    perfAcc += rawDt; perfN++;
    if (perfN >= 90) {
      if (perfAcc / perfN > 0.026 && pixelRatio > 1.01) {
        pixelRatio = Math.max(1, pixelRatio - 0.25);
        renderer.setPixelRatio(pixelRatio);
      }
      perfAcc = 0; perfN = 0;
    }
  }
});

// debug/test hook: jump animations to their end state (used by automated checks)
window.__demo = {
  setMode,
  cam(x, y, z, tx = 0, ty = 4, tz = 0) {
    camTween = null;
    camera.position.set(x, y, z);
    controls.target.set(tx, ty, tz);
    controls.update();
  },
  night(v) { nightOverride = v; nightMix = v; dirtyShadows(); },
  get mix() { return nightMix; },
  warp() {
    cover.p = cover.target;
    updateCoverInstances();
    updateDeployUI();
    cover.resolvers.splice(0).forEach((r) => r(true));
    nightMix = nightOverride === null ? nightTarget : nightOverride;
    Object.values(kits).forEach((g) => {
      if (g.visible) { delete g.userData.pop; g.scale.y = 1; }
    });
    dirtyShadows();
  },
};
