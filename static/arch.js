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
      k: 'Trạm 0 · Đầu vào & Profile', t: 'Job CVAT → /m31/ace/evaluations',
      items: ['Widget đọc <code>/api/jobs/{id}/data/meta</code> lấy danh sách frame rồi gọi <b>Đánh giá cả Job</b> hoặc <b>Đánh giá ảnh hiện tại</b>.',
        'Chọn profile <code>bdd10_round5</code> (bundle S1 round5 + CLC + policy <code>9630a97df923</code>) hoặc nhập file <code>scores.jsonl</code>.',
        '<b>Zero-GT Guard</b>: tuyệt đối không đọc GT của ảnh chưa gán nhãn hay GT Test khi chạy.'],
      o: 'Ra: eval_id (chạy nền, dừng & resume được) → Kiểm tra tương thích',
    },
    detector: {
      k: 'Trạm 1 · Bundle S1 & Kiểm danh', t: 'Lock v2 & Identity Check (d960481)',
      items: ['<code>check_identity</code>: từ chối S1 có round/checkpoint khác CLC hoặc policy, và S1 trộn lẫn round/checkpoint/run.',
        'Server kiểm SHA weights, class mapping và feature mode trước khi chấm (trả <code>409 ACE_INCOMPATIBLE_INPUTS</code> nếu lệch).',
        'Khóa box cố định là <code>(image_id, box_id)</code> — không dùng chỉ số mảng; trùng <code>box_id</code> trong 1 ảnh là lỗi.'],
      o: 'Ra: bản ghi S1 đã xác minh → CLC Scorer',
    },
    guards: {
      k: 'Trạm 2 · Cổng đồng bộ CVAT', t: 'cvat-sync · Ánh xạ 1-1 & Digest',
      items: ['Ánh xạ box ↔ shape CVAT <b>một-một</b>: cùng nhãn, lệch tọa độ <code>≤ 1 px</code>; mơ hồ (<code>ambiguous</code>) thì chặn ghi.',
        'So <b>digest nội dung</b> (shapes/tracks/tags) thay cho <code>version</code> vì CVAT 2.74.1 luôn trả <code>version = 0</code>.',
        'Truy vết <code>_restored_ids</code> bắc cầu: shape hoàn tác không bị đếm nhầm là “thêm mới”.'],
      o: 'Ra: cvat.state (mapped / unmapped / ambiguous / edited / deleted)',
    },
    estimator: {
      k: 'Trạm 3 · Bộ chấm CLC', t: 'score_record → p_tp & điểm /100',
      items: ['<code>p_tp</code> ước lượng xác suất box là TP (IoU ≥ 0,5, cùng lớp), ở trạng thái <code>uncalibrated</code>.',
        'Điểm hiển thị từng box = <code>round(p_tp × 100)</code>; “Chưa có điểm” luôn kèm lý do và <b>không bao giờ hiện thành 0</b>.',
        '<code>effort_score</code> (= expected_fp) là điểm <b>xếp hạng</b> hàng đợi, <code>effort_validated = false</code>.'],
      o: 'Ra: p_tp, score_100, effort_score, quality_score',
    },
    conformal: {
      k: 'Trạm 4 · Gợi ý & Chính sách ACE', t: 'Policy 9630a97df923 & 4+1 Gợi ý',
      items: ['Ngưỡng policy khóa: <code>t50 = 2.5078</code>, <code>t85 = 4.346</code>, <code>t_fp = 0.5</code>, <code>t_dup = 0.8</code>, <code>t_cc = 0.8</code>, <code>t_ar = 2.5</code>.',
        '4 gợi ý box kèm bằng chứng tiếng Việt: <code>suspected_spurious</code>, <code>suspected_duplicate</code>, <code>class_conflict</code>, <code>localization_mismatch</code>.',
        'Gợi ý vùng <code>suspected_missed</code> cảnh báo xem toàn ảnh khi <code>no_detection</code>.'],
      o: 'Ra: priority.level + hints[] + evidence.text',
    },
    router: {
      k: 'Trạm 5 · Phân tuyến Review', t: 'Full / Hybrid / Manual (luôn review)',
      items: ['<b>Full-assisted</b> (Kiểm tra nhanh): rủi ro thấp dưới ngưỡng <code>t50</code> — vẫn giữ quyết định <code>review</code>.',
        '<b>Hybrid-assisted</b> (Kiểm tra tập trung): nằm giữa <code>t50</code> và <code>t85</code>, tập trung box có cờ ưu tiên.',
        '<b>Manual</b> (Kiểm tra đầy đủ/thủ công): rủi ro cao trên <code>t85</code> hoặc <code>no_detection</code>.',
        '<b>Nguyên tắc bắt buộc</b>: không bao giờ tự bỏ qua ảnh; review phải do người dùng xác nhận (<code>confirmed_by_user: true</code>).'],
      o: 'Ra: hàng đợi ưu tiên (sort risk|effort|quality|frame) → Widget CVAT',
    },
    full: { k: 'Tuyến Full-assisted', t: 'Kiểm tra nhanh (vẫn review)', items: ['Tổng rủi ro thấp dưới t50 = 2.51.', 'Annotator duyệt nhanh trên canvas SVG rồi bấm “Xác nhận đã review”.'], o: 'Nhanh nhất nhưng không tự bỏ qua ảnh' },
    hybrid: { k: 'Tuyến Hybrid-assisted', t: 'Kiểm tra tập trung', items: ['Rủi ro trong khoảng t50..t85 (2.51–4.35).', 'Ưu tiên kiểm tra box cam (p_tp < t_fp) và vàng (có gợi ý bằng chứng).'], o: 'Tập trung đúng chỗ nghi lỗi' },
    manual: { k: 'Tuyến Manual', t: 'Kiểm tra đầy đủ / thủ công', items: ['Rủi ro cao vượt t85 = 4.35 hoặc ảnh không có detection (cảnh báo bỏ sót toàn ảnh).', 'Cần rà soát kỹ toàn khung hình trên CVAT.'], o: 'An toàn tối đa cho ca khó / đêm mưa' },
    cvat: {
      k: 'Đích · Widget CVAT (Mục 2)', t: 'Canvas SVG · Xóa có kiểm soát · Hoàn tác',
      items: ['Canvas SVG liên kết 2 chiều với Redux CVAT (<code>ACTIVATE_OBJECT</code>) và xem đối chiếu <b>Trước sửa</b>.',
        'Xóa/hoàn tác gửi <b>shape đầy đủ</b> (<code>PATCH ?action=delete|create</code>), nhật ký 11 pha + xác minh GET, không tự gửi lại PATCH.',
        'Lưu phiên tại <code>runs/ace_review/&lt;eval_id&gt;/</code>; xuất 5 định dạng CSV / JSONL / Markdown.'],
      o: '24/24 test ACE service · 235 pytest · 61/61 bước harness trình duyệt',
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
     (2) KIẾN TRÚC TỔNG THỂ (bản 55d4177 — ACE Review trong Widget CVAT)
     ================================================================= */
  const SYS = {
    main: [
      { cls: 'l-ui', h: 'Widget CVAT (3 mục)', code: 'web_client/src/*.part → bundle', nodes: [
        { id: 'cvat', b: 'CVAT 2.74.1 (REST + Redux)', s: 'GET meta/annotations · PATCH delete|create · ACTIVATE_OBJECT' },
        { id: 'widget', b: 'Mục 2: ACE Review UI', s: 'ui/ace-review.js.part · hàng đợi · canvas SVG · 8 trạng thái box' },
        { id: 'delundo', b: 'Xóa có kiểm soát & Hoàn tác', s: 'digest nội dung · shape đầy đủ · op_journal 11 pha · GET verify' },
      ] },
      { cls: 'l-api', h: 'ACE Review HTTP API', code: 'autocvat/api/routes/ace_review.py', nodes: [
        { id: 'routes', b: '16 endpoint /m31/ace/*', s: 'profiles · evaluations · queue · images · review · events · sync' },
        { id: 'errcontract', b: 'Error Contract tiếng Việt', s: '{error_code, message} · 409 khi lệch input / box / op' },
        { id: 'scoredet', b: 'POST /score-detector', s: 'chấm prediction mới từ /predict (hoặc lý do Chưa có điểm)' },
      ] },
      { cls: 'l-det', h: 'ACE Review Service', code: 'autocvat/services/ace_review.py', nodes: [
        { id: 'runtime', b: 'Runtime(profile)', s: 'bdd10_round5 · check_compatibility (409 nếu lệch SHA)' },
        { id: 'runner', b: 'Store & Job Thread nền', s: 'create · run · resume · stop · import · runs/ace_review/' },
        { id: 'sync', b: 'cvat_sync & _restored_ids', s: 'ánh xạ 1-1 ≤ 1 px · diff_frame · truy vết hoàn tác' },
      ] },
      { cls: 'l-core', h: 'PAL / ACE Core (giữ nguyên thuật toán, siết lock d960481)', code: 'm31_core/ · tools/', nodes: [
        { id: 'identity', b: 'check_identity & Lock v2', s: 'chặn GT · chặn trộn round/checkpoint/run · link_errors()' },
        { id: 'scorer', b: 'score_record (CLC)', s: 'p_tp uncalibrated → score_100 · effort_score (xếp hạng)' },
        { id: 'hints', b: 'ace_block & review_hints', s: 'policy 9630a97df923 · t50=2.51 · t85=4.35 · t_fp=0.5' },
      ] },
      { cls: 'l-out', h: 'Đầu ra & Xuất báo cáo', code: 'runs/ace_review/<eval_id>/', nodes: [
        { id: 'out-queue', b: 'Hàng đợi & Chi tiết ảnh', s: '5 mức ưu tiên · 4+1 gợi ý tiếng Việt kèm bằng chứng' },
        { id: 'out-work', b: 'Nhật ký & Báo cáo nhãn', s: 'observed_ops vs widget_actions · no_gt_hints + Calib/Test' },
        { id: 'out-export', b: 'Xuất 5 định dạng file', s: 'pre JSONL/CSV · events JSONL · post JSONL · report MD' },
      ] },
    ],
    side: { h: 'Cấu hình, Demo & Kiểm thử (55d4177)', nodes: [
      { id: 'profiles', b: 'configs/ace_profiles.json', s: 'bdd10_round5: S1 round5 + CLC + policy + báo cáo tổng' },
      { id: 'acelock', b: 'tools/ace_lock.py (Lock v2)', s: 'khóa chéo S1 ↔ CLC ↔ policy ↔ Test lock S3' },
      { id: 'demo', b: 'tools/prepare_review_demo.py', s: 'tạo bộ demo CVAT 40 ảnh, 618 box → runs/ace_demo' },
      { id: 'pytest', b: 'tests/test_ace_review_service.py', s: '24/24 PASS · 235 toàn bộ tests/' },
      { id: 'harness', b: 'Harness trình duyệt & Bundle', s: '61/61 bước CVAT 2.74.1 · propagate_bundle.py --check PASS' },
    ] },
    ext: { h: 'Trạng thái trình duyệt & Giới hạn', nodes: [
      { id: 'storage', b: '4 khóa lưu trình duyệt', s: 'session_v1 · sync_digest_v1 · op_journal_v1 · delete_undo_v1' },
      { id: 'journal', b: 'Nhật ký thao tác 11 pha', s: 'pending → written → verified → logged → done' },
      { id: 'context', b: 'cvat/context + annotations.part', s: 'annotationDigest · shapeContentKey · shapeRestorePayload' },
      { id: 'limits', b: 'Giới hạn đã ghi nhận', s: 'chưa UAT CVAT thật · /predict thiếu pre_nms_count · 127.0.0.1' },
    ] },
  };
  const SYS_INFO = {
    cvat: ['Widget CVAT', 'CVAT 2.74.1 (REST + Redux)', { 'REST': 'GET /api/jobs/{id}, /labels, /data/meta, /annotations/ và PATCH ?action=delete|create với shape đầy đủ.', 'Lưu ý CVAT 2.74.1': 'Luôn trả version = 0 → widget chuyển sang so digest nội dung (shapes/tracks/tags) để phát hiện xung đột.', 'Redux': 'Đọc frame hiện tại và dispatch ACTIVATE_OBJECT để liên kết hai chiều giữa canvas SVG và object trên CVAT.' }],
    widget: ['Widget CVAT', 'Mục 2: Đánh giá pre-label & review (ACE)', { '3 mục widget': '1. Pre-label BBox · 2. Đánh giá pre-label & review (ACE) · 3. Xem kết quả PAL cũ (S2).', 'Tính năng': 'Hàng đợi phân trang/lọc/sắp xếp, canvas SVG zoom & chế độ “Trước sửa”, điểm /100, 5 mức ưu tiên, 8 trạng thái box.', 'Build': 'Nguồn web_client/src/ui/ace-review.js.part (~1100 dòng), đóng gói bằng tools/propagate_bundle.py (hash 7344d474…).' }],
    delundo: ['Widget CVAT', 'Xóa có kiểm soát & Hoàn tác đầy đủ (55d4177)', { 'Xóa an toàn': 'Chia 3 nhóm (mapped / unmapped / chặn) → hộp xác nhận → kiểm tra đã lưu + digest → ghi op_journal → PATCH delete với shape đầy đủ → GET xác minh.', 'Hoàn tác': 'PATCH ?action=create bỏ id → đọc lại ghép id cũ→mới theo nội dung (đúng 1 bản) → gửi widget_undo_delete + cvat-sync after_undo.', 'Chống trùng': 'Khi nhật ký còn pha “mở”, chặn ghi mới và hiện nút “Kiểm tra lại thao tác dang dở” (không gửi lại PATCH).' }],
    routes: ['ACE API', '16 endpoint /m31/ace/*', { 'Đánh giá': 'GET /profiles · POST/GET /evaluations · POST /import · POST /{id}/resume · /{id}/stop.', 'Review & Sync': 'GET /{id}/queue · GET /{id}/images/{image_id} · POST /{id}/review · POST /{id}/events · POST /{id}/cvat-sync.', 'Báo cáo': 'GET /{id}/work · GET /{id}/report · GET /{id}/export · POST /score-detector.' }],
    errcontract: ['ACE API', 'Error Contract chuẩn hóa', { 'Định dạng': 'HTTP status + {"detail": {"error_code": "...", "message": "..."}} bằng tiếng Việt hiện thẳng lên UI.', 'Nhóm mã lỗi': 'ACE_INCOMPATIBLE_INPUTS (409), ACE_INPUTS_CHANGED, ACE_BOX_DELETED (409), ACE_BOX_ON_CVAT (409), ACE_OP_CONFLICT (409), ACE_CONFIRM_REQUIRED.' }],
    scoredet: ['ACE API', 'POST /m31/ace/score-detector', { 'Vai trò': 'Gọi ngay sau /predict trong controller.js.part để hiện điểm ACE hoặc lý do “Chưa có điểm”.', 'Hiện trạng': 'Prediction mới từ /predict hiện trả unavailable (“Chưa có điểm”) vì detector chưa xuất pre_nms_count cho CLC count_conf.' }],
    runtime: ['ACE Service', 'Runtime(profile) — bdd10_round5', { 'Đầu vào': 'Bundle S1 runs/pal_v223_archive/round5/p1 + CLC runs/ace/clc_params.json + policy runs/ace_v2/effort_policy.json.', 'Kiểm tương thích': 'check_compatibility kiểm SHA weights, class mapping, feature mode, round/checkpoint trước khi chấm (409 nếu lệch).' }],
    runner: ['ACE Service', 'Store & Job Runner nền (~1300 dòng)', { 'Chạy nền': 'POST /evaluations trả eval_id ngay; thread nền chấm từng ảnh, hỗ trợ stop → interrupted và resume bỏ qua ảnh đã chấm.', 'Lưu trữ': 'Mỗi lần đánh giá lưu trong runs/ace_review/<eval_id>/ (7 file: request, provenance, status, results, review, events, cvat.jsonl).' }],
    sync: ['ACE Service', 'cvat_sync(map_frame, diff_frame)', { 'Ánh xạ 1-1': 'Ghép box ↔ shape CVAT theo cùng nhãn, lệch ≤ 1 px; nhiều ứng viên → ambiguous (chặn ghi).', 'Hoàn tác': '_restored_ids truy vết bắc cầu về id gốc để shape khôi phục quay lại trạng thái mapped và không bị đếm là “add”.' }],
    identity: ['PAL/ACE Core', 'check_identity & Lock v2 (d960481)', { 'S1 Identity': 'Từ chối GT trước tiên; từ chối S1 khác round/checkpoint với CLC/policy hoặc trộn lẫn nhiều round/checkpoint/run.', 'Box key': 'Ghép op matcher và gợi ý theo (image_id, box_id) thay cho chỉ số mảng; trùng box_id trong một ảnh là lỗi.' }],
    scorer: ['PAL/ACE Core', 'score_record (CLC) — không đổi thuật toán', { 'Điểm box': 'p_tp ước lượng xác suất box là TP (IoU ≥ 0.5, cùng lớp), trạng thái uncalibrated; score_100 = round(p_tp × 100).', 'Điểm ảnh': 'effort_score (= expected_fp) chỉ dùng xếp hạng hàng đợi (effort_validated = false); “Chưa có điểm” không bao giờ hiện thành 0.' }],
    hints: ['PAL/ACE Core', 'ace_block & review_hints', { 'Policy khóa': '9630a97df923 · t50 = 2.5078 · t85 = 4.346 · t_fp = 0.5 · t_dup = 0.8 · t_cc = 0.8 · t_ar = 2.5 · edge_p_tp = 0.7.', 'Gợi ý': '4 loại gợi ý box (spurious, duplicate, class_conflict, localization_mismatch) kèm bằng chứng + gợi ý vùng suspected_missed.' }],
    'out-queue': ['Đầu ra', 'Hàng đợi & Chi tiết ảnh', { 'Hàng đợi': 'Phân trang (≤200, mặc định 25), sắp xếp risk|effort|quality|frame, lọc theo lớp/gợi ý/tuyến/review/trạng thái chấm.', 'Chi tiết': 'Nhãn tiếng Việt sẵn từ server (route.label, priority.label, hints[].label, evidence.text, suggested_check), có n_boxes_removed & stale.' }],
    'out-work': ['Đầu ra', 'Nhật ký thao tác & Báo cáo nhãn', { 'Nhật ký (work)': 'Tách observed_ops (delete/add/relabel/geometry/attributes thật so với baseline) với widget_actions và thời gian review (trần nghỉ 120 s).', 'Báo cáo (report)': 'no_gt_hints theo từng lớp (low_evidence khi n < 30) + đối chiếu file báo cáo tổng hợp Calib (500 ảnh) & Test độc lập.' }],
    'out-export': ['Đầu ra', 'Xuất 5 định dạng (GET /export)', { 'Trước sửa': 'pre/jsonl (nguyên results.jsonl bất biến) và pre/csv (mỗi box một dòng, ảnh không có box vẫn có 1 dòng).', 'Sau sửa & Báo cáo': 'events/jsonl (sự kiện + ảnh chụp CVAT), post/jsonl (trạng thái sau sửa & quyết định review), report/md (Markdown).' }],
    profiles: ['Cấu hình', 'configs/ace_profiles.json', { 'Profile': 'bdd10_round5 — trỏ tới bundle S1 round5, CLC params, policy effort_policy.json và gt_reports tổng hợp Calib/Test (không đọc GT ảnh).' }],
    acelock: ['Pipeline ACE', 'tools/ace_lock.py (Lock v2)', { 'Kiểm chéo': 'link_errors() kiểm scores/baseline trỏ đúng S1/CLC/policy đã khóa; kiểm inputs.json, B_full Calib, báo cáo Pool và Test lock S3 trước khi mở GT.' }],
    demo: ['Công cụ', 'tools/prepare_review_demo.py', { 'Đầu ra': 'Tạo bộ demo CVAT từ ảnh Pool: XML CVAT 1.1, labels.json, demo_manifest.json → runs/ace_demo (40 ảnh, 618 box).' }],
    pytest: ['Kiểm thử', 'Pytest tại 55d4177', { 'ACE service/API': 'tests/test_ace_review_service.py: 24/24 đạt.', 'Toàn bộ tests/': '235 đạt; 19 lỗi & 7 lỗi thu thập trùng bản cũ (cần server/Node/dữ liệu ngoài), không có lỗi hồi quy mới.' }],
    harness: ['Kiểm thử', 'Harness trình duyệt & Bundle check', { 'Harness': 'runs/ace_widget_harness/single.html (bundle thật + mock CVAT 2.74.1 version=0, từ chối delete thiếu shape với 400): 61/61 bước đạt.', 'Bundle': 'tests/contract/bbox_widget.cjs đạt qua shim trình duyệt; tools/propagate_bundle.py --check PASS.' }],
    storage: ['Trình duyệt', '4 khóa localStorage / sessionStorage', { 'localStorage': 'autocvat_ace_session_v1: nhớ lần đánh giá, Job, ảnh đang mở, trang và bộ lọc sau khi F5.', 'sessionStorage': 'sync_digest_v1 (digest lần đồng bộ gần nhất), op_journal_v1 (nhật ký thao tác), delete_undo_v1 (ngăn xếp hoàn tác).' }],
    journal: ['An toàn ghi', 'Nhật ký thao tác 11 pha', { 'Pha “mở” (chặn ghi mới)': 'pending · unknown · written · unverified · verify_failed · verified · log_failed · logged · sync_failed.', 'Pha “đóng”': 'failed (làm lại được) và done (chỉ done mới báo thành công). Nút “Kiểm tra lại thao tác dang dở” chạy tiếp mà không gửi lại PATCH.' }],
    context: ['Widget Core', 'cvat/context.js.part & annotations.js.part', { 'Bổ sung': 'cvatJson có timeout 30 s + chi tiết lỗi HTTP; thêm annotationDigest, shapeContentKey, shapeMatchKey, shapeRestorePayload.', 'Hoàn tác BBox': 'Hoàn tác “Thêm BBox” cũng chuyển sang gửi shape đầy đủ và so digest nội dung thay vì version.' }],
    limits: ['Giới hạn', 'Các hạng mục còn lại sau 55d4177', { 'CVAT thật': 'Chưa nghiệm thu trên CVAT thật luồng xóa/hoàn tác, chuyển frame React, chọn object Redux (checklist ở docs/ACE_xoa_hoan_tac_ban_giao.md).', 'Khác': '/predict chưa có pre_nms_count nên hiện “Chưa có điểm”; box sửa tay chưa chấm lại; kiểm digest phía client; API chỉ chạy 127.0.0.1.' }],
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
     (3) CHI TIẾT MÔ HÌNH & THÀNH PHẦN (tại 55d4177)
     ================================================================= */
  const MODELS = [
    { g: 'core', grp: 'Widget CVAT · 3aae77c', name: 'Mục 2: ACE Review UI & Canvas SVG', file: 'web_client/src/ui/ace-review.js.part · layout.js.part',
      role: 'Đưa toàn bộ quy trình đánh giá ACE vào Widget CVAT: hàng đợi ưu tiên, chi tiết ảnh, canvas SVG liên kết hai chiều Redux CVAT, xem “Trước sửa”, báo cáo & xuất file.',
      io: 'Job CVAT + /m31/ace/* → Hàng đợi, 5 mức ưu tiên, 8 trạng thái box, quyết định review',
      params: 'Nhớ phiên qua localStorage (session_v1) · đếm thời gian review (trần nghỉ 120 s) · build chuẩn từ .part (bundle hash 7344d474…)',
      metrics: ['3 mục Widget', 'Canvas ↔ Redux', '61/61 harness'], status: ['ok', 'Đã tích hợp (3aae77c)'] },
    { g: 'core', grp: 'An toàn ghi CVAT · 55d4177', name: 'Xóa có kiểm soát, Digest Nội dung & Hoàn tác', file: 'web_client/src/cvat/context.js.part · annotations.js.part',
      role: 'Xóa an toàn các box đã chọn trên CVAT 2.74.1 (luôn trả version = 0) và hoàn tác đầy đủ không bị tính nhầm là thêm mới.',
      io: 'Box mapped → hộp xác nhận → op_journal 11 pha → PATCH shape đầy đủ → GET xác minh → Undo',
      params: 'So digest nội dung (shapes/tracks/tags) · timeout 30 s · chống gửi lại PATCH · _restored_ids truy vết bắc cầu về id gốc',
      metrics: ['Digest nội dung', '11 pha op_journal', 'GET verify'], status: ['ok', 'Đã hoàn thiện (55d4177)'] },
    { g: 'core', grp: 'Server API · 3aae77c', name: 'ACE Review Service & 16 Endpoint /m31/ace/*', file: 'autocvat/services/ace_review.py · api/routes/ace_review.py',
      role: 'Chạy đánh giá cả Job hoặc từng ảnh ở thread nền, dừng/resume, đồng bộ cvat-sync, lưu phiên tại runs/ace_review/<eval_id>/ và xuất 5 định dạng báo cáo.',
      io: 'Profile bdd10_round5 + frames CVAT → queue · image_detail · work · report · export',
      params: 'Error contract {error_code, message} tiếng Việt · 409 khi lệch input/box/op · chống trùng op_id trong events.jsonl',
      metrics: ['16 endpoint', '24/24 unit test', '5 định dạng xuất'], status: ['ok', '24/24 PASS (55d4177)'] },
    { g: 'det', grp: 'Pipeline ACE · d960481', name: 'Identity Guard, Lock v2 & Khóa (image_id, box_id)', file: 'tools/pal_score.py · tools/ace_lock.py · m31_core/ace/common.py',
      role: 'Siết chặt tính toàn vẹn đầu vào: chặn GT trước tiên, chặn S1 trộn round/checkpoint/run, kiểm liên kết lock v2 và ghép box theo (image_id, box_id).',
      io: 'S1 predictions.jsonl + CLC + Policy → xác minh định danh & liên kết lock trước khi chấm',
      params: 'link_errors() kiểm khớp S1/CLC/policy/inputs.json/Test lock S3 · trùng box_id trong 1 ảnh là lỗi · giữ nguyên kết quả từng byte',
      metrics: ['Lock v2', 'Zero-GT Guard', 'Khóa (img, box)'], status: ['ok', 'Đã khóa (d960481)'] },
    { g: 'det', grp: 'Lõi chấm · không đổi', name: 'Bộ chấm CLC & Policy 9630a97df923', file: 'm31_core/pal/scoring.py · m31_core/ace/review_hints.py',
      role: 'Tính p_tp (uncalibrated) → điểm box /100, effort_score (xếp hạng, effort_validated=false), 4 gợi ý box tiếng Việt kèm bằng chứng và gợi ý vùng suspected_missed.',
      io: 'S1 record → p_tp, score_100, route_proxy (Full/Hybrid/Manual — luôn review), hints[]',
      params: 't50 = 2.5078 · t85 = 4.346 · t_fp = 0.5 · t_dup = 0.8 · t_cc = 0.8 · t_ar = 2.5 · edge_p_tp = 0.7 · “Chưa có điểm” không bao giờ = 0',
      metrics: ['Policy 9630a97df923', 'p_tp uncalibrated', 'Luôn review'], status: ['ok', 'Khóa nguyên bản'] },
    { g: 'off', grp: 'Báo cáo & Xuất · 3aae77c', name: 'Nhật ký thao tác (work) & Báo cáo nhãn (report)', file: 'autocvat/services/ace_review.py (work_log · label_report · export)',
      role: 'Phân tách thao tác thật quan sát được trên CVAT (observed_ops) với widget_actions; tổng hợp tỷ lệ gợi ý theo lớp và đối chiếu báo cáo Calib/Test sẵn có.',
      io: 'cvat.jsonl + events.jsonl + results.jsonl → work · report (no_gt_hints + Calib 500/Test) · 5 file xuất',
      params: 'results.jsonl bất biến (“Trước sửa”) · low_evidence khi n < 30 · xuất pre CSV/JSONL, events JSONL, post JSONL, report MD',
      metrics: ['5 file xuất', 'Calib 500 + Test', 'results bất biến'], status: ['ok', 'Đã tích hợp'] },
    { g: 'off', grp: 'Demo & Kiểm thử · 55d4177', name: 'Demo CVAT, Pytest & Harness Trình duyệt', file: 'tools/prepare_review_demo.py · tests/test_ace_review_service.py',
      role: 'Tạo bộ demo CVAT từ ảnh Pool (XML 1.1 + labels.json) và kiểm thử tự động toàn chuỗi API + bundle widget theo hành vi CVAT 2.74.1.',
      io: 'Pool BDD100K → runs/ace_demo (40 ảnh, 618 box) · 235 pytest · 61 bước harness',
      params: 'Mock CVAT trả version=0 và HTTP 400 nếu xóa thiếu shape · propagate_bundle.py --check PASS',
      metrics: ['40 ảnh · 618 box', '235 pytest', '61/61 bước'], status: ['ok', 'PASS tại 55d4177'] },
    { g: 'ext', grp: 'Việc còn lại · UAT', name: 'Nghiệm thu trên CVAT thật & Pre-NMS /predict', file: 'docs/ACE_xoa_hoan_tac_ban_giao.md · docs/ACE_review_huong_dan_demo.md',
      role: 'Nghiệm thu xóa/hoàn tác, chuyển frame React, chọn object Redux trên Job demo CVAT thật (không dùng Job 46); bổ sung pre_nms_count để chấm prediction từ /predict.',
      io: 'Checklist mục 5 → nghiệm thu CVAT thật · P1 pre-NMS → chấm điểm live /predict',
      params: 'Box đã sửa tay chưa chấm lại · op_journal lưu sessionStorage (đóng tab mất, bản xác minh còn ở events.jsonl) · API chạy 127.0.0.1',
      metrics: ['Chờ UAT CVAT thật', 'Thiếu pre_nms_count', '127.0.0.1 only'], status: ['wait', 'Việc tiếp theo'] },
  ];
  const GROUPS = [['all', 'Tất cả'], ['core', 'Widget & API'], ['det', 'Lõi ACE & Lock'], ['off', 'Báo cáo & Test'], ['ext', 'Việc còn lại']];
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
