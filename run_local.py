"""
Chay landing page tren may local.
    python run_local.py [--port 8787] [--base http://IP-hoac-domain:8787]
"""
import argparse
import os
import socket
import sys
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "api"))
from _core import STORE, Handler, admin_configured  # noqa: E402


def lan_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def main():
    ap = argparse.ArgumentParser(description="AutoCVAT QR landing page")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8787)))
    ap.add_argument("--base", default=os.environ.get("PUBLIC_BASE_URL", ""),
                    help="URL cong khai ma dien thoai truy cap duoc")
    args = ap.parse_args()

    base = (args.base or f"http://{lan_ip()}:{args.port}").rstrip("/")
    Handler.base_url = base
    st = STORE.load()
    print("=" * 60)
    print(" AutoCVAT QR Landing - Team A-005")
    print(f" Landing page : {base}/")
    print(f" Trang quan ly: {base}/admin")
    print(f" Luu trang thai: {STORE.name}")
    if not admin_configured(st):
        print(" Chua co admin key -> mo /admin de tao.")
    print(f" QR tro toi   : {base}/s/{st['code']}")
    print("=" * 60)
    try:
        ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
