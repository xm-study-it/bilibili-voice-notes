"""口述标注使用统计。仅接收预定义事件，不接收笔记或视频内容。"""
import base64
import collections
import datetime as dt
import hmac
import json
import os
import sqlite3
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DB = Path(os.environ.get("ANALYTICS_DB", str(Path(__file__).with_name("usage.sqlite3"))))
PASSWORD = os.environ.get("DASHBOARD_PASSWORD", "")
EVENTS = {"rec_start", "rec_save", "rec_cancel", "card_done", "card_fail", "card_view", "card_detail"}

def connect():
    db = sqlite3.connect(DB, timeout=10)
    db.execute("CREATE TABLE IF NOT EXISTS events (day TEXT NOT NULL, installation TEXT NOT NULL, event TEXT NOT NULL, version TEXT NOT NULL)")
    return db

def record(payload):
    if not isinstance(payload, dict) or set(payload) != {"installation", "event", "version"}:
        raise ValueError("invalid fields")
    installation = str(uuid.UUID(payload["installation"]))
    event, version = payload["event"], payload["version"]
    if event not in EVENTS or not isinstance(version, str) or len(version) > 32 or not all(c in "0123456789." for c in version):
        raise ValueError("invalid event")
    today = dt.datetime.now(dt.timezone.utc).date()
    with connect() as db:
        db.execute("INSERT INTO events VALUES (?, ?, ?, ?)", (today.isoformat(), installation, event, version))
        db.execute("DELETE FROM events WHERE day < ?", ((today - dt.timedelta(days=90)).isoformat(),))

def dashboard():
    with connect() as db:
        cutoff = (dt.datetime.now(dt.timezone.utc).date() - dt.timedelta(days=90)).isoformat()
        db.execute("DELETE FROM events WHERE day < ?", (cutoff,))
        rows = db.execute("SELECT day, installation, event FROM events ORDER BY day").fetchall()
    days = collections.defaultdict(set)
    counts = collections.Counter()
    active = set()
    for day, install, event in rows:
        days[day].add(install)
        active.add(install)
        counts[event] += 1
    today = dt.datetime.now(dt.timezone.utc).date().isoformat()
    labels = {"rec_start": "开始口述", "rec_save": "保存标注", "rec_cancel": "取消口述",
              "card_done": "生成卡片", "card_fail": "生成失败", "card_view": "查看卡片", "card_detail": "打开详情"}
    metrics = "".join(f"<li>{label}　{counts[event]}</li>" for event, label in labels.items())
    daily = "".join(f"<tr><td>{day}</td><td>{len(ids)}</td></tr>" for day, ids in sorted(days.items(), reverse=True))
    return f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>口述标注使用统计</title>
    <style>body{{font:16px system-ui;max-width:760px;margin:40px auto;color:#222}}td,th{{padding:8px 20px;border-bottom:1px solid #ddd;text-align:left}}li{{padding:4px}}</style>
    <h1>口述标注使用统计</h1><p>仅统计主动同意上传的安装实例。日期使用 UTC。</p>
    <h2>近 90 天活跃安装　{len(active)}</h2><p>今日活跃安装　{len(days.get(today, set()))}</p>
    <h2>功能事件次数</h2><ul>{metrics}</ul><h2>每日活跃安装</h2>
    <table><tr><th>日期</th><th>安装数</th></tr>{daily}</table></html>"""

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, code, body, content_type="application/json; charset=utf-8", extra=None):
        data = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/":
            return self.reply(404, '{"error":"not found"}')
        expected = "Basic " + base64.b64encode(("admin:" + PASSWORD).encode()).decode()
        if not hmac.compare_digest(self.headers.get("Authorization", ""), expected):
            return self.reply(401, "需要登录", "text/plain; charset=utf-8", {"WWW-Authenticate": 'Basic realm="Usage dashboard"'})
        self.reply(200, dashboard(), "text/html; charset=utf-8")

    def do_POST(self):
        if self.path != "/events":
            return self.reply(404, '{"error":"not found"}')
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 1024:
                raise ValueError()
            record(json.loads(self.rfile.read(size)))
        except (ValueError, TypeError, KeyError, AttributeError):
            return self.reply(400, '{"error":"invalid event"}')
        except sqlite3.Error:
            return self.reply(503, '{"error":"storage unavailable"}')
        self.reply(200, '{"ok":true}')

    def do_DELETE(self):
        if self.path != "/events":
            return self.reply(404, '{"error":"not found"}')
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 1024:
                raise ValueError()
            install = str(uuid.UUID(json.loads(self.rfile.read(size))["installation"]))
            with connect() as db:
                db.execute("DELETE FROM events WHERE installation = ?", (install,))
        except (ValueError, TypeError, KeyError, AttributeError):
            return self.reply(400, '{"error":"invalid installation"}')
        except sqlite3.Error:
            return self.reply(503, '{"error":"storage unavailable"}')
        self.reply(200, '{"ok":true}')

if __name__ == "__main__":
    if not PASSWORD:
        raise SystemExit("请设置 DASHBOARD_PASSWORD 后启动")
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8767"))
    print(f"统计后台已启动 http://{host}:{port}", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()
