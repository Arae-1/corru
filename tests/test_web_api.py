"""HTTP and SSE integration tests for CorruHandler."""

from __future__ import annotations

import gzip
import http.client
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
import threading
import time
import unittest

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = REPO_ROOT / "web"
if str(WEB_DIR) not in sys.path:
    sys.path.insert(0, str(WEB_DIR))

from corru_web.jobs import JOBS, JOBS_COND  # noqa: E402
from corru_web.routes import CorruHandler  # noqa: E402


class TestWebAPI(unittest.TestCase):
    """Spin up CorruHandler on 127.0.0.1:0 and verify static, JSON, and SSE endpoints."""

    server: ThreadingHTTPServer
    thread: threading.Thread
    port: int

    @classmethod
    def setUpClass(cls) -> None:
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), CorruHandler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2.0)

    def _get(self, path: str, headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], bytes]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5.0)
        try:
            conn.request("GET", path, headers=headers or {})
            resp = conn.getresponse()
            resp_headers = {k.lower(): v for k, v in resp.getheaders()}
            body = resp.read()
            return resp.status, resp_headers, body
        finally:
            conn.close()

    def test_index_html(self) -> None:
        status, headers, body = self._get("/")
        self.assertEqual(status, 200)
        self.assertIn("text/html", headers.get("content-type", ""))
        self.assertIn(b"<html", body.lower())

    def test_hooks_schema_json(self) -> None:
        status, headers, body = self._get("/hooks_schema.json")
        self.assertEqual(status, 200)
        self.assertIn("application/json", headers.get("content-type", ""))
        data = json.loads(body.decode("utf-8"))
        self.assertEqual(len(data["hooks"]), 34)

    def test_static_assets(self) -> None:
        assets = [
            ("/js/main.js", "javascript"),
            ("/js/bus.js", "javascript"),
            ("/js/inspector/inspector.js", "javascript"),
            ("/js/timeline/interactions.js", "javascript"),
            ("/style.css", "text/css"),
        ]
        for path, expected_ct in assets:
            with self.subTest(path=path):
                status, headers, body = self._get(path)
                self.assertEqual(status, 200)
                self.assertIn(expected_ct, headers.get("content-type", "").lower())
                self.assertGreater(len(body), 0)

    def test_api_state(self) -> None:
        status, headers, body = self._get("/api/state")
        self.assertEqual(status, 200)
        self.assertIn("application/json", headers.get("content-type", ""))
        data = json.loads(body.decode("utf-8"))
        self.assertTrue(data["ok"])
        self.assertIn("presets", data)
        self.assertIn("hook_schema", data)
        self.assertIn("inputs", data)
        self.assertEqual(len(data["hook_schema"]), 34)

    def test_sse_job_events_streams_and_closes_on_terminal_status(self) -> None:
        job_id = "test-sse-job-001"
        with JOBS_COND:
            JOBS[job_id] = {
                "job_id": job_id,
                "status": "running",
                "progress": 0.25,
                "stage": "encoding",
                "result": None,
                "_seq": 1,
            }
            JOBS_COND.notify_all()

        def _finish_job_later() -> None:
            time.sleep(0.15)
            with JOBS_COND:
                job = JOBS[job_id]
                job["status"] = "done"
                job["progress"] = 1.0
                job["stage"] = "complete"
                job["result"] = {"ok": True}
                job["_seq"] = 2
                JOBS_COND.notify_all()

        updater = threading.Thread(target=_finish_job_later, daemon=True)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5.0)
        try:
            conn.request("GET", f"/api/jobs/{job_id}/events")
            resp = conn.getresponse()
            self.assertEqual(resp.status, 200)
            self.assertIn("text/event-stream", resp.getheader("Content-Type", ""))

            updater.start()
            raw = resp.read().decode("utf-8")
            events = [
                json.loads(line.removeprefix("data: "))
                for line in raw.splitlines()
                if line.startswith("data: ")
            ]
            self.assertGreaterEqual(len(events), 2)
            self.assertEqual(events[0]["status"], "running")
            self.assertEqual(events[-1]["status"], "done")
            self.assertEqual(events[-1]["progress"], 1.0)
        finally:
            conn.close()
            updater.join(timeout=2.0)
            with JOBS_COND:
                JOBS.pop(job_id, None)

    def test_static_etag_and_304(self) -> None:
        status, headers, body = self._get("/js/main.js")
        self.assertEqual(status, 200)
        etag = headers.get("etag", "")
        self.assertTrue(etag.startswith('W/"'))
        self.assertEqual(headers.get("cache-control"), "no-cache")
        self.assertGreater(len(body), 0)

        status2, headers2, body2 = self._get("/js/main.js", headers={"If-None-Match": etag})
        self.assertEqual(status2, 304)
        self.assertEqual(headers2.get("etag"), etag)
        self.assertEqual(headers2.get("cache-control"), "no-cache")
        self.assertEqual(body2, b"")

    def test_gzip_static_and_json(self) -> None:
        status, headers, body = self._get("/js/main.js", headers={"Accept-Encoding": "gzip, deflate"})
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-encoding"), "gzip")
        self.assertEqual(headers.get("vary"), "Accept-Encoding")
        decompressed = gzip.decompress(body)
        self.assertIn(b"export async function init()", decompressed)

        status_api, headers_api, body_api = self._get("/api/state", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(status_api, 200)
        self.assertEqual(headers_api.get("content-encoding"), "gzip")
        data = json.loads(gzip.decompress(body_api).decode("utf-8"))
        self.assertTrue(data["ok"])


if __name__ == "__main__":
    unittest.main()
