"""Vercel Serverless Function: moi route deu duoc rewrite ve day (xem vercel.json)."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from _core import Handler  # noqa: E402


class handler(Handler):  # Vercel Python runtime can class ten "handler"
    pass
