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

import base64
import hashlib
import html
import re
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
from urllib.parse import parse_qs, unquote, urlparse

import segno

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "static"
TEMPLATES = ROOT / "templates"
DATA = ROOT / "data"

TARGET_URL = "https://github.com/basduy05/tool_auto_labeling_cvat.git"
COOKIE_NAME = "acq_id"
ADMIN_COOKIE = "acq_adm"
MAX_LOG = 200
REDIS_KEY = "autocvat_qr:state"
ONLINE_KEY = "autocvat_qr:online"
ADMIN_ONLINE_KEY = "autocvat_qr:admin_online"
AUDIT_KEY = "autocvat_qr:audit"
ONLINE_TTL = 15  # giay: nguoi dung duoc tinh la dang xem truc tuyen
ROTATE_GRACE = 10  # giay ma cu con dung duoc sau khi tu dong doi
TEAM_KEY = "autocvat_qr:team"
PHOTO_KEY = "autocvat_qr:photo:"
MAX_PHOTO = 450_000  # byte cua data URL anh (anh da nen o trinh duyet)

DEFAULT_TEAM = [
    {"id": "duy", "name": "Nguyễn Bá Duy", "role": "leader",
     "position": "P1 · Inference, Pre-NMS & ViT Embedding",
     "bio": "Phụ trách luồng P1 (đường găng): trích xuất pre_nms_count từ Ultralytics NMS, mã hóa Google ViT embedding (S4) và xuất hợp đồng S1 cho toàn bộ Pool/Calib/Test.",
     "tasks": ["prenms.py: bọc NMS Ultralytics đếm pre_nms_count (dự phòng iou=0.99)",
               "embed.py: trích xuất Google ViT embedding (S4) cho toàn Pool",
               "run_inference_v223.py & cập nhật detector_adapter.py / nodes/Inference.py",
               "Khởi chạy nhánh PAL trên Colab & xuất dữ liệu CLC/LIUS cho Fig. 2/3"]},
    {"id": "nhatanh", "name": "Hoàng Nhật Anh", "role": "member",
     "position": "P2 · Train YOLO11s, Vòng AL & Baselines",
     "bio": "Phụ trách luồng P2 (đường găng): chuyển nhãn BDD→YOLO 10 lớp, dựng vòng Active Learning 4 vòng và chạy song song Random / Entropy / PAL trên Colab & Kaggle T4.",
     "tasks": ["bdd_to_yolo.py & hàm train YOLO11s pretrained COCO (20 epoch, imgsz 640)",
               "pal_al_loop.py (port create_jsons/create_al_dataset từ PPAL)",
               "Baselines random_sampler.py & entropy_sampler.py (port từ PPAL)",
               "Chạy song song 4 vòng AL trên 3 tài khoản Colab + Kaggle T4 dự phòng"]},
    {"id": "cuong", "name": "Nguyễn Đức Cường", "role": "member",
     "position": "P3 · Lõi toán PAL, API & Widget CVAT",
     "bio": "Phụ trách luồng P3: triển khai đúng công thức paper PAL (CLC, LIUS, Class Budget, GUIDE), chốt fixture 20 ảnh, xây dựng API /m31/pal/* và nối Widget CVAT.",
     "tasks": ["m31_core/pal/{lius,budget,guide,selector}.py & tools/pal_select.py",
               "Hợp đồng S2, fixture 20 ảnh (tests/fixtures/pal_v223/) & unit test PAL",
               "Endpoint /m31/pal/score (biến thể CVAT) & /m31/pal/select (PAL gốc)",
               "Nối Widget CVAT hiển thị 3 thanh difficulty/novelty/relevance & phát hành v2.23.0"]},
    {"id": "hung", "name": "Phạm Mạnh Hùng", "role": "member",
     "position": "P4 · Dữ liệu sạch, Chống Leakage & Công sửa",
     "bio": "Phụ trách luồng P4 (Bước 0 chặn mọi bước sau): truy nguồn checkpoint, chia nhóm video + dHash ≤ 6, khóa Test SHA-256, chốt phạm vi và sinh dữ liệu công sửa/tiêm lỗi.",
     "tasks": ["build_split_v223.py: nhóm video + dHash ≤ 6, Pool 10k / Calib / Test 1k (S3)",
               "Báo cáo provenance, leakage.json (passed), bảng 3 trạng thái số liệu cũ",
               "Ma trận điểm yếu & scope_v2.23.json (mặc định pedestrian × night)",
               "edit_cost_v223.py (B_full bằng matcher T-04) & fault_inject.py (5 loại lỗi)"]},
    {"id": "kien", "name": "Đỗ Huy Kiên", "role": "member",
     "position": "P5 · Đánh giá, Thư viện ngoài & Tự sinh Báo cáo",
     "bio": "Phụ trách luồng P5: đánh giá hiệu chuẩn p_tp, tương quan công sửa (B_full & OC-cost), vẽ Fig. 2/3 theo paper PAL và tự sinh báo cáo results.md.",
     "tasks": ["thresholds_prereg.md (chốt ngưỡng Q11–Q12 trước khi xem Test)",
               "eval_v223.py: Brier, biểu đồ hiệu chuẩn 10 nhóm, Spearman ρ & Precision@k",
               "plot_v223.py: Fig. 2 (ranh giới CLC), Fig. 3 (không gian LIUS), đường mAP",
               "Tích hợp OC-cost (MIT, pot) & Cleanlab ObjectLab adapter (Apache-2.0)"]},
]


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
        "session_id": 1,
        "session_label": "Phiên #1",
        "log": [],
        "landing_scans": 0,
        "landing_log": [],
        "device_profiles": {},   # device_id[:6] -> {device_name, specs}
        "site_mode": "open",     # open | maintenance | private
        "site_open_at": None,    # epoch giay; None = khong hen gio tu mo
        "site_note": "",         # ghi chu tuy chinh khi khoa trang
        "target_url": TARGET_URL,
    }


def _merge(raw: dict | None) -> dict:
    st = _default_state()
    if raw:
        st.update(raw)
    # chuyen tu phien ban cu (1 admin_hash) sang danh sach key
    old = st.pop("admin_hash", "")
    if old and not st["admin_keys"]:
        st["admin_keys"] = [{"id": secrets.token_hex(4), "label": "Chủ sở hữu", "hash": old, "role": "owner"}]
    st.pop("admin_key", None)
    # gan phan quyen mac dinh cho key cu (Ba Duy / Chu so huu -> owner; con lai -> editor)
    if st["admin_keys"]:
        for k in st["admin_keys"]:
            if k.get("role") not in ("owner", "editor"):
                lbl = (k.get("label") or "").lower()
                k["role"] = "owner" if ("duy" in lbl or "chủ sở hữu" in lbl) else "editor"
        if not any(k.get("role") == "owner" for k in st["admin_keys"]):
            st["admin_keys"][0]["role"] = "owner"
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
        self.folder = folder
        self.path = folder / "state.json"

    def _kpath(self, key: str) -> Path:
        return self.folder / (re.sub(r"[^a-zA-Z0-9_-]", "_", key) + ".json")

    def get(self, key: str):
        try:
            return json.loads(self._kpath(key).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    def put(self, key: str, value) -> None:
        p = self._kpath(key)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, p)

    def delete(self, key: str) -> None:
        try:
            self._kpath(key).unlink()
        except OSError:
            pass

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

    def get(self, key: str):
        raw = self._cmd("GET", key)
        return None if raw is None else json.loads(raw)

    def put(self, key: str, value) -> None:
        self._cmd("SET", key, json.dumps(value, ensure_ascii=False))

    def delete(self, key: str) -> None:
        self._cmd("DEL", key)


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


def effective_site_mode(st: dict, now: float) -> str:
    """Trang thai thuc te cua landing page tai thoi diem now (tu mo khi het dem nguoc)."""
    mode = st.get("site_mode") or "open"
    if mode not in ("maintenance", "private"):
        return "open"
    open_at = st.get("site_open_at")
    if open_at and now >= float(open_at):
        return "open"
    return mode


def public_status(st: dict, device: str | None = None) -> dict:
    now = time.time()
    used = used_count(st)
    limit = st["limit"]
    s_mode = effective_site_mode(st, now)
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
        "site_mode": s_mode,
        "site_open_at": st.get("site_open_at") if s_mode != "open" else None,
        "site_locked": s_mode != "open",
    }


def hash_key(st: dict, key: str) -> str:
    return hashlib.sha256((st["admin_salt"] + key).encode()).hexdigest()


def _key_stream(salt: str, kid: str, n: int) -> bytes:
    out, i = bytearray(), 0
    while len(out) < n:
        out.extend(hashlib.sha256(f"{salt}:kv:{kid}:{i}".encode()).digest())
        i += 1
    return bytes(out[:n])


def seal_key(st: dict, kid: str, plain: str) -> str:
    raw = plain.encode("utf-8")
    pad = _key_stream(st["admin_salt"], kid, len(raw))
    return base64.urlsafe_b64encode(bytes(a ^ b for a, b in zip(raw, pad))).decode("ascii")


def unseal_key(st: dict, kid: str, token: str | None) -> str:
    if not token:
        return ""
    try:
        enc = base64.urlsafe_b64decode(token.encode("ascii"))
        pad = _key_stream(st["admin_salt"], kid, len(enc))
        return bytes(a ^ b for a, b in zip(enc, pad)).decode("utf-8")
    except Exception:
        return ""


def admin_cookie_token(st: dict) -> str:
    return hashlib.sha256((st["admin_salt"] + ":admin_preview").encode()).hexdigest()[:32]


def has_admin_cookie(st: dict, cookie_header: str) -> bool:
    if not cookie_header or not admin_configured(st):
        return False
    c = SimpleCookie(cookie_header)
    if ADMIN_COOKIE not in c:
        return False
    return secrets.compare_digest(c[ADMIN_COOKIE].value, admin_cookie_token(st))


def admin_configured(st: dict) -> bool:
    return bool(os.environ.get("ADMIN_KEY") or st["admin_keys"])


def check_admin(st: dict, key: str) -> str | None:
    """Tra ve ten (label) cua key neu hop le, nguoc lai None."""
    info = check_admin_info(st, key)
    return info["label"] if info else None


def check_admin_info(st: dict, key: str) -> dict | None:
    """Tra ve {id, label, hash, role} cua key neu hop le, nguoc lai None."""
    if not key:
        return None
    env_key = os.environ.get("ADMIN_KEY")
    if env_key and secrets.compare_digest(key, env_key):
        return {"id": "env", "label": "ADMIN_KEY (env)", "hash": "", "role": "owner"}
    h = hash_key(st, key)
    for k in st["admin_keys"]:
        if secrets.compare_digest(h, k["hash"]):
            return k
    return None


def append_audit(who: str, role: str, action: str, detail: str, now: float | None = None) -> None:
    try:
        cur = STORE.get(AUDIT_KEY)
        if not isinstance(cur, list):
            cur = []
        cur.append({
            "t": vn_time(now),
            "who": _clean_text(who, 40),
            "role": role,
            "action": _clean_text(action, 32),
            "detail": _clean_text(detail, 180),
        })
        STORE.put(AUDIT_KEY, cur[-MAX_LOG:])
    except Exception:
        pass


def get_audit() -> list[dict]:
    try:
        cur = STORE.get(AUDIT_KEY)
        return list(cur)[-100:][::-1] if isinstance(cur, list) else []
    except Exception:
        return []


def touch_admin_online(kid: str, now: float) -> dict:
    try:
        cur = STORE.get(ADMIN_ONLINE_KEY)
        if not isinstance(cur, dict):
            cur = {}
        prev = cur.get(kid) if isinstance(cur.get(kid), dict) else None
        if prev and (now - float(prev.get("last") or 0)) <= ONLINE_TTL:
            since = float(prev.get("since") or now)
        else:
            since = now
        cur[kid] = {"since": since, "last": now}
        STORE.put(ADMIN_ONLINE_KEY, cur)
        return cur
    except Exception:
        return {}


def mark_admin_offline(kid: str, now: float) -> None:
    try:
        cur = STORE.get(ADMIN_ONLINE_KEY)
        if isinstance(cur, dict) and kid in cur and isinstance(cur[kid], dict):
            cur[kid]["last"] = now - ONLINE_TTL - 1
            STORE.put(ADMIN_ONLINE_KEY, cur)
    except Exception:
        pass


def load_team() -> list[dict]:
    team = STORE.get(TEAM_KEY)
    if not isinstance(team, list) or not team:
        team = [dict(m, photo_ver=None) for m in DEFAULT_TEAM]
    return team


def photo_url(m: dict) -> str:
    if m.get("photo_ver"):
        return f"/team-photo/{m['id']}?v={m['photo_ver']}"
    if (STATIC / "team" / f"{m['id']}.jpg").is_file():
        return f"/static/team/{m['id']}.jpg"
    return ""


def public_team(team: list[dict]) -> list[dict]:
    return [{k: m.get(k) for k in ("id", "name", "role", "position", "bio", "tasks")} | {"photo": photo_url(m)}
            for m in team]


def team_rev(team: list[dict]) -> str:
    raw = json.dumps(team, sort_keys=True, ensure_ascii=False).encode("utf-8")
    return hashlib.sha1(raw).hexdigest()[:12]


def _clean_text(v, n: int) -> str:
    return str(v or "").strip()[:n]


def initials(name: str) -> str:
    parts = name.split()
    return ((parts[-2][0] if len(parts) > 1 else "") + (parts[-1][0] if parts else "?")).upper()


def team_html(team: list[dict]) -> str:
    e = html.escape
    out = []
    for m in public_team(team):
        lead = m["role"] == "leader"
        img = (f'<img src="{e(m["photo"])}" alt="Ảnh {e(m["name"])}" loading="lazy" onerror="this.remove()">'
               if m["photo"] else "")
        tasks = "".join(f"<li>{e(x)}</li>" for x in (m["tasks"] or []))
        out.append(f"""
    <article class="card member{' is-lead' if lead else ''} reveal" tabindex="0">
      <div class="avatar">{img}<span>{e(initials(m['name']))}</span></div>
      <h3>{e(m['name'])}</h3>
      <div class="m-role{' lead' if lead else ''}">{'👑 Leader' if lead else 'Member'}</div>
      <div class="m-info" aria-label="Thông tin {e(m['name'])}">
        <div class="m-info-name">{e(m['name'])}</div>
        <div class="m-info-pos">{e(m['position'] or '')}</div>
        <p>{e(m['bio'] or '')}</p>
        {f'<ul>{tasks}</ul>' if tasks else ''}
      </div>
    </article>""")
    return "".join(out)


def render(name: str, **ctx) -> bytes:
    text = (TEMPLATES / name).read_text(encoding="utf-8")
    for k, v in ctx.items():
        text = text.replace("{{" + k + "}}", str(v))
    return text.encode("utf-8")


def vn_time(ts: float | None = None) -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime((ts or time.time()) + 7 * 3600))


MODEL_MAP = (
    ("SM-S938", "Galaxy S25 Ultra"), ("SM-S936", "Galaxy S25+"), ("SM-S931", "Galaxy S25"),
    ("SM-S928", "Galaxy S24 Ultra"), ("SM-S926", "Galaxy S24+"), ("SM-S921", "Galaxy S24"),
    ("SM-S918", "Galaxy S23 Ultra"), ("SM-S916", "Galaxy S23+"), ("SM-S911", "Galaxy S23"),
    ("SM-S908", "Galaxy S22 Ultra"), ("SM-S906", "Galaxy S22+"), ("SM-S901", "Galaxy S22"),
    ("SM-G998", "Galaxy S21 Ultra"), ("SM-G996", "Galaxy S21+"), ("SM-G991", "Galaxy S21"),
    ("SM-F956", "Galaxy Z Fold6"), ("SM-F946", "Galaxy Z Fold5"), ("SM-F936", "Galaxy Z Fold4"),
    ("SM-F741", "Galaxy Z Flip6"), ("SM-F731", "Galaxy Z Flip5"), ("SM-F721", "Galaxy Z Flip4"),
    ("SM-A556", "Galaxy A55"), ("SM-A546", "Galaxy A54"), ("SM-A536", "Galaxy A53"),
    ("SM-A356", "Galaxy A35"), ("SM-A346", "Galaxy A34"), ("SM-A155", "Galaxy A15"),
    ("SM-A156", "Galaxy A15 5G"), ("SM-A055", "Galaxy A05"), ("SM-A057", "Galaxy A05s"),
    ("SM-M546", "Galaxy M54"), ("SM-M346", "Galaxy M34"), ("SM-X", "Galaxy Tab"),
)

IPHONE_SCREENS = {
    (440, 956, 3): "iPhone 16 Pro Max",
    (402, 874, 3): "iPhone 16 Pro",
    (430, 932, 3): "iPhone 14/15/16 Plus·Pro Max",
    (393, 852, 3): "iPhone 14 Pro / 15 / 16",
    (390, 844, 3): "iPhone 12 / 13 / 14",
    (428, 926, 3): "iPhone 12/13 Pro Max · 14 Plus",
    (375, 812, 3): "iPhone X/XS/11 Pro · 12/13 mini",
    (414, 896, 3): "iPhone XS Max / 11 Pro Max",
    (414, 896, 2): "iPhone XR / 11",
    (414, 736, 3): "iPhone 6+/7+/8+",
    (375, 667, 2): "iPhone SE / 6 / 7 / 8",
}


def friendly_model(raw: str) -> str:
    m = raw.strip()
    if not m or m in ("K", "Mobile", "wv", "U", "Linux"):
        return ""
    up = m.upper()
    for prefix, name in MODEL_MAP:
        if up.startswith(prefix):
            return f"Samsung {name} ({m})"
    if up.startswith("SM-"):
        return f"Samsung {m}"
    if up.startswith("PIXEL"):
        return f"Google {m}"
    if up.startswith("CPH"):
        return f"OPPO {m}"
    if up.startswith("RMX"):
        return f"Realme {m}"
    if re.match(r"^V2\d{3}", up):
        return f"vivo {m}"
    if re.match(r"^2[1-5]\d{5,}[A-Z]{1,3}$", up):
        return f"Xiaomi/Redmi {m}"
    return m[:34]


def detect_browser(ua: str) -> str:
    for pat, name in (
        (r"Zalo", "Zalo"),
        (r"FBAN|FBAV", "Facebook"),
        (r"Instagram", "Instagram"),
        (r"MicroMessenger", "WeChat"),
        (r"Line/", "LINE"),
        (r"TikTok|musical_ly", "TikTok"),
        (r"SamsungBrowser", "Samsung"),
        (r"EdgA|EdgiOS|Edg/", "Edge"),
        (r"OPR/|Opera", "Opera"),
        (r"CriOS|Chrome/", "Chrome"),
        (r"FxiOS|Firefox/", "Firefox"),
        (r"Safari/", "Safari"),
    ):
        if re.search(pat, ua):
            return name
    return ""


def parse_device_info(headers, client_ip: str = "", client_meta: dict | None = None) -> tuple[str, str, str]:
    """Tach ten thiet bi/HDH/trinh duyet de doc + khu vuc/IP + thong so phan cung."""
    ua = (headers.get("User-Agent") or "")[:240]
    cm = client_meta or {}
    ch_model = str(cm.get("model") or headers.get("Sec-CH-UA-Model") or "").strip().strip('"')
    ch_ver = str(cm.get("platformVersion") or headers.get("Sec-CH-UA-Platform-Version") or "").strip().strip('"')
    sw, sh = int(cm.get("sw") or 0), int(cm.get("sh") or 0)
    dpr = round(float(cm.get("dpr") or 0))

    # 1. OS + model
    if "iPhone" in ua:
        m = re.search(r"OS (\d+(?:_\d+)?)", ua)
        ver = f" iOS {m.group(1).replace('_', '.')}" if m else ""
        key = (min(sw, sh), max(sw, sh), dpr) if sw and sh and dpr else None
        guess = IPHONE_SCREENS.get(key, "iPhone") if key else "iPhone"
        os_part = f"📱 {guess}{ver}"
    elif "iPad" in ua:
        os_part = "📱 iPad"
    elif "Android" in ua:
        m = re.search(r"Android\s+([\d.]+)", ua)
        ver_str = ch_ver.split(".")[0] if ch_ver and ch_ver != "0.0.0" else (m.group(1) if m else "")
        ver = f" {ver_str}" if ver_str else ""
        model = friendly_model(ch_model)
        if not model:
            mm = re.search(r"Android[^;]*;\s*([^;)]+)", ua)
            if mm:
                cand = re.sub(r"\s+Build/.*$", "", mm.group(1)).strip()
                if cand and not cand.startswith("zh-"):
                    model = friendly_model(cand)
        os_part = f"📱 Android{ver}" + (f" · {model}" if model else "")
    elif "Windows" in ua:
        win_v = ""
        if ch_ver:
            try:
                major = int(ch_ver.split(".")[0])
                win_v = " 11" if major >= 13 else (" 10" if major >= 1 else "")
            except ValueError:
                pass
        os_part = f"💻 Windows{win_v}"
    elif "Macintosh" in ua or "Mac OS X" in ua:
        os_part = "💻 macOS"
    elif "Linux" in ua:
        os_part = "💻 Linux"
    else:
        os_part = "🌐 Thiết bị khác"

    app = detect_browser(ua)
    device_name = f"{os_part} · {app}" if app else os_part

    # 2. Extra hardware specs from client_meta
    spec_parts = []
    if sw and sh:
        spec_parts.append(f"{sw}×{sh}" + (f"@{dpr}x" if dpr else ""))
    gpu = _clean_text(cm.get("gpu"), 42)
    if gpu:
        gpu = re.sub(r"^ANGLE\s*\([^,]+,\s*", "", gpu).rstrip(")")
        gpu = re.sub(r"\s*Direct3D.*$", "", gpu).strip()[:36]
        if gpu:
            spec_parts.append(gpu)
    cores = int(cm.get("cores") or 0)
    mem = cm.get("mem")
    if cores or mem:
        spec_parts.append("/".join(p for p in (f"{cores}C" if cores else "", f"{mem}GB" if mem else "") if p))
    net = _clean_text(cm.get("net"), 12)
    if net:
        spec_parts.append(net.upper())
    vw, vh = int(cm.get("vw") or 0), int(cm.get("vh") or 0)
    if vw and vh:
        orient = "dọc" if vh >= vw else "ngang"
        spec_parts.append(f"VP {vw}×{vh} ({orient})")
    bat = _clean_text(cm.get("bat"), 12)
    if bat:
        spec_parts.append(f"🔋{bat}")
    lang = _clean_text(cm.get("lang"), 12)
    tz = _clean_text(cm.get("tz"), 28)
    if lang:
        spec_parts.append(lang + (f"/{tz.split('/')[-1]}" if tz else ""))
    if cm.get("saveData"):
        spec_parts.append("SaveData")
    if cm.get("reducedMotion"):
        spec_parts.append("ReducedMotion")
    specs = " · ".join(spec_parts)[:180]

    # 2b. Performance telemetry (phuc vu toi uu hieu nang)
    perf_parts = []
    for k, lbl, unit in (("ttfb", "TTFB", "ms"), ("fcp", "FCP", "ms"), ("lcp", "LCP", "ms"), ("load", "Load", "ms")):
        v = cm.get(k)
        if isinstance(v, (int, float)) and 0 < v < 60000:
            perf_parts.append(f"{lbl} {int(round(v))}{unit}")
    cls_v = cm.get("cls")
    if isinstance(cls_v, (int, float)) and 0 <= cls_v < 10:
        if cls_v > 0:
            perf_parts.append(f"CLS {cls_v:.3f}")
    fps = cm.get("fps")
    if isinstance(fps, (int, float)) and 1 <= fps <= 240:
        perf_parts.append(f"{int(round(fps))}fps")
    fps3d = cm.get("fps3d")
    if isinstance(fps3d, (int, float)) and 1 <= fps3d <= 240:
        perf_parts.append(f"3D:{int(round(fps3d))}fps")
    webgl = _clean_text(cm.get("webgl"), 10)
    if webgl:
        perf_parts.append(webgl)
    rtt = cm.get("rtt")
    down = cm.get("down")
    if (isinstance(rtt, (int, float)) and rtt > 0) or (isinstance(down, (int, float)) and down > 0):
        net_s = "/".join(p for p in (
            f"{int(round(rtt))}ms" if isinstance(rtt, (int, float)) and rtt > 0 else "",
            f"{down:g}Mbps" if isinstance(down, (int, float)) and down > 0 else "",
        ) if p)
        if net_s:
            perf_parts.append(net_s)
    perf = " · ".join(perf_parts)[:180]

    # 2c. UX / Engagement & Errors
    ux_parts = []
    dwell = cm.get("dwell")
    if isinstance(dwell, (int, float)) and dwell >= 1:
        ux_parts.append(f"{int(round(dwell))}s")
    scroll = cm.get("scroll")
    if isinstance(scroll, (int, float)) and scroll > 0:
        ux_parts.append(f"cuộn {min(100, int(round(scroll)))}%")
    egg_taps = int(cm.get("eggTaps") or 0)
    if egg_taps > 0:
        ux_parts.append(f"🥚×{egg_taps}")
    if cm.get("qrReveal"):
        ux_parts.append("Mở QR")
    if cm.get("used3d"):
        ux_parts.append("Xem 3D")
    tabs = _clean_text(cm.get("tabs"), 30)
    if tabs:
        ux_parts.append(f"Tab:{tabs}")
    clicks = _clean_text(cm.get("clicks"), 120)
    if clicks:
        ux_parts.append(f"Bấm:{clicks}")
    ref = _clean_text(cm.get("ref"), 40)
    if ref:
        ux_parts.append(f"từ {ref}")
    ux = " · ".join(ux_parts)[:240]
    err = _clean_text(cm.get("err"), 100)

    # 3. Location / IP (Vercel cung cap x-vercel-ip-city / country)
    city = unquote(headers.get("X-Vercel-IP-City") or "").strip()
    country = (headers.get("X-Vercel-IP-Country") or "").strip()
    ip = (headers.get("X-Forwarded-For") or "").split(",")[0].strip() or client_ip
    loc_parts = [p for p in (city, country) if p]
    if loc_parts:
        loc = ", ".join(loc_parts) + (f" ({ip})" if ip else "")
    else:
        loc = ip or "—"
    return device_name[:95], loc[:60], specs, perf, ux, err


def _prune_online(raw: dict | None, now: float) -> dict:
    if not isinstance(raw, dict):
        return {}
    return {k: v for k, v in raw.items()
            if isinstance(v, dict) and now - float(v.get("ts") or 0) <= ONLINE_TTL}


def touch_online(vid: str, device_name: str, loc: str, now: float) -> int:
    try:
        cur = _prune_online(STORE.get(ONLINE_KEY), now)
        cur[vid[:24]] = {"ts": now, "dev": device_name, "loc": loc}
        if len(cur) > 500:
            cur = dict(sorted(cur.items(), key=lambda kv: kv[1]["ts"])[-400:])
        STORE.put(ONLINE_KEY, cur)
        return len(cur)
    except Exception:
        return 0


def get_online(now: float) -> list[dict]:
    try:
        cur = _prune_online(STORE.get(ONLINE_KEY), now)
        items = sorted(cur.items(), key=lambda kv: kv[1]["ts"], reverse=True)
        return [{"id": k[:6], "device_name": v.get("dev") or "—",
                 "loc": v.get("loc") or "—", "ago": max(0, int(now - float(v.get("ts") or now)))}
                for k, v in items]
    except Exception:
        return []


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
        self.send_header("Accept-CH", "Sec-CH-UA-Model, Sec-CH-UA-Platform, Sec-CH-UA-Platform-Version")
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
        if n <= 0 or n > 700_000:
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
        parsed = urlparse(self.path)
        path = parsed.path
        if path in ("/", "/index.html"):
            hdrs = None
            qs = parse_qs(parsed.query)
            if self.command != "HEAD" and "from" not in qs:
                try:
                    dev = self._record_landing_visit("web")
                    hdrs = {"Set-Cookie": f"{COOKIE_NAME}={dev}; Max-Age=31536000; Path=/; SameSite=Lax"}
                except Exception:
                    pass
            try:
                with _lock:
                    st_site = STORE.load()
                now = time.time()
                eff_mode = effective_site_mode(st_site, now)
            except Exception:
                st_site, eff_mode, now = {}, "open", time.time()
            if eff_mode != "open" and not has_admin_cookie(st_site, self.headers.get("Cookie") or ""):
                is_maint = eff_mode == "maintenance"
                icon = "🔧" if is_maint else "🔒"
                badge = "ĐANG BẢO TRÌ" if is_maint else "CHƯA CÔNG KHAI"
                title = "Hệ thống đang bảo trì" if is_maint else "Dự án chưa được công khai"
                default_msg = (
                    "Đội ngũ Team A-005 đang nâng cấp hệ thống. Trang sẽ tự động mở lại ngay khi hoàn tất."
                    if is_maint else
                    "Dự án AutoCVAT + M31 đang trong giai đoạn chuẩn bị trước giờ công bố chính thức."
                )
                note = _clean_text(st_site.get("site_note"), 220) or default_msg
                open_at = st_site.get("site_open_at")
                return self._html(render(
                    "locked.html",
                    CLS=eff_mode, ICON=icon, BADGE=badge, TITLE=title,
                    MSG=html.escape(note),
                    OPEN_AT=str(float(open_at)) if open_at else "null",
                    SERVER_NOW=str(now),
                ), 200, headers=hdrs)
            try:
                team = load_team()
            except Exception:  # Redis loi -> van hien trang voi du lieu mac dinh
                team = [dict(m, photo_ver=None) for m in DEFAULT_TEAM]
            cookie = SimpleCookie(self.headers.get("Cookie") or "")
            unlocked = "acq_ok" in cookie and cookie["acq_ok"].value == "1"
            repo_url = html.escape(TARGET_URL) if unlocked else ""
            body = render("index.html", TARGET=html.escape(TARGET_URL), REPO_URL=repo_url, TEAM=team_html(team))
            if eff_mode != "open":
                lbl = "ĐANG BẢO TRÌ" if eff_mode == "maintenance" else "CHƯA CÔNG KHAI"
                pill = (
                    f'<a href="/admin" style="position:fixed;left:12px;bottom:12px;z-index:9000;'
                    f'background:#0f172a;color:#fbbf24;border:2px solid #000;border-radius:6px;'
                    f'box-shadow:3px 3px 0 #000;padding:6px 11px;font-size:12px;font-weight:800;'
                    f'text-decoration:none">🔓 Xem trước Admin · Khách đang thấy: {lbl}</a></body>'
                ).encode("utf-8")
                body = body.replace(b"</body>", pill, 1)
            return self._html(body, headers=hdrs)
        if path == "/api/team":
            with _lock:
                team = load_team()
            return self._json({"members": public_team(team), "rev": team_rev(team)})
        if path.startswith("/team-photo/"):
            return self.team_photo(path[len("/team-photo/"):])
        if path == "/admin":
            return self._html(render("admin.html"))
        if path == "/qr.svg":
            return self.qr_svg()
        if path == "/qr-landing.svg":
            return self.qr_landing_svg()
        if path == "/go":
            return self.handle_landing_scan()
        if path == "/api/status":
            qs = parse_qs(parsed.query)
            vid = (qs.get("vid") or [""])[0].strip()[:24]
            dev = self._device()
            now = time.time()
            with _lock:
                st = STORE.load()
                online_now = 0
                if vid:
                    cip = self.client_address[0] if self.client_address else ""
                    dname, loc, _, _, _, _ = parse_device_info(self.headers, cip)
                    if dev:
                        prof = (st.get("device_profiles") or {}).get(dev[:6])
                        if prof and prof.get("device_name"):
                            dname = prof["device_name"]
                    online_now = touch_online(vid, dname, loc, now)
            res = public_status(st, dev)
            res["online_now"] = online_now
            return self._json(res)
        if path == "/api/admin/state":
            now = time.time()
            with _lock:
                st = STORE.load()
                online_list = get_online(now)
                t_rev = team_rev(load_team())
            if not admin_configured(st):
                return self._json({"error": "setup", "setup": True}, 401)
            who_info = check_admin_info(st, self.headers.get("X-Admin-Key", ""))
            if not who_info:
                return self._json({"error": "Sai admin key"}, 401)
            raw_hdr_key = self.headers.get("X-Admin-Key", "")
            if who_info.get("id") != "env" and not who_info.get("secret") and raw_hdr_key:
                with _lock:
                    st = STORE.load()
                    for k in st["admin_keys"]:
                        if k["id"] == who_info["id"] and not k.get("secret"):
                            k["secret"] = seal_key(st, k["id"], raw_hdr_key)
                            STORE.save(st)
                            break
            adm_pres = touch_admin_online(who_info["id"], now)
            is_owner = who_info.get("role") == "owner"
            keys_out = []
            for k in st["admin_keys"]:
                pr = adm_pres.get(k["id"]) if isinstance(adm_pres.get(k["id"]), dict) else None
                last = float(pr.get("last") or 0) if pr else 0.0
                since = float(pr.get("since") or 0) if pr else 0.0
                is_on = bool(last and (now - last) <= ONLINE_TTL)
                item = {
                    "id": k["id"],
                    "label": k["label"],
                    "role": k.get("role", "editor"),
                    "is_me": k["id"] == who_info["id"],
                    "online": is_on,
                    "online_sec": max(0, int(now - since)) if is_on and since else 0,
                    "last_seen": last if last > 0 else None,
                }
                if k["id"] == who_info["id"]:
                    item["secret"] = unseal_key(st, k["id"], k.get("secret"))
                keys_out.append(item)
            data = public_status(st)
            data.update(scan_url=f"{self.base()}/s/{st['code']}", target_url=st["target_url"],
                        scan_total=st["scan_total"], denied_total=st["denied_total"],
                        devices=len(st["scanners"]), log=st["log"][-80:][::-1] if is_owner else [], store=STORE.name,
                        session_id=st.get("session_id", 1), session_label=st.get("session_label", "Phiên #1"),
                        landing_qr_url=f"{self.base()}/go", landing_scans=st.get("landing_scans", 0),
                        landing_log=st.get("landing_log", [])[-100:][::-1] if is_owner else [],
                        online_now=len(online_list), online_list=online_list if is_owner else [],
                        team_rev=t_rev,
                        site_mode_cfg=st.get("site_mode", "open"),
                        site_open_at_cfg=st.get("site_open_at"),
                        site_note=st.get("site_note", ""),
                        audit=get_audit() if is_owner else [],
                        you=who_info["label"], you_id=who_info["id"], you_role=who_info.get("role", "editor"),
                        keys=keys_out if is_owner else [k for k in keys_out if k["is_me"]])
            adm_hdr = {"Set-Cookie": f"{ADMIN_COOKIE}={admin_cookie_token(st)}; Max-Age=43200; Path=/; HttpOnly; SameSite=Lax"}
            return self._send(200, json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8", adm_hdr)
        if path.startswith("/s/"):
            return self.handle_scan(path[3:])
        if path.startswith("/static/"):
            return self.static(path[len("/static/"):])
        return self._html(render("blocked.html", ICON="?", TITLE="Không tìm thấy trang",
                                 MSG="Đường dẫn này không tồn tại.", CLS="closed"), 404)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/visit-meta":
            return self.handle_visit_meta()
        if path == "/api/admin/logout":
            with _lock:
                st_l = STORE.load()
                who_l = check_admin_info(st_l, self.headers.get("X-Admin-Key", ""))
                if who_l:
                    mark_admin_offline(who_l["id"], time.time())
            clr = {"Set-Cookie": f"{ADMIN_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax"}
            return self._send(200, b'{"ok":true}', "application/json; charset=utf-8", clr)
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
                kid0 = secrets.token_hex(4)
                st["admin_keys"] = [{"id": kid0, "label": "Bá Duy", "hash": hash_key(st, key), "role": "owner", "secret": seal_key(st, kid0, key)}]
                STORE.save(st)
                append_audit("Bá Duy", "owner", "setup", "Thiết lập admin key đầu tiên (Toàn quyền)")
                return self._json({"ok": True})
            caller = check_admin_info(st, self.headers.get("X-Admin-Key", ""))
            if not caller:
                return self._json({"error": "Sai admin key"}, 401)
            is_owner = caller.get("role") == "owner"
            owner_only = ("state", "schedule", "site", "reset", "rotate", "key-add", "key-role")
            if action in owner_only and not is_owner:
                return self._json({"error": "Bạn chỉ có quyền chỉnh sửa mục Thành viên"}, 403)

            now = time.time()
            if action == "state":
                changes = []
                if "enabled" in body:
                    st["enabled"] = bool(body["enabled"])
                    changes.append("Mở QR" if st["enabled"] else "Đóng QR")
                if "limit" in body:
                    try:
                        st["limit"] = max(0, min(int(body["limit"]), 1_000_000))
                        changes.append(f"Giới hạn={st['limit']}")
                    except (TypeError, ValueError):
                        return self._json({"error": "Giới hạn phải là số nguyên ≥ 0"}, 400)
                if body.get("count_mode") in ("device", "scan"):
                    st["count_mode"] = body["count_mode"]
                    changes.append(f"Đếm={st['count_mode']}")
                if "auto_rotate" in body:
                    st["auto_rotate"] = bool(body["auto_rotate"])
                    changes.append("Tự đổi mã=" + ("Bật" if st["auto_rotate"] else "Tắt"))
                if changes:
                    append_audit(caller["label"], caller["role"], "Cài đặt QR", ", ".join(changes), now)
            elif action == "schedule":
                try:
                    if body.get("clear"):
                        st["open_at"] = st["close_at"] = None
                        append_audit(caller["label"], caller["role"], "Hẹn giờ QR", "Xoá lịch hẹn giờ", now)
                    elif "extend_min" in body:
                        extra = float(body["extend_min"]) * 60
                        base = st["close_at"] if st["close_at"] and st["close_at"] > now else now
                        st["close_at"] = base + extra
                        append_audit(caller["label"], caller["role"], "Hẹn giờ QR", f"Gia hạn +{body['extend_min']} phút", now)
                    else:
                        delay_min = max(0.0, float(body.get("delay_min") or 0))
                        dur_min = max(0.0, float(body.get("duration_min") or 0))
                        delay = delay_min * 60
                        dur = dur_min * 60
                        st["open_at"] = now + delay if delay else None
                        st["close_at"] = (now + delay + dur) if dur else None
                        st["enabled"] = True
                        # Tạo phiên mới và tự đặt lại bộ đếm nhưng giữ nguyên lịch sử
                        sid = int(st.get("session_id") or 1) + 1
                        dur_txt = f"{dur_min:g}p" if dur_min else "mở"
                        delay_txt = f"chờ {delay_min:g}p · " if delay_min else ""
                        label = f"Phiên #{sid} · {vn_time(now)[11:16]} ({delay_txt}{dur_txt})"
                        st["session_id"] = sid
                        st["session_label"] = label
                        st.update(scanners={}, scan_total=0, denied_total=0)
                        st["log"] = (st["log"] + [{
                            "t": vn_time(now),
                            "result": "session",
                            "device": "ADMIN",
                            "session": label,
                            "ua": f"Bắt đầu {label} · tự đặt lại bộ đếm",
                        }])[-MAX_LOG:]
                        append_audit(caller["label"], caller["role"], "Hẹn giờ QR", f"Bắt đầu {label}", now)
                except (TypeError, ValueError):
                    return self._json({"error": "Số phút không hợp lệ"}, 400)
            elif action == "site":
                mode = body.get("site_mode")
                s_changes = []
                if mode in ("open", "maintenance", "private"):
                    st["site_mode"] = mode
                    if mode == "open":
                        st["site_open_at"] = None
                    s_changes.append(f"Chế độ={mode}")
                if "site_note" in body:
                    st["site_note"] = _clean_text(body.get("site_note"), 220)
                    s_changes.append("Cập nhật ghi chú")
                if body.get("clear_timer"):
                    st["site_open_at"] = None
                    s_changes.append("Xoá đếm ngược")
                elif "delay_min" in body:
                    try:
                        dm = max(0.0, float(body["delay_min"]))
                        st["site_open_at"] = (now + dm * 60) if dm > 0 else None
                        if dm > 0 and st.get("site_mode") == "open":
                            st["site_mode"] = "private"
                        s_changes.append(f"Mở sau {dm:g}p")
                    except (TypeError, ValueError):
                        return self._json({"error": "Số phút không hợp lệ"}, 400)
                elif "open_at" in body:
                    try:
                        val = body["open_at"]
                        st["site_open_at"] = float(val) if val else None
                        if st["site_open_at"] and st.get("site_mode") == "open":
                            st["site_mode"] = "private"
                        s_changes.append(f"Hẹn mở {vn_time(st['site_open_at'])}" if st["site_open_at"] else "Bỏ lịch mở")
                    except (TypeError, ValueError):
                        return self._json({"error": "Thời gian mở không hợp lệ"}, 400)
                if s_changes:
                    append_audit(caller["label"], caller["role"], "Khoá Landing", ", ".join(s_changes), now)
            elif action == "reset":
                sid = int(st.get("session_id") or 1) + 1
                label = f"Phiên #{sid} · {vn_time(now)[11:16]} (reset)"
                st["session_id"] = sid
                st["session_label"] = label
                st.update(scanners={}, scan_total=0, denied_total=0)
                st["log"] = (st["log"] + [{
                    "t": vn_time(now),
                    "result": "reset",
                    "device": "ADMIN",
                    "session": label,
                    "ua": "Đặt lại bộ đếm (giữ nguyên lịch sử quét)",
                }])[-MAX_LOG:]
                append_audit(caller["label"], caller["role"], "Reset bộ đếm", f"Tạo {label}", now)
            elif action == "rotate":
                st["code"] = secrets.token_urlsafe(6)
                st["prev_codes"] = []
                append_audit(caller["label"], caller["role"], "Đổi mã QR", "Tạo mã QR mới (vô hiệu mã cũ)", now)
            elif action == "key-add":
                label = str(body.get("label") or "").strip()[:40]
                key = str(body.get("key") or "")
                role = "owner" if body.get("role") == "owner" else "editor"
                if not label:
                    return self._json({"error": "Cần đặt tên cho key"}, 400)
                if len(key) < 6:
                    return self._json({"error": "Admin key cần ít nhất 6 ký tự"}, 400)
                h = hash_key(st, key)
                if any(k["hash"] == h for k in st["admin_keys"]):
                    return self._json({"error": "Key này đã tồn tại"}, 409)
                kid_new = secrets.token_hex(4)
                st["admin_keys"].append({"id": kid_new, "label": label, "hash": h, "role": role, "secret": seal_key(st, kid_new, key)})
                append_audit(caller["label"], caller["role"], "Thêm key", f"{label} ({'Toàn quyền' if role == 'owner' else 'Chỉ sửa Thành viên'})", now)
            elif action == "key-role":
                kid = body.get("id")
                role = body.get("role")
                if role not in ("owner", "editor"):
                    return self._json({"error": "Quyền không hợp lệ"}, 400)
                target = next((k for k in st["admin_keys"] if k["id"] == kid), None)
                if not target:
                    return self._json({"error": "Không tìm thấy admin key này"}, 404)
                if target.get("role") == "owner" and role != "owner":
                    owners = [k for k in st["admin_keys"] if k.get("role") == "owner"]
                    if len(owners) <= 1:
                        return self._json({"error": "Phải giữ lại ít nhất 1 key Toàn quyền"}, 400)
                target["role"] = role
                append_audit(caller["label"], caller["role"], "Phân quyền", f"{target['label']} → {'Toàn quyền' if role == 'owner' else 'Chỉ sửa Thành viên'}", now)
            elif action in ("team-save", "team-photo", "team-photo-reset"):
                return self.team_admin(action, body, caller)
            elif action == "key-delete":
                kid = body.get("id")
                if len(st["admin_keys"]) <= 1:
                    return self._json({"error": "Phải giữ lại ít nhất 1 admin key"}, 400)
                target = next((k for k in st["admin_keys"] if k["id"] == kid), None)
                if not target:
                    return self._json({"error": "Không tìm thấy admin key này"}, 404)
                is_self = caller["id"] == target["id"]
                if not is_self and not is_owner:
                    return self._json({"error": "Chỉ Toàn quyền hoặc chính chủ key mới được xoá"}, 403)
                if target.get("role") == "owner":
                    owners = [k for k in st["admin_keys"] if k.get("role") == "owner"]
                    if len(owners) <= 1:
                        return self._json({"error": "Phải giữ lại ít nhất 1 key Toàn quyền"}, 400)
                confirm_key = str(body.get("confirm_key") or "")
                if not confirm_key:
                    return self._json({"error": "Cần nhập mật khẩu của bạn để xác nhận xoá"}, 400)
                if caller.get("id") == "env":
                    ok_match = secrets.compare_digest(confirm_key, os.environ.get("ADMIN_KEY", ""))
                else:
                    ok_match = bool(caller.get("hash")) and secrets.compare_digest(hash_key(st, confirm_key), caller["hash"])
                if not ok_match:
                    return self._json({"error": "Mật khẩu xác nhận không đúng"}, 403)
                st["admin_keys"] = [k for k in st["admin_keys"] if k["id"] != kid]
                mark_admin_offline(kid, now)
                append_audit(caller["label"], caller["role"], "Xoá key", f"Đã xoá key: {target['label']}", now)
                STORE.save(st)
                if is_self:
                    clr = {"Set-Cookie": f"{ADMIN_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax"}
                    return self._send(200, json.dumps({"ok": True, "logged_out": True}, ensure_ascii=False).encode(), "application/json; charset=utf-8", clr)
                return self._json({"ok": True, "logged_out": False})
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

    def qr_landing_svg(self):
        dl = "dl" in parse_qs(urlparse(self.path).query)
        qr = segno.make(f"{self.base()}/go", error="m")
        buf = io.BytesIO()
        qr.save(buf, kind="svg", scale=10, border=2, dark="#000000", light="#ffffff",
                xmldecl=False, svgns=True, omitsize=True)
        headers = {"Content-Disposition": 'attachment; filename="m31_landing_qr.svg"'} if dl else None
        self._send(200, buf.getvalue(), "image/svg+xml", headers)

    def _record_landing_visit(self, source: str = "web") -> str:
        ua = (self.headers.get("User-Agent") or "")[:160]
        cip = self.client_address[0] if self.client_address else ""
        device_name, loc, specs, perf, ux, err = parse_device_info(self.headers, cip)
        device = self._device() or secrets.token_urlsafe(9)
        dev6 = device[:6]
        now = time.time()
        with _lock:
            st = STORE.load()
            prof = (st.get("device_profiles") or {}).get(dev6)
            if prof:
                if prof.get("device_name"):
                    device_name = prof["device_name"]
                if prof.get("specs") and not specs:
                    specs = prof["specs"]
            st["landing_scans"] = int(st.get("landing_scans") or 0) + 1
            llog = list(st.get("landing_log") or [])
            llog.append({
                "t": vn_time(now), "device": dev6, "device_name": device_name,
                "specs": specs, "perf": perf, "ux": ux, "err": err,
                "loc": loc, "source": source, "ua": ua,
            })
            st["landing_log"] = llog[-MAX_LOG:]
            STORE.save(st)
        return device

    def handle_visit_meta(self):
        """Nhan thong tin phan cung / model / hieu nang / hanh vi tu client JS."""
        body = self._read_json()
        device = self._device()
        if not device:
            return self._json({"ok": False})
        dev6 = device[:6]
        cip = self.client_address[0] if self.client_address else ""
        device_name, loc, specs, perf, ux, err = parse_device_info(self.headers, cip, body)
        with _lock:
            st = STORE.load()
            profs = dict(st.get("device_profiles") or {})
            profs[dev6] = {"device_name": device_name, "specs": specs}
            if len(profs) > 300:
                for k in list(profs.keys())[:-250]:
                    profs.pop(k, None)
            st["device_profiles"] = profs
            # Cap nhat ban ghi gan nhat cua thiet bi nay trong landing_log & log
            for row in reversed(st.get("landing_log") or []):
                if row.get("device") == dev6:
                    row["device_name"] = device_name
                    if specs:
                        row["specs"] = specs
                    if perf:
                        row["perf"] = perf
                    if ux:
                        row["ux"] = ux
                    if err:
                        row["err"] = err
                    break
            for row in reversed(st.get("log") or []):
                if row.get("device") == dev6:
                    row["device_name"] = device_name
                    if specs:
                        row["specs"] = specs
                    if perf:
                        row["perf"] = perf
                    if ux:
                        row["ux"] = ux
                    if err:
                        row["err"] = err
                    break
            STORE.save(st)
        return self._json({"ok": True})

    def handle_landing_scan(self):
        device = self._record_landing_visit("qr")
        self.send_response(HTTPStatus.FOUND)
        self.send_header("Location", f"{self.base()}/?from=qr")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Accept-CH", "Sec-CH-UA-Model, Sec-CH-UA-Platform, Sec-CH-UA-Platform-Version")
        self.send_header("Set-Cookie", f"{COOKIE_NAME}={device}; Max-Age=31536000; Path=/; SameSite=Lax")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def team_photo(self, mid: str):
        if not re.fullmatch(r"[a-z0-9_-]{1,32}", mid):
            return self._send(404, b"not found", "text/plain")
        with _lock:
            data = STORE.get(PHOTO_KEY + mid)
        m = re.match(r"data:(image/(?:jpeg|png|webp));base64,(.+)$", data or "", re.S)
        if not m:
            return self._send(404, b"not found", "text/plain")
        body = base64.b64decode(m.group(2))
        self.send_response(200)
        self.send_header("Content-Type", m.group(1))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=31536000, immutable")  # URL co ?v=
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def team_admin(self, action: str, body: dict, caller: dict | None = None):
        """Goi trong _lock. Luu thong tin thanh vien (key rieng, tach khoi state QR)."""
        team = load_team()
        by_id = {m["id"]: m for m in team}
        who = (caller or {}).get("label", "Admin")
        role = (caller or {}).get("role", "editor")
        if action == "team-save":
            cur_rev = team_rev(team)
            base_rev = str(body.get("base_rev") or "").strip()
            if base_rev and base_rev != cur_rev and not body.get("force"):
                return self._json({
                    "error": "Danh sách thành viên vừa được người khác cập nhật! Hãy tải bản mới nhất trước khi lưu.",
                    "conflict": True,
                    "rev": cur_rev,
                    "members": public_team(team),
                }, 409)
            items = body.get("members")
            if not isinstance(items, list) or not 1 <= len(items) <= 12:
                return self._json({"error": "Danh sách thành viên không hợp lệ (1–12 người)"}, 400)
            new = []
            for it in items:
                if not isinstance(it, dict):
                    continue
                name = _clean_text(it.get("name"), 60)
                if not name:
                    return self._json({"error": "Thành viên nào cũng cần có tên"}, 400)
                mid = _clean_text(it.get("id"), 32).lower()
                if not re.fullmatch(r"[a-z0-9_-]{1,32}", mid or ""):
                    mid = "m" + secrets.token_hex(3)
                tasks = it.get("tasks") or []
                if isinstance(tasks, str):
                    tasks = tasks.splitlines()
                new.append({
                    "id": mid, "name": name,
                    "role": "leader" if it.get("role") == "leader" else "member",
                    "position": _clean_text(it.get("position"), 80),
                    "bio": _clean_text(it.get("bio"), 400),
                    "tasks": [_clean_text(x, 80) for x in tasks if str(x).strip()][:8],
                    "photo_ver": (by_id.get(mid) or {}).get("photo_ver"),
                })
            if len({m["id"] for m in new}) != len(new):
                return self._json({"error": "Trùng mã thành viên"}, 400)
            for gone in set(by_id) - {m["id"] for m in new}:
                if by_id[gone].get("photo_ver"):
                    STORE.delete(PHOTO_KEY + gone)
            STORE.put(TEAM_KEY, new)
            changed = []
            new_by_id = {m["id"]: m for m in new}
            for mid_k, m_new in new_by_id.items():
                if mid_k not in by_id:
                    changed.append("+" + m_new["name"])
                elif {k: by_id[mid_k].get(k) for k in ("name", "role", "position", "bio", "tasks")} != {k: m_new.get(k) for k in ("name", "role", "position", "bio", "tasks")}:
                    changed.append("sửa " + m_new["name"])
            for mid_k in set(by_id) - set(new_by_id):
                changed.append("-" + by_id[mid_k].get("name", mid_k))
            detail = (", ".join(changed) if changed else f"Lưu danh sách ({len(new)} thành viên)")
            append_audit(who, role, "Sửa Thành viên", detail)
            return self._json({"ok": True, "members": public_team(new), "rev": team_rev(new)})

        mid = str(body.get("id") or "")
        if mid not in by_id:
            return self._json({"error": "Không tìm thấy thành viên (hãy lưu danh sách trước)"}, 404)
        if action == "team-photo":
            data = str(body.get("data") or "")
            if not re.match(r"data:image/(jpeg|png|webp);base64,", data):
                return self._json({"error": "Ảnh phải là JPEG/PNG/WebP"}, 400)
            if len(data) > MAX_PHOTO:
                return self._json({"error": "Ảnh quá lớn"}, 413)
            STORE.put(PHOTO_KEY + mid, data)
            by_id[mid]["photo_ver"] = secrets.token_hex(4)
            append_audit(who, role, "Đổi ảnh TV", f"Cập nhật ảnh: {by_id[mid].get('name', mid)}")
        else:  # team-photo-reset
            STORE.delete(PHOTO_KEY + mid)
            by_id[mid]["photo_ver"] = None
            append_audit(who, role, "Khôi phục ảnh", f"Dùng ảnh gốc: {by_id[mid].get('name', mid)}")
        STORE.put(TEAM_KEY, team)
        return self._json({"ok": True, "members": public_team(team), "rev": team_rev(team)})

    def handle_scan(self, code: str):
        ua = (self.headers.get("User-Agent") or "")[:160]
        cip = self.client_address[0] if self.client_address else ""
        device_name, loc, specs, perf, ux, err = parse_device_info(self.headers, cip)
        device = self._device() or secrets.token_urlsafe(9)
        dev6 = device[:6]
        set_cookie = {"Set-Cookie": f"{COOKIE_NAME}={device}; Max-Age=31536000; Path=/; SameSite=Lax"}
        now = time.time()

        with _lock:
            st = STORE.load()
            prof = (st.get("device_profiles") or {}).get(dev6)
            if prof:
                if prof.get("device_name"):
                    device_name = prof["device_name"]
                if prof.get("specs") and not specs:
                    specs = prof["specs"]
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
            st["log"] = (st["log"] + [{
                "t": vn_time(now), "result": result, "device": dev6,
                "device_name": device_name, "specs": specs, "perf": perf, "ux": ux, "err": err, "loc": loc,
                "session": st.get("session_label") or "Phiên #1", "ua": ua,
            }])[-MAX_LOG:]
            STORE.save(st)
            status = public_status(st)
            target = st["target_url"]

        if result == "ok":
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", f"{self.base()}/?from=scan")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Accept-CH", "Sec-CH-UA-Model, Sec-CH-UA-Platform, Sec-CH-UA-Platform-Version")
            self.send_header("Set-Cookie", f"{COOKIE_NAME}={device}; Max-Age=31536000; Path=/; SameSite=Lax")
            self.send_header("Set-Cookie", "acq_ok=1; Max-Age=600; Path=/; SameSite=Lax")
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
