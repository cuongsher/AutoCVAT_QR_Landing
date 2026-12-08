/* M31 — Kiến trúc mô hình: (1) game đi cảnh pixel, (2) kiến trúc tổng thể, (3) chi tiết mô hình.
   Đồ họa vẽ hoàn toàn bằng code (không dùng sprite/asset của game nào). */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* =================================================================
     DỮ LIỆU — lấy từ build_phase/m31, m31_core, m31_audit, reports
     ================================================================= */
  const Q = 8.32; // T-14: q cố định, n_cal = 300, rank 271

  const STATIONS = {
    input: {
      k: 'Trạm 0 · Đầu vào', t: 'Ảnh + metadata vào AutoCVAT',
      items: ['Ảnh dashcam / BDD100K đi vào qua <b>Widget trên CVAT</b> hoặc <b>Batch CLI</b> (<code>python -m m31_core.cli</code>).',
        'Chỉ nhận metadata trong whitelist: <code>weather</code>, <code>scene</code>, <code>timeofday</code> (T-02).',
        'Đường online <b>không bao giờ nhận ground-truth</b>: trường GT bị từ chối ngay cả khi lồng trong metadata.'],
      o: 'Ra: ảnh + metadata đã lọc → Detector Adapter',
    },
    detector: {
      k: 'Trạm 1 · Detector', t: 'YOLO26s BDD10 (đã khóa ở T-03)',
      items: ['Checkpoint <code>weights/bdd10_best.pt</code> (DetectionBench, train trên BDD100K train), SHA-256 <code>47a879af…</code>.',
        'Cấu hình khóa: <code>imgsz 640</code>, <code>conf 0.25</code>, NMS IoU <code>0.65</code>, CPU FP32.',
        'Đủ <b>10 lớp BDD10</b>, không thiếu lớp; thắng YOLO11n COCO và YOLO26s COCO (COCO7 thiếu 3 lớp).',
        '<code>detector_adapter.py</code>: fail-closed khi thiếu weights, lưu requested/resolved/hash, chuẩn hóa <code>xyxy</code> ảnh gốc + <code>confidence 0..1</code>.'],
      o: 'Ra: prediction chuẩn hóa (box, lớp, conf, hash)',
    },
    guards: {
      k: 'Trạm 2 · Cổng an toàn', t: 'Guards + AutoQC hình học',
      items: ['<code>guards.py</code>: chặn GT, kiểm schema, box sai hình học → Manual thay vì lỗi.',
        '<code>autoqc.py</code>: box suy biến (&lt;16 px² hoặc cạnh &lt;3 px), trùng lặp IoU ≥ 0.85, box nhỏ &lt;20 px, chồng lấn IoU &gt; 0.65.',
        'Metadata đêm / mưa / sương mù / thiếu → không bao giờ được đi Full.'],
      o: 'Ra: cờ QC từng box + cờ rủi ro ảnh',
    },
    estimator: {
      k: 'Trạm 3 · Estimator (T-13)', t: 'Đặc trưng No-GT → linear_cpu',
      items: ['<code>features.py</code>: <b>43 đặc trưng box</b> + <b>48 đặc trưng ảnh</b> (confidence, hình học, thống kê prediction, metadata). Không có GT.',
        'LogisticRegression → P(TP) từng box; Ridge → <b>B̂</b> (công sửa, edit-units) và <b>N̂</b> (số đối tượng cần có).',
        'Học trên MetaTrain (996 ảnh, 14.201 box), chọn trên Tune (400 ảnh): MAE B̂ 3.54, Brier 0.115, AUROC 0.833.'],
      o: 'Ra: P(TP) từng box, B̂, N̂',
    },
    conformal: {
      k: 'Trạm 4 · Conformal (T-14)', t: 'Khoảng tin cậy 90% cho B̂',
      items: ['Split conformal trên 300 ảnh Calib độc lập: residual |B − B̂|, thứ hạng k = ⌈(n+1)·0.9⌉ = 271.',
        `q cố định = <b>${Q}</b> edit-units → khoảng <code>[max(0, B̂ − q), B̂ + q]</code>.`,
        'Coverage 90% là tính chất biên (marginal), không phải bảo đảm cho từng ảnh hay ảnh OOD.'],
      o: 'Ra: B_upper = B̂ + q',
    },
    router: {
      k: 'Trạm 5 · Router 3 lối', t: 'Full / Hybrid / Manual + QC',
      items: ['<b>Full-assisted</b>: không cờ rủi ro, mọi box đạt ngưỡng giữ và <code>B̂ + q ≤ 1.0 · N̂</code>.',
        '<b>Hybrid-assisted</b>: có box đáng giữ lẫn box cần review / xóa (box vùng xám vẫn hiển thị).',
        '<b>Manual</b>: zero-box, metadata xấu, interval vượt N̂, input lỗi → xóa trắng, vẽ mới.',
        'Trên Tune 400 ảnh: 1 Full · 59 Hybrid · 340 Manual, không ảnh assisted nào bị lợi ích âm. QC luôn bật.'],
      o: 'Ra: route + lý do + box đã gắn keep / review / drop',
    },
    full: { k: 'Lối Full', t: 'Giữ toàn bộ pre-label', items: ['Annotator chỉ duyệt nhanh rồi QC.', 'Ca điển hình: cao tốc ban ngày, xe rõ, conf 0.91–0.96.'], o: 'Ít thao tác nhất khi model tốt' },
    hybrid: { k: 'Lối Hybrid', t: 'Giữ một phần, đánh dấu phần còn lại', items: ['Box keep (xanh) giữ nguyên, box review (cam) cần xem lại, box drop (đỏ) là ứng viên xóa — raw vẫn lưu, có thể khôi phục.', 'Ca điển hình: giao lộ đông, còn sót vật thể.'], o: 'Giảm công mà không bỏ lỗi' },
    manual: { k: 'Lối Manual', t: 'Xóa trắng — vẽ tay nhanh hơn', items: ['Pre-label làm chậm người gán (anchoring, phải xóa từng box rác).', 'Ca điển hình: đêm mưa, chói đèn, xe máy &lt;25 px.'], o: 'Tránh bẫy “sửa còn lâu hơn vẽ”' },
    cvat: {
      k: 'Đích · CVAT', t: 'Trả kết quả về AutoCVAT / CVAT',
      items: ['Widget hiển thị bảng M31: preview / apply / undo, cảnh báo scope / uncalibrated / zero-box.',
        '<code>exporter.py</code>: CVAT XML 1.1 + COCO, kiểm tra round-trip.',
        'Telemetry <code>m31.pilot_telemetry.v1</code> cho Pilot 3 điều kiện (Manual · AutoCVAT-base · AutoCVAT+M31).'],
      o: 'Mỗi kết quả lưu detector_id, estimator_id, calibration_id, policy_id',
    },
  };

  const SCEN = {
    day: { name: 'Frame ban ngày', color: '#ffffff', film: '#22c55e', boxes: 6, qc: 0, bhat: 1.2, nhat: 14, route: 'full', ai: 2, man: 14 },
    hybrid: { name: 'Frame sót vật thể', color: '#fff7ed', film: '#f97316', boxes: 9, qc: 2, bhat: 4.8, nhat: 16, route: 'hybrid', ai: 6, man: 16 },
    night: { name: 'Frame đêm mưa', color: '#1e293b', film: '#ef4444', boxes: 17, qc: 6, bhat: 14.6, nhat: 12, route: 'manual', ai: 26, man: 12 },
  };
  const ROUTE_NAME = { full: 'FULL', hybrid: 'HYBRID', manual: 'MANUAL' };

  /* =================================================================
     TAB
     ================================================================= */
  const tabs = document.querySelectorAll('.arch-tab');
  function openTab(name) {
    if (window.__m31Telemetry) window.__m31Telemetry.tabs.add(name);
    tabs.forEach((b) => { const on = b.dataset.tab === name; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', on); });
    document.querySelectorAll('.arch-pane').forEach((p) => {
      const on = p.dataset.pane === name; p.hidden = !on; p.classList.toggle('is-active', on);
      if (on) p.classList.add('in');
    });
    if (name === 'flow') game && game.resize();
  }
  tabs.forEach((b) => b.addEventListener('click', () => openTab(b.dataset.tab)));
  document.querySelectorAll('[data-goto-tab]').forEach((a) => a.addEventListener('click', () => openTab(a.dataset.gotoTab)));

  /* =================================================================
     (1) GAME ĐI CẢNH
     ================================================================= */
  const W = 1080, H = 340, G = 292; // thế giới logic (px), G = mặt đất
  // 3 lối = 3 tầng: Manual đi mặt đất, Hybrid lên tầng giữa, Full lên tầng cao nhất
  const LANES = {
    full: { y: G - 112, x0: 830, c1: '#22c55e', c2: '#15803d' },
    hybrid: { y: G - 56, x0: 760, c1: '#fb923c', c2: '#c2410c' },
    manual: { y: G, x0: 672, c1: '#ef4444', c2: '#b91c1c' },
  };
  const STEPS = [{ x: 698, top: G - 44 }, { x: 730, top: G - 56 }, { x: 790, top: G - 102 }]; // gạch bậc thang
  const LANE_END = 1002;
  const BLOCKS = [
    { id: 'detector', x: 170, y: 228, txt: 'AI' },
    { id: 'estimator', x: 420, y: 228, txt: 'B̂' },
    { id: 'conformal', x: 540, y: 228, txt: 'q' },
  ];
  const GATE_X = 292, ROUTER_X = 650, IN_X = 52, CASTLE_X = 1040;

  let game = null;
  const canvas = $('game-canvas');
  if (canvas) game = makeGame();

  function makeGame() {
    const box = $('game'), layer = $('game-layer'), ctx = canvas.getContext('2d');
    let cssW = 0, cssH = 0, scale = 1, viewW = W, camX = 0, camTarget = 0, dragX = null, userCam = 0;
    const chars = [], coins = [], sparks = [];
    const bump = {}; // id khối -> thời gian nảy
    let auto = true, autoT = 0, seq = 0, t0 = performance.now(), last = t0, visible = false;

    /* ---------- âm thanh arcade + nhạc nền synth-platformer (Web Audio API) ---------- */
    const sfx = (() => {
      const AC = window.AudioContext || window.webkitAudioContext;
      let ctx = null, master = null, bgmBus = null, noiseBuf = null;
      let on = true, lastRing = 0, bgmTimer = 0, nextNoteTime = 0, step = 0;

      function ensure() {
        if (!AC) return null;
        if (!ctx) {
          ctx = new AC();
          master = ctx.createGain();
          master.gain.value = 0.17;
          master.connect(ctx.destination);

          // Bus nhạc nền có bộ lọc low-pass ấm tai, không bị chói
          const lp = ctx.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.value = 2100;
          bgmBus = ctx.createGain();
          bgmBus.gain.value = 0.11;
          bgmBus.connect(lp);
          lp.connect(ctx.destination);

          // Buffer tiếng ồn ngắn cho hi-hat nhẹ
          noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.04), ctx.sampleRate);
          const ch = noiseBuf.getChannelData(0);
          for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ch.length * 0.25));
        }
        if (ctx.state === 'suspended') ctx.resume().then(syncBgm).catch(() => {});
        else syncBgm();
        return ctx;
      }

      // Mặc định tự bật: thử khởi động ngay và tự mở khoá ở tương tác đầu tiên
      ensure();
      const unlock = () => { if (on) ensure(); };
      ['pointerdown', 'mousedown', 'touchstart', 'keydown'].forEach((ev) =>
        window.addEventListener(ev, unlock, { passive: true })
      );

      function canPlay() { return on && visible && ctx && ctx.state === 'running'; }
      function tone(freq, dur, type = 'square', vol = 0.4, delay = 0, slideTo = null, dest = null) {
        if (!canPlay()) return;
        const t = ctx.currentTime + delay;
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(freq, t);
        if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(vol, t + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g); g.connect(dest || master);
        o.start(t); o.stop(t + dur + 0.02);
      }

      // Nhạc nền phong cách game phiêu lưu / platformer vui tươi (C major: C - Am - F - G, 128 BPM)
      const STEP_DUR = 60 / 128 / 2; // nốt móc đơn (~0.234s)
      const CHORDS = [
        { bass: 130.81, triad: [261.63, 329.63, 392.00] }, // C
        { bass: 110.00, triad: [220.00, 261.63, 329.63] }, // Am
        { bass: 174.61, triad: [261.63, 349.23, 440.00] }, // F
        { bass: 196.00, triad: [246.94, 293.66, 392.00] }, // G
      ];
      // 32 bước (4 ô nhịp x 8 nốt móc đơn) — giai điệu sáng, bắt tai, hợp game chạy màn
      const LEAD = [
        523.25, 0, 659.25, 783.99, 0, 659.25, 587.33, 523.25,
        440.00, 0, 523.25, 659.25, 0, 523.25, 493.88, 440.00,
        349.23, 0, 440.00, 523.25, 659.25, 0, 587.33, 523.25,
        587.33, 0, 659.25, 783.99, 880.00, 783.99, 659.25, 587.33,
      ];

      function schedNote(freq, t, dur, type, vol) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(freq, t);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(vol, t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g); g.connect(bgmBus);
        o.start(t); o.stop(t + dur + 0.02);
      }
      function schedKick(t) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(125, t);
        o.frequency.exponentialRampToValueAtTime(42, t + 0.11);
        g.gain.setValueAtTime(0.45, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
        o.connect(g); g.connect(bgmBus);
        o.start(t); o.stop(t + 0.13);
      }
      function schedHat(t, accent) {
        if (!noiseBuf) return;
        const src = ctx.createBufferSource(); src.buffer = noiseBuf;
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 6500;
        const g = ctx.createGain(); g.gain.value = accent ? 0.11 : 0.05;
        src.connect(hp); hp.connect(g); g.connect(bgmBus);
        src.start(t);
      }

      function bgmScheduler() {
        if (!canPlay()) return;
        const ahead = 0.16;
        if (nextNoteTime < ctx.currentTime) nextNoteTime = ctx.currentTime + 0.03;
        while (nextNoteTime < ctx.currentTime + ahead) {
          const i = step % 32;
          const bar = Math.floor(i / 8);
          const beat = i % 8;
          const ch = CHORDS[bar];
          const t = nextNoteTime;

          // Bass nảy nhẹ theo nhịp platformer
          if (beat === 0 || beat === 3 || beat === 6) {
            schedNote(ch.bass, t, STEP_DUR * 0.9, 'triangle', 0.42);
          } else if (beat === 4) {
            schedNote(ch.bass * 1.5, t, STEP_DUR * 0.75, 'triangle', 0.28);
          }
          // Hợp âm đệm êm ở phách mở
          if (beat === 2 || beat === 6) {
            ch.triad.forEach((f) => schedNote(f, t, STEP_DUR * 1.1, 'sine', 0.11));
          }
          // Giai điệu chính (ấm, rõ)
          const lead = LEAD[i];
          if (lead) schedNote(lead, t, STEP_DUR * 1.35, 'triangle', 0.34);
          // Nhịp trống nhẹ
          if (beat === 0 || beat === 4) schedKick(t);
          if (beat % 2 === 1) schedHat(t, beat === 3 || beat === 7);

          nextNoteTime += STEP_DUR;
          step++;
        }
      }

      function syncBgm() {
        const want = on && visible && ctx && ctx.state === 'running';
        if (want && !bgmTimer) {
          nextNoteTime = ctx.currentTime + 0.05;
          bgmTimer = setInterval(bgmScheduler, 50);
        } else if (!want && bgmTimer) {
          clearInterval(bgmTimer);
          bgmTimer = 0;
        }
      }

      const hap = (lvl) => {
        if (!visible || !window.__m31Haptic) return;
        try { window.__m31Haptic[lvl] && window.__m31Haptic[lvl](); } catch {}
      };
      return {
        get enabled() { return on; },
        syncBgm,
        toggle() {
          on = !on;
          if (on) { ensure(); setTimeout(() => tone(660, 0.07, 'triangle', 0.5, 0, 880), 20); }
          syncBgm();
          return on;
        },
        unlock,
        click() { ensure(); hap('light'); tone(520, 0.045, 'triangle', 0.35, 0, 740); },
        spawn() { hap('light'); tone(240, 0.13, 'triangle', 0.45, 0, 520); },
        jump() { hap('light'); tone(260, 0.14, 'square', 0.28, 0, 620); },
        block() {
          hap('medium');
          tone(180, 0.07, 'square', 0.32, 0, 110);
          tone(988, 0.07, 'square', 0.25, 0.05);
          tone(1319, 0.18, 'square', 0.25, 0.11);
        },
        ring() {
          const n = performance.now();
          if (n - lastRing < 75) return;
          lastRing = n;
          hap('light');
          tone(1046, 0.06, 'sine', 0.35, 0);
          tone(1568, 0.12, 'sine', 0.3, 0.045);
        },
        scan(warn) {
          hap(warn ? 'medium' : 'light');
          if (warn) {
            tone(520, 0.09, 'sawtooth', 0.22, 0, 390);
            tone(390, 0.12, 'sawtooth', 0.22, 0.11, 310);
          } else {
            tone(620, 0.08, 'sine', 0.32, 0, 880);
            tone(880, 0.12, 'sine', 0.28, 0.09, 1046);
          }
        },
        route(kind) {
          hap('medium');
          const seqs = {
            full: [523, 659, 784],
            hybrid: [440, 554, 659],
            manual: [494, 392, 330],
          };
          (seqs[kind] || seqs.full).forEach((f, i) => tone(f, 0.09, 'triangle', 0.42, i * 0.075));
        },
        boost() {
          hap('heavy');
          tone(440, 0.07, 'sawtooth', 0.22, 0, 880);
          tone(660, 0.11, 'sawtooth', 0.22, 0.05, 1320);
        },
        finish() {
          hap('heavy');
          [523, 659, 784, 1046].forEach((f, i) =>
            tone(f, i === 3 ? 0.28 : 0.09, 'square', 0.24, i * 0.08)
          );
        },
      };
    })();
    const counts = { total: 0, full: 0, hybrid: 0, manual: 0, saved: 0 };
    const flagUp = { full: 0, hybrid: 0, manual: 0 };
    const clouds = [{ x: 120, y: 58, s: 1.2 }, { x: 420, y: 40, s: 0.9 }, { x: 700, y: 70, s: 1.1 }, { x: 980, y: 46, s: 1 }];

    // ---- nhãn HTML (hỗ trợ tiếng Việt, sắc nét trên điện thoại) ----
    const LABELS = [
      { id: 'input', x: IN_X, y: G - 52, html: '📥 Ảnh vào<small>Widget · CLI</small>' },
      { id: 'detector', x: 170, y: 194, html: '① Detector<small>YOLO26s BDD10</small>' },
      { id: 'guards', x: GATE_X, y: G - 62, html: '② Guards + AutoQC<small>chặn GT · cờ hình học</small>' },
      { id: 'estimator', x: 420, y: 194, html: '③ Estimator T-13<small>P(TP) · B̂ · N̂</small>' },
      { id: 'conformal', x: 540, y: 194, html: '④ Conformal<small>q = ' + Q + '</small>' },
      { id: 'router', x: ROUTER_X, y: G - 70, html: '⑤ Router<small>3 lối + QC</small>', cls: 'dark' },
      { id: 'full', x: 905, y: G - 118, html: '▲ FULL<small>giữ toàn bộ</small>', cls: 'full' },
      { id: 'hybrid', x: 880, y: G - 62, html: '◆ HYBRID<small>giữ một phần</small>', cls: 'hy' },
      { id: 'manual', x: 760, y: G - 4, html: '▼ MANUAL<small>vẽ lại</small>', cls: 'man' },
      { id: 'cvat', x: CASTLE_X, y: G - 160, html: '🏰 CVAT<small>widget · XML · log</small>' },
    ];
    const labelEls = LABELS.map((L) => {
      const el = document.createElement('div');
      el.className = 'g-label ' + (L.cls || ''); el.innerHTML = L.html; el.dataset.id = L.id;
      el.addEventListener('click', (e) => { e.stopPropagation(); showInfo(L.id); });
      layer.appendChild(el); return { L, el };
    });

    function resize() {
      const r = box.getBoundingClientRect();
      if (!r.width) return;
      cssW = r.width; cssH = r.height;
      // máy tính: thấy cả màn chơi; điện thoại: lấp chiều cao, camera đi theo nhân vật
      const s1 = cssW / W, s2 = cssH / H;
      const baseScale = s1 >= s2 * 0.8 ? Math.min(s1, s2 * 1.1) : s2;
      // Ở chế độ bám theo 2D, phóng to vừa phải để camera trượt theo nhân vật như 3D
      scale = view2d === 'chase' ? Math.max(baseScale, Math.min(cssW / 560, cssH / (H * 0.72))) : baseScale;
      viewW = cssW / scale;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = false;
      clampCam();
      if (mode3d && three) { three.resize(cssW, cssH); three.render(now(), 0); } else render(now());
    }
    const maxCam = () => Math.max(0, W - viewW);
    function clampCam() { camX = Math.max(0, Math.min(maxCam(), camX)); }
    const offY = () => cssH - H * scale; // căn mặt đất xuống đáy
    const sx = (x) => (x - camX) * scale + (viewW > W ? (cssW - W * scale) / 2 : 0);
    const sy = (y) => y * scale + offY();

    /* ---------- vẽ pixel ---------- */
    const R = (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(sx(x)), Math.round(sy(y)), Math.ceil(w * scale), Math.ceil(h * scale)); };

    function drawSky(t) {
      ctx.fillStyle = '#6d8eff'; ctx.fillRect(0, 0, cssW, cssH);
      // đồi xa
      for (const hx of [80, 360, 610, 900]) {
        const hw = 150, hh = 54;
        ctx.fillStyle = '#4ade80'; ctx.strokeStyle = '#000'; ctx.lineWidth = Math.max(2, scale * 1.6);
        ctx.beginPath(); ctx.ellipse(sx(hx), sy(G), hw / 2 * scale, hh * scale, 0, Math.PI, 0); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#16a34a';
        R(hx - 14, G - 34, 4, 8, '#15803d'); R(hx + 10, G - 24, 4, 8, '#15803d');
      }
      // mây trôi
      for (const c of clouds) {
        const x = ((c.x + t * 6 * c.s) % (W + 120)) - 60;
        cloud(x, c.y, c.s);
      }
    }
    function cloud(x, y, s) {
      const p = [[8, 8, 32, 12], [0, 14, 48, 10], [16, 2, 16, 8]];
      for (const [a, b, w, h] of p) R(x + a * s, y + b * s, w * s, h * s, '#000');
      for (const [a, b, w, h] of p) R(x + a * s + 1.5, y + b * s + 1.5, w * s - 3, h * s - 3, '#fff');
    }
    function drawGround() {
      // gạch to, vạch mảnh và nhạt để dễ nhìn
      R(camX - 20, G, viewW + 40, H - G, '#d9692a');
      R(camX - 20, G, viewW + 40, 5, '#f59e5b');
      for (let row = 0, y = G + 16; y < H; y += 16, row++) {
        R(camX - 20, y, viewW + 40, 1, '#b4531c');
        for (let x = Math.floor(camX / 64) * 64 - 64 + (row % 2 ? 32 : 0); x < camX + viewW + 64; x += 64) R(x, y - 16, 1, 16, '#b4531c');
      }
      R(camX - 20, G - 1, viewW + 40, 1.5, '#000');
      // đường dẫn trên mặt đất giữa các trạm
      for (const ax of [112, 232, 358, 482, 598]) arrow(ax, G + 8, '#fff7ed');
      // làn Manual: dải đỏ trên mặt đất
      R(LANES.manual.x0, G, LANE_END - LANES.manual.x0, 3, LANES.manual.c1);
      for (let ax = 720; ax < LANE_END; ax += 70) arrow(ax, G + 9, '#fecaca');
    }
    function arrow(x, y, c) { R(x - 4, y - 3, 3, 6, c); R(x - 1, y - 2, 3, 4, c); R(x + 2, y - 1, 2, 2, c); }
    function brickBlock(x, top, w, h, face, edge) {
      R(x, top, w, h, '#000');
      R(x + 1.5, top + 1.5, w - 3, h - 3, face);
      if (edge) R(x + 1.5, top + 1.5, w - 3, 3, edge);
      R(x + 1.5, top + h / 2, w - 3, 1, '#00000033');
    }
    function lanes(t) {
      // bậc thang gạch dẫn lên tầng Hybrid / Full
      STEPS.forEach((s, i) => brickBlock(s.x - 8, s.top, 16, 16, '#e07b39', i < 2 ? '#fdba74' : '#86efac'));
      for (const id of ['hybrid', 'full']) {
        const L = LANES[id], w = LANE_END - L.x0;
        R(L.x0, L.y, w, 16, '#000');
        R(L.x0 + 1.5, L.y + 1.5, w - 3, 13, '#e07b39');
        for (let x = L.x0 + 32; x < LANE_END; x += 32) R(x, L.y + 1.5, 1, 13, '#b4531c');
        R(L.x0 + 1.5, L.y + 1.5, w - 3, 3.5, L.c1);
        for (let ax = L.x0 + 40; ax < LANE_END - 10; ax += 60) arrow(ax, L.y + 10, '#fff7ed');
      }
    }
    function bush(x) {
      ctx.fillStyle = '#22c55e'; ctx.strokeStyle = '#000'; ctx.lineWidth = Math.max(1.5, scale * 1.2);
      for (const [dx, r] of [[0, 9], [12, 12], [24, 9]]) {
        ctx.beginPath(); ctx.arc(sx(x + dx), sy(G), r * scale, Math.PI, 0); ctx.fill(); ctx.stroke();
      }
    }
    function pipe(x, h, c1, c2, label) {
      const top = G - h;
      R(x - 12, top + 8, 24, h - 8, '#000'); R(x - 10.5, top + 8, 21, h - 8, c1); R(x - 10.5, top + 8, 5, h - 8, '#fff6');
      R(x + 5, top + 8, 5.5, h - 8, c2);
      R(x - 15, top, 30, 9, '#000'); R(x - 13.5, top + 1.5, 27, 6, c1); R(x - 13.5, top + 1.5, 6, 6, '#fff6'); R(x + 7, top + 1.5, 6.5, 6, c2);
      if (label) { ctx.fillStyle = '#000'; ctx.font = `900 ${Math.max(7, 7 * scale)}px ui-monospace,monospace`; ctx.textAlign = 'center'; ctx.fillText(label, sx(x), sy(top + 22)); }
    }
    function block(b, t) {
      const k = bump[b.id] ? Math.max(0, 1 - (t - bump[b.id]) / 0.25) : 0;
      const y = b.y - Math.sin(k * Math.PI) * 6;
      R(b.x - 9, y - 9, 18, 18, '#000');
      R(b.x - 7.5, y - 7.5, 15, 15, '#f59e0b');
      R(b.x - 7.5, y - 7.5, 15, 2, '#fde68a'); R(b.x - 7.5, y - 7.5, 2, 15, '#fde68a');
      R(b.x + 5.5, y - 7.5, 2, 15, '#b45309'); R(b.x - 7.5, y + 5.5, 15, 2, '#b45309');
      for (const [dx, dy] of [[-5.5, -5.5], [4, -5.5], [-5.5, 4], [4, 4]]) R(b.x + dx, y + dy, 1.5, 1.5, '#000');
      ctx.fillStyle = '#000'; ctx.font = `900 ${Math.max(8, 9 * scale)}px ui-monospace,monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(b.txt, sx(b.x), sy(y + 0.5)); ctx.textBaseline = 'alphabetic';
    }
    function gate(t) {
      const x = GATE_X;
      R(x - 24, G - 44, 8, 44, '#000'); R(x - 22.5, G - 42.5, 5, 42.5, '#94a3b8');
      R(x + 16, G - 44, 8, 44, '#000'); R(x + 17.5, G - 42.5, 5, 42.5, '#94a3b8');
      R(x - 26, G - 50, 52, 8, '#000'); R(x - 24.5, G - 48.5, 49, 5, '#475569');
      const scan = chars.some((c) => c.scanning);
      const on = scan ? (Math.floor(t * 12) % 2 ? '#ef4444' : '#22c55e') : '#22c55e';
      R(x - 3, G - 47.5, 6, 3, on);
      if (scan) for (let i = 0; i < 4; i++) R(x - 16, G - 40 + i * 10 + ((t * 40) % 10), 32, 1.2, '#22d3ee');
    }
    function routerSign(t) {
      const x = ROUTER_X;
      R(x - 2, G - 46, 4, 46, '#000'); R(x - 1, G - 46, 2, 46, '#78716c');
      R(x - 22, G - 62, 44, 20, '#000'); R(x - 20.5, G - 60.5, 41, 17, '#0f172a');
      const lit = chars.find((c) => c.routing);
      const cols = { full: '#22c55e', hybrid: '#fb923c', manual: '#ef4444' };
      ['full', 'hybrid', 'manual'].forEach((r, i) => {
        const c = lit && lit.s.route === r ? cols[r] : '#334155';
        R(x - 16 + i * 12, G - 56, 8, 8, c);
        if (lit && lit.s.route === r && Math.floor(t * 8) % 2) R(x - 17 + i * 12, G - 57, 10, 10, cols[r] + '88');
      });
    }
    function castle(t) {
      const x = CASTLE_X - 34, w = 72, top = G - 150;
      R(x, top, w, G - top, '#000'); R(x + 1.5, top + 1.5, w - 3, G - top - 1.5, '#d97706');
      for (let i = 0; i < 6; i++) { R(x + i * 13, top - 9, 9, 10, '#000'); R(x + i * 13 + 1.5, top - 7.5, 6, 8, '#d97706'); }
      for (let y = top + 16; y < G; y += 16) R(x + 1.5, y, w - 3, 1, '#b45309');
      for (const id of ['full', 'hybrid', 'manual']) {
        const L = LANES[id];
        R(x - 2, L.y - 24, 18, 24, '#000'); R(x, L.y - 22, 14, 22, '#1c1917'); R(x, L.y - 22, 14, 3, L.c1);
      }
      // 3 cột cờ trên nóc, mỗi lối một cờ
      ['full', 'hybrid', 'manual'].forEach((id, i) => {
        const px = x + 16 + i * 20, py = top - 9;
        R(px, py - 46, 2, 46, '#000');
        const fy = py - 12 - flagUp[id] * 32;
        R(px - 14, fy, 14, 10, '#000'); R(px - 12.5, fy + 1.5, 11, 7, LANES[id].c1);
      });
    }
    function drawMushroom2d(x, t) {
      const bob = Math.sin(t * 5 + x * 0.1) * 1.2;
      const y = G;
      // thân nấm
      R(x - 4, y - 8, 8, 8, '#000'); R(x - 3, y - 7, 6, 7, '#fef3c7');
      // mũ nấm đỏ chấm trắng
      R(x - 8, y - 15 - bob, 16, 8, '#000'); R(x - 6.5, y - 14 - bob, 13, 6, '#ef4444');
      R(x - 4, y - 13 - bob, 2.5, 2.5, '#fff'); R(x + 2, y - 12 - bob, 2.5, 2.5, '#fff');
      // mắt
      R(x - 2, y - 5, 1.2, 2, '#000'); R(x + 1, y - 5, 1.2, 2, '#000');
    }
    function drawBot(c, t) {
      const s = c.s, x = c.x, y = c.y; // y = đáy nhân vật
      if (c.hide) return;
      const sink = c.sink || 0; // 0..1 chìm vào ống
      ctx.save();
      if (sink > 0) { ctx.beginPath(); ctx.rect(0, 0, cssW, sy(c.clipY)); ctx.clip(); }
      const yy = y + sink * 22;
      const walk = c.moving ? Math.floor(t * 10 + c.id) % 2 : 0;
      // chân
      R(x - 5, yy - 4, 3.5, 4 + (walk ? -1 : 0), '#000'); R(x + 1.5, yy - 4, 3.5, 4 + (walk ? 0 : -1), '#000');
      // thân: khung ảnh (film)
      R(x - 8, yy - 20, 16, 16, '#000');
      R(x - 6.5, yy - 18.5, 13, 13, s.film);
      R(x - 4.5, yy - 16.5, 9, 9, s.color);
      // mắt
      const dir = c.dir || 1;
      R(x - 2.5 + dir, yy - 14.5, 1.6, 2.5, s.color === '#1e293b' ? '#fff' : '#000');
      R(x + 1 + dir, yy - 14.5, 1.6, 2.5, s.color === '#1e293b' ? '#fff' : '#000');
      // ăng-ten / mưa
      R(x - 0.7, yy - 24, 1.4, 4, '#000'); R(x - 1.8, yy - 26, 3.6, 2.5, s.film);
      if (c.key === 'night') for (let i = 0; i < 3; i++) R(x - 8 + i * 7 + ((t * 30 + i * 5) % 6), yy - 34 + ((t * 60 + i * 9) % 12), 1, 3, '#93c5fd');
      ctx.restore();
    }
    function drawCoin(cn, t) {
      const k = (t - cn.t0) / 0.7; if (k >= 1) { cn.dead = true; return; }
      const y = cn.y - Math.sin(k * Math.PI) * 30 - k * 6;
      const w = 7 * Math.abs(Math.cos(t * 14));
      R(cn.x - w / 2 - 1, y - 6, w + 2, 12, '#000'); R(cn.x - w / 2, y - 5, w, 10, '#facc15');
    }
    function drawSpark(sp, t) {
      const k = (t - sp.t0) / 0.9; if (k >= 1) { sp.dead = true; return; }
      for (let i = 0; i < 8; i++) {
        const a = i / 8 * Math.PI * 2, r = 6 + k * 26;
        R(sp.x + Math.cos(a) * r, sp.y + Math.sin(a) * r * 0.8 - k * 10, 3, 3, i % 2 ? sp.c : '#fff');
      }
    }

    /* ---------- nhân vật & kịch bản ---------- */
    function pop(x, y, text, bg) {
      const el = document.createElement('div');
      el.className = 'g-pop'; el.textContent = text; if (bg) el.style.background = bg;
      el._wx = x; el._wy = y;
      const [pl, pt] = scr(x, y); el.style.transform = `translate3d(${pl.toFixed(1)}px, ${pt.toFixed(1)}px, 0) translate(-50%, -100%)`;
      layer.appendChild(el); setTimeout(() => el.remove(), 1600);
    }
    function log(html) { $('h-log').innerHTML = html; }
    function bumpStat(id, v) { const b = $(id); b.textContent = v; b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); }

    function spawn(key, focus) {
      if (mode3d && three) { three.spawn(key, focus); return; }
      const s = SCEN[key]; const c = { id: ++seq, key, s, x: IN_X, y: G - 40, dir: 1, q: [], sink: 1, clipY: G - 40 };
      const upper = +(s.bhat + Q).toFixed(1), lower = Math.max(0, s.bhat - Q).toFixed(1);
      const Q_ = c.q;
      Q_.push({ type: 'rise', dur: 0.5 });
      Q_.push({ type: 'jump', to: IN_X + 30, y1: G, h: 18, dur: 0.45 });
      Q_.push({ type: 'do', fn: () => { sfx.spawn(); log(`<b>#${c.id}</b> ${s.name} vào dây chuyền…`); } });
      // ① detector
      Q_.push({ type: 'walk', to: 170 });
      Q_.push({ type: 'hit', block: 'detector', fn: () => { sfx.block(); pop(170, 218, `+${s.boxes} box`, '#fde68a'); coinAt(170, 212); log(`<b>#${c.id}</b> ① YOLO26s BDD10 trả <b>${s.boxes} box</b> (conf ≥ 0.25, 10 lớp).`); } });
      // nhảy qua nấm #1
      Q_.push({ type: 'walk', to: 214 });
      Q_.push({ type: 'jump', to: 250, y1: G, h: 24, dur: 0.42 });
      // ② gate
      Q_.push({ type: 'walk', to: GATE_X });
      Q_.push({ type: 'scan', dur: 0.8, fn: () => { sfx.scan(!!s.qc); pop(GATE_X, G - 66, s.qc ? `⚠ ${s.qc} cờ QC` : '✓ sạch', s.qc ? '#fecaca' : '#bbf7d0'); log(`<b>#${c.id}</b> ② Guards: không có GT ✓ · AutoQC: <b>${s.qc}</b> box bị cờ${c.key === 'night' ? ' · metadata đêm/mưa → cấm Full' : ''}.`); } });
      // ③ estimator
      Q_.push({ type: 'walk', to: 420 });
      Q_.push({ type: 'hit', block: 'estimator', fn: () => { sfx.block(); pop(420, 218, `B̂ = ${s.bhat} · N̂ = ${s.nhat}`); coinAt(420, 212); log(`<b>#${c.id}</b> ③ linear_cpu: B̂ = <b>${s.bhat}</b> edit-units, N̂ = <b>${s.nhat}</b> đối tượng.`); } });
      // nhảy qua nấm #2
      Q_.push({ type: 'walk', to: 462 });
      Q_.push({ type: 'jump', to: 498, y1: G, h: 24, dur: 0.42 });
      // ④ conformal
      Q_.push({ type: 'walk', to: 540 });
      Q_.push({ type: 'hit', block: 'conformal', fn: () => { sfx.block(); pop(540, 218, `[${lower}, ${upper}]`, '#e9d5ff'); coinAt(540, 212); log(`<b>#${c.id}</b> ④ Conformal 90%: B̂ ± ${Q} → <b>[${lower}, ${upper}]</b>; so với N̂ = ${s.nhat}.`); } });
      // ⑤ router
      Q_.push({ type: 'walk', to: ROUTER_X - 14 });
      Q_.push({ type: 'route', dur: 0.9, fn: () => {
        sfx.route(s.route);
        pop(ROUTER_X, G - 74, '→ ' + ROUTE_NAME[s.route], { full: '#bbf7d0', hybrid: '#fed7aa', manual: '#fecaca' }[s.route]);
        const why = s.route === 'full' ? `B_upper ${upper} ≤ N̂ ${s.nhat}, không cờ` : s.route === 'hybrid' ? `${s.qc} box cần review, phần còn lại giữ` : `B_upper ${upper} > N̂ ${s.nhat} + metadata xấu`;
        log(`<b>#${c.id}</b> ⑤ Router → <b>${ROUTE_NAME[s.route]}</b> (${why}).`);
      } });
      // tách luồng bằng bậc thang gạch
      if (s.route === 'manual') {
        Q_.push({ type: 'do', fn: () => log(`<b>#${c.id}</b> ▼ Đi làn MANUAL dưới đất: xóa trắng pre-label, vẽ mới.`) });
        Q_.push({ type: 'walk', to: LANE_END + 8 });
      } else {
        Q_.push({ type: 'walk', to: 672 });
        Q_.push({ type: 'jump', to: STEPS[0].x, y1: STEPS[0].top, h: 22, dur: 0.5 });
        Q_.push({ type: 'jump', to: STEPS[1].x, y1: STEPS[1].top, h: 16, dur: 0.42 });
        if (s.route === 'hybrid') {
          Q_.push({ type: 'jump', to: 774, y1: LANES.hybrid.y, h: 14, dur: 0.45 });
        } else {
          Q_.push({ type: 'jump', to: STEPS[2].x, y1: STEPS[2].top, h: 22, dur: 0.55 });
          Q_.push({ type: 'jump', to: 848, y1: LANES.full.y, h: 16, dur: 0.48 });
        }
        Q_.push({ type: 'do', fn: () => log(`<b>#${c.id}</b> ${s.route === 'full' ? '▲ Leo lên tầng FULL: giữ toàn bộ pre-label' : '◆ Lên tầng HYBRID: giữ box tốt, đánh dấu box cần review'}.`) });
        Q_.push({ type: 'walk', to: LANE_END + 8 });
      }
      Q_.push({ type: 'enter', fn: () => finish(c) });
      chars.push(c);
      counts.total++; bumpStat('h-total', counts.total);
    }
    function coinAt(x, y) { coins.push({ x, y, t0: now() }); }
    function finish(c) {
      const s = c.s, saved = Math.max(0, s.man - s.ai);
      const best = s.route === 'manual' ? s.man : s.ai;
      counts[s.route]++; counts.saved += Math.abs(s.man - s.ai);
      bumpStat({ full: 'h-full', hybrid: 'h-hy', manual: 'h-man' }[s.route], counts[s.route]);
      bumpStat('h-saved', counts.saved);
      if (!mode3d) {
        sfx.finish();
        flagUp[s.route] = 0.001;
        const fx = CASTLE_X - 18 + ['full', 'hybrid', 'manual'].indexOf(s.route) * 20;
        sparks.push({ x: fx, y: G - 190, t0: now(), c: LANES[s.route].c1 });
        pop(CASTLE_X - 30, LANES[s.route].y - 30, `${best} ops thay vì ${Math.max(s.man, s.ai)}`, '#fde68a');
      }
      log(`<b>#${c.id}</b> 🏰 Tới CVAT qua lối <b>${ROUTE_NAME[s.route]}</b>: chỉ <b>${best}</b> thao tác (đổ bừa AI / vẽ tay sẽ tốn ${Math.max(s.man, s.ai)}). Tiết kiệm <b>${Math.abs(s.man - s.ai)}</b> ops.`);
      void saved;
      return { best, worst: Math.max(s.man, s.ai) };
    }
    const now = () => (performance.now() - t0) / 1000;

    function step(c, dt, t) {
      const a = c.q[0];
      c.moving = false;
      if (!a) { c.dead = true; return; }
      if (a.t === undefined) { a.t = 0; a.x0 = c.x; a.y0 = c.y; if (a.fn && (a.type === 'do')) { a.fn(); c.q.shift(); return; } }
      a.t += dt;
      const k = a.dur ? Math.min(1, a.t / a.dur) : 1;
      switch (a.type) {
        case 'walk': {
          const sp = 78; const d = a.to - c.x; c.dir = Math.sign(d) || 1; c.moving = true;
          if (Math.abs(d) <= sp * dt) { c.x = a.to; c.q.shift(); } else c.x += Math.sign(d) * sp * dt;
          break;
        }
        case 'jump': {
          if (a.t === dt) sfx.jump();
          c.moving = false; c.dir = Math.sign(a.to - a.x0) || c.dir;
          c.x = a.x0 + (a.to - a.x0) * k;
          c.y = a.y0 + (a.y1 - a.y0) * k - a.h * 4 * k * (1 - k);
          if (k >= 1) c.q.shift();
          break;
        }
        case 'hit': {
          if (!a.dur) a.dur = 0.5;
          const b = BLOCKS.find((B) => B.id === a.block);
          const apex = G - (b.y + 9); // chạm đáy khối (đầu nhân vật cao 26)
          const h = apex - 26 + 2;
          const kk = Math.min(1, a.t / a.dur);
          c.y = G - h * Math.sin(kk * Math.PI);
          if (!a.fired && kk >= 0.5) { a.fired = true; bump[b.id] = t; a.fn && a.fn(); }
          if (kk >= 1) { c.y = G; c.q.shift(); }
          break;
        }
        case 'scan': c.scanning = true; if (!a.fired) { a.fired = true; a.fn(); } if (k >= 1) { c.scanning = false; c.q.shift(); } break;
        case 'route': c.routing = true; if (!a.fired) { a.fired = true; a.fn(); } if (k >= 1) { c.routing = false; c.q.shift(); } break;
        case 'wait': if (k >= 1) c.q.shift(); break;
        case 'rise': c.sink = 1 - k; if (k >= 1) { c.sink = 0; c.q.shift(); } break;
        case 'sinkIn': c.clipY = a.clip; c.sink = k; if (k >= 1) c.q.shift(); break;
        case 'hideFor': c.hide = true; if (k >= 1) { c.hide = false; c.q.shift(); } break;
        case 'teleport': c.x = a.x; c.y = G - 28 + 0; c.clipY = a.clip; c.sink = 1; c.y = G - 28; c.q.shift(); break;
        case 'enter': c.hide = true; a.fn(); c.q.shift(); break;
        default: c.q.shift();
      }
    }

    function tick() {
      const tn = performance.now(); let total = Math.min(0.25, (tn - last) / 1000); last = tn;
      const t = now();
      if (visible) {
        const frameDt = total;
        // chia nhỏ bước thời gian để máy yếu / tab chậm vẫn chạy đúng tốc độ
        while (total > 0) {
          const dt = Math.min(0.03, total); total -= dt;
          // Chờ khối hiện tại đi hết hành trình rồi mới thả khối mới từ đầu
          const busy = mode3d && three ? three.count > 0 : chars.length > 0;
          if (auto && !busy) {
            autoT -= dt;
            if (autoT <= 0) { spawn(['day', 'hybrid', 'night'][seq % 3], true); autoT = 0.8; }
          }
          if (mode3d && three) three.update(dt); else for (const c of chars) step(c, dt, t);
        }
        const dt = Math.min(0.05, frameDt || 0.016);
        for (let i = chars.length - 1; i >= 0; i--) if (chars[i].dead) chars.splice(i, 1);
        for (const k in flagUp) if (flagUp[k] > 0 && flagUp[k] < 1) flagUp[k] = Math.min(1, flagUp[k] + dt * 1.4);
        // camera 2D bám theo nhân vật (giống 3D) khi ở chế độ chase hoặc màn hình hẹp
        if (maxCam() > 0) {
          const lead = chars.filter((c) => !c.hide).slice(-1)[0];
          if (dragX === null && performance.now() - userCam > 2500) {
            camTarget = lead ? lead.x - viewW * 0.38 : 0;
          }
          camX += (camTarget - camX) * (1 - Math.exp(-dt * 4.5));
          clampCam();
        } else camX = 0;
        if (mode3d && three) {
          three.render(t, frameDt);
          // Đo FPS thực tế ngay khi 3D đang render để gửi về telemetry
          if (window.__m31Telemetry) {
            window.__m31Telemetry.used3d = true;
            if (!fps3dStart) { fps3dStart = tn; fps3dFrames = 0; }
            fps3dFrames++;
            if (tn - fps3dStart >= 1200) {
              window.__m31Telemetry.fps3d = Math.round(fps3dFrames * 1000 / (tn - fps3dStart));
              fps3dStart = tn; fps3dFrames = 0;
            }
          }
        } else render(t);
      }
    }
    function frame() { tick(); requestAnimationFrame(frame); }
    function render(t) {
      drawSky(t);
      bush(100); bush(345); bush(590); bush(930);
      pipe(IN_X, 40, '#38bdf8', '#0369a1', 'IN');
      drawGround();
      gate(t); routerSign(t);
      for (const b of BLOCKS) block(b, t);
      castle(t);
      lanes(t);
      drawMushroom2d(232, t); drawMushroom2d(480, t);
      for (const c of chars) drawBot(c, t);
      for (const cn of coins) drawCoin(cn, t);
      for (const sp of sparks) drawSpark(sp, t);
      for (let i = coins.length - 1; i >= 0; i--) if (coins[i].dead) coins.splice(i, 1);
      for (let i = sparks.length - 1; i >= 0; i--) if (sparks[i].dead) sparks.splice(i, 1);
      placeLabels();
    }

    /* ---------- chế độ 3D: runner 3 lối (module riêng, tải khi cần) ---------- */
    let mode3d = false, view2d = 'chase', three = null, loading3d = false, userPicked = false, fps3dStart = 0, fps3dFrames = 0;
    function scr(x, y) { return [sx(x), sy(y)]; }
    function placeLabels() {
      for (const { L, el } of labelEls) {
        const [l, tp] = scr(L.x, L.y);
        el.style.transform = `translate3d(${l.toFixed(1)}px, ${tp.toFixed(1)}px, 0) translate(-50%, -100%)`;
      }
      layer.querySelectorAll('.g-pop').forEach((el) => {
        const [l, tp] = scr(el._wx, el._wy);
        el.style.transform = `translate3d(${l.toFixed(1)}px, ${tp.toFixed(1)}px, 0) translate(-50%, -100%)`;
      });
    }
    function updateViewBtn() {
      const v = mode3d && three ? three.view : view2d;
      $('h-view').hidden = false;
      $('h-view').textContent = v === 'chase' ? '🗺 Toàn cảnh' : '🎥 Bám theo';
    }
    function onSpawn() { counts.total++; bumpStat('h-total', counts.total); return ++seq; }
    async function set3d(on) {
      if (on && !three) {
        if (loading3d) return;
        loading3d = true; $('h-3d').textContent = '⏳ Đang tải 3D…';
        try {
          const mod = await import('/static/runner3d.js?v=11');
          three = mod.createRunner({ box, SCEN, Q, ROUTE_NAME, showInfo, log, onSpawn, onFinish: finish, sfx });
        } catch (err) {
          console.error(err); loading3d = false; $('h-3d').textContent = '🧊 Xem 3D';
          if (window.__m31Telemetry && !window.__m31Telemetry.err) window.__m31Telemetry.err = '3D load fail: ' + (err && err.message || err);
          log('Không tải được chế độ 3D (cần Internet để tải Three.js). Vẫn xem được bản 2D.'); return;
        }
        loading3d = false;
      }
      mode3d = on;
      box.classList.toggle('is-3d', on);
      canvas.hidden = on; layer.hidden = on; if (three) three.show(on);
      chars.length = 0; autoT = 0.4;
      $('h-3d').textContent = on ? '🕹 Xem 2D' : '🧊 Xem 3D';
      updateViewBtn();
      resize();
    }
    const hasGL = (() => { try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl'))); } catch (e) { return false; } })();

    /* ---------- bảng thông tin ---------- */
    function showInfo(id) {
      const d = STATIONS[id]; if (!d) return;
      if (window.__m31Haptic) window.__m31Haptic.medium();
      $('h-info-k').textContent = d.k; $('h-info-t').textContent = d.t;
      $('h-info-list').innerHTML = d.items.map((x) => `<li>${x}</li>`).join('');
      $('h-info-o').textContent = d.o; $('h-info').hidden = false;
      labelEls.forEach(({ el }) => el.classList.toggle('is-on', el.dataset.id === id));
    }
    $('h-info-close').onclick = () => { $('h-info').hidden = true; labelEls.forEach(({ el }) => el.classList.remove('is-on')); };
    // bấm vào canvas: chọn trạm gần nhất
    canvas.addEventListener('click', (e) => {
      if (dragMoved) return;
      const r = canvas.getBoundingClientRect();
      const wx = (e.clientX - r.left - (viewW > W ? (cssW - W * scale) / 2 : 0)) / scale + camX;
      const wy = (e.clientY - r.top - offY()) / scale;
      const pts = [['input', IN_X, G - 20], ['detector', 170, 228], ['guards', GATE_X, G - 25], ['estimator', 420, 228], ['conformal', 540, 228], ['router', ROUTER_X, G - 40],
        ['full', 900, G - 120], ['hybrid', 880, G - 64], ['manual', 860, G - 10], ['cvat', CASTLE_X, G - 80]];
      let best = null, bd = 1e9;
      for (const [id, x, y] of pts) { const d = Math.hypot(x - wx, (y - wy) * 1.4); if (d < bd) { bd = d; best = id; } }
      if (bd < 60) showInfo(best);
    });
    // vuốt / kéo để xem màn chơi (màn hình hẹp)
    let dragMoved = false, dragCam = 0;
    canvas.addEventListener('pointerdown', (e) => { if (maxCam() <= 0) return; dragX = e.clientX; dragCam = camX; dragMoved = false; });
    window.addEventListener('pointermove', (e) => {
      if (dragX === null) return;
      const dx = e.clientX - dragX; if (Math.abs(dx) > 4) dragMoved = true;
      camX = camTarget = dragCam - dx / scale; clampCam(); userCam = performance.now();
    });
    window.addEventListener('pointerup', () => { dragX = null; setTimeout(() => { dragMoved = false; }, 0); });

    document.querySelectorAll('[data-spawn]').forEach((b) => b.addEventListener('click', () => { sfx.click(); spawn(b.dataset.spawn, true); userCam = 0; }));
    $('h-3d').onclick = () => { sfx.click(); userPicked = true; set3d(!mode3d); };
    $('h-view').onclick = () => {
      sfx.click();
      if (mode3d && three) {
        three.setView(three.view === 'chase' ? 'overview' : 'chase');
      } else {
        view2d = view2d === 'chase' ? 'overview' : 'chase';
        userCam = 0;
        resize();
      }
      updateViewBtn();
    };
    const sfxBtn = $('h-sfx');
    if (sfxBtn) sfxBtn.onclick = () => {
      const on = sfx.toggle();
      sfxBtn.textContent = on ? '🔊' : '🔇';
      sfxBtn.classList.toggle('is-muted', !on);
    };
    // mặc định mở bản 3D khi khu vực sắp hiện ra (nếu máy hỗ trợ WebGL)
    if (hasGL) new IntersectionObserver((es, ob) => { if (es[0].isIntersecting) { ob.disconnect(); if (!userPicked) set3d(true); } }, { rootMargin: '400px' }).observe(box);
    $('h-auto').onclick = () => { sfx.click(); auto = !auto; $('h-auto').textContent = auto ? '⏸ Tự động' : '▶ Tự động'; };

    new ResizeObserver(resize).observe(box);
    new IntersectionObserver((es) => { visible = es[0].isIntersecting; last = performance.now(); sfx.syncBgm(); }, { threshold: 0.05 }).observe(box);
    updateViewBtn();
    resize();
    requestAnimationFrame(frame);
    return { resize };
  }

  /* =================================================================
     (2) KIẾN TRÚC TỔNG THỂ
     ================================================================= */
  const SYS = {
    main: [
      { cls: 'l-ui', h: 'Giao diện người dùng', code: 'CVAT 2.x', nodes: [
        { id: 'cvat', b: 'CVAT 2.x (web)', s: 'Job / Task gán nhãn' },
        { id: 'widget', b: 'Extension MV3 + Widget', s: 'Bảng M31: preview · apply · undo' },
        { id: 'cli', b: 'Batch CLI', s: 'python -m m31_core.cli' },
      ] },
      { cls: 'l-api', h: 'AutoCVAT API', code: 'server.py · FastAPI :5000', nodes: [
        { id: 'routes', b: '26 routes AutoCVAT', s: '/predict · /health · /status' },
        { id: 'm31audit', b: 'POST /m31/audit', s: 'endpoint M31 mới' },
        { id: 'fallback', b: 'Fallback < 300 ms', s: 'M31 lỗi → trả prelabel thô' },
      ] },
      { cls: 'l-det', h: 'Detector Adapter', code: 'detector_adapter.py', nodes: [
        { id: 'yolo', b: 'YOLO26s BDD10', s: 'imgsz 640 · conf .25 · NMS .65' },
        { id: 'identity', b: 'Model identity', s: 'requested / resolved / SHA-256' },
        { id: 'normalize', b: 'Prediction chuẩn hóa', s: 'xyxy gốc · conf 0..1 · cache' },
      ] },
      { cls: 'l-core', h: 'M31 Core v2.23 — online, không GT', code: 'm31_core/', nodes: [
        { id: 'guards', b: 'guards.py', s: 'chặn GT · kiểm schema' },
        { id: 'features', b: 'features.py + autoqc.py', s: '43 đặc trưng box · 48 ảnh' },
        { id: 'mlest', b: 'ml_estimator.py (T-13)', s: 'P(TP) · B̂ · N̂ (linear_cpu)' },
        { id: 'conformal', b: 'conformal.py (LW-CRC)', s: 'LW-Conformal · phá thế kẹt 85% Manual' },
        { id: 'paramest', b: 'param_estimator.py (NEW)', s: 'Surrogate + CRC → Top-3 tham số θ' },
        { id: 'router', b: 'release.py + router_rules.py', s: 'Full / Hybrid / Manual + QC' },
        { id: 'exporter', b: 'exporter.py', s: 'CVAT XML 1.1 · COCO' },
      ] },
      { cls: 'l-out', h: 'Đầu ra', code: 'm31.core_output.v1', nodes: [
        { id: 'out-score', b: 'Top-3 θ + quality_score', s: 'τ_conf · t_keep · t_drop · τ_route' },
        { id: 'out-route', b: 'route + reason + box keep/review/drop', s: 'raw luôn được giữ' },
        { id: 'out-tele', b: '5-Stage Telemetry Pilot', s: 'Tầng 1: 10 frame Cross-over' },
      ] },
    ],
    side: { h: 'Offline · Curator & Proof (v2.23)', nodes: [
      { id: 'curator', b: 'unbiased_curator.py (NEW)', s: 'dHash · Embedding · K-Means K=10 + Review' },
      { id: 'weakness', b: 'Model Weakness Profile', s: 'khớp batch S1/S2/S3 → adapt θ' },
      { id: 'split', b: 'Dữ liệu & split (T-02)', s: 'MetaTrain 996 · Tune 400 · Calib 300 · Test 300' },
      { id: 'matcher', b: 'm31_audit/matcher.py (T-04)', s: 'edit-units · Hungarian' },
      { id: 'deteval', b: 'evaluator.py + detection_eval.py', s: 'COCOeval AP50 · cùng lớp' },
      { id: 'artifacts', b: 'Artifacts & Release Lock', s: 'SHA-256 · 150+ pytest PASS' },
    ] },
    ext: { h: 'Mở rộng & Future Work', nodes: [
      { id: 'embed', b: 'embedding_mining.py + slice_eval.py', s: 'dHash · CLIP/DINOv2 · 2D slice' },
      { id: 'queue', b: 'mining_queue.py (PPAL)', s: 'vá mẫu số C(x) · Expected Errors' },
      { id: 'critic', b: 'label_critic.py', s: 'Committee Self-Exclusion + MobileSAM' },
      { id: 'temporal', b: 'temporal_mining.py', s: 'gap · flicker · bbox jump' },
      { id: 'bridge', b: 'cvat_bridge.py + zip_ingest.py', s: 'REST CVAT · nạp ZIP' },
      { id: 'sam3', b: 'sam3_critic.py (Đóng băng)', s: 'Colab Host v1.3.0 → Future Work' },
    ] },
  };
  const SYS_INFO = {
    cvat: ['Giao diện', 'CVAT 2.x', { 'Vai trò': 'Nơi annotator mở job, xem pre-label và sửa nhãn. M31 không thay CVAT mà chỉ quyết định nên đưa vào bao nhiêu pre-label.', 'Kết nối': 'Widget nói chuyện với AutoCVAT server 127.0.0.1:5000 qua Service Worker (chống Mixed Content).', 'Kiểm chứng': 'Round-trip XML import/export là điều kiện để báo tích hợp CVAT (T-10).' }],
    widget: ['Giao diện', 'Extension MV3 + Widget AutoCVAT', { 'Vai trò': 'Hiện bảng M31 trên từng frame: score, B̂ và khoảng, route đề xuất, box keep/review/drop.', 'Thao tác': 'Preview → Apply → Undo; cảnh báo scope / uncalibrated / zero-box.', 'Nguồn': 'web_client/devtools_snippet.js là nguồn chuẩn, propagate sang extension/bundle.js (T-06, Cường).' }],
    cli: ['Giao diện', 'Batch CLI', { 'Lệnh': 'audit-cache · infer-and-audit · eval-offline', 'Vai trò': 'Chạy cả lô ảnh không cần CVAT: cache prediction → audit JSONL/CSV → overlay → XML.', 'Dùng chung': 'Cùng detector_adapter và m31_core với API, nên kết quả hai đường giống nhau.' }],
    routes: ['AutoCVAT API', 'server.py — 26 routes', { 'Có sẵn': 'Inference YOLO, Pose 17 khớp, Face landmarks, AutoQC hình học, exporter COCO.', 'Đã vá (T-05)': 'Golden evaluator ghép sai lớp (:3845), map50_pct không phải AP (:3894), fallback model ngầm (:830).', 'Kiểm thử': 'pytest lõi 15/15 PASS ở baseline v2.16.0.' }],
    m31audit: ['AutoCVAT API', 'POST /m31/audit', { 'Đầu vào': 'Ảnh hoặc prediction đã xác minh + metadata whitelist. Trường GT → lỗi 4xx.', 'Đầu ra': 'm31_core_output: score, B̂ + interval, route, lý do, box decisions, version IDs.', 'Bảo vệ': 'Thiếu artifact / sai checksum / sai detector → Manual, không bao giờ promote lên assisted.' }],
    fallback: ['AutoCVAT API', 'Fallback < 300 ms', { 'Mục tiêu': 'M31 lỗi hoặc chậm thì widget vẫn chạy: trả prelabel thô như AutoCVAT gốc.', 'Ghi log': 'Lý do fallback được lưu để không lẫn với route thật.' }],
    yolo: ['Detector', 'YOLO26s BDD10 (DetectionBench)', { 'Nguồn': 'dronefreak/bdd100k-yolo26s, train trên 85% BDD100K train + 15% holdout.', 'Cấu hình khóa': 'imgsz 640 · conf 0.25 · NMS IoU 0.65 · CPU FP32 · ultralytics 8.4.220.', 'Vì sao chọn': 'Đủ 10 lớp BDD10 (0 thiếu lớp), provenance độc lập đã xác minh; YOLO11n / YOLO26s COCO chỉ có 7 lớp.' }],
    identity: ['Detector', 'Model identity fail-closed', { 'Vấn đề cũ': 'Thiếu weights thì AutoCVAT âm thầm dùng yolo11m.pt nhưng vẫn giữ tên cũ.', 'Sửa': 'Lưu requested / resolved / SHA-256 / class names; chế độ benchmark báo lỗi khi thiếu weights.' }],
    normalize: ['Detector', 'Prediction chuẩn hóa', { 'Định dạng': 'xyxy theo pixel ảnh gốc, lớp canonical + lớp gốc, confidence 0..1, hash ảnh / weights / config.', 'Zero-box': 'Vẫn có record → route Manual với lý do no_predictions.', 'Cache': 'JSONL; key gồm mọi version để đổi model là vô hiệu cache.' }],
    guards: ['M31 Core · 1', 'guards.py', { 'Làm gì': 'Từ chối ground-truth ở mọi trường lồng nhau, kiểm schema prediction và request.', 'Vì sao': 'Đảm bảo ước lượng thật sự No-GT như lúc dùng trên dữ liệu chưa gán.' }],
    features: ['M31 Core · 2', 'features.py + autoqc.py', { 'Đặc trưng box (43)': 'confidence, toạ độ chuẩn hóa, lớp dự đoán, cờ hình học AutoQC, flip-TTA (tùy chọn).', 'Đặc trưng ảnh (48)': 'thống kê prediction, điểm P(TP) gộp, weather / scene / timeofday, tỉ lệ box nhỏ / chồng lấn.', 'Schema': 'Có thứ tự, missing policy và hash; scaler chỉ fit trên MetaTrain.' }],
    baselines: ['M31 Core · 3', 'baselines.py — B0 / B1', { 'B0': 'B̂ = N_pred · (1 − mean_conf), N̂ = N_pred.', 'B1': 'điểm box = min(conf, health/100); cộng cờ AutoQC, blur, tối; metadata xấu cấm Full.', 'Dùng khi': 'Không có artifact ML hợp lệ → model_mode = rules, score_kind = heuristic.' }],
    mlest: ['M31 Core · 4', 'ml_estimator.py — T-13 linear_cpu', { 'Mô hình': 'LogisticRegression (box TP/FP) + Ridge (B_full, N_GT_supported), seed 42, CPU.', 'Kết quả Tune': 'MAE B̂ 3.5445 · MAE N̂ 3.3740 · Brier 0.1152 · AUROC 0.8328.', 'Lưu ý': 'Chỉ tốt hơn B1_readout ~0.66% MAE; Spearman thấp hơn baseline — không kết luận ML tốt hơn mọi mặt.' }],
    conformal: ['M31 Core · 4', 'conformal.py — LW-Conformal & CRC (v2.23)', { 'Vấn đề v2.22': 'Bán kính Conformal toàn cục (q = 7.81–8.32) quá bảo thủ khiến 85% ảnh Tune (340/400) bị đẩy về Manual.', 'Nâng cấp v2.23': 'Chuyển sang Locally-Weighted Split Conformal + Conformal Risk Control (ICLR 2024, α = 0.05) trên Calib=300 để thu hẹp q trên ảnh dễ mà vẫn giữ coverage ≥ 90%.' }],
    paramest: ['M31 Core · 5 (Trụ cột 3)', 'param_estimator.py — Top-K Parameter Estimator', { 'Không gian θ': '(τ_conf, t_keep, t_drop, τ_route) — không thử mù brute-force từng bước 0.05.', 'Thuật toán': 'Surrogate Edit-Burden + CRC Gate lọc Negative Gain > 5% → trích Top-3 Pareto (Tối ưu tốc độ · Cân bằng · Bảo thủ).', 'Chứng minh': 'Offline Proof trên Tune=400 & S1/S2/S3 (Top-3 vs Top-10 vs Static v2.22 vs Random, Spearman ρ & Bootstrap 95% CI).' }],
    router: ['M31 Core · 6', 'release.py + router_rules.py', { 'Luật': 'Áp dụng cấu hình θ₁ (hoặc Top-3 chọn) phân 3 lối Full / Hybrid / Manual theo B_upper và cờ rủi ro.', 'An toàn': 'QC luôn bật; box drop vẫn lưu raw và khôi phục được (Non-Destructive Preview/Apply/Undo).' }],
    exporter: ['M31 Core · 7', 'exporter.py', { 'Xuất': 'CVAT XML 1.1 và COCO (tái dùng COCOConverter của AutoCVAT).', 'Kiểm tra': 'Round-trip: xuất → đọc lại → so khớp box / lớp.' }],
    'out-score': ['Đầu ra', 'Top-3 θ + quality_score', { 'Đề xuất': 'Top-3 bộ tham số θ₁, θ₂, θ₃ thích ứng theo phân bố thuộc tính batch mới w_batch.', 'Định nghĩa': 'quality_score = 100 · mean P̂_TP trên box thuộc scope; zero-box → Manual.' }],
    'out-route': ['Đầu ra', 'Route + lý do', { 'Nội dung': 'route, reason, qc_flag, quyết định keep / review / drop từng box, interval_status.', 'Truy vết': 'detector_id, estimator_id, calibration_id, policy_id, schema_version, scope hash.' }],
    'out-tele': ['Đầu ra (Trụ cột 4)', '5-Stage Telemetry · Tiered Cross-over Pilot', { 'Tầng 1 (chạy ngay)': '10 frame không bias (5 Trái / 5 Phải) × 2–3 người (Kiên, Cường, Hùng) đấu chéo M31 θ₁ vs Baseline/Random; Nhật Anh QC độc lập.', 'Chỉ số': 'T_human toàn trình (import+annotate+export+QC+rework), TimeSaved (%) paired, Post-QC F1 & Omission Rate.', 'Tầng 2': 'Mở rộng 30 ảnh × 3 người = 90 phiên (Latin square) khi Tầng 1 hoàn tất.' }],
    curator: ['Offline · Trụ cột 1', 'unbiased_curator.py — K-Means + Human Review', { 'Bài toán': 'Thay thế chọn ngẫu nhiên thuần (dễ bias) và lọc tay 100% (không scale cho 100k–1M ảnh).', '4 bước': 'dHash64 lọc trùng → Embedding/CLIP + Auto-Slice → K-Means (K=10) chọn medoid cân bằng 5 Trái / 5 Phải → Human Review xuất pilot_10_curation_manifest.json (SHA-256).' }],
    weakness: ['Offline · Trụ cột 2', 'Model Weakness Profile & Domain-Shift Batches', { 'Hồ sơ điểm yếu': 'configs/m31/model_weakness_profile_bdd10.json tổng hợp FP, FN, Loc, B_full của bdd10_best.pt theo lát cắt cảnh.', 'Giả lập batch mới': 'Tách có chủ đích Tune=400 thành 3 Domain-Shift Batches: S1 (Daytime-Clear), S2 (Mixed-Crowded), S3 (Night-Adverse) không rò rỉ Locked Test.' }],
    split: ['Offline', 'Dữ liệu BDD100K & split', { 'Chia': 'Theo scene/video, kiểm hash ảnh: MetaTrain 996 · Tune 400 · Calib 300 · Locked Test 300 (chỉ mở 1 lần sau khi đóng băng v2.23).', 'Phạm vi': '100% Quy trình B (2D Object Detection 10 lớp); tách Quy trình A (Segmentation) vì chiều biến thiên tham số ngược nhau.' }],
    matcher: ['Offline', 'Matcher edit-units (T-04 v2)', { 'Thuật toán': 'Ghép 1-1 tối đa tổng IoU bằng linear_sum_assignment, chỉ cặp IoU ≥ 0.50.', 'Phân loại': 'TP (cùng lớp, IoU ≥ .75) · relabel · resize (.50–.75) · both · delete · add.', 'Công thức': 'B_full = N_del + N_relabel + N_resize + 2·N_both + N_add; B_manual = N_GT.' }],
    deteval: ['Offline', 'Evaluator phát hiện', { 'Sửa lỗi': 'Bắt buộc cùng lớp khi tính TP (GT pedestrian vs pred car = 1 FP + 1 FN).', 'Chỉ số': 'COCOeval AP50 / AP50:95, F1 ở ngưỡng vận hành, FP/FN theo lớp.' }],
    artifacts: ['Offline', 'Artifacts & Release Lock', { 'Gồm': 'estimator.pkl, model_weakness_profile_bdd10.json, pilot_10_curation_manifest.json, release_manifest.json (SHA-256).', 'Kiểm thử': '150+ pytest PASS, verify_and_lock_rc.py, fail-closed khi sai checksum.' }],
    critic: ['Mở rộng', 'Label Critic (Committee Self-Exclusion)', { 'Vá Sprint P0': 'Bật Committee Self-Exclusion vá lỗi Scenario 1A (0%), đảm bảo hội đồng model khác họ kiến trúc + MobileSAM kiểm biên.', 'Đầu ra': '4 nhóm lỗi kiểu TIDE để review, không tự sửa nhãn.' }],
    sam3: ['Future Work (Đóng băng)', 'SAM 3 FP16 Critic (Colab Host v1.3.0)', { 'Trạng thái': 'Đã hoàn thiện hạ tầng Shared Team Colab Host v1.3.0, nhưng chủ động ĐÓNG BĂNG sang Future Work theo chỉ đạo tập trung nguồn lực vào 4 trụ cột v2.23.', 'Lưu ý': 'Không nằm trong đường găng nghiệm thu v2.23 và không hứa hẹn benchmark N=400 đợt này.' }],
    embed: ['Mở rộng · Trụ cột 1–2', 'embedding_mining.py + slice_eval.py', { 'Tái sử dụng': 'fast_descriptor (~2 ms/ảnh CPU) hoặc CLIP/DINOv2 kết hợp tag_image_slices (lighting, weather, crowded, small, occluded, blurry).', 'Vai trò': 'Cấp trực tiếp đặc trưng cho Unbiased K-Means Curator và Batch Attribute Profile.' }],
    temporal: ['Mở rộng', 'Temporal mining', { 'Phát hiện': 'temporal_gap (mất ở t), flicker (chỉ có ở t), bbox_jump (nhảy bất thường).', 'Không cần': 'GT hay tracker nặng.' }],
    queue: ['Mở rộng · Trụ cột 2', 'Active mining queue (PPAL)', { 'Vá Sprint P0': 'Sửa nghịch lý mẫu số C(x) = 0.5 + 0.18·B̂ (phạt tụt ảnh nhiều lỗi) sang Expected Errors Captured kết hợp trọng số lớp PPAL (CVPR 2023).' }],
    bridge: ['Mở rộng', 'CVAT bridge + ZIP ingest', { 'cvat_bridge': 'REST CVAT 2.x: chia job / task thông minh, đẩy plan, audit cả task.', 'zip_ingest': 'Nạp ZIP an toàn, đọc prelabel CVAT XML / COCO / YOLO txt.' }],
  };

  function buildSys() {
    const host = $('sys'); if (!host) return;
    const node = (n) => `<button class="sys-node" data-id="${n.id}"><b>${esc(n.b)}</b><small>${esc(n.s)}</small></button>`;
    host.innerHTML = `
      <div class="sys-col side"><div class="sys-col-h">${esc(SYS.side.h)}</div>${SYS.side.nodes.map(node).join('')}</div>
      <div class="sys-col main"><div class="sys-col-h">Đường online (không ground-truth)</div>
        ${SYS.main.map((L) => `<div class="sys-layer ${L.cls}"><div class="sys-lh"><span>${esc(L.h)}</span><code>${esc(L.code)}</code></div><div class="sys-items">${L.nodes.map(node).join('')}</div></div>`).join('')}
      </div>
      <div class="sys-col ext"><div class="sys-col-h">${esc(SYS.ext.h)}</div>${SYS.ext.nodes.map(node).join('')}</div>`;
    // khung nổi cạnh mục: rê chuột để xem, bấm để ghim (điện thoại: chạm)
    const pop = document.createElement('div');
    pop.className = 'sys-pop'; pop.hidden = true; pop.setAttribute('role', 'tooltip');
    host.appendChild(pop);
    let cur = null, pinned = false, hideT = 0;
    const show = (btn) => {
      const id = btn.dataset.id, d = SYS_INFO[id]; if (!d) return;
      clearTimeout(hideT); cur = btn;
      host.querySelectorAll('.sys-node').forEach((b) => b.classList.toggle('is-on', b === btn));
      pop.innerHTML = `<button class="sys-pop-x" aria-label="Đóng">×</button><div class="k">${esc(d[0])}</div><h3>${esc(d[1])}</h3>` +
        `<dl>${Object.entries(d[2]).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` +
        `<div class="sys-pop-hint">${pinned ? 'Đã ghim · bấm × hoặc ra ngoài để đóng' : 'Bấm vào mục để ghim khung này'}</div>`;
      pop.hidden = false;
      const sr = host.getBoundingClientRect(), nr = btn.getBoundingClientRect();
      const pw = Math.min(360, sr.width - 16); pop.style.width = pw + 'px';
      const ph = pop.offsetHeight;
      let left, top, side;
      if (nr.right - sr.left + 12 + pw <= sr.width) { left = nr.right - sr.left + 12; side = 'r'; }
      else if (nr.left - sr.left - 12 - pw >= 0) { left = nr.left - sr.left - 12 - pw; side = 'l'; }
      else { left = Math.max(8, Math.min(sr.width - pw - 8, nr.left - sr.left + nr.width / 2 - pw / 2)); side = 'b'; }
      if (side === 'b') top = nr.bottom - sr.top + 10;
      else top = Math.max(0, Math.min(sr.height - ph, nr.top - sr.top + nr.height / 2 - ph / 2));
      pop.style.left = left + 'px'; pop.style.top = top + 'px'; pop.dataset.side = side;
      // mũi tên trỏ về mục
      const ay = side === 'b' ? 0 : Math.max(14, Math.min(ph - 14, nr.top - sr.top + nr.height / 2 - top));
      const ax = side === 'b' ? Math.max(14, Math.min(pw - 14, nr.left - sr.left + nr.width / 2 - left)) : 0;
      pop.style.setProperty('--ay', ay + 'px'); pop.style.setProperty('--ax', ax + 'px');
    };
    const hide = () => { pinned = false; cur = null; pop.hidden = true; host.querySelectorAll('.sys-node.is-on').forEach((b) => b.classList.remove('is-on')); };
    const canHover = matchMedia('(hover: hover)').matches;
    host.addEventListener('mouseover', (e) => {
      if (!canHover || pinned) return;
      const b = e.target.closest('.sys-node'); if (b && b !== cur) show(b);
      if (b || e.target.closest('.sys-pop')) clearTimeout(hideT);
    });
    host.addEventListener('mouseout', (e) => {
      if (!canHover || pinned) return;
      const to = e.relatedTarget;
      if (to && (to.closest('.sys-node') || to.closest('.sys-pop'))) return;
      hideT = setTimeout(hide, 180);
    });
    host.addEventListener('click', (e) => {
      if (e.target.closest('.sys-pop-x')) { hide(); return; }
      if (e.target.closest('.sys-pop')) return;
      const b = e.target.closest('.sys-node');
      if (!b) { if (pinned) hide(); return; }
      if (pinned && cur === b) { hide(); return; }
      pinned = true; show(b);
    });
    document.addEventListener('click', (e) => { if (pinned && !host.contains(e.target)) hide(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) hide(); });
    window.addEventListener('resize', () => { if (cur && !pop.hidden) show(cur); });
  }

  /* =================================================================
     (3) CHI TIẾT MÔ HÌNH
     ================================================================= */
  const MODELS = [
    { g: 'det', grp: 'Detector · đã chọn', name: 'YOLO26s BDD10 (DetectionBench)', file: 'weights/bdd10_best.pt · detector_adapter.py',
      role: 'Sinh pre-label 10 lớp BDD (car, truck, bus, train, motorcycle, bicycle, pedestrian, rider, traffic light, traffic sign).',
      io: 'Ảnh RGB → box xyxy, lớp, confidence', params: 'imgsz 640 · conf 0.25 · NMS IoU 0.65 · CPU FP32 · alias person→pedestrian, bike→bicycle, motor→motorcycle',
      metrics: ['10/10 lớp', 'SHA-256 47a879af…', 'khóa 02/12 21:00'], status: ['ok', 'Đã khóa (T-03)'] },
    { g: 'det', grp: 'Detector · ứng viên', name: 'YOLO11n COCO · YOLO26s COCO', file: 'reports/m31_t03/selection.json',
      role: 'Ứng viên benchmark và baseline gần đường chạy AutoCVAT cũ.', io: 'Ảnh → box COCO (map sang BDD)',
      params: 'Cùng ảnh Tune, cùng evaluator đã sửa (COCOeval, ghép cùng lớp)', metrics: ['chỉ 7 lớp COCO', 'thiếu pedestrian / rider / sign'],
      status: ['no', 'Loại — thiếu lớp'] },
    { g: 'core', grp: 'Trụ cột 3 · v2.23 (NEW)', name: 'Top-K Parameter Estimator (Surrogate + CRC)', file: 'm31_core/param_estimator.py · tools/run_topk_param_proof.py',
      role: 'Ước lượng Top-3 cấu hình tham số θ = (τ_conf, t_keep, t_drop, τ_route) theo phân bố batch mới mà không cần brute-force.',
      io: 'Batch profile w_batch + P̂_TP + Weakness Profile → Top-3 Pareto θ₁, θ₂, θ₃',
      params: 'Lưới chuẩn hóa / Sobol 30 điểm · CRC gate α = 0.05 (ICLR 2024) · kiểm chứng Top-3 vs Top-10, Static v2.22 & Random',
      metrics: ['mục tiêu ρ > 0.7', 'Bootstrap 95% CI', 'S1 / S2 / S3'], status: ['wait', 'Sprint P1 · Đang thực thi'] },
    { g: 'core', grp: 'Trụ cột 1 · v2.23 (NEW)', name: 'Unbiased K-Means + Human Review Curator', file: 'm31_core/unbiased_curator.py · pilot_10_curation_manifest.json',
      role: 'Tự động xây tập Test/Pilot không bias, thay cho random thuần và lọc mắt 100% (scale được 100k–1M ảnh).',
      io: 'Raw Pool BDD100K → 10 medoid cân bằng (5 Trái / 5 Phải) có chữ ký SHA-256',
      params: 'dHash64 lọc trùng (≤6) · fast_descriptor/CLIP + slice tags · KMeans(K=10, n_init=20) · bảng duyệt mắt Human Review',
      metrics: ['K = 10 cụm', '5 Trái / 5 Phải', 'SHA-256 manifest'], status: ['wait', 'Sprint P0 · Đang thực thi'] },
    { g: 'core', grp: 'Trụ cột 2 · v2.23 (NEW)', name: 'Data Mining ↔ Model Weakness Profiler', file: 'configs/m31/model_weakness_profile_bdd10.json · slice_eval.py',
      role: 'Khớp phân bố thuộc tính batch mới với tiền sử điểm yếu của bdd10_best.pt để thích ứng tham số pre-label.',
      io: 'MetaTrain/Tune + incoming batch (No-GT) → vector rủi ro lát cắt → Parameter Adapter',
      params: 'Giả lập 3 Domain-Shift Batches trên Tune=400: S1 Daytime-Clear · S2 Mixed-Crowded · S3 Night-Adverse (không rò rỉ Test)',
      metrics: ['3 Domain-Shift Batches', 'vá C(x) + PPAL'], status: ['wait', 'Sprint P1 · Đang thực thi'] },
    { g: 'core', grp: 'Hiệu chuẩn · v2.23', name: 'Locally-Weighted Split Conformal & CRC', file: 'm31_core/conformal.py · release.py',
      role: 'Thu hẹp bán kính q trên ảnh dễ để giải phóng thế kẹt 85% Manual của v2.22, vẫn giữ coverage ≥ 90% trên Calib=300.',
      io: 'B̂ + độ khó ảnh + Calib=300 → khoảng thích ứng [lo, hi] & lọc Negative Gain',
      params: 'Baseline v2.22: q toàn cục = 8.32 (85% Manual) → v2.23: Locally-Weighted Conformal + CRC α = 0.05',
      metrics: ['coverage ≥ 90%', 'Calib n = 300', 'phá kẹt 85% Manual'], status: ['wait', 'Sprint P1 · Nâng cấp'] },
    { g: 'core', grp: 'Estimator ML · nền tảng', name: 'linear_cpu — LogisticRegression + Ridge', file: 'm31_core/ml_estimator.py · artifacts/m31_t13/estimator.pkl',
      role: 'Cung cấp xác suất hiệu chuẩn P̂(TP) từng box và B̂, N̂ làm lõi cho Surrogate Risk Model.',
      io: '43 đặc trưng box + 48 đặc trưng ảnh (No-GT)',
      params: 'StandardScaler fit MetaTrain 996 ảnh / 14.201 box · chọn trên Tune 400 ảnh / 5.684 box · seed 42 CPU',
      metrics: ['MAE B̂ 3.5445', 'Brier 0.1152', 'AUROC 0.8328'], status: ['ok', 'Baseline v2.22'] },
    { g: 'off', grp: 'Trụ cột 4 · v2.23 (NEW)', name: 'Tiered Cross-over Human Pilot & Locked Test', file: 'reports/m31_pilot_v23/ · reports/m31_t16_test/',
      role: 'Đo TimeSaved và Post-QC F1 thực tế trên CVAT, loại bỏ hoàn toàn tình trạng actual_time_saved = null.',
      io: '10 frame không bias (5 Trái / 5 Phải) × 2–3 annotator + Nhật Anh QC độc lập',
      params: 'Tầng 1 (chạy ngay): đấu chéo M31 θ₁ vs Baseline/Random (20–30 phiên, 5-Stage Telemetry) · Tầng 2 mở rộng 90 phiên · mở Locked Test 300 ảnh 1 lần duy nhất',
      metrics: ['Tầng 1: 10 frame', '5-Stage Telemetry', 'Locked Test 300'], status: ['wait', 'Sprint P2 · Đang thực thi'] },
    { g: 'off', grp: 'Offline · nhãn huấn luyện', name: 'Matcher edit-units (T-04 v2)', file: 'm31_audit/matcher.py',
      role: 'Tạo target B_full thật từ GT để huấn luyện và kiểm chứng offline Top-K.', io: 'Pred + GT → số thao tác từng loại',
      params: 'linear_sum_assignment · ghép IoU ≥ 0.50 · giữ IoU ≥ 0.75 · B_full = del + relabel + resize + 2·both + add', metrics: ['rà tay 20 ảnh', 'B_full 27.17 (v2)'], status: ['ok', 'Đã chốt'] },
    { g: 'off', grp: 'Offline · đánh giá', name: 'Detection evaluator', file: 'm31_core/evaluator.py · m31_audit/detection_eval.py',
      role: 'Đo detector đúng chuẩn cho Quy trình B (2D Object Detection), tách khỏi matcher công sửa.', io: 'Pred + GT → AP, F1, FP/FN theo lớp',
      params: 'Ghép bắt buộc cùng lớp · COCOeval AP50 / AP50:95 · 150+ pytest nền tảng', metrics: ['vá lỗi :3845', '150+ pytest'], status: ['ok', 'Đã nghiệm thu'] },
    { g: 'ext', grp: 'Mở rộng · kiểm nhãn', name: 'Label Critic (Committee Self-Exclusion)', file: 'm31_core/label_critic.py',
      role: 'Hội đồng model khác họ kiến trúc + MobileSAM kiểm biên; Sprint P0 bật Committee Self-Exclusion vá Scenario 1A (0%).', io: 'Ảnh + nhãn CVAT → 4 nhóm lỗi TIDE',
      params: 'Kiểm SHA-256 & họ model độc lập · hợp nhất box có trọng số · không tự sửa nhãn', metrics: ['vá Scenario 1A'], status: ['wait', 'Sprint P0'] },
    { g: 'ext', grp: 'Future Work · Đóng băng', name: 'SAM 3 FP16 Critic (Colab Host v1.3.0)', file: 'm31_core/sam3_critic.py · notebooks/AutoCVAT_SAM3_Colab.ipynb',
      role: 'Kiểm biên box bằng mask khái niệm; đã hoàn thiện hạ tầng Shared Colab Host v1.3.0 nhưng chủ động đóng băng để dồn lực 4 trụ cột v2.23.', io: 'Ảnh + box → box chặt từ mask',
      params: 'Chuyển sang Future Work · không nằm trong đường găng nghiệm thu v2.23', metrics: ['Colab Host v1.3.0', 'Strategic Freeze'], status: ['no', 'Đóng băng (Future Work)'] },
    { g: 'ext', grp: 'Mở rộng · dữ liệu', name: 'Embedding & Temporal Mining + PPAL Queue', file: 'm31_core/embedding_mining.py · mining_queue.py · temporal_mining.py',
      role: 'Lọc trùng dHash, đo novelty, bắt lỗi chuỗi frame video và xếp hạng Active Learning (đã vá nghịch lý C(x) theo PPAL).', io: 'Ảnh / Video → embedding, slice, hàng đợi ưu tiên',
      params: 'dHash64 + HSV/Lab + Sobel (~2 ms/ảnh CPU) · tùy chọn CLIP/DINOv2 · Expected Errors Captured (PPAL CVPR 2023)', metrics: ['~2 ms/ảnh CPU', 'PPAL CVPR 2023'], status: ['ok', 'Tích hợp v2.23'] },
  ];
  const GROUPS = [['all', 'Tất cả'], ['det', 'Detector'], ['core', 'M31 Core'], ['off', 'Offline'], ['ext', 'Mở rộng']];
  function buildModels() {
    const host = $('models'); if (!host) return;
    host.innerHTML = MODELS.map((m) => `
      <article class="card model g-${m.g}" data-g="${m.g}">
        <div class="model-h"><span class="grp">${esc(m.grp)}</span><h3>${esc(m.name)}</h3><span class="file">${esc(m.file)}</span></div>
        <div class="model-b">
          <span class="status-tag ${m.status[0]}">${esc(m.status[1])}</span>
          <div class="row"><span>Vai trò</span><div>${esc(m.role)}</div></div>
          <div class="row"><span>Vào → ra</span><div>${esc(m.io)}</div></div>
          <div class="row"><span>Thông số</span><div>${esc(m.params)}</div></div>
          <div class="metrics">${m.metrics.map((x) => `<i>${esc(x)}</i>`).join('')}</div>
        </div>
      </article>`).join('');
    const f = $('model-filter');
    f.innerHTML = GROUPS.map(([k, v], i) => `<button data-g="${k}" class="${i ? '' : 'is-active'}">${v} <small>(${k === 'all' ? MODELS.length : MODELS.filter((m) => m.g === k).length})</small></button>`).join('');
    f.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      f.querySelectorAll('button').forEach((x) => x.classList.toggle('is-active', x === b));
      host.querySelectorAll('.model').forEach((m) => { m.hidden = b.dataset.g !== 'all' && m.dataset.g !== b.dataset.g; });
    });
  }

  buildSys();
  buildModels();
})();
