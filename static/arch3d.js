/* M31 — mô phỏng 3D luồng hoạt động (Three.js, phong cách neo-brutalist) */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

const root = document.getElementById('arch3d');
const host = document.getElementById('arch-canvas');
const $ = (id) => document.getElementById(id);
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

const C = {
  ink: 0x111111, yellow: 0xfbbf24, soft: 0xfef08a, navy: 0x0f172a, white: 0xffffff,
  green: 0x22c55e, amber: 0xf59e0b, red: 0xef4444, sky: 0x38bdf8, purple: 0xa855f7, cream: 0xfffbeb,
};

/* ---------------- trạm (stations) ---------------- */
const STATIONS = {
  input:   { p: [-17, 0, 0], s: [3.2, 1.4, 3.2], c: C.white, label: 'Ảnh thô + Detector', sub: 'BDD100K + cam VN',
             k: 'System Input', t: 'Ảnh thô + Detector Adapter',
             list: ['Ảnh BDD100K + giao thông VN (không có GT lúc suy đoán)', 'Detector YOLO11 / YOLO26 / BDD10', 'Chuẩn hoá xyxy, cls, conf + SHA-256'], o: 'OUT → pre-label thô cho từng frame' },
  t1:      { p: [-9.5, 0, 0], s: [3, 1.8, 3], c: C.soft, label: 'Tầng 1 · Slice & OOD', sub: 'Domino · ATC',
             k: 'Tầng 1', t: 'Slice & OOD',
             list: ['Domino (CLIP / DINOv2) tìm lát cắt yếu', 'ATC Unlabeled OOD', 'OpenCV HSV / Laplacian: tối, mờ, chói', 'pHash & box < 15px'], o: 'OUT → dataset_audit.json · Weak Slice IDs & Gap_c' },
  t2:      { p: [-1.5, 0, 0], s: [3.4, 2.2, 3.4], c: C.yellow, label: 'Tầng 2A · Chẩn đoán No-GT', sub: '100% ảnh · < 2ms',
             k: 'Tầng 2A — Light', t: 'Chẩn đoán không cần Ground-Truth',
             list: ['p10 + AutoQC + TTA Flip + Canny', 'MetaDetect + TIDE 6 lỗi', 'Conformal C90 → khoảng Edit Burden [B̂−q, B̂+q]'], o: 'OUT → AuditFrame JSON: P(TP|box), Quality, Edit Burden' },
  teacher: { p: [-1.5, 0, -8], s: [3, 1.6, 2.6], c: C.navy, dark: true, label: 'Tầng 2B · Teacher biên', sub: '~20% ca biên',
             k: 'Tầng 2B — Teacher', t: 'Teacher cho ca biên',
             list: ['Chỉ chạy ~20% frame không chắc chắn', 'RT-DETR / Grounding DINO', 'Bắt Silent FN + Heatmap vùng tối (Cam)'], o: 'OUT → bổ sung lỗi bỏ sót cho AuditFrame' },
  router:  { p: [7, 0, 0], s: [2.6, 2.6, 2.6], c: C.navy, dark: true, cyl: true, label: 'Tầng 3 · L2D Router', sub: 'Learning-to-Defer',
             k: 'Tầng 3', t: 'L2D Router 3 lối',
             list: ['So sánh Edit Burden dự đoán vs chi phí vẽ mới', 'Full: giữ toàn bộ pre-label', 'Hybrid: giữ Xanh, xoá Đỏ, đánh dấu Cam', 'Manual: xoá trắng, vẽ lại từ đầu'], o: 'OUT → routing_manifest.csv' },
  full:    { p: [14.5, 0, -7], s: [2.6, 1.1, 2.6], c: C.green, label: 'FULL pre-label', sub: '2 ops',
             k: 'Làn 1', t: 'Full pre-label', list: ['Frame dễ (ban ngày, cao tốc)', 'Annotator chỉ duyệt — ~3 giây', '2 ops thay vì 14 ops vẽ mới'], o: '→ AutoCVAT Widget' },
  hybrid:  { p: [14.5, 0, 0], s: [2.6, 1.1, 2.6], c: C.amber, label: 'HYBRID', sub: 'Xanh · Đỏ · Cam',
             k: 'Làn 2', t: 'Hybrid Xanh / Đỏ / Cam', list: ['Giữ box đúng (Xanh)', 'Auto-Strip box P(FP) ≥ 0.7 (Đỏ)', 'Heatmap vùng nghi sót (Cam)', '6 ops thay vì 16 ops'], o: '→ AutoCVAT Widget' },
  manual:  { p: [14.5, 0, 7], s: [2.6, 1.1, 2.6], c: C.red, label: 'MANUAL · vẽ lại', sub: '12 < 26 ops',
             k: 'Làn 3', t: 'Manual — xoá trắng', list: ['Đêm mưa, chói đèn, vật thể < 25px', 'Tránh Anchoring Bias của box rác', 'Vẽ mới 12 ops < sửa 26 ops'], o: '→ AutoCVAT Widget' },
  cvat:    { p: [22, 0, 0], s: [3.4, 2, 3.4], c: C.white, label: 'AutoCVAT Widget → CVAT', sub: 'fallback < 300ms',
             k: 'System Output', t: 'AutoCVAT Widget & Batch CLI',
             list: ['Nhận routing_manifest, nạp nhãn tức thì (Zero-Reload)', 'Cache SHA-256, fallback < 300ms', 'DE_Audit_Report 20 chỉ số · AL Pool Top-250'], o: 'Annotator gán nhanh hơn, QA ít trả job hơn' },
};

const SCEN = {
  day:    { name: 'ban ngày',       color: C.sky,    teacher: false, route: 'full',   ops: 2,  alt: 14, why: 'P(TP) cao, Edit Burden thấp' },
  hybrid: { name: 'sót vật thể',    color: C.amber,  teacher: true,  route: 'hybrid', ops: 6,  alt: 16, why: 'Teacher phát hiện Silent FN' },
  night:  { name: 'đêm mưa',        color: C.navy,   teacher: true,  route: 'manual', ops: 12, alt: 26, why: 'P(FP) ≥ 0.7, sửa 26 ops > vẽ mới 12 ops' },
};
const ROUTE_COLOR = { full: C.green, hybrid: C.amber, manual: C.red };

/* ---------------- khởi tạo ---------------- */
let renderer, labelRenderer, scene, camera, controls;

function fail() {
  $('arch-fallback').hidden = false;
  $('h-log').textContent = 'Trình duyệt không hỗ trợ WebGL — hiển thị sơ đồ tĩnh.';
}

function init() {
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  host.appendChild(renderer.domElement);

  labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.style.position = 'absolute';
  labelRenderer.domElement.style.inset = '0';
  labelRenderer.domElement.style.pointerEvents = 'none';
  host.appendChild(labelRenderer.domElement);

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(32, 1, 0.1, 500);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.enableZoom = false;
  controls.enablePan = false;
  controls.minPolarAngle = 0.35;
  controls.maxPolarAngle = 1.25;
  resetCam();

  scene.add(new THREE.HemisphereLight(0xffffff, 0xd6d3d1, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-10, 24, 14);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 20, bottom: -20, near: 1, far: 80 });
  scene.add(sun);

  // nền
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(120, 80), new THREE.ShadowMaterial({ opacity: 0.12 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const grid = new THREE.GridHelper(64, 32, 0xcbd5e1, 0xe2e8f0);
  grid.position.set(2.5, 0.001, 0);
  scene.add(grid);

  buildStations();
  buildBelts();
  resize();
  new ResizeObserver(resize).observe(root);

  // chỉ chạy khi đang nhìn thấy
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) last = performance.now(); }, { threshold: 0.05 }).observe(root);

  wireHud();
  log('Dây chuyền sẵn sàng. Bấm <b>Thả frame</b> hoặc để chế độ <b>Tự động</b> chạy.');
  requestAnimationFrame(loop);
}

let portrait = false;
function resetCam() {
  if (portrait) {
    // màn dọc: nhìn từ phía cuối dây chuyền -> luồng chạy từ trên xuống dưới
    camera.position.set(66, 64, 0);
    controls.target.set(7, 0, 0);
  } else {
    camera.position.set(-2, 33, 43);
    controls.target.set(2.5, 0, 0);
  }
  controls.update();
}

function resize() {
  const w = root.clientWidth, h = root.clientHeight;
  renderer.setSize(w, h);
  labelRenderer.setSize(w, h);
  camera.aspect = w / h;
  camera.fov = 32;
  camera.updateProjectionMatrix();
  const p = w / h < 0.95;
  if (p !== portrait) { portrait = p; resetCam(); }
}

/* ---------------- dựng trạm ---------------- */
const stationMeshes = [];
function edgeBox(geo, color, opts = {}) {
  const g = new THREE.Group();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.02 }));
  mesh.castShadow = true; mesh.receiveShadow = true;
  g.add(mesh);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), new THREE.LineBasicMaterial({ color: C.ink }));
  g.add(edges);
  if (opts.hardShadow) {
    // bóng đổ cứng kiểu neo-brutalist
    const sh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: C.ink }));
    sh.position.set(0.22, -0.02, 0.22);
    sh.scale.set(1, 0.985, 1);
    g.add(sh);
  }
  g.userData.mesh = mesh;
  return g;
}

function buildStations() {
  for (const [id, st] of Object.entries(STATIONS)) {
    const [w, h, d] = st.s;
    const geo = st.cyl ? new THREE.CylinderGeometry(w / 2, w / 2, h, 6) : new THREE.BoxGeometry(w, h, d);
    const g = edgeBox(geo, st.c, { hardShadow: true });
    g.position.set(st.p[0], h / 2, st.p[2]);
    g.userData = { ...g.userData, id, baseY: h / 2, pulse: 0 };
    scene.add(g);
    stationMeshes.push(g);
    st.group = g;

    // nắp trên tô màu nhấn
    const capGeo = st.cyl ? new THREE.CylinderGeometry(w / 2 - 0.25, w / 2 - 0.25, 0.12, 6) : new THREE.BoxGeometry(w - 0.6, 0.12, d - 0.6);
    const cap = edgeBox(capGeo, st.dark ? C.yellow : (st.c === C.yellow ? C.white : C.yellow));
    cap.position.y = h / 2 + 0.06;
    g.add(cap);
    if (id === 'router') { st.spinner = cap; }
    if (id === 't2' || id === 'teacher') {
      // ăng-ten radar
      const ant = edgeBox(new THREE.CylinderGeometry(0.08, 0.08, 1.2, 8), C.ink);
      ant.position.set(w / 2 - 0.5, h / 2 + 0.6, -d / 2 + 0.5);
      g.add(ant);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), new THREE.MeshStandardMaterial({ color: C.red, emissive: C.red, emissiveIntensity: 0.6 }));
      ball.position.set(w / 2 - 0.5, h / 2 + 1.25, -d / 2 + 0.5);
      g.add(ball);
      st.beacon = ball;
    }

    const el = document.createElement('div');
    el.className = 'label3d' + (st.dark ? ' dark' : '');
    el.innerHTML = `${st.label}<small>${st.sub}</small>`;
    el.addEventListener('click', () => showInfo(id));
    const lbl = new CSS2DObject(el);
    lbl.position.set(0, h / 2 + (id === 't2' || id === 'teacher' ? 1.9 : 1.1), 0);
    g.add(lbl);
  }
}

/* ---------------- băng chuyền ---------------- */
const beltTex = (() => {
  const cv = document.createElement('canvas');
  cv.width = 64; cv.height = 16;
  const x = cv.getContext('2d');
  x.fillStyle = '#1f2937'; x.fillRect(0, 0, 64, 16);
  x.fillStyle = '#fbbf24';
  x.beginPath(); x.moveTo(20, 3); x.lineTo(32, 8); x.lineTo(20, 13); x.lineTo(24, 8); x.closePath(); x.fill();
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const belts = [];
const BELTS = [['input', 't1'], ['t1', 't2'], ['t2', 'teacher'], ['t2', 'router'], ['router', 'full'], ['router', 'hybrid'], ['router', 'manual'], ['full', 'cvat'], ['hybrid', 'cvat'], ['manual', 'cvat']];
function pt(id) { const p = STATIONS[id].p; return new THREE.Vector3(p[0], 0, p[2]); }
function buildBelts() {
  for (const [a, b] of BELTS) {
    const A = pt(a), B = pt(b);
    const len = A.distanceTo(B);
    const tex = beltTex.clone();
    tex.needsUpdate = true;
    tex.repeat.set(len / 1.1, 1);
    const geo = new THREE.BoxGeometry(len, 0.18, 0.9);
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(geo, [
      new THREE.MeshStandardMaterial({ color: 0x111827 }), new THREE.MeshStandardMaterial({ color: 0x111827 }),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }), new THREE.MeshStandardMaterial({ color: 0x111827 }),
      new THREE.MeshStandardMaterial({ color: 0x111827 }), new THREE.MeshStandardMaterial({ color: 0x111827 }),
    ]);
    mesh.receiveShadow = true;
    g.add(mesh);
    g.position.copy(A.clone().add(B).multiplyScalar(0.5)).setY(0.09);
    g.rotation.y = -Math.atan2(B.z - A.z, B.x - A.x);
    scene.add(g);
    belts.push({ tex, a, b });
  }
}

/* ---------------- frame (packet) ---------------- */
const packets = [];
let nextId = 1;
function frameTexture(kind) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const x = cv.getContext('2d');
  if (kind === 'night') {
    x.fillStyle = '#0b1020'; x.fillRect(0, 0, 64, 64);
    x.strokeStyle = 'rgba(148,163,184,.7)'; x.lineWidth = 1;
    for (let i = 0; i < 9; i++) { x.beginPath(); x.moveTo(i * 8, 0); x.lineTo(i * 8 - 10, 64); x.stroke(); }
    x.fillStyle = '#fbbf24'; x.beginPath(); x.arc(48, 40, 5, 0, 7); x.fill();
  } else {
    x.fillStyle = kind === 'day' ? '#7dd3fc' : '#fdba74'; x.fillRect(0, 0, 64, 40);
    x.fillStyle = '#475569'; x.fillRect(0, 40, 64, 24);
    x.fillStyle = '#fff'; x.fillRect(28, 50, 8, 3);
    x.fillStyle = '#ef4444'; x.fillRect(12, 30, 22, 12);
  }
  x.strokeStyle = '#22c55e'; x.lineWidth = 3; x.strokeRect(10, 27, 26, 17);
  x.strokeStyle = '#000'; x.lineWidth = 6; x.strokeRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const FRAME_TEX = { day: frameTexture('day'), hybrid: frameTexture('hybrid'), night: frameTexture('night') };

function spawn(kind) {
  const sc = SCEN[kind];
  const geo = new THREE.BoxGeometry(0.9, 0.9, 0.9);
  const g = edgeBox(geo, 0xffffff);
  g.userData.mesh.material = new THREE.MeshStandardMaterial({ map: FRAME_TEX[kind], roughness: 0.6 });
  // vòng hào quang trạng thái
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.75, 0.08, 8, 24), new THREE.MeshBasicMaterial({ color: sc.color }));
  ring.rotation.x = Math.PI / 2;
  ring.position.y = -0.42;
  g.add(ring);
  const path = [pt('input'), pt('t1'), pt('t2')];
  if (sc.teacher) path.push(pt('teacher'), pt('t2'));
  path.push(pt('router'), pt(sc.route), pt('cvat'));
  const start = path[0].clone();
  g.position.set(start.x, 2, start.z);
  scene.add(g);
  const p = { id: nextId++, kind, sc, g, ring, path, seg: 0, t: 0, done: false, routed: false, life: 0 };
  packets.push(p);
  log(`Frame <b>#${p.id}</b> (${sc.name}) vào dây chuyền → Detector sinh pre-label.`);
}

/* ---------------- HUD ---------------- */
const stats = { total: 0, full: 0, hybrid: 0, manual: 0, saved: 0 };
let auto = !reduce, autoTimer = 0, visible = true, last = performance.now();

function wireHud() {
  root.querySelectorAll('[data-spawn]').forEach((b) => b.addEventListener('click', () => spawn(b.dataset.spawn)));
  const ab = $('h-auto');
  const paint = () => { ab.textContent = auto ? '⏸ Tự động' : '▶ Tự động'; };
  ab.addEventListener('click', () => { auto = !auto; paint(); });
  paint();
  $('h-reset-cam').addEventListener('click', resetCam);
  $('h-info-close').addEventListener('click', () => { $('h-info').hidden = true; });

  // bấm vào khối 3D
  const ray = new THREE.Raycaster(), m = new THREE.Vector2();
  let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const r = renderer.domElement.getBoundingClientRect();
    m.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(m, camera);
    const hit = ray.intersectObjects(stationMeshes, true)[0];
    if (hit) {
      let o = hit.object;
      while (o && !o.userData.id) o = o.parent;
      if (o) showInfo(o.userData.id);
    }
  });
}

function showInfo(id) {
  const st = STATIONS[id];
  $('h-info-k').textContent = st.k;
  $('h-info-t').textContent = st.t;
  $('h-info-list').innerHTML = st.list.map((x) => `<li>${x}</li>`).join('');
  $('h-info-o').textContent = st.o;
  $('h-info').hidden = false;
  st.group.userData.pulse = 1;
}

function log(html) { $('h-log').innerHTML = html; }
function bump(id, val) { const b = $(id); b.textContent = val; b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); }

function popLabel(pos, text, bg) {
  // CSS2DRenderer điều khiển transform của phần tử ngoài -> animation đặt ở phần tử trong
  const el = document.createElement('div');
  const inner = document.createElement('div');
  inner.className = 'pop3d';
  inner.style.background = bg;
  inner.textContent = text;
  el.appendChild(inner);
  const o = new CSS2DObject(el);
  o.position.copy(pos).setY(pos.y + 1.4);
  scene.add(o);
  setTimeout(() => { scene.remove(o); el.remove(); }, 1400);
}
const HEX = (c) => '#' + c.toString(16).padStart(6, '0');

/* ---------------- vòng lặp ---------------- */
const SPEED = 5.2; // đơn vị / giây
function loop(t) {
  requestAnimationFrame(loop);
  if (!visible) return;
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;

  // tự thả frame
  if (auto) {
    autoTimer -= dt;
    if (autoTimer <= 0) {
      const r = Math.random();
      spawn(r < 0.45 ? 'day' : r < 0.75 ? 'hybrid' : 'night');
      autoTimer = 1.9 + Math.random() * 0.8;
    }
  }

  // băng chuyền chạy
  for (const b of belts) b.tex.offset.x -= dt * 1.4;

  // trạm: router quay, đèn nháy, pulse khi có frame tới
  STATIONS.router.spinner.rotation.y += dt * 1.6;
  const blink = (Math.sin(t / 220) + 1) / 2;
  STATIONS.t2.beacon.material.emissiveIntensity = 0.2 + blink;
  STATIONS.teacher.beacon.material.emissiveIntensity = 0.2 + (1 - blink);
  for (const g of stationMeshes) {
    const u = g.userData;
    if (u.pulse > 0) u.pulse = Math.max(0, u.pulse - dt * 2.5);
    const s = 1 + Math.sin(u.pulse * Math.PI) * 0.08;
    g.scale.set(s, 1 + u.pulse * 0.12, s);
  }

  // di chuyển frame
  for (const p of packets) {
    if (p.done) { p.life -= dt; p.g.scale.multiplyScalar(0.9); if (p.life <= 0) { scene.remove(p.g); p.dead = true; } continue; }
    const A = p.path[p.seg], B = p.path[p.seg + 1];
    const len = A.distanceTo(B);
    p.t += (dt * SPEED) / len;
    if (p.t >= 1) {
      p.t = 0; p.seg++;
      arrive(p, p.path[p.seg]);
      if (p.seg >= p.path.length - 1) { finish(p); continue; }
    }
    const a = p.path[p.seg], b = p.path[p.seg + 1];
    const k = p.t;
    p.g.position.set(a.x + (b.x - a.x) * k, 0.75 + Math.abs(Math.sin(k * Math.PI)) * 1.1, a.z + (b.z - a.z) * k);
    p.g.rotation.y += dt * 2;
  }
  for (let i = packets.length - 1; i >= 0; i--) if (packets[i].dead) packets.splice(i, 1);

  controls.update();
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
}

function stationAt(v) {
  return Object.entries(STATIONS).find(([, s]) => s.p[0] === v.x && s.p[2] === v.z)?.[0];
}

function arrive(p, v) {
  const id = stationAt(v);
  if (!id) return;
  STATIONS[id].group.userData.pulse = 1;
  const sc = p.sc;
  if (id === 't1') log(`Frame <b>#${p.id}</b>: Tầng 1 gắn nhãn lát cắt <b>${p.kind === 'night' ? 'night/rain · OOD' : p.kind === 'hybrid' ? 'small-object' : 'daylight'}</b>.`);
  if (id === 't2' && !p.checked) {
    p.checked = true;
    if (sc.teacher) {
      log(`Frame <b>#${p.id}</b>: MetaDetect + TIDE nghi ngờ → <b>gọi Teacher biên</b> kiểm tra Silent FN.`);
      popLabel(v, 'ca biên → Teacher', '#fde68a');
    } else {
      log(`Frame <b>#${p.id}</b>: P(TP) cao, Edit Burden thấp — <b>không cần Teacher</b> (&lt;2ms).`);
      popLabel(v, 'P(TP) 0.96 ✓', '#bbf7d0');
    }
  }
  if (id === 'teacher') popLabel(v, p.kind === 'night' ? '+12 xe bị sót' : 'Silent FN!', '#e9d5ff');
  if (id === 'router') {
    const col = ROUTE_COLOR[sc.route];
    p.ring.material.color.setHex(col);
    popLabel(v, sc.route.toUpperCase(), HEX(col));
    log(`Frame <b>#${p.id}</b>: L2D Router chọn <b>${sc.route.toUpperCase()}</b> — ${sc.why} (${sc.ops} ops vs ${sc.alt} ops).`);
  }
  if (id === sc.route) popLabel(v, `${sc.ops} ops`, '#ffffff');
}

function finish(p) {
  p.done = true;
  p.life = 0.5;
  const sc = p.sc;
  stats.total++; stats[sc.route]++; stats.saved += sc.alt - sc.ops;
  bump('h-total', stats.total);
  bump(sc.route === 'full' ? 'h-full' : sc.route === 'hybrid' ? 'h-hy' : 'h-man', stats[sc.route]);
  bump('h-saved', stats.saved);
  popLabel(pt('cvat'), `+${sc.alt - sc.ops} ops tiết kiệm`, '#fbbf24');
}

/* ---------------- start (đặt cuối file để mọi biến đã được khai báo) ---------------- */
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
} catch (e) {
  fail();
}
if (renderer) init();
