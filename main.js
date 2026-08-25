/* ============================================================
   INTER.CO STADIUM × TERRACOVER — interactive venue demo
   Axes: x = pitch length (goals at ±52.5), z = pitch width.
   The Wall (north) at -x · stage end (south) at +x.
   Bowl is a single chamfered ring — 8 segments per row, so
   stands meet seamlessly at the corners (no colliding parts).
   ============================================================ */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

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

// ============================================================
// Renderer / scene / camera
// ============================================================
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#9db8dc');
scene.fog = new THREE.Fog('#9db8dc', 420, 980);

const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.5, 2400);
camera.position.set(126, 142, 120);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.maxPolarAngle = Math.PI * 0.494;
controls.minDistance = 22;
controls.maxDistance = 560;
controls.target.set(0, 4, 0);

// ============================================================
// Lights + day/night rig
// ============================================================
const hemi = new THREE.HemisphereLight('#cfe0ff', '#3d2f52', 0.85);
scene.add(hemi);

const sun = new THREE.DirectionalLight('#fff2d9', 2.6);
sun.position.set(140, 180, 80);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -150; sun.shadow.camera.right = 150;
sun.shadow.camera.top = 150; sun.shadow.camera.bottom = -150;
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
pitchTex.anisotropy = 8;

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
  new THREE.CircleGeometry(1100, 48),
  dayNight(new THREE.MeshStandardMaterial({ roughness: 1 }), '#7dc25f', '#1a1526')
);
horizon.rotation.x = -Math.PI / 2;
horizon.position.y = -0.08;
world.add(horizon);

const apron = new THREE.Mesh(
  new THREE.PlaneGeometry(190, 158),
  dayNight(new THREE.MeshStandardMaterial({ roughness: 0.95 }), '#b5b0a5', '#221a33')
);
apron.rotation.x = -Math.PI / 2;
apron.position.y = -0.02;
apron.receiveShadow = true;
world.add(apron);

const pitch = new THREE.Mesh(
  new THREE.PlaneGeometry(105, 68),
  new THREE.MeshStandardMaterial({ map: pitchTex, roughness: 0.9 })
);
pitch.rotation.x = -Math.PI / 2;
pitch.position.y = 0.02;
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
const wallMat = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.9 }), '#c9c4ba', '#221636');
const roofMat = new THREE.MeshStandardMaterial({ color: '#c9cdd4', roughness: 0.62 });      // real roof is silver-white
const fasciaMat = new THREE.MeshStandardMaterial({ color: '#141020', roughness: 0.85 });
const colMat = new THREE.MeshStandardMaterial({ color: '#b7bac2', roughness: 0.7 });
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

  // roof — silver ring, slight inward dip, like the real canopy
  const ROOF_IN = 6, ROOF_OUT = OFF_OUTER + 4;
  const roofY = UPPER_TOP_Y + 6.3, roofD = ROOF_OUT - ROOF_IN;
  const roof = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), roofMat, 8);
  const fascia = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), fasciaMat, 8);
  const strips = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), floodMat, 8);
  ringSegs((ROOF_IN + ROOF_OUT) / 2).forEach((s, i) => {
    dummy.position.set(s.cx, roofY, s.cz);
    dummy.rotation.set(-0.08, s.rot, 0);
    dummy.scale.set(s.len + 0.4, 0.5, roofD);
    dummy.updateMatrix();
    roof.setMatrixAt(i, dummy.matrix);
  });
  ringSegs(ROOF_IN).forEach((s, i) => {
    dummy.position.set(s.cx, roofY - 1.05, s.cz);
    dummy.rotation.set(0, s.rot, 0);
    dummy.scale.set(s.len + 0.3, 1.5, 0.4);
    dummy.updateMatrix();
    fascia.setMatrixAt(i, dummy.matrix);
    dummy.position.set(s.cx, roofY - 2.0, s.cz);
    dummy.scale.set(s.len * 0.86, 0.32, 0.5);
    dummy.updateMatrix();
    strips.setMatrixAt(i, dummy.matrix);
  });
  world.add(roof, fascia, strips);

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
      attribute float aPhase;
      varying float vT;
      uniform float uTime; uniform float uSize;
      void main(){
        vT = 0.25 + 0.75 * (0.5 + 0.5 * sin(uTime * 2.4 + aPhase));
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = uSize * (320.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying float vT;
      uniform float uAlpha; uniform vec3 uColor;
      void main(){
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
  for (let i = 0; i < 2000; i++) {
    const s = rowSpots[Math.floor(rng() * rowSpots.length)];
    const u = (rng() - 0.5) * 0.94 * s.len;
    pos.push(s.x + Math.cos(s.rot) * u, s.y, s.z - Math.sin(s.rot) * u);
    ph.push(rng() * Math.PI * 2);
  }
  return makePoints(pos, ph, '#ffe9c4', 1.5, 0);
})();

// ============================================================
// Downtown Orlando — skyline, streets, trees, water
// ============================================================
const cityLights = [];
{
  // ---- building lots ----
  const lots = [];
  const DTX = -233, DTZ = -233; // downtown cluster centre (backdrop of default cam)
  for (let i = 0; i < 34; i++) {
    lots.push([DTX + (rng() - 0.5) * 240, DTZ + (rng() - 0.5) * 240,
      42 + Math.pow(rng(), 1.6) * 88, 13 + rng() * 13, 13 + rng() * 13]);
  }
  for (let i = 0; i < 150; i++) {
    const a = rng() * Math.PI * 2;
    const d = 170 + rng() * 360;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (Math.abs(x) < 128 && Math.abs(z) < 100) continue;
    lots.push([x, z, 6 + Math.pow(rng(), 2) * 32, 11 + rng() * 20, 11 + rng() * 20]);
  }

  // ---- buildings with realistic facades ----
  // two aligned textures per variant: `map` shows light walls + dark glass
  // (daytime look), `emissiveMap` holds ONLY the lit windows so facades
  // glow at night and stay clean concrete in daylight
  function makeFacadeTextures(variant) {
    const W2 = 320, H2 = 480;
    const [mapCv, m2] = makeCanvas(W2, H2);
    const [glowCv, g2] = makeCanvas(W2, H2);
    m2.fillStyle = variant ? '#efeaf2' : '#f5f2ea';
    m2.fillRect(0, 0, W2, H2);
    g2.fillStyle = '#000000';
    g2.fillRect(0, 0, W2, H2);
    const cols2 = 8, rows2 = 15, cw = W2 / cols2, chh = H2 / rows2;
    const glass = ['#46536b', '#3d4a61', '#526078'];
    for (let r = 0; r < rows2; r++) {
      for (let c = 0; c < cols2; c++) {
        const wx = c * cw + 4, wy = r * chh + 5, ww = cw - 8, wh = chh - 10;
        m2.fillStyle = glass[Math.floor(rng() * glass.length)];
        m2.fillRect(wx, wy, ww, wh);
        const roll = rng();
        if (roll < 0.34) {
          g2.globalAlpha = 0.55 + rng() * 0.45;
          g2.fillStyle = roll < 0.25 ? '#ffe9c8' : '#dfe8ff';
          g2.fillRect(wx, wy, ww, wh);
          g2.globalAlpha = 1;
        }
      }
    }
    return [mapCv, glowCv].map((cv2) => {
      const t = new THREE.CanvasTexture(cv2);
      t.colorSpace = THREE.SRGBColorSpace;
      t.magFilter = THREE.NearestFilter;
      t.anisotropy = 4;
      return t;
    });
  }
  const cityFacadeMats = [];
  const roofDark = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.95 }), '#e8e5dc', '#141020');
  const cityMeshes = [0, 1].map((variant) => {
    const [mapTex, glowTex] = makeFacadeTextures(variant);
    const side = new THREE.MeshStandardMaterial({
      map: mapTex,
      emissive: '#ffffff', emissiveMap: glowTex,
      emissiveIntensity: 0, roughness: 0.85,
    });
    cityFacadeMats.push(side);
    const subset = lots.filter((_, i) => i % 2 === variant);
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      [side, side, roofDark, roofDark, side, side],
      subset.length
    );
    // playful per-building tints over the near-white walls (ref illustration)
    const tintPal = ['#f4b63f', '#e85d5d', '#3f6fb5', '#2ec4b6', '#e88b3a', '#6a9fd8', '#f3ede2', '#f3ede2'];
    const tint = new THREE.Color();
    subset.forEach(([x, z, h, w, d], i) => {
      dummy.position.set(x, h / 2 - 0.1, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(w, h, d);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tint.set(tintPal[Math.floor(rng() * tintPal.length)]));
    });
    mesh.instanceColor.needsUpdate = true;
    world.add(mesh);
    return mesh;
  });
  world.userData.cityFacadeMats = cityFacadeMats;

  // ---- tower beacons + saturated accent crowns ----
  const beacon = [], beaconPh = [];
  const crowns = [[], [], [], []], crownPh = [[], [], [], []];
  const CROWN_COLORS = ['#c86bff', '#ff5fd0', '#57cfff', '#ffd06b'];
  lots.forEach(([x, z, h, w, d], bi) => {
    if (h > 66) { beacon.push(x, h + 1.6, z); beaconPh.push(rng() * Math.PI * 2); }
    if (h > 74) {
      const ci = bi % 4;
      for (let k = 0; k < 26; k++) {
        const side = Math.floor(rng() * 4);
        const u = (rng() - 0.5) * (side < 2 ? d : w) * 0.92;
        const px = side === 0 ? x + w / 2 + 0.15 : side === 1 ? x - w / 2 - 0.15 : x + u;
        const pz = side === 2 ? z + d / 2 + 0.15 : side === 3 ? z - d / 2 - 0.15 : z + u;
        crowns[ci].push(px, h - 1.6 - rng() * 3.2, side < 2 ? z + u : pz);
        crownPh[ci].push(rng() * Math.PI * 2);
      }
    }
  });

  // ---- road grid (visible by day, traced by lamps at night) ----
  {
    const roadMat = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.98 }), '#e6e3d8', '#2b2540');
    const geoX = new THREE.PlaneGeometry(1160, 7);
    const geoZ = new THREE.PlaneGeometry(7, 1160);
    [116, 208, 300, 396, 492, -116, -208, -300, -396, -492].forEach((dd) => {
      const r = new THREE.Mesh(geoX, roadMat);
      r.rotation.x = -Math.PI / 2;
      r.position.set(0, 0.004, dd);
      world.add(r);
    });
    [142, 236, 330, 424, 518, -142, -236, -330, -424, -518].forEach((dd) => {
      const r = new THREE.Mesh(geoZ, roadMat);
      r.rotation.x = -Math.PI / 2;
      r.position.set(dd, 0.007, 0);
      world.add(r);
    });
  }

  // ---- street-light grid ----
  const sl = [], slPh = [];
  const lines = [];
  [116, 208, 300, 396, 492].forEach((dd) => lines.push(['x', dd], ['x', -dd]));
  [142, 236, 330, 424, 518].forEach((dd) => lines.push(['z', dd], ['z', -dd]));
  lines.forEach(([axis, dd]) => {
    for (let u = -560; u <= 560; u += 7.5) {
      const x = axis === 'x' ? u : dd;
      const z = axis === 'x' ? dd : u;
      if (Math.abs(x) < 130 && Math.abs(z) < 102) continue;
      if (Math.hypot(x, z) > 580) continue;
      sl.push(x, 0.7, z);
      slPh.push(rng() * Math.PI * 2);
    }
  });

  cityLights.push(makePoints(sl, slPh, '#ffc37a', 2.3, 0.1));
  crowns.forEach((c, i) => { if (c.length) cityLights.push(makePoints(c, crownPh[i], CROWN_COLORS[i], 3.2, 0.15)); });
  const bpts = makePoints(beacon, beaconPh, '#ff5a4e', 3.4, 0.35);
  bpts.userData.beacon = true;
  cityLights.push(bpts);

  // ---- trees ----
  const treeSpots = [];
  for (let i = 0; i < 170; i++) {
    const a = rng() * Math.PI * 2;
    const d = 128 + rng() * 240;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (Math.abs(x) < 122 && Math.abs(z) < 96) continue;
    treeSpots.push([x, z]);
  }
  const trees = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(1.7, 0),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95 }),
    treeSpots.length
  );
  const tCol = new THREE.Color();
  treeSpots.forEach(([x, z], i) => {
    const s = 0.8 + rng() * 1.1;
    dummy.position.set(x, 1.5 * s, z);
    dummy.rotation.set(0, rng() * Math.PI, 0);
    dummy.scale.set(s, s * (0.9 + rng() * 0.5), s);
    dummy.updateMatrix();
    trees.setMatrixAt(i, dummy.matrix);
    trees.setColorAt(i, tCol.set(rng() < 0.5 ? '#3fa34d' : '#57bf63'));
  });
  trees.instanceColor.needsUpdate = true;
  world.add(trees);

  // ---- parking lots + the little lake from the aerial ----
  const lotMat = dayNight(new THREE.MeshStandardMaterial({ roughness: 0.98 }), '#c4c0b4', '#262039');
  [[-30, 126, 84, 40], [124, -66, 52, 34], [-152, 52, 44, 56]].forEach(([x, z, w, d]) => {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, d), lotMat);
    p.rotation.x = -Math.PI / 2;
    p.position.set(x, 0.02, z);
    world.add(p);
  });
  const lake = new THREE.Mesh(
    new THREE.CircleGeometry(1, 40),
    dayNight(new THREE.MeshStandardMaterial({ roughness: 0.25, metalness: 0.35 }), '#2fa8c9', '#16283e')
  );
  lake.rotation.x = -Math.PI / 2;
  lake.scale.set(56, 38, 1);
  lake.position.set(196, 0.03, 136);
  world.add(lake);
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
      m.position.set((p - puffs / 2) * 14 + (rng() - 0.5) * 6, (rng() - 0.5) * 4, (rng() - 0.5) * 10);
      m.scale.set(10 + rng() * 14, 5 + rng() * 4, 8 + rng() * 6);
      g.add(m);
    }
    const a = rng() * Math.PI * 2;
    g.position.set(Math.cos(a) * (220 + rng() * 420), 150 + rng() * 80, Math.sin(a) * (220 + rng() * 420));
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
      dummy.position.set(d.x, 0.09 + (1 - e) * 22, d.z);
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

  const N = 5400;
  const bodies = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.16, 0.26, 1.55, 6),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 }), N);
  const heads = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.16, 6, 5),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8 }), N);
  const bodyPal = ['#2b2b3a', '#3d2f52', '#513a2c', '#23383a', '#4a2440', '#33334a', '#5a4632', '#20242c'];
  const skinPal = ['#8d5a3b', '#c58c60', '#5c3a26', '#e0ac84', '#a9714b', '#3e2a1c'];
  const col = new THREE.Color();
  for (let i = 0; i < N; i++) {
    const t = Math.pow(rng(), 1.45);
    const x = 33 - t * 76 + (rng() - 0.5) * 2.5;
    const zSpread = lerp(15, 30, t);
    const z = (rng() * 2 - 1) * zSpread;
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

  // seated crowd filling the bowl — the packed-stadium look from the night photo
  const SEATED = 8200;
  const seated = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.15, 0.19, 0.85, 5),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 }),
    SEATED
  );
  const seatPal = [...bodyPal, '#5f2f9e', '#4b2382', '#3d2f52'];
  for (let i = 0; i < SEATED; i++) {
    const sp = rowSpots[Math.floor(rng() * rowSpots.length)];
    const u = (rng() - 0.5) * 0.95 * sp.len;
    const sc = 0.85 + rng() * 0.3;
    dummy.position.set(sp.x + Math.cos(sp.rot) * u, sp.y - 0.12, sp.z - Math.sin(sp.rot) * u);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    seated.setMatrixAt(i, dummy.matrix);
    col.set(rng() < 0.07 ? '#e9b23d' : seatPal[Math.floor(rng() * seatPal.length)]);
    seated.setColorAt(i, col);
  }
  seated.instanceColor.needsUpdate = true;
  concertKit.add(seated);
}
hideGroup(concertKit);

// ---------- EXPO ----------
const expoKit = new THREE.Group();
world.add(expoKit);
{
  const spots = [];
  for (let x = -44; x <= 28; x += 8) {
    for (let z = -26; z <= 26; z += 8.6) {
      if (Math.abs(z) < 3.4) continue;
      if (x > -14 && x < 6 && Math.abs(z) < 11) continue;
      spots.push([x + (rng() - 0.5) * 0.6, z + (rng() - 0.5) * 0.6]);
    }
  }
  const bodies = new THREE.InstancedMesh(
    new THREE.BoxGeometry(3, 2.5, 3),
    new THREE.MeshStandardMaterial({ color: '#efece4', roughness: 0.8 }),
    spots.length
  );
  bodies.castShadow = true;
  const tops = new THREE.InstancedMesh(
    new THREE.BoxGeometry(3.4, 0.3, 3.4),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6 }),
    spots.length
  );
  const pal = ['#e9b23d', '#6b3fa0', '#2ec4b6', '#ff6b5e', '#4ea8de'];
  const col = new THREE.Color();
  spots.forEach(([x, z], i) => {
    dummy.position.set(x, 1.34, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    bodies.setMatrixAt(i, dummy.matrix);
    dummy.position.y = 2.75;
    dummy.updateMatrix();
    tops.setMatrixAt(i, dummy.matrix);
    tops.setColorAt(i, col.set(pal[i % pal.length]));
  });
  tops.instanceColor.needsUpdate = true;
  expoKit.add(bodies, tops);

  const pav = new THREE.Mesh(new THREE.BoxGeometry(17, 0.6, 11), new THREE.MeshStandardMaterial({ color: '#e9b23d', roughness: 0.5 }));
  pav.position.set(-4, 5.6, 0);
  pav.castShadow = true;
  expoKit.add(pav);
  const pc = new THREE.MeshStandardMaterial({ color: '#241a3a', roughness: 0.7 });
  [[-11, -4.5], [-11, 4.5], [3, -4.5], [3, 4.5]].forEach(([x, z]) => {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 5.4, 8), pc);
    c.position.set(x, 2.7, z);
    expoKit.add(c);
  });
}
hideGroup(expoKit);

// ---------- FESTIVAL ----------
const festivalKit = new THREE.Group();
world.add(festivalKit);
{
  const stallSpots = [];
  for (let x = -34; x <= 6; x += 9) {
    for (let z = -17; z <= 17; z += 8.5) stallSpots.push([x, z]);
  }
  const counters = new THREE.InstancedMesh(
    new THREE.BoxGeometry(2.7, 0.9, 2.7),
    new THREE.MeshStandardMaterial({ color: '#ece5d6', roughness: 0.85 }),
    stallSpots.length
  );
  const roofs = new THREE.InstancedMesh(
    new THREE.ConeGeometry(2.5, 1.7, 4),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.65 }),
    stallSpots.length
  );
  roofs.castShadow = true;
  const pal = ['#e9b23d', '#ff6b5e', '#2ec4b6', '#f3ede2', '#6b3fa0'];
  const col = new THREE.Color();
  stallSpots.forEach(([x, z], i) => {
    dummy.position.set(x, 0.45, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    counters.setMatrixAt(i, dummy.matrix);
    dummy.position.y = 3.1;
    dummy.rotation.y = Math.PI / 4;
    dummy.updateMatrix();
    roofs.setMatrixAt(i, dummy.matrix);
    roofs.setColorAt(i, col.set(pal[i % pal.length]));
  });
  roofs.instanceColor.needsUpdate = true;
  festivalKit.add(counters, roofs);

  const truckSpots = [];
  for (let x = -38; x <= 38; x += 9.6) {
    truckSpots.push([x, 27.5, 0], [x, -27.5, Math.PI]);
  }
  const trucks = new THREE.InstancedMesh(
    new THREE.BoxGeometry(5.4, 2.5, 2.3),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.55 }),
    truckSpots.length
  );
  trucks.castShadow = true;
  const tpal = ['#e9b23d', '#ff6b5e', '#2ec4b6', '#4ea8de', '#f3ede2', '#6b3fa0'];
  truckSpots.forEach(([x, z, ry], i) => {
    dummy.position.set(x, 1.25, z);
    dummy.rotation.set(0, ry, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    trucks.setMatrixAt(i, dummy.matrix);
    trucks.setColorAt(i, col.set(tpal[i % tpal.length]));
  });
  trucks.instanceColor.needsUpdate = true;
  festivalKit.add(trucks);

  const deck = new THREE.Mesh(new THREE.BoxGeometry(7, 1, 13), new THREE.MeshStandardMaterial({ color: '#191320', roughness: 0.7 }));
  deck.position.set(41, 0.5, 0);
  deck.castShadow = true;
  festivalKit.add(deck);
  const back = new THREE.Mesh(
    new THREE.PlaneGeometry(12, 5),
    new THREE.MeshStandardMaterial({ color: '#e9b23d', emissive: '#e9b23d', emissiveIntensity: 0.15, side: THREE.DoubleSide })
  );
  back.rotation.y = -Math.PI / 2;
  back.position.set(44.3, 3.4, 0);
  festivalKit.add(back);

  const picnic = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.9, 0.5, 1.0),
    new THREE.MeshStandardMaterial({ color: '#8a6b45', roughness: 0.9 }),
    16
  );
  for (let i = 0; i < 16; i++) {
    dummy.position.set(14 + rng() * 18, 0.35, -16 + rng() * 32);
    dummy.rotation.set(0, rng() * Math.PI, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    picnic.setMatrixAt(i, dummy.matrix);
  }
  festivalKit.add(picnic);

  const polePts = [];
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.09, 6.2, 6);
  const poleMat = new THREE.MeshStandardMaterial({ color: '#241a3a' });
  const R = 12;
  for (let i = 0; i < R; i++) {
    const a = (i / R) * Math.PI * 2;
    const px = Math.cos(a) * 40, pz = Math.sin(a) * 25;
    const p = new THREE.Mesh(poleGeo, poleMat);
    p.position.set(px, 3.1, pz);
    festivalKit.add(p);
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
  festivalKit.add(stringLights);
}
hideGroup(festivalKit);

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
  festival: {
    num: '04', title: 'Festival', turf: 'protected',
    blurb: 'Community market weekends for Parramore — food trucks on HD lanes, stalls and string lights on standard panels. Family-priced, high-frequency.',
    stats: [
      ['DAILY ATTENDANCE', '~15,000'],
      ['FORMAT', '2–3 DAY RUNS'],
      ['EST. GROSS / DAY', '$250–600K', true],
      ['TURF IMPACT', 'ZERO'],
    ],
  },
};

const kits = { concert: concertKit, expo: expoKit, festival: festivalKit };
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

  if (next === 'match') {
    await setCover(0);
    if (my !== gen) return;
    matchKit.visible = true;
  } else {
    matchKit.visible = false;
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
    setCover(0).then(() => { if (mode === 'match') matchKit.visible = true; });
  } else {
    matchKit.visible = false;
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
  aerial: { pos: [126, 142, 120], tgt: [0, 4, 0] },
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
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();
let frames = 0;

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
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
  Object.values(kits).forEach((g) => {
    if (g.visible && g.userData.pop) {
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
    p.material.uniforms.uAlpha.value = p.userData.beacon ? 0.35 + 0.65 * n : lerp(0.1, 1, n);
  });
  (world.userData.cityFacadeMats || []).forEach((m) => (m.emissiveIntensity = n * 1.25));
  cloudMat.opacity = lerp(0.95, 0.06, n);
  clouds.children.forEach((c) => {
    c.position.x += c.userData.speed * dt;
    if (c.position.x > 720) c.position.x = -720;
  });
  if (concertKit.userData.led) {
    concertKit.userData.led.material.emissiveIntensity = lerp(0.35, 1.5, n);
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

  festivalKit.children.forEach((ch) => {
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
});

// debug/test hook: jump animations to their end state (used by automated checks)
window.__demo = {
  setMode,
  warp() {
    cover.p = cover.target;
    updateCoverInstances();
    updateDeployUI();
    cover.resolvers.splice(0).forEach((r) => r(true));
    nightMix = nightOverride === null ? nightTarget : nightOverride;
    Object.values(kits).forEach((g) => {
      if (g.visible) { delete g.userData.pop; g.scale.y = 1; }
    });
  },
};
