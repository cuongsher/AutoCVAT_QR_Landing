"""
AutoCVAT QR Landing - Team A-005
---------------------------------
Landing page + QR code co the BAT/TAT va GIOI HAN so nguoi quet.

QR KHONG chua link GitHub truc tiep. QR tro ve server nay (/s/<code>),
server kiem tra trang thai roi moi chuyen huong (302) sang GitHub.
Nho vay ma tat QR / het luot thi quet se khong ra link.

Chay:  python server.py [--port 8787] [--base http://IP-hoac-domain:8787]
"""
from __future__ import annotations

import argparse
import html
import io
import json
import mimetypes
import os
import secrets
import socket
import sys
import threading
import time
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

try:
    import segno
except ImportError:  # pragma: no cover
    sys.exit("Thieu thu vien 'segno'. Chay: pip install -r requirements.txt")

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
TEMPLATES = ROOT / "templates"
DATA = ROOT / "data"
STATE_FILE = DATA / "state.json"

TARGET_URL = "https://github.com/basduy05/tool_auto_labeling_cvat.git"
COOKIE_NAME = "acq_id"
MAX_LOG = 200

_lock = threading.Lock()


# ----------------------------------------------------------------- state ---
def _default_state() -> dict:
    return {
        "enabled": True,
        "limit": 50,            # 0 = khong gioi han
        "count_mode": "device",  # device = moi thiet bi tinh 1 lan | scan = moi lan quet tinh 1
        "code": secrets.token_urlsafe(6),
        "admin_key": secrets.token_urlsafe(9),
        "scanners": {},          # device_id -> {first, last, hits, ua}
        "scan_total": 0,         # so lan quet duoc chap nhan
        "denied_total": 0,
        "log": [],               # [{t, result, device, ua}]
        "target_url": TARGET_URL,
    }


def load_state() -> dict:
    DATA.mkdir(exist_ok=True)
    if STATE_FILE.exists():
        try:
            st = json.loads(STATE_FILE.read_text(encoding="utf-8"))
            base = _default_state()
            base.update(st)
            return base
        except (OSError, json.JSONDecodeError):
            pass
    st = _default_state()
    save_state(st)
    return st


def save_state(st: dict) -> None:
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, STATE_FILE)


STATE = load_state()


def used_count(st: dict) -> int:
    return len(st["scanners"]) if st["count_mode"] == "device" else st["scan_total"]


def public_status(st: dict) -> dict:
    used = used_count(st)
    limit = st["limit"]
    remaining = None if limit == 0 else max(limit - used, 0)
    if not st["enabled"]:
        state = "closed"
    elif remaining == 0:
        state = "full"
    else:
        state = "open"
    return {
        "state": state,
        "enabled": st["enabled"],
        "limit": limit,
        "used": used,
        "remaining": remaining,
        "count_mode": st["count_mode"],
    }


# ------------------------------------------------------------------ util ---
def lan_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # khong gui goi tin nao
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def render(name: str, **ctx) -> bytes:
    text = (TEMPLATES / name).read_text(encoding="utf-8")
    for k, v in ctx.items():
        text = text.replace("{{" + k + "}}", str(v))
    return text.encode("utf-8")


# --------------------------------------------------------------- handler ---
class Handler(BaseHTTPRequestHandler):
    server_version = "AutoCVAT-QR/1.0"
    base_url = ""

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

    def _is_admin(self) -> bool:
        key = self.headers.get("X-Admin-Key", "")
        return bool(key) and secrets.compare_digest(key, STATE["admin_key"])

    def _read_json(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > 10_000:
            return {}
        try:
            return json.loads(self.rfile.read(n))
        except json.JSONDecodeError:
            return {}

    def scan_url(self) -> str:
        return f"{self.base_url}/s/{STATE['code']}"

    def log_message(self, fmt, *args):  # gon log
        sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    # -- routing --
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/", "/index.html"):
            return self._html(render("index.html", TARGET=html.escape(STATE["target_url"])))
        if path == "/admin":
            return self._html(render("admin.html"))
        if path == "/qr.svg":
            return self.qr_svg()
        if path == "/api/status":
            with _lock:
                return self._json(public_status(STATE))
        if path == "/api/admin/state":
            if not self._is_admin():
                return self._json({"error": "Sai admin key"}, 401)
            with _lock:
                data = public_status(STATE)
                data.update(
                    scan_url=self.scan_url(),
                    target_url=STATE["target_url"],
                    scan_total=STATE["scan_total"],
                    denied_total=STATE["denied_total"],
                    devices=len(STATE["scanners"]),
                    log=STATE["log"][-50:][::-1],
                )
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
        if not self._is_admin():
            return self._json({"error": "Sai admin key"}, 401)
        body = self._read_json()
        action = path[len("/api/admin/"):]
        with _lock:
            if action == "state":
                if "enabled" in body:
                    STATE["enabled"] = bool(body["enabled"])
                if "limit" in body:
                    try:
                        STATE["limit"] = max(0, min(int(body["limit"]), 1_000_000))
                    except (TypeError, ValueError):
                        return self._json({"error": "Giới hạn phải là số nguyên ≥ 0"}, 400)
                if body.get("count_mode") in ("device", "scan"):
                    STATE["count_mode"] = body["count_mode"]
            elif action == "reset":
                STATE["scanners"] = {}
                STATE["scan_total"] = 0
                STATE["denied_total"] = 0
                STATE["log"] = []
            elif action == "rotate":
                STATE["code"] = secrets.token_urlsafe(6)
            else:
                return self._json({"error": "unknown action"}, 404)
            save_state(STATE)
            return self._json({"ok": True, **public_status(STATE)})

    # -- features --
    def qr_svg(self):
        qs = parse_qs(urlparse(self.path).query)
        dl = "dl" in qs
        qr = segno.make(self.scan_url(), error="m")
        buf = io.BytesIO()
        qr.save(buf, kind="svg", scale=10, border=2, dark="#000000", light="#ffffff",
                xmldecl=False, svgns=True, omitsize=True)
        headers = {"Content-Disposition": 'attachment; filename="autocvat_qr.svg"'} if dl else None
        self._send(200, buf.getvalue(), "image/svg+xml", headers)

    def handle_scan(self, code: str):
        ua = (self.headers.get("User-Agent") or "")[:160]
        cookie = SimpleCookie(self.headers.get("Cookie") or "")
        device = cookie[COOKIE_NAME].value if COOKIE_NAME in cookie else secrets.token_urlsafe(9)
        set_cookie = {"Set-Cookie": f"{COOKIE_NAME}={device}; Max-Age=31536000; Path=/; SameSite=Lax"}
        now = time.strftime("%Y-%m-%d %H:%M:%S")

        with _lock:
            st = STATE
            if code != st["code"]:
                result = "invalid"
            elif not st["enabled"]:
                result = "closed"
            else:
                known = device in st["scanners"]
                used = used_count(st)
                full = st["limit"] != 0 and used >= st["limit"]
                # che do "device": may da quet roi van vao lai duoc, khong ton them luot
                if st["count_mode"] == "device" and known:
                    result = "ok"
                elif full:
                    result = "full"
                else:
                    result = "ok"
                    st["scan_total"] += 1

            if result == "ok":
                rec = st["scanners"].setdefault(device, {"first": now, "hits": 0, "ua": ua})
                rec["last"] = now
                rec["hits"] += 1
            else:
                st["denied_total"] += 1
            st["log"].append({"t": now, "result": result, "device": device[:6], "ua": ua})
            st["log"] = st["log"][-MAX_LOG:]
            save_state(st)
            status = public_status(st)
            target = st["target_url"]

        if result == "ok":
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", target)
            self.send_header("Cache-Control", "no-store")
            self.send_header(*set_cookie.popitem())
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        pages = {
            "closed": ("⏸", "Mã QR đang tạm đóng",
                       "Ban tổ chức đã tạm khoá mã QR này. Vui lòng thử lại sau."),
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
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        if p.suffix == ".woff2":
            ctype = "font/woff2"
        body = p.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=86400")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)


def main():
    ap = argparse.ArgumentParser(description="AutoCVAT QR landing page")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8787)))
    ap.add_argument("--base", default=os.environ.get("PUBLIC_BASE_URL", ""),
                    help="URL cong khai ma dien thoai truy cap duoc (vd https://xxx.ngrok-free.app)")
    args = ap.parse_args()

    base = (args.base or f"http://{lan_ip()}:{args.port}").rstrip("/")
    Handler.base_url = base

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print("=" * 60)
    print(" AutoCVAT QR Landing - Team A-005")
    print(f" Landing page : {base}/")
    print(f" Trang quan ly: {base}/admin")
    print(f" Admin key    : {STATE['admin_key']}")
    print(f" QR tro toi   : {base}/s/{STATE['code']}")
    print("=" * 60)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
