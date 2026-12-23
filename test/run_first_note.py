"""离线验证新用户路径。uv run --with playwright python test/run_first_note.py"""
import asyncio
import os
import shutil
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright, expect
from run_recording_isolation import EXT, BASE, fixture

# 仅改临时副本。第一次拒绝权限，之后使用 Chromium 模拟麦克风并模拟识别失败。
FAKE = """
const openTestStream = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
let denied = false;
navigator.mediaDevices.getUserMedia = opts => {
  if (denied) return openTestStream(opts);
  denied = true;
  return Promise.reject(new DOMException('denied','NotAllowedError'));
};
self.SpeechRecognition = class {
  start() { setTimeout(()=>this.onerror?.({error:'network'}),150); }
  stop() { this.onend?.(); }
  abort() {}
};
"""


async def run(ctx):
    async def snapshot(locator, name):
        if os.getenv("VA_PREVIEW"):
            await locator.screenshot(path=Path(os.environ["VA_PREVIEW"])/(name+".png"))
    await ctx.route("https://**/*", fixture)
    ctx.set_default_timeout(6000)
    sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
    welcome = await ctx.new_page()
    await welcome.goto(sw.url.replace("background.js", "welcome.html"))
    await expect(welcome.locator("#go-bili")).to_be_visible()
    assert not await welcome.locator("input").count()
    await snapshot(welcome.locator("main"), "welcome")
    p = await ctx.new_page()
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    await p.goto(BASE+"BVFirst")
    await p.wait_for_function("document.querySelector('video').readyState >= 2")
    await p.bring_to_front()
    box = p.locator("#va-typing")
    ta = box.locator("textarea")
    key = "ann:BVFirst_p1"

    async def saved(text):
        for _ in range(50):
            rows = (await sw.evaluate("key=>chrome.storage.local.get(key)", key)).get(key, [])
            for row in rows:
                if row["voice"]["transcript"] == text and row["status"] == "nokey":
                    assert row["error"] is None
                    return row
            await asyncio.sleep(.1)
        raise AssertionError(text)

    await p.wait_for_selector("#va-mini-type")
    await snapshot(p.locator("#va-mini"), "mini")
    await p.wait_for_function("!document.querySelector('video').paused")
    await p.get_by_role("button", name="没听懂").dblclick()
    mark = await saved("这里有点不懂，请用简单的话再讲一遍。")
    assert mark["start"] == mark["end"] and mark["start_from"] == "quick"
    assert mark["shot"] and not mark["voice"]["audio_id"]
    assert not await p.evaluate("document.querySelector('video').paused")
    assert len((await sw.evaluate("key=>chrome.storage.local.get(key)", key))[key]) == 1
    await snapshot(p.locator("#va-mini"), "marked")
    print("一键标记、播放不中断、重复点击去重通过")
    await p.click("#va-mini-type")
    await expect(ta).to_be_focused()
    await ta.fill("第一条问题")
    await box.locator(".save").click()
    assert not (await saved("第一条问题"))["voice"]["audio_id"]
    assert not await sw.evaluate("chrome.action.getBadgeText({})")
    await expect(p.locator("#va-mini-say")).to_be_visible()
    print("免配置、打字保存、无红色角标通过")
    async with ctx.expect_page() as auth:
        await p.click("#va-mini-say")
    setup = await auth.value
    await setup.wait_for_url("**/setup.html")
    await setup.click("#go")
    await setup.get_by_text("已授权").wait_for()
    await setup.click("#back")
    await p.bring_to_front()
    await expect(box.locator(".va-typing-title")).to_contain_text("未录音")
    first_time = (await box.locator(".va-typing-title").inner_text()).split()[0]
    await box.locator(".retry").click()
    await expect(box.locator(".va-hint")).to_contain_text("还没收到文字")
    assert (await box.locator(".va-typing-title").inner_text()).startswith(first_time)
    await snapshot(box, "voice")
    await ta.fill("识别失败后补字")
    await box.locator(".save").click()
    note = await saved("识别失败后补字")
    assert note["voice"]["audio_id"] == note["id"]
    print("授权返回、识别失败补字、原声保留通过")
    await sw.evaluate("chrome.storage.local.set({settings:{stt:'ime'}})")
    await p.wait_for_timeout(700)
    await p.click("#va-mini-say")
    await expect(ta).to_be_focused()
    await expect(box.locator(".va-typing-title")).to_contain_text("听写键")
    await asyncio.sleep(8.2)
    await expect(ta).to_be_focused()
    await ta.fill("听写测试")
    await box.locator(".save").click()
    assert not (await saved("听写测试"))["voice"]["audio_id"]
    async with ctx.expect_page() as intro:
        await p.click("#va-mini-b")
    api = await intro.value
    await expect(api.locator("#apiKey")).to_be_focused()
    await expect(api.locator("#shortcuts")).to_be_hidden()
    await expect(api.locator("#intro-note")).to_contain_text("听写测试")
    await snapshot(api.locator("#model-settings"), "api")
    await api.click("#save")
    await expect(api.locator("#msg")).to_contain_text("请先填入")
    await expect(api.locator("#save")).to_have_text("保存并生成这条卡片")
    await api.click("#skip-api")
    await p.bring_to_front()
    panel = p.frame_locator("#va-panel")
    await panel.locator("#close").click()
    await p.click("#va-mini-b")
    await expect(panel.locator(".generate").first).to_be_visible()
    assert all(".html#video=" not in t.url for t in ctx.pages)
    print("首次详情直接聚焦 API Key、可跳过、再次打开不打扰通过")
    await p.evaluate("document.querySelector('video').pause()")
    await panel.get_by_role("button", name="举个例子").click()
    example = await saved("请针对这里的内容举个具体例子。")
    assert example["start_from"] == "quick" and not example["voice"]["audio_id"]
    assert await p.evaluate("document.querySelector('video').paused")
    await expect(panel.locator("#quick-result")).to_contain_text("已标记")
    await expect(panel.locator("#title")).to_contain_text("测试课")
    await snapshot(panel.locator("header"), "panel")
    print("侧栏快捷标记、保持暂停通过")
    async with ctx.expect_page() as settings:
        await panel.locator(".generate").first.click()
    options = await settings.value
    await expect(options.locator("#save")).to_have_text("保存并生成这条卡片")
    # 拦截临时扩展的模型请求，验证任务入队后点击主按钮只返回原标签页。
    await sw.evaluate("""() => {
      const realFetch = self.fetch;
      self.fetch = (url, opts) => String(url).startsWith("https://api.deepseek.com")
        ? new Promise(() => {}) : realFetch(url, opts);
    }""")
    await options.fill("#apiKey", "offline-test")
    await options.click("#save")
    await expect(options.locator("#save")).to_have_text("返回刚才的视频")
    await expect(options.locator("#skip-api")).to_be_hidden()
    await snapshot(options.locator("#model-settings"), "api-return")
    await p.evaluate("window.originalPlayer = document.querySelector('video')")
    async with options.expect_event("close"):
        await options.click("#save")
    await p.wait_for_function("document.hasFocus() && window.originalPlayer === document.querySelector('video')")
    await expect(panel.locator("#title")).to_be_visible()
    print("提交后主按钮返回原视频，播放器与侧栏保留通过")
    assert not errors, errors
    print("输入法可见编辑、按需配置学习卡片通过")


async def main():
    async with async_playwright() as pw:
        with tempfile.TemporaryDirectory() as tmp:
            ext = Path(tmp)/"extension"
            shutil.copytree(EXT, ext)
            script = ext/"offscreen.js"
            script.write_text(FAKE+script.read_text())
            cache = Path.home()/"Library/Caches/ms-playwright"
            chrome = next(cache.glob("chromium-*/chrome-mac-*/**/*.app/Contents/MacOS/Google Chrome for Testing"), None)
            ctx = await pw.chromium.launch_persistent_context(Path(tmp)/"profile", channel="chromium",
                headless=True, executable_path=chrome, args=[f"--disable-extensions-except={ext}",
                f"--load-extension={ext}", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                "--autoplay-policy=no-user-gesture-required"])
            try:
                await run(ctx)
            finally:
                await ctx.close()


if __name__ == "__main__":
    asyncio.run(main())
