"""测插件内置生成卡片：没填 Key → 提示去设置；填 Key 后口述两条 → 卡片；改字 → 重新生成。
用本地假的 DeepSeek 接口，不花钱。运行：uv run --with playwright python test/run_direct_test.py"""
import asyncio, glob, json, tempfile, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from playwright.async_api import async_playwright
EXT = str(Path(__file__).resolve().parent.parent / "extension")
OUT = Path(__file__).resolve().parent / "out"; OUT.mkdir(exist_ok=True)
CHROMIUM = (glob.glob(str(Path.home() / "Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64/*.app/Contents/MacOS/*")) or [None])[0]
REQS = []

class FakeDeepSeek(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        REQS.append(body)
        if body.get("tools"):  # 完整 Agent 用工具循环，这个假服务只回卡片；测 Agent 请用 run_agent_test.py
            pass
        user = next(m for m in body["messages"] if m["role"] == "user")
        content = user["content"]
        if isinstance(content, list):
            content = next(c["text"] for c in content if c.get("type") == "text")
        said = content.split("学生口述：")[1].split("\n")[0] if "学生口述：" in content else content[:20]
        card = {"title": "卡片:" + said[:6], "question": said, "answer": "假解释", "key_points": ["要点"],
                "check": "自测题", "check_answer": "答案", "links": []}
        out = json.dumps({"model": body["model"], "choices": [{"message": {"content": json.dumps(card, ensure_ascii=False)}}],
                          "usage": {"prompt_tokens": 1000, "completion_tokens": 200}}).encode()
        self.send_response(200); self._cors(); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)
    def log_message(self, *a): pass

async def main():
    srv = HTTPServer(("127.0.0.1", 18999), FakeDeepSeek); threading.Thread(target=srv.serve_forever, daemon=True).start()
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            tempfile.mkdtemp(prefix="va-test-"), headless=True, executable_path=CHROMIUM,
            viewport={"width": 1440, "height": 900}, locale="zh-CN",
            args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}",
                  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"])
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
        ext_id = sw.url.split("/")[2]
        print("用的 Agent：", await sw.evaluate("self.CardAgent ? 'CardAgent' : 'SimpleAgent'"))
        s = await ctx.new_page(); await s.goto(f"chrome-extension://{ext_id}/setup.html"); await s.click("#go"); await s.wait_for_timeout(1000); await s.close()
        page = await ctx.new_page()
        await page.goto("https://www.bilibili.com/video/BV1194y1f7vr")
        V = "(document.querySelector('#bilibili-player video') || document.querySelector('video'))"
        await page.wait_for_function(f"() => {V} && {V}.readyState >= 2")
        cmd = lambda c: sw.evaluate(f"sendToActiveTab({{type:'command', cmd:'{c}'}})")
        panel = page.frame_locator("#va-panel")

        async def note(at):
            await page.evaluate(f"() => {{ {V}.currentTime = {at}; {V}.play(); }}")
            await page.wait_for_timeout(800)
            await cmd("toggle-record"); await page.wait_for_timeout(2500); await cmd("toggle-record")
            await page.wait_for_timeout(3000)

        await note(100)
        print("没填 Key 时：", await panel.locator(".ai").first.inner_text())
        await sw.evaluate("chrome.storage.local.set({llm: {apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:18999', model: 'deepseek-flash', mode: 'direct'}})")
        await panel.locator(".settings").count()
        await sw.evaluate("resume()")  # 等同于点重试
        anns = await sw.evaluate("chrome.storage.local.get(null)")
        k = [x for x in anns if x.startswith("ann:")][0]
        first_id = anns[k][0]["id"]
        await sw.evaluate(f"submit('{k[4:]}', '{first_id}', true)")
        await note(230)
        await page.wait_for_timeout(2000)
        print("状态：", await panel.locator(".meta").all_inner_texts())
        print("卡片 1：", (await panel.locator(".ai").first.inner_text()).replace("\n", " | ")[:160])
        ta = panel.locator(".card textarea").first
        await ta.fill("条件概率里分母为什么是 P(B)")
        await panel.locator(".card .meta").first.click()
        await page.wait_for_timeout(5000)
        print("改字后卡片 1：", (await panel.locator(".ai-t").first.inner_text()))
        print("请求：model=", REQS[-1]["model"], "thinking=", REQS[-1].get("thinking"), "共", len(REQS), "次")
        print("测试连接：", await sw.evaluate("testLLM()"))
        await page.screenshot(path=str(OUT / "direct_cards.png"))
        await ctx.close()
asyncio.run(main())
