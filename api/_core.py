"""
M31 / AutoCVAT QR Landing - Team A-005 (logic dung chung cho local va Vercel)
-----------------------------------------------------------------------------
Landing page + QR code co the BAT/TAT, HEN GIO, GIOI HAN so nguoi quet.

QR KHONG chua link GitHub truc tiep. QR tro ve server nay (/s/<code>),
server kiem tra trang thai roi moi chuyen huong (302) sang GitHub.

Luu trang thai:
  - Co bien moi truong Upstash/Vercel KV (KV_REST_API_URL + KV_REST_API_TOKEN
    hoac UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN) -> luu tren Redis.
  - Khong co -> file data/state.json (local) hoac /tmp (serverless, khong ben).
"""
from __future__ import annotations

import hashlib
import html
import io
import json
import mimetypes
import os
import secrets
import sys
import threading
import time
import urllib.request
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import segno

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "static"
TEMPLATES = ROOT / "templates"
DATA = ROOT / "data"

TARGET_URL = "https://github.com/basduy05/tool_auto_labeling_cvat.git"
COOKIE_NAME = "acq_id"
MAX_LOG = 200
REDIS_KEY = "autocvat_qr:state"
ROTATE_GRACE = 10  # giay ma cu con dung duoc sau khi tu dong doi


def _default_state() -> dict:
    return {
        "enabled": True,
        "limit": 50,             # 0 = khong gioi han
        "count_mode": "device",  # device = moi thiet bi chi quet 1 lan | scan = moi lan quet tinh 1 luot
        "open_at": None,         # epoch giay; None = mo ngay
        "close_at": None,        # epoch giay; None = khong tu dong
        "code": secrets.token_urlsafe(6),
        "auto_rotate": False,    # doi ma QR sau moi luot quet thanh cong
        "prev_codes": [],        # [{code, until}] ma cu con hieu luc vai giay (an toan khi 2 nguoi quet cung luc)
        "admin_keys": [],        # [{id, label, hash}]
        "admin_salt": secrets.token_hex(8),
        "scanners": {},          # device_id -> {first, last, hits, ua}
        "scan_total": 0,
        "denied_total": 0,
        "log": [],
        "target_url": TARGET_URL,
    }


def _merge(raw: dict | None) -> dict:
    st = _default_state()
    if raw:
        st.update(raw)
    # chuyen tu phien ban cu (1 admin_hash) sang danh sach key
    old = st.pop("admin_hash", "")
    if old and not st["admin_keys"]:
        st["admin_keys"] = [{"id": secrets.token_hex(4), "label": "Chủ sở hữu", "hash": old}]
    st.pop("admin_key", None)
    return st


# ----------------------------------------------------------------- store ---
class FileStore:
    name = "file"

    def __init__(self):
        folder = DATA
        try:
            folder.mkdir(exist_ok=True)
        except OSError:
            # Serverless (Vercel) chi ghi duoc /tmp va KHONG ben vung -> nen dung Redis
            import tempfile
            folder = Path(tempfile.gettempdir()) / "autocvat_qr"
            folder.mkdir(exist_ok=True)
            self.name = "tmp"
        self.path = folder / "state.json"

    def load(self) -> dict:
        try:
            return _merge(json.loads(self.path.read_text(encoding="utf-8")))
        except (OSError, json.JSONDecodeError):
            st = _merge(None)
            self.save(st)
            return st

    def save(self, st: dict) -> None:
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)


class RedisStore:
    """Upstash Redis qua REST API (chi dung thu vien chuan)."""
    name = "redis"

    def __init__(self, url: str, token: str):
        self.url = url.rstrip("/")
        self.token = token

    def _cmd(self, *args):
        req = urllib.request.Request(
            self.url, data=json.dumps(list(args)).encode(), method="POST",
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=8) as r:
            return json.loads(r.read())["result"]

    def load(self) -> dict:
        raw = self._cmd("GET", REDIS_KEY)
        if raw is None:
            st = _merge(None)
            self.save(st)
            return st
        return _merge(json.loads(raw))

    def save(self, st: dict) -> None:
        self._cmd("SET", REDIS_KEY, json.dumps(st, ensure_ascii=False))


def make_store():
    url = os.environ.get("KV_REST_API_URL") or os.environ.get("UPSTASH_REDIS_REST_URL")
    token = os.environ.get("KV_REST_API_TOKEN") or os.environ.get("UPSTASH_REDIS_REST_TOKEN")
    if url and token:
        return RedisStore(url, token)
    return FileStore()


STORE = make_store()
_lock = threading.Lock()


# ------------------------------------------------------------------ util ---
def used_count(st: dict) -> int:
    return len(st["scanners"]) if st["count_mode"] == "device" else st["scan_total"]


def phase(st: dict, now: float) -> str:
    """Trang thai hieu luc cua ma QR tai thoi diem now."""
    if not st["enabled"]:
        return "closed"
    if st["open_at"] and now < st["open_at"]:
        return "scheduled"
    if st["close_at"] and now >= st["close_at"]:
        return "expired"
    if st["limit"] and used_count(st) >= st["limit"]:
        return "full"
    return "open"


def public_status(st: dict, device: str | None = None) -> dict:
    now = time.time()
    used = used_count(st)
    limit = st["limit"]
    return {
        "state": phase(st, now),
        "enabled": st["enabled"],
        "limit": limit,
        "used": used,
        "remaining": None if limit == 0 else max(limit - used, 0),
        "count_mode": st["count_mode"],
        "open_at": st["open_at"],
        "close_at": st["close_at"],
        "server_now": now,
        "scanned": bool(device and st["count_mode"] == "device" and device in st["scanners"]),
        "auto_rotate": st["auto_rotate"],
        "qr_ver": hashlib.sha1(st["code"].encode()).hexdigest()[:8],
    }


def hash_key(st: dict, key: str) -> str:
    return hashlib.sha256((st["admin_salt"] + key).encode()).hexdigest()


def admin_configured(st: dict) -> bool:
    return bool(os.environ.get("ADMIN_KEY") or st["admin_keys"])


def check_admin(st: dict, key: str) -> str | None:
    """Tra ve ten (label) cua key neu hop le, nguoc lai None."""
    if not key:
        return None
    env_key = os.environ.get("ADMIN_KEY")
    if env_key and secrets.compare_digest(key, env_key):
        return "ADMIN_KEY (env)"
    h = hash_key(st, key)
    for k in st["admin_keys"]:
        if secrets.compare_digest(h, k["hash"]):
            return k["label"]
    return None


def render(name: str, **ctx) -> bytes:
    text = (TEMPLATES / name).read_text(encoding="utf-8")
    for k, v in ctx.items():
        text = text.replace("{{" + k + "}}", str(v))
    return text.encode("utf-8")


def vn_time(ts: float | None = None) -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime((ts or time.time()) + 7 * 3600))


# --------------------------------------------------------------- handler ---
class Handler(BaseHTTPRequestHandler):
    server_version = "AutoCVAT-QR/2.0"
    base_url = ""  # dat khi chay local; rong = lay tu header Host (Vercel)

    # -- helpers --
    def _send(self, code: int, body: bytes, ctype: str, headers: dict | None = None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, obj, code: int = 200):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def _html(self, body: bytes, code: int = 200, headers: dict | None = None):
        self._send(code, body, "text/html; charset=utf-8", headers)

    def _read_json(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > 10_000:
            return {}
        try:
            data = json.loads(self.rfile.read(n))
            return data if isinstance(data, dict) else {}
        except json.JSONDecodeError:
            return {}

    def _device(self) -> str | None:
        cookie = SimpleCookie(self.headers.get("Cookie") or "")
        return cookie[COOKIE_NAME].value if COOKIE_NAME in cookie else None

    def base(self) -> str:
        if self.base_url:
            return self.base_url
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "localhost"
        proto = (self.headers.get("X-Forwarded-Proto") or "https").split(",")[0].strip()
        return f"{proto}://{host}"

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    # -- routing --
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/", "/index.html"):
            return self._html(render("index.html", TARGET=html.escape(TARGET_URL)))
        if path == "/admin":
            return self._html(render("admin.html"))
        if path == "/qr.svg":
            return self.qr_svg()
        if path == "/api/status":
            with _lock:
                st = STORE.load()
            return self._json(public_status(st, self._device()))
        if path == "/api/admin/state":
            with _lock:
                st = STORE.load()
            if not admin_configured(st):
                return self._json({"error": "setup", "setup": True}, 401)
            who = check_admin(st, self.headers.get("X-Admin-Key", ""))
            if not who:
                return self._json({"error": "Sai admin key"}, 401)
            data = public_status(st)
            data.update(scan_url=f"{self.base()}/s/{st['code']}", target_url=st["target_url"],
                        scan_total=st["scan_total"], denied_total=st["denied_total"],
                        devices=len(st["scanners"]), log=st["log"][-50:][::-1], store=STORE.name,
                        you=who, keys=[{"id": k["id"], "label": k["label"]} for k in st["admin_keys"]])
            return self._json(data)
        if path.startswith("/s/"):
            return self.handle_scan(path[3:])
        if path.startswith("/static/"):
            return self.static(path[len("/static/"):])
        return self._html(render("blocked.html", ICON="?", TITLE="Không tìm thấy trang",
                                 MSG="Đường dẫn này không tồn tại.", CLS="closed"), 404)

    def do_POST(self):
        path = urlparse(self.path).path
        if not path.startswith("/api/admin/"):
            return self._json({"error": "not found"}, 404)
        action = path[len("/api/admin/"):]
        body = self._read_json()
        with _lock:
            st = STORE.load()
            if action == "setup":
                if admin_configured(st):
                    return self._json({"error": "Admin key đã được thiết lập"}, 409)
                key = str(body.get("key") or "")
                if len(key) < 6:
                    return self._json({"error": "Admin key cần ít nhất 6 ký tự"}, 400)
                st["admin_keys"] = [{"id": secrets.token_hex(4), "label": "Chủ sở hữu", "hash": hash_key(st, key)}]
                STORE.save(st)
                return self._json({"ok": True})
            if not check_admin(st, self.headers.get("X-Admin-Key", "")):
                return self._json({"error": "Sai admin key"}, 401)

            now = time.time()
            if action == "state":
                if "enabled" in body:
                    st["enabled"] = bool(body["enabled"])
                if "limit" in body:
                    try:
                        st["limit"] = max(0, min(int(body["limit"]), 1_000_000))
                    except (TypeError, ValueError):
                        return self._json({"error": "Giới hạn phải là số nguyên ≥ 0"}, 400)
                if body.get("count_mode") in ("device", "scan"):
                    st["count_mode"] = body["count_mode"]
                if "auto_rotate" in body:
                    st["auto_rotate"] = bool(body["auto_rotate"])
            elif action == "schedule":
                try:
                    if body.get("clear"):
                        st["open_at"] = st["close_at"] = None
                    elif "extend_min" in body:
                        extra = float(body["extend_min"]) * 60
                        base = st["close_at"] if st["close_at"] and st["close_at"] > now else now
                        st["close_at"] = base + extra
                    else:
                        delay = max(0.0, float(body.get("delay_min") or 0)) * 60
                        dur = max(0.0, float(body.get("duration_min") or 0)) * 60
                        st["open_at"] = now + delay if delay else None
                        st["close_at"] = (now + delay + dur) if dur else None
                        st["enabled"] = True
                except (TypeError, ValueError):
                    return self._json({"error": "Số phút không hợp lệ"}, 400)
            elif action == "reset":
                st.update(scanners={}, scan_total=0, denied_total=0, log=[])
            elif action == "rotate":
                st["code"] = secrets.token_urlsafe(6)
                st["prev_codes"] = []
            elif action == "key-add":
                label = str(body.get("label") or "").strip()[:40]
                key = str(body.get("key") or "")
                if not label:
                    return self._json({"error": "Cần đặt tên cho key"}, 400)
                if len(key) < 6:
                    return self._json({"error": "Admin key cần ít nhất 6 ký tự"}, 400)
                h = hash_key(st, key)
                if any(k["hash"] == h for k in st["admin_keys"]):
                    return self._json({"error": "Key này đã tồn tại"}, 409)
                st["admin_keys"].append({"id": secrets.token_hex(4), "label": label, "hash": h})
            elif action == "key-delete":
                kid = body.get("id")
                if len(st["admin_keys"]) <= 1:
                    return self._json({"error": "Phải giữ lại ít nhất 1 admin key"}, 400)
                st["admin_keys"] = [k for k in st["admin_keys"] if k["id"] != kid]
            else:
                return self._json({"error": "unknown action"}, 404)
            STORE.save(st)
            return self._json({"ok": True, **public_status(st)})

    # -- features --
    def qr_svg(self):
        with _lock:
            code = STORE.load()["code"]
        dl = "dl" in parse_qs(urlparse(self.path).query)
        qr = segno.make(f"{self.base()}/s/{code}", error="m")
        buf = io.BytesIO()
        qr.save(buf, kind="svg", scale=10, border=2, dark="#000000", light="#ffffff",
                xmldecl=False, svgns=True, omitsize=True)
        headers = {"Content-Disposition": 'attachment; filename="m31_autocvat_qr.svg"'} if dl else None
        self._send(200, buf.getvalue(), "image/svg+xml", headers)

    def handle_scan(self, code: str):
        ua = (self.headers.get("User-Agent") or "")[:160]
        device = self._device() or secrets.token_urlsafe(9)
        set_cookie = {"Set-Cookie": f"{COOKIE_NAME}={device}; Max-Age=31536000; Path=/; SameSite=Lax"}
        now = time.time()

        with _lock:
            st = STORE.load()
            st["prev_codes"] = [c for c in st["prev_codes"] if c["until"] > now]
            valid = code == st["code"] or any(c["code"] == code for c in st["prev_codes"])
            if not valid:
                result = "invalid"
            else:
                p = phase(st, now)
                if p in ("closed", "scheduled", "expired"):
                    result = p
                elif st["count_mode"] == "device" and device in st["scanners"]:
                    result = "already"  # moi thiet bi chi duoc quet 1 lan
                elif p == "full":
                    result = "full"
                else:
                    result = "ok"
                    st["scan_total"] += 1
                    if st["auto_rotate"]:
                        st["prev_codes"].append({"code": st["code"], "until": now + ROTATE_GRACE})
                        st["code"] = secrets.token_urlsafe(6)

            if result == "ok":
                rec = st["scanners"].setdefault(device, {"first": vn_time(now), "hits": 0, "ua": ua})
                rec["last"] = vn_time(now)
                rec["hits"] += 1
            else:
                st["denied_total"] += 1
            st["log"] = (st["log"] + [{"t": vn_time(now), "result": result, "device": device[:6], "ua": ua}])[-MAX_LOG:]
            STORE.save(st)
            status = public_status(st)
            target = st["target_url"]

        if result == "ok":
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", target)
            self.send_header("Cache-Control", "no-store")
            self.send_header(*next(iter(set_cookie.items())))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        pages = {
            "closed": ("⏸", "Mã QR đang tạm đóng",
                       "Ban tổ chức đã tạm khoá mã QR này. Vui lòng thử lại sau."),
            "scheduled": ("⏳", "Chưa tới giờ mở mã",
                          "Mã QR sẽ được mở theo lịch. Hãy xem đồng hồ đếm ngược trên trang giới thiệu."),
            "expired": ("⌛", "Phiên quét đã kết thúc",
                        "Thời gian mở mã QR đã hết. Cảm ơn bạn đã quan tâm tới M31!"),
            "already": ("✓", "Bạn đã quét mã này rồi",
                        "Mỗi thiết bị chỉ được quét một lần để nhường lượt cho người khác."),
            "full": ("⛔", "Đã hết lượt quét",
                     f"Mã QR đã đạt giới hạn {status['limit']} lượt. Liên hệ Team A-005 để được mở thêm."),
            "invalid": ("✕", "Mã QR không còn hiệu lực",
                        "Mã này đã được thay mới. Hãy quét mã QR mới nhất trên trang giới thiệu."),
        }
        icon, title, msg = pages[result]
        self._html(render("blocked.html", ICON=icon, TITLE=title, MSG=msg, CLS=result), 403, set_cookie)

    def static(self, rel: str):
        p = (STATIC / rel).resolve()
        if STATIC not in p.parents or not p.is_file():
            return self._send(404, b"not found", "text/plain")
        ctype = "font/woff2" if p.suffix == ".woff2" else (mimetypes.guess_type(p.name)[0] or "application/octet-stream")
        if p.suffix == ".js":
            ctype = "text/javascript; charset=utf-8"
        body = p.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
