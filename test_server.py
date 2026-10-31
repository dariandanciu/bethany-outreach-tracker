"""Tests for server.py. Standard library only.

Run:  python -m unittest -v test_server

Each test runs the real server on a spare port against a temporary folder, so
the real data.json and backups are never touched.
"""
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
from datetime import date
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer

# server.py reads the port from sys.argv at import time; keep it from seeing
# unittest's own arguments.
_argv, sys.argv = sys.argv, [sys.argv[0]]
import server  # noqa: E402
sys.argv = _argv


class QuietHandler(server.Handler):
    def log_message(self, fmt, *args):
        pass


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.paths = (server.PAGE, server.DATA, server.BACKUPS, server.RECEIPTS)
        server.PAGE = os.path.join(self.dir, "outreach-tracker.html")
        server.DATA = os.path.join(self.dir, "data.json")
        server.BACKUPS = os.path.join(self.dir, "backups")
        server.RECEIPTS = os.path.join(self.dir, "receipts")
        with open(server.PAGE, "w", encoding="utf-8") as f:
            f.write("<html>tracker</html>")

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        threading.Thread(target=self.httpd.serve_forever, args=(0.01,), daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        server.PAGE, server.DATA, server.BACKUPS, server.RECEIPTS = self.paths
        shutil.rmtree(self.dir)

    # helpers

    def request(self, method, path, body=None, headers=None):
        conn = HTTPConnection("127.0.0.1", self.httpd.server_port)
        conn.request(method, path, body=body, headers=headers or {})
        r = conn.getresponse()
        result = r.status, r.read(), r
        conn.close()
        return result

    def put(self, data, rev):
        body = data if isinstance(data, (bytes, str)) else json.dumps(data)
        headers = {"Content-Type": "application/json"}
        if rev is not None:
            headers["X-Rev"] = str(rev)
        status, body, _ = self.request("PUT", "/api/data", body, headers)
        return status, json.loads(body)

    def write_data(self, data):
        with open(server.DATA, "w", encoding="utf-8") as f:
            json.dump(data, f)

    def read_data(self):
        with open(server.DATA, encoding="utf-8") as f:
            return json.load(f)

    def backup_path(self):
        return os.path.join(server.BACKUPS, f"data-{date.today().isoformat()}.json")

    # GET

    def test_serves_page_at_root_and_named_paths(self):
        for path in ("/", "/index.html", "/outreach-tracker.html", "/?x=1"):
            status, body, r = self.request("GET", path)
            self.assertEqual(status, 200, path)
            self.assertEqual(body, b"<html>tracker</html>")
            self.assertIn("text/html", r.getheader("Content-Type"))

    def test_get_data_returns_null_before_first_save(self):
        status, body, _ = self.request("GET", "/api/data")
        self.assertEqual(status, 200)
        self.assertIsNone(json.loads(body))

    def test_get_data_returns_saved_file(self):
        self.write_data({"outreaches": [{"name": "Oct"}], "rev": 4})
        status, body, r = self.request("GET", "/api/data")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"outreaches": [{"name": "Oct"}], "rev": 4})
        self.assertEqual(r.getheader("Cache-Control"), "no-store")

    def test_unknown_get_path_is_404(self):
        status, _, _ = self.request("GET", "/data.json")
        self.assertEqual(status, 404)

    # PUT: saving

    def test_first_save_with_rev_0_creates_file_at_rev_1(self):
        status, body = self.put({"outreaches": []}, rev=0)
        self.assertEqual((status, body), (200, {"ok": True, "rev": 1}))
        self.assertEqual(self.read_data(), {"outreaches": [], "rev": 1})

    def test_save_on_latest_rev_replaces_data_and_bumps_rev(self):
        self.write_data({"outreaches": ["old"], "rev": 7})
        status, body = self.put({"outreaches": ["new"], "rev": 7}, rev=7)
        self.assertEqual((status, body), (200, {"ok": True, "rev": 8}))
        self.assertEqual(self.read_data(), {"outreaches": ["new"], "rev": 8})

    def test_rev_in_body_is_ignored_in_favour_of_server_count(self):
        self.write_data({"outreaches": [], "rev": 2})
        self.put({"outreaches": [], "rev": 999}, rev=2)
        self.assertEqual(self.read_data()["rev"], 3)

    def test_save_leaves_no_temp_file(self):
        self.put({"outreaches": []}, rev=0)
        self.assertFalse(os.path.exists(server.DATA + ".tmp"))

    # PUT: refusing stale saves

    def test_stale_save_is_refused_and_data_kept(self):
        self.write_data({"outreaches": ["newer"], "rev": 5})
        status, body = self.put({"outreaches": ["older"]}, rev=4)
        self.assertEqual((status, body), (409, {"error": "stale", "rev": 5}))
        self.assertEqual(self.read_data(), {"outreaches": ["newer"], "rev": 5})

    def test_save_without_rev_header_is_refused(self):
        self.write_data({"outreaches": ["kept"], "rev": 1})
        status, body = self.put({"outreaches": []}, rev=None)
        self.assertEqual((status, body), (409, {"error": "stale", "rev": 1}))
        self.assertEqual(self.read_data()["outreaches"], ["kept"])

    def test_second_device_with_same_rev_is_refused(self):
        self.write_data({"outreaches": [], "rev": 3})
        self.assertEqual(self.put({"outreaches": ["pc"]}, rev=3)[0], 200)
        status, body = self.put({"outreaches": ["phone"]}, rev=3)
        self.assertEqual((status, body), (409, {"error": "stale", "rev": 4}))
        self.assertEqual(self.read_data()["outreaches"], ["pc"])

    # PUT: rejecting bad data

    def test_bad_bodies_are_rejected_and_data_kept(self):
        self.write_data({"outreaches": ["kept"], "rev": 1})
        for body in (b"not json", b"[]", b'["outreaches"]', b'"outreaches"', b'{"items": []}'):
            status, resp = self.put(body, rev=1)
            self.assertEqual((status, resp), (400, {"error": "bad data"}), body)
        self.assertEqual(self.read_data(), {"outreaches": ["kept"], "rev": 1})

    def test_put_to_other_path_is_404(self):
        status, _, _ = self.request("PUT", "/data.json", b"{}", {"X-Rev": "0"})
        self.assertEqual(status, 404)
        self.assertFalse(os.path.exists(server.DATA))

    # backups

    def test_no_backup_on_first_ever_save(self):
        self.put({"outreaches": []}, rev=0)
        self.assertFalse(os.path.exists(self.backup_path()))

    def test_backup_holds_data_from_before_the_save(self):
        self.write_data({"outreaches": ["before"], "rev": 1})
        self.put({"outreaches": ["after"]}, rev=1)
        with open(self.backup_path(), encoding="utf-8") as f:
            self.assertEqual(json.load(f), {"outreaches": ["before"], "rev": 1})

    def test_backup_is_taken_once_per_day(self):
        self.write_data({"outreaches": ["morning"], "rev": 1})
        self.put({"outreaches": ["noon"]}, rev=1)
        self.put({"outreaches": ["evening"]}, rev=2)
        with open(self.backup_path(), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["outreaches"], ["morning"])

    def test_refused_save_makes_no_backup(self):
        self.write_data({"outreaches": [], "rev": 2})
        self.put({"outreaches": []}, rev=1)
        self.put(b"[]", rev=2)
        self.assertFalse(os.path.exists(self.backup_path()))


    # home-screen app files

    def test_serves_manifest_service_worker_and_icons(self):
        for path, ctype in (("/manifest.webmanifest", "application/manifest+json"), ("/sw.js", "text/javascript"),
                            ("/icons/icon-192.png", "image/png"), ("/icons/apple-touch-icon.png", "image/png")):
            status, body, r = self.request("GET", path)
            self.assertEqual(status, 200, path)
            self.assertTrue(body, path)
            self.assertIn(ctype, r.getheader("Content-Type"), path)

    def test_only_listed_files_are_served(self):
        for path in ("/server.py", "/icons/../server.py", "/icons/nope.png", "/data.json", "/backups/x.json"):
            self.assertEqual(self.request("GET", path)[0], 404, path)

    # receipt photos

    def upload(self, body=b"\xff\xd8photo", ctype="image/jpeg"):
        status, resp, _ = self.request("POST", "/api/receipts", body, {"Content-Type": ctype})
        return status, json.loads(resp)

    def test_upload_saves_photo_and_serves_it_back(self):
        status, resp = self.upload()
        self.assertEqual(status, 200)
        self.assertRegex(resp["file"], r"^[0-9a-f]{32}\.jpg$")
        status, body, r = self.request("GET", "/receipts/" + resp["file"])
        self.assertEqual((status, body), (200, b"\xff\xd8photo"))
        self.assertEqual(r.getheader("Content-Type"), "image/jpeg")

    def test_each_upload_gets_its_own_name(self):
        self.assertNotEqual(self.upload()[1]["file"], self.upload()[1]["file"])

    def test_png_and_webp_keep_their_type(self):
        self.assertTrue(self.upload(ctype="image/png")[1]["file"].endswith(".png"))
        self.assertTrue(self.upload(ctype="image/webp")[1]["file"].endswith(".webp"))

    def test_non_photos_and_empty_uploads_are_refused(self):
        for body, ctype in ((b"<script>", "text/html"), (b"x", "application/octet-stream"), (b"", "image/jpeg")):
            self.assertEqual(self.upload(body, ctype), (400, {"error": "not a photo"}), ctype)
        self.assertFalse(os.path.exists(server.RECEIPTS) and os.listdir(server.RECEIPTS))

    def test_delete_removes_the_photo(self):
        name = self.upload()[1]["file"]
        self.assertEqual(self.request("DELETE", "/api/receipts/" + name)[0], 200)
        self.assertEqual(self.request("GET", "/receipts/" + name)[0], 404)

    def test_receipt_names_cannot_reach_other_files(self):
        self.write_data({"outreaches": [], "rev": 1})
        for name in ("../data.json", "..%2Fdata.json", "data.json", "abc.jpg", "x" * 32 + ".jpg"):
            self.assertEqual(self.request("GET", "/receipts/" + name)[0], 404, name)
            self.assertEqual(self.request("DELETE", "/api/receipts/" + name)[0], 404, name)
        self.assertTrue(os.path.exists(server.DATA))


if __name__ == "__main__":
    unittest.main()
