import importlib.util
import io
import json
import tempfile
import unittest
import uuid
from pathlib import Path

spec = importlib.util.spec_from_file_location("analytics", Path(__file__).with_name("server.py"))
analytics = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analytics)

class AnalyticsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        analytics.DB = Path(self.temp.name) / "test.sqlite3"

    def tearDown(self):
        self.temp.cleanup()

    def test_aggregate_and_reject_content(self):
        install = str(uuid.uuid4())
        event = {"installation": install, "event": "rec_save", "version": "0.1.1"}
        analytics.record(event)
        analytics.record(event)
        page = analytics.dashboard()
        self.assertIn("近 90 天活跃安装　1", page)
        self.assertIn("保存标注　2", page)
        with self.assertRaises(ValueError):
            analytics.record({**event, "url": "https://example.com"})
        with self.assertRaises(ValueError):
            analytics.record({**event, "event": "unknown"})

    def test_event_handler_and_delete(self):
        installation = str(uuid.uuid4())
        def request(method, payload):
            body = json.dumps(payload).encode()
            handler = analytics.Handler.__new__(analytics.Handler)
            handler.path = "/events"
            handler.headers = {"Content-Length": str(len(body))}
            handler.rfile = io.BytesIO(body)
            results = []
            handler.reply = lambda code, *args: results.append(code)
            getattr(handler, method)()
            return results[0]
        self.assertEqual(request("do_POST", {"installation": installation, "event": "rec_save", "version": "1.0"}), 200)
        self.assertIn("保存标注　1", analytics.dashboard())
        self.assertEqual(request("do_DELETE", {"installation": installation}), 200)
        self.assertIn("保存标注　0", analytics.dashboard())

if __name__ == "__main__":
    unittest.main()
