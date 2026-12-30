#!/usr/bin/env python3
"""Local & Render server for BUBT Faculty using shared backend.py."""

import http.server
import json
import os
import socketserver
import sys
import threading
import time
import urllib.parse

from backend import (
    AUTO_SYNC_INTERVAL_SECONDS,
    handle_api_request,
    load_or_bootstrap_cache,
    sync_all_bubt_departments,
)

HOST = os.environ.get("HOST", "0.0.0.0" if os.environ.get("RENDER") else "127.0.0.1")
PORT = int(os.environ.get("PORT", "5173"))
DIRECTORY = os.path.dirname(os.path.abspath(__file__))


def auto_sync_loop():
    while True:
        time.sleep(AUTO_SYNC_INTERVAL_SECONDS)
        try:
            sync_all_bubt_departments()
        except Exception as exc:
            print(f"[AutoSync] Periodic sync error: {exc}", file=sys.stderr, flush=True)


class AppHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8", errors="ignore")
        return json.loads(raw) if raw else {}

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.startswith("/api/"):
            status, payload = handle_api_request("GET", parsed.path, {})
            self.send_json(payload, status=status)
            return
        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.startswith("/api/"):
            try:
                body = self.read_json_body()
            except Exception:
                self.send_json({"error": "Invalid JSON payload"}, status=400)
                return
            status, payload = handle_api_request("POST", parsed.path, body)
            self.send_json(payload, status=status)
            return
        self.send_json({"error": "Not found"}, status=404)


if __name__ == "__main__":
    load_or_bootstrap_cache()
    threading.Thread(target=auto_sync_loop, daemon=True).start()
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer((HOST, PORT), AppHandler) as httpd:
        print(f"BUBT Faculty running at http://{HOST}:{PORT}", flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            sys.exit(0)
