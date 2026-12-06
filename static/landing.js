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
      const img = $('qr-img');
      if (!img.getAttribute('src')) img.src = '/qr.svg';
      if (prev !== 'open') openSeenAt = now();
    } else {
      $('qr-img').removeAttribute('src'); // không để lộ mã khi chưa mở / đã quét
    }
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

  refresh();
  setInterval(refresh, 4000);
  setInterval(tick, 250);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
