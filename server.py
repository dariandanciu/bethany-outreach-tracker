"""Bethany Outreach Tracker server.

Serves outreach-tracker.html and stores the shared data in data.json, so the
PC and phone (over Tailscale) see the same numbers. Python standard library only.

Run:  python server.py            (port 8787)
"""
import json
import os
import shutil
import sys
import threading
from datetime import date
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = os.path.join(HERE, "outreach-tracker.html")
DATA = os.path.join(HERE, "data.json")
BACKUPS = os.path.join(HERE, "backups")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8787
LOCK = threading.Lock()


def daily_backup():
    """Keep one copy of data.json per day before it gets overwritten."""
    if not os.path.exists(DATA):
        return
    os.makedirs(BACKUPS, exist_ok=True)
    target = os.path.join(BACKUPS, f"data-{date.today().isoformat()}.json")
    if not os.path.exists(target):
        shutil.copy2(DATA, target)


class Handler(BaseHTTPRequestHandler):
    def send(self, code, body=b"", ctype="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in ("/", "/index.html", "/outreach-tracker.html"):
            with open(PAGE, "rb") as f:
                return self.send(200, f.read(), "text/html; charset=utf-8")
        if path == "/api/data":
            if not os.path.exists(DATA):
                return self.send(200, b"null")
            with open(DATA, "rb") as f:
                return self.send(200, f.read())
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

    def log_message(self, fmt, *args):
        if self.command == "PUT":
            sys.stderr.write("saved %s\n" % self.log_date_time_string())


if __name__ == "__main__":
    print(f"Bethany Outreach Tracker running on port {PORT}")
    print(f"  This PC:  http://localhost:{PORT}")
    print(f"  Phone:    http://<this PC's Tailscale IP>:{PORT}")
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
