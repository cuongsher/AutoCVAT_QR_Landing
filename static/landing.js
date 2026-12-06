/* M31 landing — reveal, counters, QR state machine & countdowns */
(function () {
  const $ = (id) => document.getElementById(id);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- scroll: progress bar + sticky topbar ---------- */
  const topbar = document.querySelector('.topbar');
  function onScroll() {
    const h = document.documentElement;
    const p = h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight);
    $('progress-line').style.width = (p * 100).toFixed(2) + '%';
    topbar.classList.toggle('scrolled', h.scrollTop > 10);
  }
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ---------- reveal on scroll (stagger trong cùng hàng) ---------- */
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      const el = e.target;
      const sibs = el.parentElement ? [...el.parentElement.children].filter((c) => c.classList.contains('reveal')) : [];
      const idx = Math.max(0, sibs.indexOf(el));
      el.style.transitionDelay = reduce ? '0s' : Math.min(idx * 0.08, 0.4) + 's';
      el.classList.add('in');
      el.querySelectorAll('[data-count]').forEach(countUp);
      io.unobserve(el);
    });
  }, { threshold: 0.01, rootMargin: '0px 0px -30px 0px' });
  document.querySelectorAll('.reveal').forEach((el) => io.observe(el));
  // phần tử đã nằm trong màn hình lúc tải trang thì hiện ngay
  function revealVisible() {
    document.querySelectorAll('.reveal:not(.in)').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.top < innerHeight && r.bottom > 0) {
        el.classList.add('in');
        el.querySelectorAll('[data-count]').forEach(countUp);
        io.unobserve(el);
      }
    });
  }
  requestAnimationFrame(revealVisible);
  addEventListener('load', revealVisible);

  function countUp(el) {
    const target = Number(el.dataset.count);
    if (reduce) { el.textContent = target; return; }
    const t0 = performance.now(), dur = 1200;
    (function step(t) {
      const k = Math.min(1, (t - t0) / dur);
      el.textContent = Math.round(target * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(step);
    })(t0);
  }

  /* ---------- QR state machine ---------- */
  const card = $('qr');
  const col = card.closest('.qr-col');
  let status = null;
  let offset = 0;            // server_now - client_now (ms)
  let openSeenAt = null;     // để tính thanh tiến trình khi không có open_at
  let refreshing = false;
  const now = () => Date.now() + offset;

  /* ---------- Spoiler: hạt li ti bay lượn kiểu Telegram ---------- */
  function Spoiler(canvas, opts = {}) {
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const color = opts.color || '17,17,17';
    let W = 0, H = 0, parts = [], running = false, burst = null, raf = 0;
    function size() {
      const r = canvas.getBoundingClientRect();
      if (!r.width) return false;
      W = r.width; H = r.height;
      canvas.width = W * dpr; canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round(W * H / (opts.density || 26));
      parts = Array.from({ length: n }, () => ({
        x: Math.random() * W, y: Math.random() * H,
        vx: (Math.random() - .5) * 14, vy: (Math.random() - .5) * 14,
        r: Math.random() * 1.1 + .45, a: Math.random(), da: (Math.random() * .8 + .3) * (Math.random() < .5 ? -1 : 1),
      }));
      return true;
    }
    let last = 0;
    function frame(t) {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(.05, (t - (last || t)) / 1000); last = t;
      ctx.clearRect(0, 0, W, H);
      let alive = 0;
      for (const p of parts) {
        if (burst) {
          // toả ra từ điểm chạm rồi mờ dần
          const dx = p.x - burst.x, dy = p.y - burst.y, d = Math.hypot(dx, dy) || 1;
          const k = Math.max(0, (burst.t - d / 260));
          p.x += dx / d * 340 * dt * (k > 0 ? 1 : 0); p.y += dy / d * 340 * dt * (k > 0 ? 1 : 0);
          p.a -= k > 0 ? dt * 2.6 : 0;
        } else {
          p.x += p.vx * dt; p.y += p.vy * dt;
          if (Math.random() < .02) { p.vx += (Math.random() - .5) * 8; p.vy += (Math.random() - .5) * 8; }
          p.vx = Math.max(-16, Math.min(16, p.vx)); p.vy = Math.max(-16, Math.min(16, p.vy));
          if (p.x < 0) p.x += W; if (p.x > W) p.x -= W; if (p.y < 0) p.y += H; if (p.y > H) p.y -= H;
          p.a += p.da * dt; if (p.a > 1 || p.a < .15) p.da *= -1;
        }
        if (p.a > 0) {
          alive++;
          ctx.fillStyle = `rgba(${color},${Math.max(0, Math.min(1, p.a)).toFixed(3)})`;
          ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.283); ctx.fill();
        }
      }
      if (burst) { burst.t += dt; if (!alive || burst.t > 1.4) { stop(); burst.done && burst.done(); burst = null; } }
    }
    function start() { if (running) return; if (!size()) { setTimeout(start, 120); return; } running = true; last = 0; raf = requestAnimationFrame(frame); }
    function stop() { running = false; cancelAnimationFrame(raf); ctx.clearRect(0, 0, W, H); }
    function reveal(x, y, done) {
      if (!running || reduce) { stop(); done && done(); return; }
      burst = { x: x ?? W / 2, y: y ?? H / 2, t: 0, done };
    }
    addEventListener('resize', () => { if (running && !burst) size(); });
    return { start, stop, reveal, get running() { return running; } };
  }

  const qrFrame = $('qr-frame');
  const qrSpoiler = Spoiler($('qr-spoiler'), { density: 22 });
  const waitSpoiler = Spoiler($('wait-spoiler'), { density: 40, color: '120,53,15' });
  let revealed = false;
  function setRevealed(on, ev) {
    revealed = on;
    $('qr-toggle').textContent = on ? '🙈 Ẩn mã QR' : '👁 Hiện mã QR';
    if (on) {
      loadQr();
      const r = $('qr-spoiler').getBoundingClientRect();
      const x = ev && ev.clientX ? ev.clientX - r.left : undefined, y = ev && ev.clientY ? ev.clientY - r.top : undefined;
      qrFrame.classList.remove('is-hidden');
      qrFrame.classList.add('revealing');
      qrSpoiler.reveal(x, y, () => qrFrame.classList.remove('revealing'));
    } else {
      qrFrame.classList.remove('revealing');
      qrFrame.classList.add('is-hidden');
      $('qr-img').removeAttribute('src');
      shownVer = null;
      qrSpoiler.start();
    }
  }
  $('qr-reveal-hit').addEventListener('click', (e) => setRevealed(true, e));
  $('qr-toggle').addEventListener('click', (e) => setRevealed(!revealed, e));

  let shownVer = null;
  function loadQr() {
    if (!status || status.view !== 'open') return;
    if (shownVer === status.qr_ver && $('qr-img').getAttribute('src')) return;
    shownVer = status.qr_ver;
    $('qr-img').src = '/qr.svg?v=' + status.qr_ver; // đổi URL khi mã được thay -> tải mã mới
  }

  const MSG = {
    scanned: ['✓', 'Bạn đã quét mã rồi', 'Mỗi thiết bị chỉ được quét một lần — nhường lượt cho người khác nhé!', 'done'],
    full:    ['⛔', 'Đã hết lượt quét', 'Mã QR đã đạt giới hạn số người quét.', 'off'],
    closed:  ['⏸', 'Mã QR đang tạm đóng', 'Ban tổ chức đã tạm khoá mã. Quay lại sau nhé.', 'off'],
    expired: ['⌛', 'Phiên quét đã kết thúc', 'Thời gian mở mã đã hết. Cảm ơn bạn đã quan tâm M31!', 'off'],
  };
  const LABEL = {
    open: ['online', 'Đang mở'], scheduled: ['', 'Sắp mở'], full: ['offline', 'Hết lượt'],
    closed: ['offline', 'Đã đóng'], expired: ['offline', 'Hết giờ'], scanned: ['online', 'Đã quét'],
  };

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const r = await fetch('/api/status', { cache: 'no-store' });
      const s = await r.json();
      offset = s.server_now * 1000 - Date.now();
      apply(s);
    } catch (e) {
      $('qr-dot').className = 'status-dot';
      $('qr-state').textContent = 'Mất kết nối';
    } finally { refreshing = false; }
  }

  function apply(s) {
    const prev = status && status.view;
    s.view = s.scanned ? 'scanned' : s.state;
    status = s;
    const [dot, label] = LABEL[s.view];
    $('qr-dot').className = 'status-dot ' + dot + (s.view === 'open' ? ' pulse' : '');
    $('qr-state').textContent = label;

    let mode = 'message';
    if (s.view === 'open') mode = 'open';
    else if (s.view === 'scheduled') mode = 'scheduled';
    card.dataset.mode = mode;
    col.classList.toggle('is-open', s.view === 'open');

    if (mode === 'open') {
      if (prev !== 'open') openSeenAt = now();
      if (revealed) loadQr();
      else if (!qrSpoiler.running) qrSpoiler.start();
    } else {
      $('qr-img').removeAttribute('src'); // không để lộ mã khi chưa mở / đã quét
      shownVer = null;
      qrSpoiler.stop();
    }
    if (mode === 'scheduled') waitSpoiler.start(); else waitSpoiler.stop();
    $('rotate-note').hidden = !s.auto_rotate;
    pollEvery(s.auto_rotate && mode === 'open' ? 2000 : 4000);
    if (mode === 'message') {
      const [icon, title, text, cls] = MSG[s.view];
      $('msg-icon').textContent = icon;
      $('msg-title').textContent = title;
      $('msg-text').textContent = text;
      document.querySelector('.msg-box').className = 'msg-box ' + cls;
    }

    const unit = s.count_mode === 'device' ? 'người' : 'lượt';
    if (s.limit === 0) {
      $('qr-used').textContent = s.used + ' ' + unit + ' đã quét';
      $('qr-remaining').textContent = 'Không giới hạn';
      $('qr-meter').style.width = '100%';
    } else {
      $('qr-used').textContent = s.used + ' / ' + s.limit + ' ' + unit;
      $('qr-remaining').textContent = 'Còn ' + s.remaining + ' lượt';
      $('qr-meter').style.width = Math.min(100, s.used / s.limit * 100) + '%';
    }
    $('qr-tip').textContent = s.count_mode === 'device'
      ? 'Mở camera điện thoại và quét mã. Mỗi thiết bị chỉ quét được 1 lần — quét xong mã sẽ ẩn trên máy bạn.'
      : 'Mở camera điện thoại và quét mã để mở kho mã nguồn.';
    tick();
  }

  const pad = (n) => String(n).padStart(2, '0');
  function setDigit(unit, val) {
    const b = document.querySelector('#open-cd b[data-u="' + unit + '"]');
    if (b.textContent !== val) {
      b.textContent = val;
      if (!reduce) { b.classList.remove('tick'); void b.offsetWidth; b.classList.add('tick'); }
    }
  }

  function tick() {
    if (!status) return;
    const t = now() / 1000;
    if (status.view === 'scheduled' && status.open_at) {
      const left = Math.max(0, Math.ceil(status.open_at - t));
      setDigit('h', pad(Math.floor(left / 3600)));
      setDigit('m', pad(Math.floor(left % 3600 / 60)));
      setDigit('s', pad(left % 60));
      if (left <= 0) refresh();
    }
    const closing = $('closing');
    if (status.view === 'open' && status.close_at) {
      closing.hidden = false;
      const left = Math.max(0, status.close_at - t);
      const m = Math.floor(left / 60), sec = Math.floor(left % 60);
      $('close-cd').textContent = (m >= 60 ? Math.floor(m / 60) + ':' + pad(m % 60) : pad(m)) + ':' + pad(sec);
      const start = status.open_at || (openSeenAt / 1000);
      const total = Math.max(1, status.close_at - start);
      $('close-meter').style.width = Math.max(0, Math.min(100, left / total * 100)) + '%';
      closing.classList.toggle('urgent', left <= 30);
      if (left <= 0) refresh();
    } else {
      closing.hidden = true;
    }
  }

  // nếu không tải được Three.js (mất mạng / chặn CDN) thì hiện sơ đồ tĩnh
  setTimeout(() => {
    if (!document.querySelector('#arch-canvas canvas')) {
      $('arch-fallback').hidden = false;
      $('h-log').textContent = 'Không tải được mô phỏng 3D — hiển thị sơ đồ tĩnh.';
    }
  }, 8000);

  let pollTimer = 0, pollMs = 0;
  function pollEvery(ms) {
    if (ms === pollMs) return;
    pollMs = ms; clearInterval(pollTimer); pollTimer = setInterval(refresh, ms);
  }
  refresh();
  pollEvery(4000);
  setInterval(tick, 250);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
