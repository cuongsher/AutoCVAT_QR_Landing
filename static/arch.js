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
      k: 'Trạm 0 · Đầu vào & Split S3', t: 'Ảnh BDD100K + Cổng chống Leakage',
      items: ['Chia nhóm theo <code>videoName</code> / <code>infer_session_group</code> + gộp ảnh gần trùng <code>dHash Hamming ≤ 6</code>.',
        'Pool <b>10.000 ảnh BDD train</b> · Calib chọn ngưỡng · Test <b>1.000 ảnh BDD val</b> khóa <code>test.lock.json</code> (SHA-256).',
        'Chạy bắt buộc <code>check_grouped_split_leakage</code> ở mọi script; lỗi thì dừng.'],
      o: 'Ra: split_manifest.jsonl (S3) → YOLO11s Inference',
    },
    detector: {
      k: 'Trạm 1 · Detector & Pre-NMS (P1)', t: 'YOLO11s COCO + pre_nms_count (S1)',
      items: ['Dùng <b>YOLO11s pretrained COCO</b> fine-tune trên pool BDD train (không dùng <code>bdd10_best.pt</code> cho thí nghiệm — Q5).',
        '<code>prenms.py</code>: lọc <code>conf ≥ 0.3</code>, lấy top-1000 box trước NMS, gán cùng lớp IoU ≥ 0.5 để đếm <code>pre_nms_count</code> (dự phòng <code>iou=0.99</code>).',
        '<code>embed.py</code>: trích vector 768 chiều từ <b>Google ViT</b> (<code>google/vit-base-patch16-224</code>) → S4.'],
      o: 'Ra: S1 (xyxy, class, conf, pre_nms_count) + S4 (ViT embeddings)',
    },
    guards: {
      k: 'Trạm 2 · Cổng TP/FP & CLC (P3)', t: 'CLC từng lớp (3 tham số) → p_tp',
      items: ['Trên tập đã gán nhãn <code>L</code>: ghép GT cùng lớp IoU ≥ 0.5 để tạo nhãn TP/FP.',
        'Mỗi lớp 1 <code>LogisticRegression</code> (3 tham số) trên <code>[log1p(pre_nms_count), conf]</code> chuẩn hóa z-score.',
        'Fallback sang CLC chung khi lớp có &lt; 20 detection hoặc &lt; 5 mẫu ở một nhãn (tránh overfit lớp hiếm).'],
      o: 'Ra: p_tp từng box + hệ số β (vẽ Fig. 2)',
    },
    estimator: {
      k: 'Trạm 3 · LIUS & Class Budget', t: 'Độ bất định (Difficulty) & Lớp hiếm',
      items: ['<code>LIUS = −[p·log p + (1−p)·log(1−p)]</code>: box nằm sát ranh giới TP/FP cho LIUS cao nhất → <b>difficulty</b>.',
        '<b>Class budget</b>: <code>r_c = 1 − 0.5·(n_c,l/N_l + n_c,u/N_u)</code> và <code>b_c = min(n_c,u, b·r_c/Σr)</code> ưu tiên lớp hiếm.',
        'Mỗi lớp lấy top <code>2·b_c</code> ứng viên đưa sang GUIDE.'],
      o: 'Ra: LIUS từng box + ngân sách lớp b_c',
    },
    conformal: {
      k: 'Trạm 4 · GUIDE (CWIE · RCDI · RCSP)', t: 'Tín hiệu mức ảnh & Bỏ K=10 cụm',
      items: ['<b>CWIE</b>: tổng entropy nhị phân có trọng số <code>r_c</code> (min-max về [0,1]).',
        '<b>RCDI</b>: tổng <code>r_c</code> các lớp duy nhất trong ảnh → <b>relevance</b>.',
        '<b>RCSP</b>: phạt cosine similarity ViT với các ứng viên xếp hạng cao hơn → <b>novelty</b> (thay hoàn toàn K=10 cụm tùy ý).'],
      o: 'Ra: Score(I) = 0.9·LIUS + 0.02·RCSP + 0.04·(CWIE + RCDI)',
    },
    router: {
      k: 'Trạm 5 · Tách 2 đầu ra (S2)', t: 'Priority (AL) tách bạch Effort (CVAT)',
      items: ['<b>Nhóm chọn ảnh (AL)</b>: <code>difficulty</code>, <code>novelty</code>, <code>relevance</code>, <code>pal_score</code>, <code>priority_level</code> (phân vị 50% / 85% trên Calib).',
        '<b>Nhóm công sửa (CVAT)</b>: <code>quality_score</code> (= 100·mean <code>p_tp</code>, 0 box → <code>null</code>), <code>expected_fp</code>, <code>effort_proxy</code>.',
        '<code>effort_level</code> chỉ bật khi <b>Spearman ρ ≥ 0.5, p &lt; 0.01</b> so với <code>B_full</code> (Q11). <b>Không bao giờ tự skip ảnh</b>.'],
      o: 'Ra: decision (review / train) + S2 JSON → CVAT & AL Loop',
    },
    full: { k: 'Nhánh Priority Low', t: 'Mức ưu tiên thấp (vẫn review)', items: ['pal_score dưới phân vị 50% trên Calib.', 'Không tự động skip vì entropy thấp xảy ra cả khi p_tp ≈ 1 lẫn p_tp ≈ 0.'], o: 'Mặc định review · an toàn' },
    hybrid: { k: 'Nhánh Priority Medium', t: 'Cần review / cân nhắc', items: ['pal_score trong phân vị 50–85% hoặc effort_proxy medium.', 'Hiển thị 3 thanh difficulty / novelty / relevance trong Widget CVAT.'], o: 'Ưu tiên kiểm tra theo quality_score' },
    manual: { k: 'Nhánh Priority High / 0-box', t: 'Đáng đưa vào Train + Review', items: ['pal_score ≥ phân vị 85% (decision: train + review) hoặc ảnh không có detection (quality_score = null).', 'Trọng tâm báo cáo: ô yếu pedestrian × night (Q13).'], o: 'Chọn vào vòng AL tiếp theo (+250 ảnh)' },
    cvat: {
      k: 'Đích · CVAT & Kiểm chứng (P5)', t: '/m31/pal/score · /select & 3 lớp kiểm chứng',
      items: ['Endpoint <code>/m31/pal/score</code> (biến thể ứng dụng CVAT) &amp; <code>/m31/pal/select</code> (PAL gốc chọn batch).',
        'Kiểm chứng (a) Vòng AL Random/Entropy/PAL (4 vòng, 20 epoch), (b) Brier + biểu đồ hiệu chuẩn + ρ vs <code>B_full</code> (T-04) / OC-cost, (c) Tiêm lỗi 5 loại.',
        'Script <code>eval_v223.py</code> &amp; <code>plot_v223.py</code> tự sinh <code>results.md</code>, Fig. 2 &amp; Fig. 3.'],
      o: 'Hợp đồng S1–S4 cố định · Schema m31.core_output.v2',
    },
  };

  const SCEN = {
    day: { name: 'Ảnh ban ngày rõ (Priority Low)', color: '#ffffff', film: '#22c55e', boxes: 6, preNms: 42, lius: 0.14, guide: 0.18, pal: 0.16, qual: 92, efp: 0.5, route: 'full' },
    hybrid: { name: 'Ảnh giao lộ đông (Priority Medium)', color: '#fff7ed', film: '#f97316', boxes: 9, preNms: 31, lius: 0.48, guide: 0.52, pal: 0.49, qual: 74, efp: 2.3, route: 'hybrid' },
    night: { name: 'Ảnh pedestrian × night (Priority High)', color: '#1e293b', film: '#ef4444', boxes: 12, preNms: 19, lius: 0.67, guide: 0.84, pal: 0.71, qual: 51, efp: 5.9, route: 'manual' },
  };
  const ROUTE_NAME = { full: 'LOW (Review)', hybrid: 'MEDIUM (Review)', manual: 'HIGH (Train + Review)' };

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
    { id: 'detector', x: 170, y: 228, txt: 'Y11' },
    { id: 'estimator', x: 420, y: 228, txt: 'LIUS' },
    { id: 'conformal', x: 540, y: 228, txt: 'G' },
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
    const ic = (name) => `<svg class="ic"><use href="#ic-${name}"/></svg>`;
    const LABELS = [
      { id: 'input', x: IN_X, y: G - 52, html: `${ic('inbox')} Ảnh Pool (S3)<small>Group Split · dHash ≤ 6</small>` },
      { id: 'detector', x: 170, y: 194, html: '① YOLO11s + Pre-NMS<small>S1 · ViT Embed (S4)</small>' },
      { id: 'guards', x: GATE_X, y: G - 62, html: '② CLC (3 tham số)<small>p_tp · fallback 20/5</small>' },
      { id: 'estimator', x: 420, y: 194, html: '③ LIUS &amp; Budget<small>difficulty · r_c, b_c</small>' },
      { id: 'conformal', x: 540, y: 194, html: '④ GUIDE (d = 0.1)<small>CWIE · RCDI · RCSP</small>' },
      { id: 'router', x: ROUTER_X, y: G - 70, html: '⑤ Tách 2 đầu ra (S2)<small>pal_score · effort_proxy</small>', cls: 'dark' },
      { id: 'full', x: 905, y: G - 118, html: 'LOW<small>vẫn review · không skip</small>', cls: 'full' },
      { id: 'hybrid', x: 880, y: G - 62, html: 'MEDIUM<small>review theo quality</small>', cls: 'hy' },
      { id: 'manual', x: 760, y: G - 4, html: 'HIGH · TRAIN<small>chọn vào vòng AL</small>', cls: 'man' },
      { id: 'cvat', x: CASTLE_X, y: G - 160, html: `${ic('castle')} CVAT &amp; AL<small>/m31/pal/* · 4 vòng</small>` },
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
      const fs = (b.txt.length > 3 ? 5.6 : b.txt.length > 2 ? 6.8 : 9) * scale;
      ctx.fillStyle = '#000'; ctx.font = `900 ${Math.max(6, fs)}px ui-monospace,monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(b.txt, sx(b.x), sy(y + 0.5), 13.5 * scale); ctx.textBaseline = 'alphabetic';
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
      const Q_ = c.q;
      Q_.push({ type: 'rise', dur: 0.5 });
      Q_.push({ type: 'jump', to: IN_X + 30, y1: G, h: 18, dur: 0.45 });
      Q_.push({ type: 'do', fn: () => { sfx.spawn(); showInfo('input', true); log(`<b>#${c.id}</b> ${s.name} vào luồng PAL v2.23 (split sạch S3)…`); } });
      // ① detector + pre-NMS + ViT
      Q_.push({ type: 'walk', to: 170 });
      Q_.push({ type: 'hit', block: 'detector', fn: () => { sfx.block(); showInfo('detector', true); pop(170, 158, `${s.boxes} box · pre-NMS ${s.preNms}`, '#fde68a'); coinAt(170, 212); log(`<b>#${c.id}</b> ① YOLO11s COCO trả <b>${s.boxes} box</b> (tổng <code>pre_nms_count = ${s.preNms}</code>) + Google ViT embedding (S4).`); } });
      // nhảy qua nấm #1
      Q_.push({ type: 'walk', to: 214 });
      Q_.push({ type: 'jump', to: 250, y1: G, h: 24, dur: 0.42 });
      // ② CLC (3 tham số)
      Q_.push({ type: 'walk', to: GATE_X });
      Q_.push({ type: 'scan', dur: 0.8, fn: () => { sfx.scan(s.efp >= 2); showInfo('guards', true); pop(GATE_X, G - 102, `qual ${s.qual} · eFP ${s.efp}`, s.efp >= 4 ? '#fecaca' : s.efp >= 2 ? '#fed7aa' : '#bbf7d0'); log(`<b>#${c.id}</b> ② CLC (3 tham số) chấm <code>p_tp</code> từng box → <code>quality_score = ${s.qual}</code>, <code>expected_fp = ${s.efp}</code>.`); } });
      // ③ LIUS & Class Budget
      Q_.push({ type: 'walk', to: 420 });
      Q_.push({ type: 'hit', block: 'estimator', fn: () => { sfx.block(); showInfo('estimator', true); pop(420, 158, `LIUS = ${s.lius}`); coinAt(420, 212); log(`<b>#${c.id}</b> ③ LIUS đo độ phân vân ranh giới TP/FP: <b>difficulty = ${s.lius}</b> · Class budget ưu tiên lớp hiếm.`); } });
      // nhảy qua nấm #2
      Q_.push({ type: 'walk', to: 462 });
      Q_.push({ type: 'jump', to: 498, y1: G, h: 24, dur: 0.42 });
      // ④ GUIDE (CWIE · RCDI · RCSP)
      Q_.push({ type: 'walk', to: 540 });
      Q_.push({ type: 'hit', block: 'conformal', fn: () => { sfx.block(); showInfo('conformal', true); pop(540, 158, `PAL = ${s.pal}`, '#e9d5ff'); coinAt(540, 212); log(`<b>#${c.id}</b> ④ GUIDE (CWIE · RCDI · RCSP thay K=10) → <code>pal_score = ${s.pal}</code> (0.9·LIUS + 0.02·RCSP + 0.04·(CWIE+RCDI)).`); } });
      // ⑤ Tách 2 đầu ra S2
      Q_.push({ type: 'walk', to: ROUTER_X - 14 });
      Q_.push({ type: 'route', dur: 0.9, fn: () => {
        sfx.route(s.route);
        showInfo('router', true);
        pop(ROUTER_X, G - 108, '→ ' + ROUTE_NAME[s.route], { full: '#bbf7d0', hybrid: '#fed7aa', manual: '#fecaca' }[s.route]);
        const why = s.route === 'full' ? `pal_score ${s.pal} < p50 · vẫn review, không skip` : s.route === 'hybrid' ? `pal_score ${s.pal} (p50–p85) · effort_proxy medium` : `pal_score ${s.pal} ≥ p85 · chọn vào vòng AL tiếp theo`;
        log(`<b>#${c.id}</b> ⑤ Tách 2 đầu ra (S2) → <b>${ROUTE_NAME[s.route]}</b> (${why}).`);
      } });
      // tách luồng bằng bậc thang gạch
      if (s.route === 'manual') {
        Q_.push({ type: 'do', fn: () => { showInfo('manual', true); log(`<b>#${c.id}</b> Nhánh HIGH: đưa vào tập train vòng AL kế tiếp (+250 ảnh) &amp; review kỹ trong CVAT.`); } });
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
        Q_.push({ type: 'do', fn: () => { showInfo(s.route, true); log(`<b>#${c.id}</b> ${s.route === 'full' ? 'Nhánh LOW: không tự skip — vẫn đưa vào review (quality ' + s.qual + ')' : 'Nhánh MEDIUM: review theo quality_score = ' + s.qual + ' & effort_proxy'}.`); } });
        Q_.push({ type: 'walk', to: LANE_END + 8 });
      }
      Q_.push({ type: 'enter', fn: () => finish(c) });
      chars.push(c);
      counts.total++; bumpStat('h-total', counts.total);
    }
    function coinAt(x, y) { coins.push({ x, y, t0: now() }); }
    function finish(c) {
      const s = c.s;
      counts[s.route]++;
      if (s.route === 'manual') counts.saved++;
      bumpStat({ full: 'h-full', hybrid: 'h-hy', manual: 'h-man' }[s.route], counts[s.route]);
      bumpStat('h-saved', counts.saved);
      const badge = s.route === 'manual' ? `TRAIN + REVIEW · PAL ${s.pal}` : `REVIEW · qual ${s.qual}`;
      if (!mode3d) {
        sfx.finish();
        flagUp[s.route] = 0.001;
        const fx = CASTLE_X - 18 + ['full', 'hybrid', 'manual'].indexOf(s.route) * 20;
        sparks.push({ x: fx, y: G - 190, t0: now(), c: LANES[s.route].c1 });
        pop(CASTLE_X - 30, LANES[s.route].y - 30, badge, '#fde68a');
      }
      showInfo('cvat', true);
      log(`<b>#${c.id}</b> ${ic('castle')} Hoàn tất S2 → <b>${ROUTE_NAME[s.route]}</b> · <code>pal_score=${s.pal}</code> · <code>quality_score=${s.qual}</code> · <code>expected_fp=${s.efp}</code>.`);
      return { badge };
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
        const paused = infoHover && !$('h-info').hidden;
        const frameDt = paused ? 0 : total;
        // chia nhỏ bước thời gian để máy yếu / tab chậm vẫn chạy đúng tốc độ
        if (!paused) {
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
      $('h-view').innerHTML = v === 'chase' ? `${ic('map')} Toàn cảnh` : `${ic('video')} Bám theo`;
    }
    function onSpawn() { counts.total++; bumpStat('h-total', counts.total); return ++seq; }
    async function set3d(on) {
      if (on && !three) {
        if (loading3d) return;
        loading3d = true; $('h-3d').innerHTML = `${ic('clock')} Đang tải 3D…`;
        try {
          const mod = await import('/static/runner3d.js?v=17');
          three = mod.createRunner({ box, SCEN, Q, ROUTE_NAME, showInfo, log, onSpawn, onFinish: finish, sfx });
        } catch (err) {
          console.error(err); loading3d = false; $('h-3d').innerHTML = `${ic('cube')} Xem 3D`;
          if (window.__m31Telemetry && !window.__m31Telemetry.err) window.__m31Telemetry.err = '3D load fail: ' + (err && err.message || err);
          log('Không tải được chế độ 3D (cần Internet để tải Three.js). Vẫn xem được bản 2D.'); return;
        }
        loading3d = false;
      }
      mode3d = on;
      box.classList.toggle('is-3d', on);
      canvas.hidden = on; layer.hidden = on; if (three) three.show(on);
      chars.length = 0; autoT = 0.4;
      $('h-3d').innerHTML = on ? `${ic('layers')} Xem 2D` : `${ic('cube')} Xem 3D`;
      updateViewBtn();
      resize();
    }
    const hasGL = (() => { try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl'))); } catch (e) { return false; } })();

    /* ---------- bảng thông tin ---------- */
    let autoInfoOff = false, infoHover = false;
    const hInfo = $('h-info');
    if (hInfo) {
      hInfo.addEventListener('pointerenter', () => { infoHover = true; });
      hInfo.addEventListener('pointerleave', () => { infoHover = false; });
      hInfo.addEventListener('pointerdown', () => { infoHover = true; });
      document.addEventListener('pointerdown', (e) => { if (infoHover && !hInfo.contains(e.target)) infoHover = false; });
    }
    function showInfo(id, fromAuto) {
      const d = STATIONS[id]; if (!d) return;
      if (fromAuto) {
        if (autoInfoOff || window.innerWidth < 640) return;
      } else {
        autoInfoOff = false;
        if (window.__m31Haptic) window.__m31Haptic.medium();
      }
      $('h-info-k').textContent = d.k; $('h-info-t').textContent = d.t;
      $('h-info-list').innerHTML = d.items.map((x) => `<li>${x}</li>`).join('');
      $('h-info-o').textContent = d.o; hInfo.hidden = false;
      labelEls.forEach(({ el }) => el.classList.toggle('is-on', el.dataset.id === id));
    }
    if ($('h-info-close')) $('h-info-close').onclick = () => { autoInfoOff = true; infoHover = false; hInfo.hidden = true; labelEls.forEach(({ el }) => el.classList.remove('is-on')); };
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
      sfxBtn.innerHTML = ic(on ? 'vol' : 'vol-x');
      sfxBtn.classList.toggle('is-muted', !on);
    };
    // mặc định mở bản 3D khi khu vực sắp hiện ra (nếu máy hỗ trợ WebGL)
    if (hasGL) new IntersectionObserver((es, ob) => { if (es[0].isIntersecting) { ob.disconnect(); if (!userPicked) set3d(true); } }, { rootMargin: '400px' }).observe(box);
    $('h-auto').onclick = () => { sfx.click(); auto = !auto; $('h-auto').innerHTML = auto ? `${ic('pause')} Tự động` : `${ic('play')} Tự động`; };

    new ResizeObserver(resize).observe(box);
    new IntersectionObserver((es) => { visible = es[0].isIntersecting; last = performance.now(); sfx.syncBgm(); }, { threshold: 0.05 }).observe(box);
    updateViewBtn();
    resize();
    requestAnimationFrame(frame);
    return { resize };
  }

  /* =================================================================
     (2) KIẾN TRÚC TỔNG THỂ (M31 × AutoCVAT v2.23 — PAL CVPR 2026)
     ================================================================= */
  const SYS = {
    main: [
      { cls: 'l-ui', h: 'Bước 0 & 1 · Dữ liệu sạch & Phạm vi (P4)', code: 'data/v223/ · S3', nodes: [
        { id: 'split', b: 'Group Split + dHash ≤ 6', s: 'Pool 10k train · Calib · Test 1k val (SHA-256)' },
        { id: 'leakgate', b: 'Leakage Gate bắt buộc', s: 'check_grouped_split_leakage · 3 trạng thái số cũ' },
        { id: 'scope', b: 'Ma trận điểm yếu (Bước 1)', s: 'scope_v2.23.json · mặc định pedestrian × night' },
      ] },
      { cls: 'l-det', h: 'Bước 2.1 · Inference, Pre-NMS & ViT (P1)', code: 'm31_core/pal/ · S1 & S4', nodes: [
        { id: 'yolo', b: 'YOLO11s pretrained COCO', s: 'Q5: không dùng bdd10_best.pt · imgsz 640 · 20 ep' },
        { id: 'prenms', b: 'prenms.py (S1)', s: 'top-1000 conf ≥ 0.3 · IoU 0.5 → pre_nms_count' },
        { id: 'embed', b: 'embed.py · Google ViT (S4)', s: 'vit-base-patch16-224 · embeddings.npy' },
      ] },
      { cls: 'l-core', h: 'Bước 2.2–2.4 · Lõi toán PAL (P3)', code: 'm31_core/pal/ · configs/pal.yaml', nodes: [
        { id: 'lius', b: 'lius.py · CLC + LIUS', s: 'Logistic 3 tham số (fallback 20/5) → p_tp, difficulty' },
        { id: 'budget', b: 'budget.py · Class Budget', s: 'r_c · b_c ưu tiên lớp hiếm · top 2·b_c ứng viên' },
        { id: 'guide', b: 'guide.py · CWIE · RCDI · RCSP', s: 'RCSP thay K=10 cụm · novelty · relevance' },
        { id: 'selector', b: 'selector.py · PAL Score', s: '0.9·LIUS + 0.02·RCSP + 0.04·(CWIE+RCDI)' },
      ] },
      { cls: 'l-api', h: 'Bước 4 & 7 · API & Widget CVAT (P3)', code: 'server.py · S2', nodes: [
        { id: 'palapi', b: '/m31/pal/score & /select', s: 'chấm từng ảnh (biến thể) · chọn batch (PAL gốc)' },
        { id: 'widget', b: 'Widget CVAT + CLI', s: '3 thanh difficulty/novelty/relevance · priority · effort' },
      ] },
      { cls: 'l-out', h: 'Đầu ra tách bạch 2 câu hỏi (S2)', code: 'm31.core_output.v2', nodes: [
        { id: 'out-al', b: 'Ưu tiên chọn ảnh (AL)', s: 'difficulty · novelty · relevance · pal_score · priority_level' },
        { id: 'out-effort', b: 'Chất lượng & Công sửa (CVAT)', s: 'quality_score (nullable) · expected_fp · effort_proxy' },
        { id: 'out-dec', b: 'Decision (không tự skip)', s: 'review / train · effort_level chỉ bật khi ρ ≥ 0.5, p < 0.01' },
      ] },
    ],
    side: { h: 'Bước 5 · Thí nghiệm AL (P2)', nodes: [
      { id: 'alloop', b: 'pal_al_loop.py (4 vòng)', s: '250 → 500 → 750 → 1000 → 1250 ảnh (2.5% → 12.5%)' },
      { id: 'baselines', b: 'Random · Entropy · PAL', s: '3 Colab song song + Kaggle T4 dự phòng · LIUS-only' },
      { id: 'ppalport', b: 'Port từ PPAL (Apache-2.0)', s: 'entropy_sampler.py · create_jsons · create_al_dataset' },
      { id: 'contract', b: 'Hợp đồng S1–S4 & Fixture', s: 'tests/fixtures/pal_v223/ (20 ảnh) · validate_pal_contract.py' },
    ] },
    ext: { h: 'Bước 6 · Kiểm chứng 3 lớp (P4 & P5)', nodes: [
      { id: 'editcost', b: 'Công sửa T-04 + OC-cost', s: 'B_full (pair 0.5 / keep 0.75) · OC-cost MIT (α=0.8, β=0.4)' },
      { id: 'calib', b: 'Brier & Biểu đồ hiệu chuẩn', s: '10 nhóm p_tp · Spearman ρ · Precision@k trên Test khóa' },
      { id: 'fault', b: 'Tiêm lỗi (fault_inject.py)', s: '5 loại lỗi vào pre-label (giữ GT sạch) · recall & false alarm' },
      { id: 'plots', b: 'plot_v223.py & results.md', s: 'Fig. 2 (CLC) · Fig. 3 (LIUS) · tự sinh báo cáo' },
      { id: 'later', b: 'Đợt mở rộng 10/12 (Q17)', s: 'ObjectLab (Cleanlab) · seed 2–3 · ablation · M31 Hub · SAM 3' },
    ] },
  };
  const SYS_INFO = {
    split: ['Bước 0 · P4', 'Group Split + Near-duplicate dHash ≤ 6', { 'Vấn đề cũ': '2.000 ảnh dev đều lấy từ BDD val và scene_id = tên từng ảnh (chia ngẫu nhiên).', 'Cách sửa': 'Nhóm theo videoName / infer_session_group, gộp ảnh gần trùng dHash Hamming ≤ 6; chia Pool 10k (BDD train) / Calib / Test 1k (BDD val) khóa SHA-256 ở test.lock.json.' }],
    leakgate: ['Bước 0 · P4', 'Cổng chống lộ dữ liệu & 3 trạng thái số cũ', { 'Bắt buộc': 'Chạy check_grouped_split_leakage (session + embedding) ở mọi script; lỗi thì dừng.', '3 trạng thái': 'Mỗi số liệu cũ gán rõ: Đã xác nhận leakage / Chưa xác minh provenance / Đã kiểm tra trong phạm vi xác định.' }],
    scope: ['Bước 1 · P4', 'Ma trận điểm yếu & Scope v2.23', { 'Phạm vi (Q13)': 'Mặc định pedestrian × night (bỏ ô < 30 object, chọn recall thấp nhất và có ý nghĩa an toàn).', 'Lưu ý': 'PAL vẫn chạy trên đủ 10 lớp vì class budget cần toàn bộ phân phối; phạm vi thu hẹp dùng để báo cáo trọng tâm và demo.' }],
    yolo: ['Bước 2.1 · P1/P2', 'YOLO11s pretrained COCO (Q5–Q6)', { 'Vì sao đổi': 'Chưa có bằng chứng bdd10_best.pt không học/chọn trên BDD val → không dùng cho thí nghiệm.', 'Cấu hình': 'YOLO11s pretrained COCO, fine-tune 20 epoch, imgsz 640, 1 seed (mở rộng seed 2–3 ngày 10/12).' }],
    prenms: ['Bước 2.1 · P1', 'm31_core/pal/prenms.py (Hợp đồng S1)', { 'Cách làm': 'Bọc non_max_suppression của Ultralytics: lọc conf ≥ 0.3, top-1000 box trước NMS, gán cùng lớp IoU ≥ 0.5 để đếm pre_nms_count.', 'Dự phòng': 'Predict thêm với iou=0.99 (ghi rõ là xấp xỉ). Cập nhật detector_adapter.py, nodes/Inference.py, AnnotMaker.py.' }],
    embed: ['Bước 2.1 · P1', 'm31_core/pal/embed.py (Hợp đồng S4)', { 'Encoder': 'google/vit-base-patch16-224 (paper PAL cho thấy ViT tốt hơn CLIP/DINOv2 ở các vòng đầu).', 'Đầu ra': 'embeddings.npy + embedding_ids.json (cùng thứ tự), lưu cache để tái dùng.' }],
    lius: ['Bước 2.2 · P3', 'm31_core/pal/lius.py — CLC & LIUS', { 'CLC': 'Mỗi lớp 1 LogisticRegression(C=1.0) trên [log1p(pre_nms_count), conf] chuẩn hóa z-score (chỉ 3 tham số, tránh overfit như XGBoost).', 'Fallback': 'Dùng CLC chung khi lớp < 20 detection hoặc < 5 mẫu ở một nhãn. LIUS = entropy nhị phân của p_tp → difficulty.' }],
    budget: ['Bước 2.2 · P3', 'm31_core/pal/budget.py — Class Budget', { 'Công thức': 'r_c = 1 − 0.5·(n_c,l/N_l + n_c,u/N_u); b_c = min(n_c,u, b·r_c/Σr); chia phần dư theo r_c khi bị min() cắt.', 'Lọc ứng viên': 'Mỗi lớp lấy top 2·b_c ảnh có LIUS cao nhất đưa sang GUIDE.' }],
    guide: ['Bước 2.3 · P3', 'm31_core/pal/guide.py — CWIE · RCDI · RCSP', { 'CWIE & RCDI': 'CWIE = tổng entropy nhị phân có trọng số r_c; RCDI = tổng r_c các lớp duy nhất (→ relevance). Cả hai chuẩn hóa min-max với X_min = 0.', 'RCSP (thay K=10)': 'Xếp theo LIUS giảm dần: hạng 1 = 1, hạng i = 1 − max_{m<i} cos(e_i, e_m) (→ novelty). Bỏ hoàn toàn K=10 cụm tùy ý.' }],
    selector: ['Bước 2.4 · P3', 'm31_core/pal/selector.py — Điểm PAL gốc', { 'Công thức (Q9)': 'Score(I) = 0.9·LIUS(I_j) + 0.02·RCSP(I) + 0.04·(CWIE(I) + RCDI(I)). Giữ nguyên hệ số paper, không tinh chỉnh.', 'Chống trùng': 'Một ảnh lọt nhiều lớp chỉ tính một lần, ưu tiên lớp có r_c cao hơn.' }],
    palapi: ['Bước 7 · P3', 'Endpoint /m31/pal/score & /m31/pal/select', { 'Tách 2 chế độ': '/m31/pal/select dùng PAL gốc chọn batch S_r; /m31/pal/score dùng biến thể ứng dụng chấm từng ảnh trong CVAT (novelty so với toàn bộ L).' }],
    widget: ['Bước 7 · P3', 'Widget CVAT & CLI (Q15)', { 'Demo 09/12': 'Chạy CLI pal_select + /m31/pal/score + mở results.md tự sinh; nối widget tối thiểu (3 thanh difficulty/novelty/relevance + priority + effort proxy) nếu xong trước 16:00 ngày 09/12.' }],
    'out-al': ['Đầu ra · Nhóm 1', 'Ưu tiên chọn ảnh để gán nhãn / train', { 'Trường S2': 'difficulty (max LIUS), novelty (1 − max cos), relevance (RCDI), pal_score (công thức gốc, không cộng lặp CWIE), priority_level (phân vị 50%/85% trên Calib).' }],
    'out-effort': ['Đầu ra · Nhóm 2', 'Chất lượng & Công sửa pre-label trong CVAT', { 'Trường S2': 'quality_score = 100·mean(p_tp) trên box đang có (không thấy FN; 0 box → null), expected_fp = Σ(1 − p_tp), effort_proxy (ngưỡng trên Calib).', 'Điều kiện bật effort_level': 'Chỉ bật khi Spearman ρ ≥ 0.5 và p < 0.01 so với B_full trên Test (Q11).' }],
    'out-dec': ['Đầu ra · Quyết định', 'Decision: review / train (không có skip)', { 'Nguyên tắc': 'Ảnh không có detection → review; priority_level=high → train+review; mặc định luôn review. Không suy ra “điểm thấp → model tốt → skip” vì entropy thấp xảy ra ở cả p_tp ≈ 1 và p_tp ≈ 0.' }],
    alloop: ['Bước 5 · P2', 'tools/pal_al_loop.py — Vòng AL thu nhỏ', { 'Quy mô (Q6)': 'Pool 10k BDD train, Test 1k BDD val, khởi tạo 250 ảnh (2.5%), +250 ảnh/vòng × 4 vòng (đến 1.250 = 12.5%), 20 epoch.', 'Quy tắc cắt (Q7)': 'Nếu chạy thử 17:00 ngày 08/12 thấy > 35 phút/vòng → giảm pool xuống 5k, giữ nguyên thông số khác.' }],
    baselines: ['Bước 5 · P2', 'So sánh công bằng Random · Entropy · PAL', { 'Hạ tầng (Q4)': '3 tài khoản Colab chạy song song (cùng tập khởi tạo, cùng seed, cùng Test khóa) + Kaggle T4 (30h/tuần) dự phòng.', 'Ablation': 'LIUS-only (d = 0) làm ablation chính; đo mAP@0.5 toàn bộ + AP@0.5 ô pedestrian × night.' }],
    ppalport: ['Tái sử dụng · P2', 'Port có chọn lọc từ PPAL (Apache-2.0)', { 'Lấy gì': 'Port al_acquisition → entropy_sampler.py (entropy nhị phân YOLO); port create_jsons & create_al_dataset → pal_al_loop.py. Không dựng MMDetection 2.x.' }],
    contract: ['Phối hợp · P1–P5', 'Hợp đồng S1–S4 & Fixture 20 ảnh', { 'Mục tiêu': 'Chốt 08:00–08:30 ngày 08/12 (PAL_Data_Contract_v1.md) để 5 luồng code & test song song trên tests/fixtures/pal_v223/ mà không chờ nhau.' }],
    editcost: ['Bước 6.1 · P4/P5', 'Công sửa thật T-04 (B_full) & OC-cost', { 'T-04 primary (Q10)': 'pair_iou = 0.50, keep_iou = 0.75, Hungarian 1:1 → B_full = delete + add + relabel + resize + 2·both.', 'OC-cost (Q16)': 'Chép 4 hàm từ mayu-ot/oc-cost (MIT, α=0.8, β=0.4, thư viện pot) làm thước đo công sửa độc lập thứ hai.' }],
    calib: ['Bước 6.2–6.3 · P5', 'Hiệu chuẩn p_tp & Tương quan công sửa', { 'Đo trên Test khóa': 'Brier score (so với conf thô), biểu đồ hiệu chuẩn 10 nhóm; Spearman ρ & Precision@k với B_full (tách riêng phần box hiện có và phần add/FN).' }],
    fault: ['Bước 6.4 · P4/P5', 'Tiêm lỗi vào pre-label (giữ GT sạch)', { '5 kịch bản': 'Dịch box 30–60% (5%), sai kích thước ×0.5/×1.8 (5%), box trùng (3%), sai lớp (5%), thiếu box (5%). Đo recall bắt lỗi & false alarm.' }],
    plots: ['Bước 3 & 6 · P5', 'plot_v223.py & results.md tự sinh', { 'Hình từ paper': 'Fig. 2 (scatter TP/FP theo conf & pre-NMS count + ranh giới CLC qua vòng 1–4) và Fig. 3 (không gian LIUS + top-100 chọn).' }],
    later: ['Q17 · Ngày 10/12', 'Hạng mục mở rộng sau demo 09/12', { 'Bao gồm': 'ObjectLab (cleanlab>=2.6) đối chứng bước 6.3/6.4 (bắt được thiếu box), seed 2–3, ablation GUIDE từng thành phần, PPAL đầy đủ, M31 Hub, Cohere explain, chạy lại SAM 3.' }],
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
     (3) CHI TIẾT MÔ HÌNH & THÀNH PHẦN (Kế hoạch v2.23 PAL)
     ================================================================= */
  const MODELS = [
    { g: 'det', grp: 'Luồng P1 · Detector & Pre-NMS', name: 'YOLO11s COCO + Pre-NMS Count (S1)', file: 'm31_core/pal/prenms.py · tools/run_inference_v223.py',
      role: 'Detector chính cho thí nghiệm AL (Q5: không dùng bdd10_best.pt vì chưa xác minh provenance); trích pre_nms_count bằng cách bọc NMS của Ultralytics.',
      io: 'Ảnh BDD100K → S1 JSONL {xyxy, class_name, conf, pre_nms_count}',
      params: 'Top-1000 box trước NMS sau conf ≥ 0.3 · gán cùng lớp IoU ≥ 0.5 · imgsz 640 · 20 epoch · dự phòng iou=0.99 (xấp xỉ)',
      metrics: ['YOLO11s COCO', 'pre_nms_count', 'Hợp đồng S1'], status: ['ok', 'Đã chốt (Q5, Q9)'] },
    { g: 'det', grp: 'Luồng P1 · Embedding', name: 'Google ViT Encoder (S4)', file: 'm31_core/pal/embed.py · embeddings.npy',
      role: 'Mã hóa ảnh thành vector 768 chiều cho RCSP (độ mới / đa dạng); paper PAL chứng minh ViT vượt trội CLIP và DINOv2 ở các vòng AL đầu.',
      io: 'Ảnh pool/calib/test → embeddings.npy + embedding_ids.json',
      params: 'google/vit-base-patch16-224 · cosine similarity cho RCSP & novelty · CLIP chỉ dùng làm đối chứng mở rộng',
      metrics: ['ViT-Base 768d', 'thay K=10 cụm', 'Hợp đồng S4'], status: ['ok', 'Đã chốt (Q9)'] },
    { g: 'core', grp: 'Luồng P3 · Lõi PAL (Sec. 3.2.1)', name: 'CLC (Class-specific Logistic Classifier) & LIUS', file: 'm31_core/pal/lius.py · tests/test_pal_*.py',
      role: 'Mỗi lớp 1 logistic regression (3 tham số) dự đoán xác suất TP từ [log1p(pre_nms_count), conf]; LIUS đo entropy nhị phân → difficulty.',
      io: 'S1 trên L (ghép GT IoU ≥ 0.5) → β từng lớp → p_tp & LIUS trên U',
      params: 'LogisticRegression(C=1.0) chuẩn hóa z-score · fallback CLC chung khi < 20 detection hoặc < 5 mẫu/nhãn · tránh overfit như XGBoost',
      metrics: ['3 tham số / lớp', 'Fallback 20/5', 'Fig. 2 & Fig. 3'], status: ['ok', 'Lõi PAL gốc'] },
    { g: 'core', grp: 'Luồng P3 · Lõi PAL (Sec. 3.2.2–3.2.3)', name: 'Class Budget & GUIDE (CWIE · RCDI · RCSP)', file: 'm31_core/pal/{budget,guide,selector}.py · configs/pal.yaml',
      role: 'Cân bằng lớp hiếm bằng r_c/b_c và bổ sung 3 tín hiệu mức ảnh CWIE, RCDI (relevance), RCSP (novelty) vào điểm chọn PAL.',
      io: 'Top 2·b_c ứng viên/lớp + ViT embeddings → Score(I) → top b_c ảnh',
      params: 'Score = 0.9·LIUS + 0.02·RCSP + 0.04·(CWIE + RCDI) · α=0.9, β=0.04, γ=0.02 (Q9: giữ nguyên, không tinh chỉnh) · min-max X_min=0',
      metrics: ['α=0.9 β=0.04 γ=0.02', 'Bỏ K=10', 'Top b_c / lớp'], status: ['ok', 'Lõi PAL gốc'] },
    { g: 'core', grp: 'Luồng P3 · Bước 4 & 7', name: 'Đầu ra tách bạch S2 · /m31/pal/score & /select', file: 'server.py · tools/pal_select.py · m31.core_output.v2',
      role: 'Tách riêng nhóm chọn ảnh AL (difficulty, novelty, relevance, pal_score, priority_level) với nhóm công sửa CVAT (quality_score, expected_fp, effort_proxy).',
      io: 'S1 + S4 → S2 JSON · decision review / train (không bao giờ tự skip)',
      params: 'priority_level: phân vị 50%/85% trên Calib · quality_score = 100·mean(p_tp) (0 box → null) · bật effort_level chỉ khi ρ ≥ 0.5, p < 0.01 (Q11)',
      metrics: ['Tách 2 câu hỏi', 'Không tự skip', 'Hợp đồng S2'], status: ['ok', 'Bước 4 & 7'] },
    { g: 'off', grp: 'Luồng P4 · Bước 0 & 1', name: 'Chống Leakage, Khóa Test & Phạm vi (S3)', file: 'tools/build_split_v223.py · data/v223/ · test.lock.json',
      role: 'Chặn lộ dữ liệu trước mọi thí nghiệm: nhóm theo videoName + dHash ≤ 6, khóa Test 1k ảnh bằng SHA-256, gán 3 trạng thái số liệu cũ và chốt phạm vi.',
      io: 'BDD100K train/val → Pool 10k · Calib · Test 1k (S3) + scope_v2.23.json',
      params: 'check_grouped_split_leakage bắt buộc mọi script · mặc định pedestrian × night (Q13) · bỏ ô < 30 object',
      metrics: ['Pool 10k / Test 1k', 'SHA-256 Lock', 'pedestrian × night'], status: ['ok', 'Chặn mọi bước sau'] },
    { g: 'off', grp: 'Luồng P2 · Bước 5', name: 'Vòng Active Learning (Random · Entropy · PAL)', file: 'tools/pal_al_loop.py · tools/baselines/entropy_sampler.py',
      role: 'Đánh giá công bằng 3 phương pháp (cùng tập khởi tạo 250 ảnh, cùng seed, cùng Test khóa) + ablation LIUS-only trên 3 tài khoản Colab song song.',
      io: 'Pool 10k → 4 vòng × 250 ảnh (2.5% → 12.5%) → mAP@0.5 & AP ô phạm vi',
      params: 'YOLO11s · 20 epoch · Kaggle T4 (30h/tuần) dự phòng · nếu > 35p/vòng giảm pool 5k (Q7) · baseline Entropy port từ PPAL (Apache-2.0)',
      metrics: ['4 vòng × 250 ảnh', '3 Colab + Kaggle', 'mAP@0.5'], status: ['wait', 'Chạy 08–10/12'] },
    { g: 'off', grp: 'Luồng P4 & P5 · Bước 6', name: 'Kiểm chứng Công sửa (T-04, OC-cost) & Tiêm lỗi', file: 'tools/edit_cost_v223.py · eval_v223.py · plot_v223.py · fault_inject.py',
      role: 'Đo hiệu chuẩn p_tp (Brier, 10 nhóm), tương quan Spearman ρ & Precision@k với công sửa thật B_full / OC-cost và đo recall bắt lỗi khi tiêm 5 loại lỗi.',
      io: 'Test khóa + S1/S2 → results.md, Fig. 2 (CLC), Fig. 3 (LIUS), bảng tiêm lỗi',
      params: 'T-04 primary (pair 0.5 / keep 0.75) · OC-cost MIT (α=0.8, β=0.4) · tiêm lỗi vào pre-label giữ GT sạch (dịch 5%, cỡ 5%, trùng 3%, lớp 5%, thiếu 5%)',
      metrics: ['Brier & Hiệu chuẩn', 'B_full + OC-cost', '5 loại tiêm lỗi'], status: ['wait', 'Đánh giá Bước 6'] },
    { g: 'ext', grp: 'Đợt mở rộng · 10/12 (Q17)', name: 'ObjectLab (Cleanlab), Seed 2–3, Ablation & SAM 3', file: 'm31_core/adapters/cleanlab_adapter.py · requirements-v223.txt',
      role: 'Đối chứng bắt lỗi nhãn (kể cả thiếu box — overlooked) bằng Cleanlab ObjectLab (Apache-2.0), chạy thêm seed 2–3, ablation GUIDE, M31 Hub & SAM 3.',
      io: 'Bản tiêm lỗi + prediction out-of-sample trên Test → so sánh M31 vs ObjectLab',
      params: 'Dời sang 10/12 theo Q17 để đảm bảo mốc code freeze 12:00 ngày 09/12; ghi đủ nguồn trong THIRD_PARTY_NOTICES.md',
      metrics: ['cleanlab>=2.6', 'Seed 2–3', 'Dời 10/12 (Q17)'], status: ['wait', 'Mở rộng 10/12'] },
  ];
  const GROUPS = [['all', 'Tất cả'], ['det', 'P1 · Detector/ViT'], ['core', 'P3 · Lõi PAL'], ['off', 'P2/P4/P5 · Dữ liệu & Eval'], ['ext', 'Mở rộng 10/12']];
  function buildModels() {
    const host = $('models'); if (!host) return;
    host.innerHTML = MODELS.map((m) => `
      <article class="card model x-card g-${m.g}" data-g="${m.g}" tabindex="0">
        <div class="model-h"><div class="x-head"><span class="grp">${esc(m.grp)}</span><i class="x-ico">+</i></div><h3>${esc(m.name)}</h3><span class="file">${esc(m.file)}</span></div>
        <div class="model-b">
          <span class="status-tag ${m.status[0]}">${esc(m.status[1])}</span>
          <div class="metrics">${m.metrics.map((x) => `<i>${esc(x)}</i>`).join('')}</div>
          <div class="x-more"><div class="model-extra">
            <div class="row"><span>Vai trò</span><div>${esc(m.role)}</div></div>
            <div class="row"><span>Vào → ra</span><div>${esc(m.io)}</div></div>
            <div class="row"><span>Thông số</span><div>${esc(m.params)}</div></div>
          </div></div>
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
