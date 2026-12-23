"""在真的 Chrome 扩展 service worker 里跑 agent.js：假 DeepSeek 按剧本走 查字幕 → 翻旧卡片 → 记知识表 → 交卡片。
不花钱、不用B站页面。运行：uv run --with playwright python test/run_agent_test.py"""
import asyncio, glob, json, sys, tempfile, threading
from pathlib import Path
from http.server import BaseHTTPRequestHandler, HTTPServer
from playwright.async_api import async_playwright

EXT = sys.argv[1] if len(sys.argv) > 1 else str(Path(__file__).resolve().parent.parent / "extension")
CHROME = sys.argv[2] if len(sys.argv) > 2 else (glob.glob(str(Path.home() / "Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64/*.app/Contents/MacOS/*")) or [None])[0]
REQS = []

def tool_call(i, name, args):
    return {"id": f"call_{i}", "type": "function", "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}}

class FakeDeepSeek(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*"); self.send_header("Access-Control-Allow-Headers", "*")
    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        REQS.append(body)
        user = next(m["content"] for m in body["messages"] if m["role"] == "user")
        said = user.split("学生口述：")[1].split("\n")[0]
        n = sum(1 for m in body["messages"] if m["role"] == "assistant")
        if n == 0:
            calls = [tool_call(1, "search_transcript", {"keyword": "样本空间"}), tool_call(2, "search_course", {"keyword": "条件概率 样本空间"})]
        elif n == 1:
            calls = [tool_call(3, "record_knowledge", {"items": [
                {"kind": "concept", "name": "条件概率", "content": "已知 B 发生时 A 的概率", "status": "已理解", "evidence": said},
                {"kind": "question", "name": said[:12], "content": said, "answered": True}]})]
        else:
            calls = [tool_call(4, "submit_card", {"title": "卡片:" + said[:6], "question": said, "why": "为什么要条件概率", "answer": "假解释",
                     "analogy": "比喻", "terms": [{"term": "P(AB)", "explain": "同时发生"}], "key_points": ["要点"], "pitfalls": ["易错"],
                     "teacher": "老师讲了定义", "links": [{"id": "ann_old", "why": "都讲样本空间"}], "check": "自测题", "check_answer": "答案"})]
        out = json.dumps({"model": body["model"], "choices": [{"message": {"role": "assistant", "content": "", "tool_calls": calls}}],
                          "usage": {"prompt_tokens": 1000, "completion_tokens": 100, "total_tokens": 1100, "prompt_cache_hit_tokens": 500}}).encode()
        self.send_response(200); self._cors(); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)
    def log_message(self, *a): pass

COURSE = {"id": "season_1", "title": "概率论"}
VIDEO = {"key": "BV1_p3", "bvid": "BV1", "p": 3, "title": "条件概率"}
LINES = [{"from": i * 4, "to": i * 4 + 4, "text": "我们定义样本空间" if i == 10 else f"第{i}句"} for i in range(200)]
ANNS = {
    "ann:BV1_p2": [{"id": "ann_old", "course": COURSE, "video": {**VIDEO, "key": "BV1_p2", "p": 2}, "start": 50, "end": 60,
                    "voice": {"transcript": "样本空间是什么"}, "status": "done", "card": {"title": "样本空间", "answer": "所有结果的集合"}}],
    "ann:BV1_p3": [{"id": "ann_new", "course": COURSE, "video": VIDEO, "start": 100, "end": 108, "status": "pending",
                    "voice": {"transcript": "条件概率就是缩小样本空间吧"},
                    "teacher": {"status": "ok", "range": [70, 118], "lines": [l for l in LINES if 70 <= l["to"] and l["from"] <= 118]}}],
}

async def main():
    srv = HTTPServer(("127.0.0.1", 18999), FakeDeepSeek); threading.Thread(target=srv.serve_forever, daemon=True).start()
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(tempfile.mkdtemp(prefix="agent-e2e-"), headless=True, executable_path=CHROME,
            args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}"])
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
        assert await sw.evaluate("!!self.CardAgent && CardAgent.TOOLS.length === 4"), "agent.js 没加载上"
        print("✓ 后台加载的是完整 Agent（CardAgent）")
        await sw.evaluate(f"chrome.storage.local.set({json.dumps(ANNS, ensure_ascii=False)})")
        await sw.evaluate("chrome.storage.local.set({llm: {apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:18999', model: 'deepseek-chat', mode: 'direct'}})")
        # 插件读到字幕时发的消息：从扩展页面发，走 background 的 onMessage
        page = await ctx.new_page()
        ext_id = sw.url.split("/")[2]
        await page.goto(f"chrome-extension://{ext_id}/options.html")
        r = await page.evaluate(f"chrome.runtime.sendMessage({{target:'background', type:'subtitles', key:'BV1_p3', lines:{json.dumps(LINES, ensure_ascii=False)}}})")
        assert await sw.evaluate("chrome.storage.local.get('sub:BV1_p3').then(r => r['sub:BV1_p3'].lines.length)") == 200
        print("✓ subtitles 消息 → 整份字幕存进 sub:<videoKey>")
        await page.evaluate("chrome.runtime.sendMessage({target:'background', type:'submit', key:'BV1_p3', id:'ann_new'})")
        for _ in range(60):
            a = (await sw.evaluate("chrome.storage.local.get('ann:BV1_p3')"))["ann:BV1_p3"][0]
            if a["status"] in ("done", "failed"): break
            await asyncio.sleep(0.5)
        assert a["status"] == "done", a
        c = a["card"]
        print("✓ 卡片生成：", c["title"], "| links:", c["links"], "| rounds:", c["_meta"]["rounds"], "| tokens:", c["_meta"]["tokens"])
        print("  工具：", [t["name"] for t in c["_meta"]["tools"]], "| 字幕：", c["_meta"]["transcript"])
        assert [t["name"] for t in c["_meta"]["tools"]] == ["search_transcript", "search_course", "record_knowledge", "submit_card"]
        assert c["_meta"]["transcript"] == "full" and c["links"][0]["id"] == "ann_old"
        tool_msgs = [m["content"] for m in REQS[1]["messages"] if m["role"] == "tool"]
        assert "[00:40] 我们定义样本空间" in tool_msgs[0], tool_msgs[0]
        assert "ann_old" in tool_msgs[1]
        print("✓ 工具结果：查到了整份字幕里 00:40 的定义、翻到了 P2 的旧卡片")
        assert REQS[0]["model"] == "deepseek-flash" and REQS[0]["thinking"] == {"type": "disabled"}
        print("✓ 设置里填 deepseek-chat 也会换成 deepseek-flash，关思考模式")
        kn = (await sw.evaluate("chrome.storage.local.get('kn:season_1')"))["kn:season_1"]
        print("✓ 知识表：", {k: (v.get("status") or v.get("answered")) for k, v in kn["items"].items()})
        notes = await page.evaluate("chrome.runtime.sendMessage({target:'background', type:'course-notes', courseId:'season_1'})")
        assert "| 条件概率 | 已理解 |" in notes["学习进度.md"], notes
        print("✓ course-notes 消息返回", list(notes))
        await ctx.close()
    print("\n全部通过")

asyncio.run(main())
