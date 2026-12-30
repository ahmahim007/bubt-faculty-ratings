"""Vercel Python Serverless Function entrypoint for all /api/* endpoints."""

from http.server import BaseHTTPRequestHandler
import json
import os
import sys
import urllib.parse

# Ensure project root is on sys.path so `backend` imports cleanly on Vercel
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from backend import handle_api_request


class handler(BaseHTTPRequestHandler):
    def _send(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        status, payload = handle_api_request("GET", path, {})
        self._send(status, payload)

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length).decode("utf-8", errors="ignore") if length > 0 else ""
        try:
            body = json.loads(raw) if raw else {}
        except Exception:
            self._send(400, {"error": "Invalid JSON body"})
            return
        status, payload = handle_api_request("POST", path, body)
        self._send(status, payload)
