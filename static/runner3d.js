/* M31 — runner 3D: đường chạy 3 làn kiểu runner + khối/ống/lâu đài kiểu đi cảnh.
   Tách thành 3 lối riêng sau Router: FULL (leo dốc lên làn cao), HYBRID (uốn lượn + trạm review),
   MANUAL (đổ dốc xuống bậc gạch). Mọi hình khối vẽ bằng code, không dùng asset của game khác. */
import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function createRunner(api) {
  const { box, SCEN, Q, ROUTE_NAME } = api;
  const sfx = api.sfx || { spawn() {}, jump() {}, block() {}, ring() {}, scan() {}, route() {}, boost() {}, finish() {}, click() {} };
  const COL = { full: '#22c55e', hybrid: '#fb923c', manual: '#ef4444', main: '#60a5fa' };

  /* ---------- khung vẽ ---------- */
  const el = document.createElement('div'); el.className = 'game3d';
  const layer = document.createElement('div'); layer.className = 'game-layer game-layer3d';
  const ref = box.querySelector(':scope > .game-layer'); box.insertBefore(el, ref); ref.after(layer);
  const renderer = new T.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.outputColorSpace = T.SRGBColorSpace;
  el.appendChild(renderer.domElement);
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const scene = new T.Scene();
  scene.background = new T.Color('#7dd3fc');
  scene.fog = new T.Fog('#bae6fd', 90, 210);
  const camera = new T.PerspectiveCamera(50, 1, 0.1, 600);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.49; controls.minDistance = 8; controls.maxDistance = 160;
  controls.enabled = false;

  scene.add(new T.HemisphereLight(0xffffff, 0x5b8c3a, 1.2));
  const sun = new T.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-30, 60, 40); sun.target.position.set(10, 0, 0);
  sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -80, right: 80, top: 60, bottom: -60, near: 1, far: 220 });
  sun.shadow.bias = -0.0012;
  sun.shadow.normalBias = 0.08;
  scene.add(sun, sun.target);

  const lam = (c, o) => new T.MeshLambertMaterial(Object.assign({ color: c }, o || {}));
  const boxG = (w, h, d, m) => new T.Mesh(new T.BoxGeometry(w, h, d), m);
  const pick = [];
  const add = (m, id, parent, cast = true) => {
    m.traverse((o) => { if (o.isMesh) { o.castShadow = cast; o.receiveShadow = true; } });
    if (id) { m.userData.id = id; pick.push(m); }
    (parent || scene).add(m); return m;
  };
  function tex(draw, w, h, rx, ry, smooth) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    if (!smooth) { t.magFilter = T.NearestFilter; t.minFilter = T.LinearMipmapLinearFilter; t.anisotropy = maxAniso; }
    else { t.minFilter = T.LinearMipmapLinearFilter; t.anisotropy = maxAniso; }
    if (rx) { t.wrapS = t.wrapT = T.RepeatWrapping; t.repeat.set(rx, ry); }
    return t;
  }
  // gạch thưa, vạch nhạt
  const brickDraw = (base, line) => (g, w, h) => {
    g.fillStyle = base; g.fillRect(0, 0, w, h);
    g.fillStyle = line; g.fillRect(0, h / 2 - 1, w, 2); g.fillRect(0, h - 2, w, 2);
    g.fillRect(w / 2 - 1, 0, 2, h / 2); g.fillRect(0, h / 2, 2, h / 2);
  };

  /* ---------- nền: cỏ ô lớn 2 tông, không kẻ vạch ---------- */
  const grass = tex((g, w, h) => {
    g.fillStyle = '#4ade80'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#43cf76'; g.fillRect(0, 0, w / 2, h / 2); g.fillRect(w / 2, h / 2, w / 2, h / 2);
  }, 64, 64, 30, 30);
  const groundY = -12;
  const ground = new T.Mesh(new T.PlaneGeometry(480, 480), lam('#fff', { map: grass }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = groundY; ground.receiveShadow = true; scene.add(ground);
  // nước phía xa
  const water = new T.Mesh(new T.PlaneGeometry(480, 140), lam('#38bdf8'));
  water.rotation.x = -Math.PI / 2; water.position.set(0, groundY + 0.05, -150); scene.add(water);
  // đồi, cây, mây (nền trang trí không cần đổ bóng để giữ 60fps mượt)
  const hillM = lam('#22c55e');
  for (const [x, z, r] of [[-60, -60, 22], [-10, -75, 28], [45, -65, 24], [95, -55, 20], [-80, 30, 16], [110, 25, 18], [20, 60, 20]]) {
    const h = new T.Mesh(new T.SphereGeometry(r, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), hillM);
    h.scale.y = 0.6; h.position.set(x, groundY, z); add(h, null, null, false);
  }
  function palm(x, z, s) {
    const g = new T.Group();
    for (let i = 0; i < 6; i++) { const seg = boxG(0.7, 1.4, 0.7, lam(i % 2 ? '#a16207' : '#ca8a04')); seg.position.set(i * 0.08, 0.7 + i * 1.4, 0); g.add(seg); }
    for (let i = 0; i < 5; i++) {
      const leaf = boxG(4.2, 0.25, 1.1, lam('#16a34a'));
      leaf.position.set(Math.cos(i * 1.256) * 1.8, 8.6, Math.sin(i * 1.256) * 1.8);
      leaf.rotation.y = -i * 1.256; leaf.rotation.z = -0.35; g.add(leaf);
    }
    g.scale.setScalar(s); g.position.set(x, groundY, z); add(g, null, null, false);
  }
  [[-52, -14, 1], [-30, 16, 0.9], [-8, -18, 1.1], [20, 22, 1], [44, -24, 1.2], [80, 20, 1], [86, -20, 0.9], [-64, 12, 1.1]].forEach((p) => palm(...p));
  const cloudM = lam('#ffffff', { emissive: '#ffffff', emissiveIntensity: 0.3 });
  const clouds = [];
  for (const [x, y, z, s] of [[-50, 26, -40, 2], [0, 32, -60, 2.6], [50, 28, -45, 2.2], [100, 34, -70, 3], [-90, 30, -55, 2.4]]) {
    const g = new T.Group();
    for (const [a, b, w, h] of [[0, 0, 4, 1.2], [0.6, 0.9, 2.4, 1], [-1.2, 0.3, 1.6, 0.9], [1.5, 0.3, 1.6, 0.8]]) { const m = boxG(w, h, 2, cloudM); m.position.set(a, b, 0); g.add(m); }
    g.scale.setScalar(s); g.position.set(x, y, z); scene.add(g); clouds.push(g);
  }

  /* ---------- đường chạy ---------- */
  const v3 = (a) => new T.Vector3(a[0], a[1], a[2]);
  const START = new T.Vector3(-46, 0, 0), SPLIT = new T.Vector3(10, 0, 0);
  const MAIN = new T.LineCurve3(START, SPLIT);
  const cat = (pts) => new T.CatmullRomCurve3(pts.map(v3), false, 'centripetal');
  const BR = {
    full: cat([[13.2, -0.01, -2.5], [15.2, 0, -2.5], [20, 0.3, -4.0], [26, 1.3, -7.2], [32, 2.5, -9.5], [36, 3.2, -10], [50, 3.2, -10], [67.3, 3.2, -10]]),
    hybrid: cat([[13.2, -0.01, 0], [15.5, 0, 0], [22, 0.15, 0], [29, 0.55, 0], [36, 0.8, 0], [50, 0.8, 0], [67.3, 0.8, 0]]),
    manual: cat([[13.2, -0.01, 2.5], [15.2, 0, 2.5], [20, -0.4, 4.0], [26, -1.8, 7.2], [32, -3.3, 9.5], [36, -4.0, 10], [50, -4.0, 10], [67.3, -4.0, 10]]),
  };
  const JOIN = {
    full: cat([[10, 0, 0], [11.6, 0, -1.25], [13.2, -0.01, -2.5]]),
    hybrid: new T.LineCurve3(new T.Vector3(10, 0, 0), new T.Vector3(13.2, -0.01, 0)),
    manual: cat([[10, 0, 0], [11.6, 0, 1.25], [13.2, -0.01, 2.5]]),
  };
  const ROUTE = {};
  for (const r in BR) { const p = new T.CurvePath(); p.add(MAIN); p.add(JOIN[r]); p.add(BR[r]); ROUTE[r] = p; }
  const MAIN_LEN = MAIN.getLength();

  // khung song song (parallel transport) để đường chạy không bị xoắn trong vòng loop
  function frames(curve, perUnit) {
    const L = curve.getLength(), N = Math.max(8, Math.ceil(L * perUnit)), out = [];
    let S = null; const Y = new T.Vector3(0, 1, 0);
    for (let i = 0; i <= N; i++) {
      const u = i / N, P = curve.getPointAt(u), Tn = curve.getTangentAt(u).normalize();
      if (!S) S = new T.Vector3().crossVectors(Tn, Y).normalize();
      else S = S.clone().sub(Tn.clone().multiplyScalar(S.dot(Tn))).normalize();
      out.push({ P, T: Tn, S, U: new T.Vector3().crossVectors(S, Tn).normalize(), d: u * L });
    }
    return out;
  }
  const RF = {}; for (const r in ROUTE) RF[r] = frames(ROUTE[r], 4);
  const _fRes = { P: new T.Vector3(), T: new T.Vector3(), S: new T.Vector3(), U: new T.Vector3() };
  function frameAtInto(route, s, out) {
    const F = RF[route], L = F[F.length - 1].d;
    const f = Math.max(0, Math.min(1, s / L)) * (F.length - 1), i = Math.floor(f), k = f - i;
    const a = F[i], b = F[Math.min(i + 1, F.length - 1)];
    out.P.lerpVectors(a.P, b.P, k);
    out.T.lerpVectors(a.T, b.T, k).normalize();
    out.S.lerpVectors(a.S, b.S, k).normalize();
    out.U.lerpVectors(a.U, b.U, k).normalize();
    return out;
  }
  function frameAt(route, s) {
    frameAtInto(route, s, _fRes);
    return { P: _fRes.P.clone(), T: _fRes.T.clone(), S: _fRes.S.clone(), U: _fRes.U.clone() };
  }

  function trackTex(base, edge, lanes) {
    return tex((g, w, h) => {
      g.fillStyle = base; g.fillRect(0, 0, w, h);
      g.fillStyle = edge; g.fillRect(0, 0, 10, h); g.fillRect(w - 10, 0, 10, h);
      g.fillStyle = 'rgba(255,255,255,.55)';
      if (lanes) { for (const x of [w / 3, w * 2 / 3]) g.fillRect(x - 2, 0, 4, h / 2); }
      else { g.globalAlpha = 0.35; g.beginPath(); g.moveTo(w / 2 - 18, h * 0.65); g.lineTo(w / 2, h * 0.35); g.lineTo(w / 2 + 18, h * 0.65); g.lineTo(w / 2 + 10, h * 0.65); g.lineTo(w / 2, h * 0.5); g.lineTo(w / 2 - 10, h * 0.65); g.fill(); g.globalAlpha = 1; }
    }, 128, 128, 0, 0, true);
  }
  function ribbon(curve, width, topColor, edgeColor, sideColor, lanes, id) {
    const F = frames(curve, 3), hw = width / 2, th = 0.5;
    const top = [], uvs = [], side = [], idxT = [], idxS = [];
    F.forEach((f, i) => {
      const L = f.P.clone().addScaledVector(f.S, -hw), R = f.P.clone().addScaledVector(f.S, hw);
      const LB = L.clone().addScaledVector(f.U, -th), RB = R.clone().addScaledVector(f.U, -th);
      top.push(L.x, L.y, L.z, R.x, R.y, R.z);
      uvs.push(0, f.d / width, 1, f.d / width);
      side.push(L.x, L.y, L.z, LB.x, LB.y, LB.z, RB.x, RB.y, RB.z, R.x, R.y, R.z);
      if (i) {
        const a = (i - 1) * 2, b = i * 2;
        idxT.push(a, a + 1, b, a + 1, b + 1, b);
        const p = (i - 1) * 4, q = i * 4;
        for (let k = 0; k < 3; k++) idxS.push(p + k, p + k + 1, q + k, p + k + 1, q + k + 1, q + k);
      }
    });
    const gT = new T.BufferGeometry();
    gT.setAttribute('position', new T.Float32BufferAttribute(top, 3)); gT.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    gT.setIndex(idxT); gT.computeVertexNormals();
    const t = trackTex(topColor, edgeColor, lanes); t.wrapS = t.wrapT = T.RepeatWrapping;
    const mT = new T.Mesh(gT, lam('#fff', { map: t, side: T.DoubleSide }));
    const gS = new T.BufferGeometry();
    gS.setAttribute('position', new T.Float32BufferAttribute(side, 3)); gS.setIndex(idxS); gS.computeVertexNormals();
    const mS = new T.Mesh(gS, lam(sideColor, { side: T.DoubleSide }));
    const g = new T.Group(); g.add(mT, mS); add(g, id);
    return F;
  }
  const FM = ribbon(MAIN, 4.6, '#dbeafe', '#2563eb', '#1e3a8a', true, null);
  // Sàn chia làn tại Router: nối khít x = 10.0..13.5, không chồng mặt phẳng, không sọc bóng
  const deckTex = tex((g, w, h) => {
    g.fillStyle = '#dbeafe'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#2563eb'; g.fillRect(0, 0, w, 10); g.fillRect(0, h - 10, w, 10);
    // 3 vạch dẫn hướng vào 3 nhánh
    g.strokeStyle = 'rgba(30,58,138,.28)'; g.lineWidth = 4; g.setLineDash([8, 6]);
    for (const ty of [h * 0.17, h * 0.5, h * 0.83]) {
      g.beginPath(); g.moveTo(8, h * 0.5); g.lineTo(w - 8, ty); g.stroke();
    }
  }, 128, 256, 0, 0, true);
  const deckSide = lam('#1e3a8a'), deckTopM = lam('#fff', { map: deckTex });
  const deckBox = new T.Mesh(new T.BoxGeometry(3.52, 0.5, 7.6), [deckSide, deckSide, deckTopM, deckSide, deckSide, deckSide]);
  deckBox.position.set(11.75, -0.25, 0);
  add(deckBox, 'router');
  const FB = {
    full: ribbon(BR.full, 2.2, '#dcfce7', COL.full, '#166534', false, 'full'),
    hybrid: ribbon(BR.hybrid, 2.2, '#ffedd5', COL.hybrid, '#9a3412', false, 'hybrid'),
    manual: ribbon(BR.manual, 2.2, '#fee2e2', COL.manual, '#991b1b', false, 'manual'),
  };
  // cột đỡ: đá cho đường chính, gạch bậc thang cho lối Manual
  const stoneM = lam('#e2e8f0'), brickM = lam('#fff', { map: tex(brickDraw('#e07b39', '#c8682c'), 64, 64, 1, 4) });
  function pillars(F, every, mat, wide, minX, maxX) {
    let next = 0;
    for (const f of F) {
      if (f.d < next || f.U.y < 0.95 || f.P.y > 4) continue;
      if (minX !== undefined && f.P.x < minX) continue;
      if (maxX !== undefined && f.P.x > maxX) continue;
      next = f.d + every;
      const h = f.P.y - 0.5 - groundY;
      const p = boxG(wide || 0.9, h, wide || 0.9, mat); p.position.set(f.P.x, groundY + h / 2, f.P.z); add(p);
    }
  }
  pillars(FM, 7, stoneM, 1.1, -46, 8);
  for (const z of [-2.5, 2.5]) { const h = -0.5 - groundY; const p = boxG(1.1, h, 1.1, stoneM); p.position.set(11.6, groundY + h / 2, z); add(p); }
  pillars(FB.full, 6.5, stoneM, 0.9, 15, 65); pillars(FB.hybrid, 6.5, stoneM, 0.9, 15, 65);
  pillars(FB.manual, 3.4, brickM, 1.3, 15, 65);

  /* ---------- trạm trên đường chính ---------- */
  const X = (x) => x; // trục X trùng tọa độ thế giới
  const blockFace = (txt) => tex((g, w, h) => {
    g.fillStyle = '#f59e0b'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#fde68a'; g.fillRect(0, 0, w, 6); g.fillRect(0, 0, 6, h);
    g.fillStyle = '#b45309'; g.fillRect(w - 6, 0, 6, h); g.fillRect(0, h - 6, w, 6);
    g.fillStyle = '#000'; for (const [a, c] of [[10, 10], [w - 15, 10], [10, h - 15], [w - 15, h - 15]]) g.fillRect(a, c, 5, 5);
    g.font = `900 ${txt.length > 3 ? 20 : txt.length > 2 ? 24 : 34}px monospace`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, w / 2, h / 2 + 2);
  }, 64, 64);
  const BLOCKS = { detector: { x: -34, txt: 'Y11' }, estimator: { x: -11, txt: 'LIUS' }, conformal: { x: -3, txt: 'G' } };
  const BLOCK_Y = 3.1;
  for (const id in BLOCKS) {
    const b = BLOCKS[id];
    b.mesh = boxG(1.3, 1.3, 1.3, lam('#fff', { map: blockFace(b.txt) }));
    b.mesh.position.set(X(b.x), BLOCK_Y, 0); add(b.mesh, id); b.bump = -9;
  }
  // ống đầu vào (đứng từ mặt cỏ lên tới đầu đường chạy)
  function pipe(x, y0, y1, z, c1, c2, id) {
    const g = new T.Group(), h = y1 - y0;
    const body = new T.Mesh(new T.CylinderGeometry(1.2, 1.2, h - 0.8, 24), lam(c1)); body.position.y = (h - 0.8) / 2; g.add(body);
    const lip = new T.Mesh(new T.CylinderGeometry(1.55, 1.55, 0.8, 24), lam(c1)); lip.position.y = h - 0.4; g.add(lip);
    const hole = new T.Mesh(new T.CircleGeometry(1.3, 24), lam('#0b0f19')); hole.rotation.x = -Math.PI / 2; hole.position.y = h + 0.01; g.add(hole);
    const ring = new T.Mesh(new T.TorusGeometry(1.55, 0.08, 6, 24), lam(c2)); ring.rotation.x = Math.PI / 2; ring.position.y = h; g.add(ring);
    g.position.set(x, y0, z); return add(g, id);
  }
  pipe(-48.5, groundY, 0.2, 0, '#38bdf8', '#0369a1', 'input');
  [[-24, 9], [3, -10], [28, 16], [52, 18]].forEach(([x, z]) => pipe(x, groundY, groundY + 3 + Math.abs(z) % 3, z, '#22c55e', '#15803d'));
  // khối trang trí lơ lửng (lưu mảng riêng, không traverse toàn scene mỗi frame)
  const spinners = [];
  for (const [x, y, z] of [[-40, 7, -8], [-16, 8, 7], [20, 10, -16], [58, 11, 16]]) {
    const m = boxG(1.3, 1.3, 1.3, lam('#fff', { map: blockFace('?') }));
    m.position.set(x, y, z); add(m, null, null, false); spinners.push(m);
  }

  // vòng vàng = số box detector trả về
  const ringGeo = new T.TorusGeometry(0.42, 0.09, 6, 16), ringM = lam('#facc15', { emissive: '#a16207', emissiveIntensity: 0.5 });
  const rings = [];
  for (const x of [-31, -29.5, -28, -26.5, -25, 0.5, 2, 3.5, 5]) { const r = new T.Mesh(ringGeo, ringM); r.position.set(x, 1.05, 0); add(r, null, null, false); rings.push({ m: r, x, hidden: 0 }); }
  // ring dọc 3 nhánh
  for (const route of ['full', 'hybrid', 'manual']) {
    for (const d of [11, 14, 17]) {
      const f = frameAt(route, MAIN_LEN + d);
      const r = new T.Mesh(ringGeo, ringM); r.position.copy(f.P).addScaledVector(f.U, 1.05); r.lookAt(r.position.clone().add(f.T)); add(r, null, null, false);
      rings.push({ m: r, route, s: MAIN_LEN + d, hidden: 0 });
    }
  }
  // bệ tăng tốc (có chuyển động mũi tên cuộn liên tục + nhấp nháy)
  const boostTex = tex((g, w, h) => {
    g.fillStyle = '#facc15'; g.fillRect(0, 0, w, h); g.fillStyle = '#ef4444';
    for (const y of [4, 36]) {
      g.beginPath(); g.moveTo(6, y + 24); g.lineTo(w / 2, y); g.lineTo(w - 6, y + 24);
      g.lineTo(w - 16, y + 24); g.lineTo(w / 2, y + 10); g.lineTo(16, y + 24); g.fill();
    }
  }, 64, 64, 1, 1, true);
  const boostMat = lam('#fff', { map: boostTex, emissive: '#facc15', emissiveIntensity: 0.3 });
  const BOOSTS = [-41, -16];
  for (const x of BOOSTS) {
    const p = new T.Mesh(new T.PlaneGeometry(2.6, 1.8), boostMat);
    p.rotation.x = -Math.PI / 2; p.rotation.z = -Math.PI / 2; p.position.set(x, 0.025, 0); scene.add(p);
  }

  // chướng ngại vật trên đường (cây nấm arcade nhún nhảy để nhân vật bật nhảy qua)
  const obsList = [];
  function makeMushroom(x, y, z, capColor) {
    const g = new T.Group();
    const stem = new T.Mesh(new T.CylinderGeometry(0.32, 0.42, 0.62, 10), lam('#fef3c7'));
    stem.position.y = 0.31; g.add(stem);
    const cap = new T.Mesh(new T.SphereGeometry(0.68, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56), lam(capColor || '#ef4444'));
    cap.position.y = 0.54; g.add(cap);
    const dotM = lam('#ffffff');
    for (const [dx, dy, dz] of [[0, 1.16, 0], [0.42, 0.85, 0.2], [-0.42, 0.85, -0.2], [0.18, 0.88, -0.42], [-0.18, 0.88, 0.42]]) {
      const d = new T.Mesh(new T.SphereGeometry(0.14, 8, 6), dotM);
      d.position.set(dx, dy, dz); g.add(d);
    }
    const eyeM = lam('#111827');
    for (const ez of [-0.14, 0.14]) {
      const e = boxG(0.08, 0.16, 0.08, eyeM); e.position.set(-0.34, 0.36, ez); g.add(e);
    }
    g.position.set(x, y, z);
    add(g, null, null, false);
    const rec = { g, baseY: y, phase: Math.random() * 6.28, hit: 0 };
    obsList.push(rec);
    return rec;
  }
  const MAIN_OBS = [
    { x: -27.5, obs: makeMushroom(-27.5, 0, 0, '#ef4444') },
    { x: 2.8, obs: makeMushroom(2.8, 0, 0, '#f97316') },
  ];
  const manObsF = frameAt('manual', MAIN_LEN + 29);
  const MAN_OBS = { s: MAIN_LEN + 29, obs: makeMushroom(manObsF.P.x, manObsF.P.y, manObsF.P.z, '#9333ea') };

  // cổng Guards bắc ngang đường
  const gate = new T.Group();
  const steel = lam('#94a3b8'), dark = lam('#1e293b');
  for (const z of [-2.8, 2.8]) { const p = boxG(0.6, 6.2, 0.6, steel); p.position.set(0, 3.1, z); gate.add(p); }
  const beam = boxG(0.8, 0.7, 6.4, dark); beam.position.y = 6.4; gate.add(beam);
  const gateLamp = lam('#22c55e', { emissive: '#22c55e', emissiveIntensity: 0.9 });
  const gl = boxG(0.3, 0.3, 1.4, gateLamp); gl.position.y = 6.9; gate.add(gl);
  const laser = new T.Mesh(new T.PlaneGeometry(5, 3.8), new T.MeshBasicMaterial({ color: '#22d3ee', transparent: true, opacity: 0, side: T.DoubleSide, depthWrite: false }));
  laser.rotation.y = Math.PI / 2; laser.position.y = 2; gate.add(laser);
  gate.position.set(-20, 0, 0); add(gate, 'guards'); laser.castShadow = false;

  // cổng Router + 3 đèn
  const router = new T.Group();
  for (const z of [-3.6, 3.6]) { const p = boxG(0.6, 7.4, 0.6, lam('#475569')); p.position.set(0, 3.7, z); router.add(p); }
  const sign = boxG(0.6, 1.4, 8.2, lam('#0f172a')); sign.position.y = 7.8; router.add(sign);
  const lampM = {};
  ['full', 'hybrid', 'manual'].forEach((r, i) => {
    lampM[r] = lam('#334155', { emissive: '#000000' });
    const l = boxG(0.2, 0.9, 1.6, lampM[r]); l.position.set(-0.35, 7.8, -2.4 + i * 2.4); router.add(l);
  });
  router.position.set(8.5, 0, 0); add(router, 'router');

  // biển đầu mỗi nhánh (đặt ở đoạn 3 làn đã tách hẳn nhau)
  const SIGN_D = { full: 24, hybrid: 20, manual: 24 };
  function laneSign(route, d, text) {
    const f = frameAt(route, MAIN_LEN + d);
    const t = tex((g, w, h) => { g.fillStyle = COL[route]; g.fillRect(0, 0, w, h); g.fillStyle = '#000'; g.fillRect(0, h - 6, w, 6); g.fillStyle = '#fff'; g.font = '900 34px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, h / 2); }, 256, 64, 0, 0, true);
    const g = new T.Group();
    const board = new T.Mesh(new T.PlaneGeometry(3.2, 0.8), lam('#fff', { map: t, side: T.DoubleSide })); board.position.y = 3.2; g.add(board);
    for (const s of [-1.35, 1.35]) { const p = boxG(0.18, 3.2, 0.18, lam('#334155')); p.position.set(s, 1.6, 0); g.add(p); }
    g.position.copy(f.P); g.lookAt(f.P.clone().sub(new T.Vector3(f.T.x, 0, f.T.z).normalize())); add(g, route);
  }
  laneSign('full', SIGN_D.full, 'LOW ▲'); laneSign('hybrid', SIGN_D.hybrid, 'MEDIUM ◆'); laneSign('manual', SIGN_D.manual, 'HIGH · TRAIN ▼');
  // trạm review trên nhánh Hybrid
  const revF = frameAt('hybrid', MAIN_LEN + 34);
  const review = new T.Group();
  for (const s of [-1.6, 1.6]) { const p = boxG(0.4, 3.2, 0.4, lam('#c2410c')); p.position.set(0, 1.6, s); review.add(p); }
  const rb = boxG(0.5, 0.5, 3.6, lam('#fb923c')); rb.position.y = 3.3; review.add(rb);
  const revLamp = lam('#fb923c', { emissive: '#fb923c', emissiveIntensity: 0.2 });
  const rl = boxG(0.3, 0.3, 0.8, revLamp); rl.position.y = 3.75; review.add(rl);
  review.position.copy(revF.P); review.lookAt(revF.P.clone().add(new T.Vector3(revF.T.z, 0, -revF.T.x))); add(review, 'hybrid');

  // lâu đài CVAT: 3 cổng, mỗi lối một cổng
  const castle = new T.Group();
  const cWall = lam('#fff', { map: tex(brickDraw('#f0a35e', '#d98a45'), 64, 64, 6, 6), color: '#ffffff' });
  const wall = boxG(5, 24, 30, cWall); wall.position.set(2.5, groundY + 12, 0); castle.add(wall);
  for (let i = 0; i < 8; i++) { const c = boxG(1.4, 1.6, 2, cWall); c.position.set(2.5, groundY + 24.8, -13 + i * 3.7); castle.add(c); }
  const flags = {};
  ['full', 'hybrid', 'manual'].forEach((r) => {
    const end = frameAt(r, ROUTE[r].getLength());
    const door = boxG(0.3, 2.6, 2.6, lam('#0b0f19')); door.position.set(-0.05, end.P.y + 1.3, end.P.z); castle.add(door);
    const frame = boxG(0.35, 0.5, 3.4, lam(COL[r])); frame.position.set(-0.08, end.P.y + 2.85, end.P.z); castle.add(frame);
    const pole = new T.Mesh(new T.CylinderGeometry(0.1, 0.1, 7, 8), lam('#e5e7eb')); pole.position.set(2.5, groundY + 29, end.P.z); castle.add(pole);
    const fl = new T.Mesh(new T.PlaneGeometry(2.4, 1.4), lam(COL[r], { side: T.DoubleSide })); castle.add(fl);
    flags[r] = { m: fl, z: end.P.z, up: 0 };
  });
  const cvatSign = new T.Mesh(new T.PlaneGeometry(9, 2.4), lam('#fff', { map: tex((g, w, h) => { g.fillStyle = '#0f172a'; g.fillRect(0, 0, w, h); g.fillStyle = '#facc15'; g.font = '900 64px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('CVAT', w / 2, h / 2 + 4); }, 256, 72, 0, 0, true) }));
  cvatSign.rotation.y = -Math.PI / 2; cvatSign.position.set(-0.1, groundY + 20, 0); castle.add(cvatSign);
  castle.position.set(67, 0, 0); add(castle, 'cvat');

  /* ---------- nhãn HTML ---------- */
  const ic = (name) => `<svg class="ic"><use href="#ic-${name}"/></svg>`;
  const LABELS = [
    ['input', new T.Vector3(-48.5, 2.6, 0), `${ic('inbox')} Ảnh Pool (S3)<small>Group Split · dHash ≤ 6</small>`],
    ['detector', new T.Vector3(-34, 4.6, 0), '① YOLO11s + Pre-NMS<small>S1 · ViT Embed (S4)</small>'],
    ['guards', new T.Vector3(-20, 7.6, 0), '② CLC (3 tham số)<small>p_tp · fallback 20/5</small>'],
    ['estimator', new T.Vector3(-11, 4.6, 0), '③ LIUS &amp; Budget<small>difficulty · r_c, b_c</small>'],
    ['conformal', new T.Vector3(-3, 4.6, 0), '④ GUIDE (d = 0.1)<small>CWIE · RCDI · RCSP</small>'],
    ['router', new T.Vector3(8.5, 9.4, 0), '⑤ Tách 2 đầu ra (S2)<small>pal_score · effort_proxy</small>', 'dark'],
    ['full', frameAt('full', MAIN_LEN + SIGN_D.full).P.clone().add(new T.Vector3(0, 4.5, 0)), 'LOW<small>vẫn review · không skip</small>', 'full'],
    ['hybrid', frameAt('hybrid', MAIN_LEN + SIGN_D.hybrid).P.clone().add(new T.Vector3(0, 4.5, 0)), 'MEDIUM<small>review theo quality</small>', 'hy'],
    ['manual', frameAt('manual', MAIN_LEN + SIGN_D.manual).P.clone().add(new T.Vector3(0, 4.5, 0)), 'HIGH · TRAIN<small>chọn vào vòng AL</small>', 'man'],
    ['cvat', new T.Vector3(67, 14.5, 0), `${ic('castle')} CVAT &amp; AL<small>/m31/pal/* · 4 vòng</small>`],
  ].map(([id, v, html, cls]) => {
    const e = document.createElement('div'); e.className = 'g-label ' + (cls || ''); e.innerHTML = html; e.dataset.id = id;
    e.addEventListener('click', (ev) => { ev.stopPropagation(); api.showInfo(id); });
    layer.appendChild(e); return { id, v, e, unlocked: id === 'input', rev: id === 'input' ? 1 : 0 };
  });
  const pops = [];
  function pop(v, text, bg) {
    const e = document.createElement('div'); e.className = 'g-pop'; e.textContent = text; if (bg) e.style.background = bg;
    layer.appendChild(e); const p = { v: v.clone(), e }; pops.push(p);
    setTimeout(() => { e.remove(); pops.splice(pops.indexOf(p), 1); }, 1600);
  }

  /* ---------- nhân vật (dùng chung geometry & material, không rò rỉ GPU) ---------- */
  const bots = [], fx = [];
  const blackM = lam('#111827'), whiteM = lam('#ffffff');
  const botGeo = {
    body: new T.BoxGeometry(1, 1, 1),
    face: new T.PlaneGeometry(0.62, 0.62),
    eye: new T.BoxGeometry(0.05, 0.17, 0.1),
    ant: new T.BoxGeometry(0.08, 0.32, 0.08),
    tip: new T.BoxGeometry(0.22, 0.16, 0.22),
    leg: new T.BoxGeometry(0.3, 0.3, 0.22),
    trail: new T.PlaneGeometry(2.2, 0.5),
  };
  const botMats = {};
  function getBotMats(s) {
    const k = s.film + '|' + s.color;
    if (!botMats[k]) {
      botMats[k] = {
        film: lam(s.film),
        face: lam(s.color),
        eye: s.color === '#1e293b' ? whiteM : blackM,
      };
    }
    return botMats[k];
  }
  function makeBot(s) {
    const g = new T.Group(), m = getBotMats(s);
    const body = new T.Mesh(botGeo.body, m.film); body.position.y = 0.78; g.add(body);
    const face = new T.Mesh(botGeo.face, m.face); face.rotation.y = Math.PI / 2; face.position.set(0.505, 0.78, 0); g.add(face);
    for (const z of [-0.14, 0.14]) { const e = new T.Mesh(botGeo.eye, m.eye); e.position.set(0.53, 0.85, z); g.add(e); }
    const ant = new T.Mesh(botGeo.ant, blackM); ant.position.y = 1.44; g.add(ant);
    const tip = new T.Mesh(botGeo.tip, m.film); tip.position.y = 1.65; g.add(tip);
    const legs = [-0.22, 0.22].map((z) => { const l = new T.Mesh(botGeo.leg, blackM); l.position.set(0, 0.15, z); g.add(l); return l; });
    const trailM = new T.MeshBasicMaterial({ color: s.film, transparent: true, opacity: 0, side: T.DoubleSide, depthWrite: false });
    const trail = new T.Mesh(botGeo.trail, trailM);
    trail.position.set(-1.4, 0.78, 0); g.add(trail);
    g.userData = { legs, trail, trailM };
    add(g); return g;
  }
  const xOf = (x) => x - START.x; // khoảng cách dọc đường chính
  function spawn(key, wantFocus) {
    if (bots.length === 0) {
      for (const L of LABELS) { L.unlocked = L.id === 'input'; L.rev = L.unlocked ? 1 : 0; }
    }
    const s = SCEN[key], id = api.onSpawn();
    api.showInfo('input', true);
    const b = { id, key, s, sDist: 0, v: 9, rise: 0, jump: null, slow: 0, boost: 0, stop: 0, fired: {}, mesh: makeBot(s), route: s.route, len: ROUTE[s.route].getLength() };
    const ev = [
      [xOf(-36.2), () => jumpTo(b, 'detector', () => { sfx.block(); api.showInfo('detector', true); pop(new T.Vector3(-34, 7.6, 0), `${s.boxes} box · pre-NMS ${s.preNms}`, '#fde68a'); burst(-34, BLOCK_Y + 0.8, 0); api.log(`<b>#${id}</b> ① YOLO11s COCO trả <b>${s.boxes} box</b> (tổng <code>pre_nms_count = ${s.preNms}</code>) + Google ViT embedding (S4).`); })],
      [xOf(-21.5), () => { sfx.scan(s.efp >= 2); api.showInfo('guards', true); b.slow = 0.8; b.scanning = 0.8; pop(new T.Vector3(-20, 10.2, 0), `qual ${s.qual} · eFP ${s.efp}`, s.efp >= 4 ? '#fecaca' : s.efp >= 2 ? '#fed7aa' : '#bbf7d0'); api.log(`<b>#${id}</b> ② CLC (3 tham số) chấm <code>p_tp</code> từng box → <code>quality_score = ${s.qual}</code>, <code>expected_fp = ${s.efp}</code>.`); }],
      [xOf(-13.2), () => jumpTo(b, 'estimator', () => { sfx.block(); api.showInfo('estimator', true); pop(new T.Vector3(-11, 7.6, 0), `LIUS = ${s.lius}`); burst(-11, BLOCK_Y + 0.8, 0); api.log(`<b>#${id}</b> ③ LIUS đo độ phân vân ranh giới TP/FP: <b>difficulty = ${s.lius}</b> · Class budget ưu tiên lớp hiếm.`); })],
      [xOf(-5.2), () => jumpTo(b, 'conformal', () => { sfx.block(); api.showInfo('conformal', true); pop(new T.Vector3(-3, 7.6, 0), `PAL = ${s.pal}`, '#e9d5ff'); burst(-3, BLOCK_Y + 0.8, 0); api.log(`<b>#${id}</b> ④ GUIDE (CWIE · RCDI · RCSP thay K=10) → <code>pal_score = ${s.pal}</code> (0.9·LIUS + 0.02·RCSP + 0.04·(CWIE+RCDI)).`); })],
      [xOf(7), () => {
        sfx.route(s.route);
        api.showInfo('router', true);
        b.stop = 0.8; b.routing = 0.8;
        pop(new T.Vector3(8.5, 12.2, 0), '→ ' + ROUTE_NAME[s.route], { full: '#bbf7d0', hybrid: '#fed7aa', manual: '#fecaca' }[s.route]);
        const why = s.route === 'full' ? `pal_score ${s.pal} < p50 · vẫn review, không skip` : s.route === 'hybrid' ? `pal_score ${s.pal} (p50–p85) · effort_proxy medium` : `pal_score ${s.pal} ≥ p85 · chọn vào vòng AL tiếp theo`;
        api.log(`<b>#${id}</b> ⑤ Tách 2 đầu ra (S2) → <b>${ROUTE_NAME[s.route]}</b> (${why}).`);
      }],
    ];
    for (const x of BOOSTS) ev.push([xOf(x) - 0.5, () => { sfx.boost(); b.boost = 0.9; burst(x, 0.6, 0); }]);
    for (const mo of MAIN_OBS) ev.push([xOf(mo.x) - 2.2, () => { hopOver(b, mo.obs); }]);
    if (s.route === 'full') ev.push([MAIN_LEN + 24, () => { sfx.boost(); api.showInfo('full', true); pop(frameAt('full', MAIN_LEN + 24).P.clone().add(new T.Vector3(0, 7.2, 0)), 'Review · không skip', '#bbf7d0'); api.log(`<b>#${id}</b> Nhánh LOW: không tự skip — vẫn đưa vào review (quality_score = ${s.qual}).`); b.boost = 1.2; }]);
    if (s.route === 'hybrid') ev.push([MAIN_LEN + 33, () => { sfx.scan(true); api.showInfo('hybrid', true); b.slow = 0.9; b.reviewing = 0.9; pop(revF.P.clone().add(new T.Vector3(0, 6.8, 0)), `Review · eFP ${s.efp}`, '#fed7aa'); api.log(`<b>#${id}</b> Nhánh MEDIUM: review ưu tiên theo quality_score = ${s.qual} &amp; effort_proxy.`); }]);
    if (s.route === 'manual') {
      ev.push([MAIN_LEN + 14, () => { api.showInfo('manual', true); pop(frameAt('manual', MAIN_LEN + 14).P.clone().add(new T.Vector3(0, 7.2, 0)), 'Chọn Train (+250 AL)', '#fecaca'); api.log(`<b>#${id}</b> Nhánh HIGH: đưa vào tập train vòng AL kế tiếp (+250 ảnh) &amp; review kỹ trong CVAT.`); }]);
      ev.push([MAN_OBS.s - 2.2, () => { hopOver(b, MAN_OBS.obs); }]);
    }
    b.events = ev.sort((a, c) => a[0] - c[0]);
    bots.push(b);
    sfx.spawn();
    if (wantFocus || !focus) focus = b;
    return b;
  }
  function jumpTo(b, block, fn) { sfx.jump(); b.jump = { t: 0, dur: 0.48, h: 1.05, fired: false, block, fn }; }
  function hopOver(b, obs) { sfx.jump(); b.jump = { t: 0, dur: 0.46, h: 1.45, fired: true, block: null, fn: null }; if (obs) obs.hit = 0.45; }
  const coinGeo = new T.CylinderGeometry(0.3, 0.3, 0.08, 14);
  function burst(x, y, z) {
    for (let i = 0; i < 3; i++) { const m = new T.Mesh(coinGeo, ringM); m.position.set(x, y, z); m.rotation.x = Math.PI / 2; scene.add(m); fx.push({ m, t: 0, vx: (i - 1) * 1.2, vy: 7 + i, life: 0.8 }); }
  }
  const fwGeo = new T.BoxGeometry(0.35, 0.35, 0.35), fwWhite = new T.MeshBasicMaterial({ color: '#ffffff' });
  const fwMats = {};
  function fireworks(v, color) {
    const m1 = fwMats[color] || (fwMats[color] = new T.MeshBasicMaterial({ color }));
    for (let i = 0; i < 14; i++) {
      const m = new T.Mesh(fwGeo, i % 2 ? m1 : fwWhite); m.position.copy(v); scene.add(m);
      const a = i / 14 * Math.PI * 2;
      fx.push({ m, t: 0, vx: Math.cos(a) * 5, vy: 4 + Math.sin(a) * 5, vz: Math.sin(a * 3) * 3, life: 1.1, g: 6 });
    }
  }

  /* ---------- camera ---------- */
  let view = 'chase', focus = null;
  const camPos = new T.Vector3(-64, 13, 14), camLook = new T.Vector3(-36, 1, 0), lastH = new T.Vector3(1, 0, 0);
  function overview() {
    const a = cssW / cssH;
    if (a >= 1.2) { camera.position.set(12, 74, 44); controls.target.set(12, -4, 1); }
    else { camera.position.set(10, 120, 60); controls.target.set(10, -4, 1); }
    controls.update();
  }
  function setView(v) {
    view = v; controls.enabled = v === 'overview';
    if (v === 'overview') overview(); else { camPos.copy(camera.position); }
    return view;
  }

  /* ---------- vòng cập nhật ---------- */
  let cssW = 1, cssH = 1;
  function resize(w, h) { cssW = w; cssH = h; renderer.setSize(w, h); camera.aspect = w / h; camera.fov = w / h < 1 ? 64 : 54; camera.updateProjectionMatrix(); }

  function update(dt) {
    for (const b of bots) {
      if (b.done) continue;
      if (b.rise < 1) { b.rise = Math.min(1, b.rise + dt * 2.2); continue; }
      let v = 9.5;
      if (b.stop > 0) { b.stop -= dt; v = 0; }
      else if (b.slow > 0) { b.slow -= dt; v = 3; }
      else if (b.boost > 0) { b.boost -= dt; v = 17; }
      if (b.scanning > 0) b.scanning -= dt;
      if (b.routing > 0) b.routing -= dt;
      if (b.reviewing > 0) b.reviewing -= dt;
      b.v += (v - b.v) * Math.min(1, dt * 6);
      b.sDist += b.v * dt;
      while (b.events.length && b.sDist >= b.events[0][0]) b.events.shift()[1]();
      if (b.jump) {
        b.jump.t += dt;
        if (!b.jump.fired && b.jump.t >= b.jump.dur / 2) { b.jump.fired = true; BLOCKS[b.jump.block].bump = clock; b.jump.fn(); }
        if (b.jump.t >= b.jump.dur) b.jump = null;
      }
      for (const r of rings) {
        if (r.hidden > 0) continue;
        const hit = r.route ? (r.route === b.route && Math.abs(b.sDist - r.s) < 0.6) : (b.sDist < MAIN_LEN && Math.abs(xOf(r.x) - b.sDist) < 0.5);
        if (hit) { r.hidden = 1.4; sfx.ring(); }
      }
      if (b.sDist >= b.len) {
        b.done = true; b.mesh.visible = false;
        const res = api.onFinish(b);
        sfx.finish();
        flags[b.route].up = 0.001;
        fireworks(new T.Vector3(67 + 2.5, groundY + 33, flags[b.route].z), COL[b.route]);
        const end = frameAt(b.route, b.len).P;
        pop(end.clone().add(new T.Vector3(-1, 3.4, 0)), res.badge, '#fde68a');
      }
    }
    for (let i = bots.length - 1; i >= 0; i--) if (bots[i].done) {
      if (bots[i].mesh.userData.trailM) bots[i].mesh.userData.trailM.dispose();
      scene.remove(bots[i].mesh); if (focus === bots[i]) focus = null; bots.splice(i, 1);
    }
    for (const r of rings) { if (r.hidden > 0) { r.hidden -= dt; r.m.scale.setScalar(Math.max(0.01, r.hidden > 1.2 ? 1 + (1.4 - r.hidden) * 3 : 0.01)); if (r.hidden <= 0) r.m.scale.setScalar(1); } }
    for (let i = fx.length - 1; i >= 0; i--) {
      const f = fx[i]; f.t += dt;
      f.m.position.x += (f.vx || 0) * dt; f.m.position.y += f.vy * dt; f.m.position.z += (f.vz || 0) * dt; f.vy -= (f.g || 18) * dt;
      f.m.rotation.y += dt * 12;
      if (f.t >= f.life) { scene.remove(f.m); fx.splice(i, 1); }
    }
    for (const r in flags) if (flags[r].up > 0 && flags[r].up < 1) flags[r].up = Math.min(1, flags[r].up + dt * 1.2);
  }

  let clock = 0;
  const tmp = new T.Vector3(), q = new T.Quaternion(), mtx = new T.Matrix4();
  const _side = new T.Vector3(), _wantPos = new T.Vector3(), _wantLook = new T.Vector3();
  const _homePos = new T.Vector3(-64, 13, 14), _homeLook = new T.Vector3(-36, 1, 0);
  const _botF = { P: new T.Vector3(), T: new T.Vector3(), S: new T.Vector3(), U: new T.Vector3() };
  function render(t, dt) {
    clock = t;
    for (const g of clouds) { g.position.x += dt * 1.2; if (g.position.x > 140) g.position.x = -140; }
    for (const m of spinners) m.rotation.y += dt * 1.2;
    // chuyển động bệ tăng tốc + cây nấm nhún nhảy
    boostTex.offset.y -= dt * 2.6;
    boostMat.emissiveIntensity = 0.25 + 0.22 * Math.sin(t * 10);
    for (const o of obsList) {
      if (o.hit > 0) o.hit = Math.max(0, o.hit - dt);
      const bob = Math.sin(t * 4.5 + o.phase) * 0.08;
      const squash = o.hit > 0 ? Math.sin(o.hit / 0.45 * Math.PI) * 0.25 : 0;
      o.g.scale.set(1 + squash, 1 - squash * 0.8 + bob * 0.4, 1 + squash);
    }
    for (const r of rings) if (r.hidden <= 0 && !r.route) r.m.rotation.y += dt * 3;
    for (const id in BLOCKS) {
      const b = BLOCKS[id], k = Math.max(0, 1 - (t - b.bump) / 0.25);
      b.mesh.position.y = BLOCK_Y + Math.sin(k * Math.PI) * 0.45;
    }
    const scan = bots.some((b) => b.scanning > 0);
    laser.material.opacity = scan ? 0.25 + 0.2 * Math.sin(t * 30) : 0;
    gateLamp.color.set(scan && Math.floor(t * 12) % 2 ? '#ef4444' : '#22c55e'); gateLamp.emissive.copy(gateLamp.color);
    const lit = bots.find((b) => b.routing > 0);
    for (const r in lampM) { const on = lit && lit.route === r; lampM[r].color.set(on ? COL[r] : '#334155'); lampM[r].emissive.set(on && Math.floor(t * 8) % 2 ? COL[r] : '#000000'); }
    revLamp.emissiveIntensity = bots.some((b) => b.reviewing > 0) && Math.floor(t * 8) % 2 ? 1 : 0.2;
    for (const r in flags) { const f = flags[r]; f.m.position.set(67 + 1.2, groundY + 26.5 + f.up * 5.5, f.z - 1.2); f.m.rotation.y = -Math.PI / 2 + Math.sin(t * 3 + f.z) * 0.15; }

    for (const b of bots) {
      frameAtInto(b.route, b.sDist, _botF);
      const jh = b.jump ? b.jump.h * 4 * (b.jump.t / b.jump.dur) * (1 - b.jump.t / b.jump.dur) * 2 : 0;
      const sink = b.rise < 1 ? (1 - b.rise) * 2.2 : 0;
      b.mesh.position.copy(_botF.P).addScaledVector(_botF.U, jh - sink);
      mtx.makeBasis(_botF.T, _botF.U, _botF.S); b.mesh.quaternion.setFromRotationMatrix(mtx);
      const w = b.v > 1 ? Math.sin(t * (10 + b.v)) * 0.1 : 0;
      b.mesh.userData.legs[0].position.x = w; b.mesh.userData.legs[1].position.x = -w;
      b.mesh.userData.trail.material.opacity = b.v > 12 ? 0.45 : 0;
    }

    // camera (không cấp phát Vector3 mới mỗi frame -> hết khựng GC)
    if (view === 'chase') {
      if (!focus || focus.done) focus = bots.filter((b) => !b.done).slice(-1)[0] || null;
      if (focus) {
        frameAtInto(focus.route, focus.sDist, _botF);
        tmp.set(_botF.T.x, 0, _botF.T.z); if (tmp.lengthSq() > 0.12) lastH.copy(tmp.normalize());
        _side.set(-lastH.z, 0, lastH.x);
        _wantPos.copy(_botF.P).addScaledVector(lastH, -17.5).addScaledVector(_side, 5.8);
        _wantPos.y += 10.5;
        _wantLook.copy(_botF.P).addScaledVector(lastH, 10);
        _wantLook.y += 0.5;
        const k = 1 - Math.exp(-dt * 3.4);
        camPos.lerp(_wantPos, k); camLook.lerp(_wantLook, k);
      } else {
        const k = 1 - Math.exp(-dt * 2.5);
        camPos.lerp(_homePos, k); camLook.lerp(_homeLook, k);
      }
      camera.position.copy(camPos); camera.lookAt(camLook);
    } else controls.update();

    renderer.render(scene, camera);

    // nhãn: chưa đi qua thì ẩn; khi nhân vật đi tới gần thì trồi lên mượt mà, qua rồi giữ nguyên hiện rõ
    const botPos = (focus && !focus.done) ? focus.mesh.position : null;
    for (const L of LABELS) {
      const trig = L.id === 'cvat' ? 24 : 15;
      if (!L.unlocked && botPos && botPos.distanceTo(L.v) <= trig) L.unlocked = true;
      if (L.unlocked && L.rev < 1) L.rev = Math.min(1, L.rev + dt * 2.6);
      const r = view === 'overview' ? 1 : L.rev;
      if (r <= 0.001) { if (L._vis !== false) { L.e.style.display = 'none'; L._vis = false; } continue; }
      const c1 = 1.4, c3 = c1 + 1;
      const ease = r >= 1 ? 1 : 1 + c3 * Math.pow(r - 1, 3) + c1 * Math.pow(r - 1, 2);
      const sc = 0.68 + 0.32 * ease;
      const liftY = (1 - Math.min(1, ease)) * 20;
      place(L, L.v, view === 'chase' ? 68 : 400, sc, Math.min(1, r * 1.4), liftY);
    }
    for (const p of pops) place(p, p.v, 400, 1, 1, 0);
  }
  function place(obj, v, maxD, sc = 1, op = 1, liftY = 0) {
    const e = obj.e;
    tmp.copy(v).project(camera);
    const d = camera.position.distanceTo(v);
    if (tmp.z > 1 || d > maxD) { if (obj._vis !== false) { e.style.display = 'none'; obj._vis = false; } return; }
    if (obj._vis !== true) { e.style.display = ''; obj._vis = true; }
    const px = Math.round((tmp.x + 1) * 0.5 * cssW * 2) / 2;
    const py = Math.round(((1 - tmp.y) * 0.5 * cssH + liftY) * 2) / 2;
    const tr = `translate3d(${px}px, ${py}px, 0) translate(-50%, -100%)` + (sc < 0.999 ? ` scale(${sc.toFixed(3)})` : '');
    if (obj._tr !== tr) { e.style.transform = tr; obj._tr = tr; }
    const opStr = op < 0.99 ? op.toFixed(2) : '';
    if (obj._op !== opStr) { e.style.opacity = opStr; obj._op = opStr; }
  }

  // bấm chọn trạm (không tính kéo xoay)
  const ray = new T.Raycaster(), ndc = new T.Vector2(); let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(pick, true)[0];
    if (hit) { let o = hit.object; while (o && !o.userData.id) o = o.parent; if (o) api.showInfo(o.userData.id); }
  });

  function show(on) { el.hidden = !on; layer.hidden = !on; }
  return { el, spawn, update, render, resize, setView, show, get view() { return view; }, get count() { return bots.length; } };
}
