"""Bethany Outreach Tracker server.

Serves outreach-tracker.html and stores the shared data in data.json, so the
PC and phone (over Tailscale) see the same numbers. Receipt photos are kept as
files in receipts/. Python standard library only.

Run:  python server.py            (port 8787)
"""
import json
import os
import re
import shutil
import sys
import threading
import uuid
from datetime import date
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = os.path.join(HERE, "outreach-tracker.html")
DATA = os.path.join(HERE, "data.json")
BACKUPS = os.path.join(HERE, "backups")
RECEIPTS = os.path.join(HERE, "receipts")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8787
LOCK = threading.Lock()

# files the page needs to work as a phone app: URL path -> (file next to server.py, type)
STATIC = {
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
    "/sw.js": ("sw.js", "text/javascript"),
    **{f"/icons/{n}": (os.path.join("icons", n), "image/png") for n in
       ("apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "favicon-32.png")},
}

# receipt photos: only names this server made itself, so a request can't reach other files
PHOTO_TYPES = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
PHOTO_NAME = re.compile(r"^[0-9a-f]{32}\.(jpg|png|webp)$")
PHOTO_MAX = 15 * 1024 * 1024


def daily_backup():
    """Keep one copy of data.json per day before it gets overwritten."""
    if not os.path.exists(DATA):
        return
    os.makedirs(BACKUPS, exist_ok=True)
    target = os.path.join(BACKUPS, f"data-{date.today().isoformat()}.json")
    if not os.path.exists(target):
        shutil.copy2(DATA, target)


def photo_path(url_path):
    """receipts/<name> -> file path, or None if the name isn't one of ours."""
    name = url_path.rsplit("/", 1)[-1]
    return os.path.join(RECEIPTS, name) if PHOTO_NAME.match(name) else None


class Handler(BaseHTTPRequestHandler):
    def send(self, code, body=b"", ctype="application/json", cache="no-store"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, ctype, cache="no-store"):
        if not os.path.isfile(path):
            return self.send(404, b"Not found", "text/plain")
        with open(path, "rb") as f:
            self.send(200, f.read(), ctype, cache)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in ("/", "/index.html", "/outreach-tracker.html"):
            return self.send_file(PAGE, "text/html; charset=utf-8")
        if path in STATIC:
            name, ctype = STATIC[path]
            return self.send_file(os.path.join(HERE, name), ctype)
        if path == "/api/data":
            if not os.path.exists(DATA):
                return self.send(200, b"null")
            return self.send_file(DATA, "application/json")
        if path.startswith("/receipts/") and photo_path(path):
            ext = path.rsplit(".", 1)[-1]
            ctype = {"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}[ext]
            # a photo never changes once saved, so phones may keep it
            return self.send_file(photo_path(path), ctype, "private, max-age=31536000, immutable")
        self.send(404, b"Not found", "text/plain")

    def do_PUT(self):
        if self.path != "/api/data":
            return self.send(404, b"Not found", "text/plain")
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        try:
            data = json.loads(raw)
            if not isinstance(data, dict) or "outreaches" not in data:
                raise ValueError
        except ValueError:
            return self.send(400, b'{"error":"bad data"}')
        # Only accept a save made on top of the latest data. A page left open on
        # another device (or an old version of the page) gets refused instead of
        # quietly overwriting newer changes.
        with LOCK:
            current = 0
            if os.path.exists(DATA):
                with open(DATA, encoding="utf-8") as f:
                    current = json.load(f).get("rev", 0)
            if self.headers.get("X-Rev") != str(current):
                return self.send(409, json.dumps({"error": "stale", "rev": current}).encode())
            data["rev"] = current + 1
            daily_backup()
            tmp = DATA + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=1)
            os.replace(tmp, DATA)
        self.send(200, json.dumps({"ok": True, "rev": data["rev"]}).encode())

    def do_POST(self):
        """Save a receipt photo; the page then records its name in the outreach."""
        if self.path != "/api/receipts":
            return self.send(404, b"Not found", "text/plain")
        ext = PHOTO_TYPES.get(self.headers.get("Content-Type", "").split(";")[0].strip())
        size = int(self.headers.get("Content-Length", 0))
        if not ext or not 0 < size <= PHOTO_MAX:
            return self.send(400, b'{"error":"not a photo"}')
        body = self.rfile.read(size)
        os.makedirs(RECEIPTS, exist_ok=True)
        name = uuid.uuid4().hex + ext
        with open(os.path.join(RECEIPTS, name), "wb") as f:
            f.write(body)
        self.send(200, json.dumps({"file": name}).encode())

    def do_DELETE(self):
        path = self.path.split("?")[0]
        target = photo_path(path) if path.startswith("/api/receipts/") else None
        if not target:
            return self.send(404, b"Not found", "text/plain")
        if os.path.exists(target):
            os.remove(target)
        self.send(200, b'{"ok":true}')

    def log_message(self, fmt, *args):
        if self.command in ("PUT", "POST", "DELETE"):
            sys.stderr.write("%s %s %s\n" % (self.log_date_time_string(), self.command, self.path))


if __name__ == "__main__":
    print(f"Bethany Outreach Tracker running on port {PORT}")
    print(f"  This PC:  http://localhost:{PORT}")
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
