"""uv run --with playwright python test/run_record_session_test.py
在独立的 Chromium 里用模拟麦克风、两个本地测试页和扩展真实的 IndexedDB 验证录音隔离。
"""
import asyncio
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright

EXT = Path(__file__).resolve().parents[1] / "extension"
CHROMIUM = next((Path.home() / "Library/Caches/ms-playwright").glob(
    "chromium-*/chrome-mac-*/**/*.app/Contents/MacOS/Google Chrome for Testing"), None)


async def main():
    async with async_playwright() as p:
        with tempfile.TemporaryDirectory(prefix="record-session-") as profile:
            ctx = await p.chromium.launch_persistent_context(
                profile, headless=True, channel="chromium", executable_path=CHROMIUM,
                args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}",
                      "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
            try:
                sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
                await ctx.route("https://**/*", lambda route: route.fulfill(
                    status=200, content_type="text/html", body="<title>录音回归测试</title>"))
                a, b = await ctx.new_page(), await ctx.new_page()
                for tab, key in [(a, "A"), (b, "B")]:
                    await tab.goto(f"https://www.bilibili.com/test-{key}")
                    await sw.evaluate("""async key => {
                      const [tab] = await chrome.tabs.query({url: "https://www.bilibili.com/test-" + key});
                      await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => {
                        chrome.runtime.onMessage.addListener((msg, sender, respond) => {
                          if (msg.type === "rec-probe") {
                            document.title = "原文档确认";
                            respond({alive: true});
                          }
                        });
                      }});
                    }""", key)

                async def send(key, action, ident):
                    return await sw.evaluate("""async ([key, type, id]) => {
                      const [tab] = await chrome.tabs.query({url: "https://www.bilibili.com/test-" + key});
                      const [result] = await chrome.scripting.executeScript({
                        target: {tabId: tab.id}, args: [type, id],
                        func: (type, id) => chrome.runtime.sendMessage({target:"background", type, id, speech:false})
                      });
                      return result.result;
                    }""", [key, "rec-" + action, ident])

                assert (await send("A", "start", "first"))["ok"]
                await a.evaluate("history.pushState({}, '', '?p=2')")
                await a.wait_for_function("document.title === '原文档确认'", timeout=3000)
                await a.evaluate("history.replaceState({}, '', '/test-A')")
                assert (await send("B", "start", "second"))["error"] == "recording-busy"
                assert (await send("B", "stop", "first"))["error"] == "not-recording"
                assert (await send("A", "cancel", "first"))["ok"]
                assert (await send("B", "start", "reload"))["ok"]
                await b.reload()
                async def start_after_cleanup(key, ident):
                    for _ in range(30):
                        result = await send(key, "start", ident)
                        if result.get("ok"):
                            return
                        await asyncio.sleep(.05)
                    raise AssertionError(result)
                await start_after_cleanup("A", "close")
                await a.close()
                await start_after_cleanup("B", "save")
                await asyncio.sleep(.5)
                saved = await send("B", "stop", "save")
                assert saved["id"] == "save" and saved["bytes"] > 0, saved
                keys = await sw.evaluate("""() => new Promise((resolve, reject) => {
                  const req = indexedDB.open("voice-annotate");
                  req.onerror = () => reject(req.error);
                  req.onsuccess = () => {
                    const keys = req.result.transaction("audio").objectStore("audio").getAllKeys();
                    keys.onsuccess = () => resolve(keys.result);
                    keys.onerror = () => reject(keys.error);
                  };
                })""")
                assert keys == ["save"], keys
                print("模拟麦克风双页录音、取消、刷新、关页和保存通过", saved["bytes"], "bytes")
            finally:
                await ctx.close()


if __name__ == "__main__":
    asyncio.run(main())
