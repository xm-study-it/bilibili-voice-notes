"""临时浏览器模拟主键、输入框和页面快捷键。全程不使用真实麦克风或账号。"""
import asyncio
import os
import shutil
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright, expect
from run_recording_isolation import EXT, BASE, fixture


async def run(ctx):
    await ctx.route("https://**/*", fixture)
    ctx.set_default_timeout(6000)
    sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
    options = await ctx.new_page()
    await options.goto(sw.url.replace("background.js", "options.html"))
    await expect(options.locator("#triggerKey")).to_have_value("altRight")
    assert not await options.locator("#apiKey").is_visible()
    if os.getenv("VA_PREVIEW"):
        await options.locator("#shortcuts").screenshot(path=Path(os.environ["VA_PREVIEW"])/"keys.png")
    page = await ctx.new_page()
    page.on("pageerror",lambda err:print(err,flush=True))
    await page.goto(BASE+"BVShortcut")
    await page.bring_to_front()
    await page.wait_for_function("document.querySelector('video').readyState >= 2")
    await page.wait_for_selector("#va-mini")
    await sw.evaluate("""async url=>{
        const [tab] = await chrome.tabs.query({url});
        await chrome.scripting.executeScript({target:{tabId:tab.id},files:['keyname.js','content.js']});
    }""",page.url)
    await page.wait_for_timeout(400)
    await expect(page.locator("#va-mini")).to_have_count(1)
    await page.evaluate("""() => {
      window.pressed = [];
      document.addEventListener("keydown", e => window.pressed.push(e.code));
      document.body.insertAdjacentHTML('beforeend','<input id="search"><div id="comment" contenteditable="true"></div>');
    }""")
    async def notes(n):
        for _ in range(50):
            rows = await sw.evaluate("async()=> (await chrome.storage.local.get('ann:BVShortcut_p1'))['ann:BVShortcut_p1'] || []")
            if len(rows) == n:
                return rows
            await asyncio.sleep(.1)
        raise AssertionError((n, len(rows)))
    kb = page.keyboard
    await kb.down("AltRight")
    start = await page.evaluate("document.querySelector('video').currentTime")
    await asyncio.sleep(.7)
    await kb.down("Digit1")
    await kb.down("Digit1")
    await kb.up("AltRight")
    await kb.up("Digit1")
    a, = await notes(1)
    assert abs(a["start"] - start) < .4
    assert "Digit1" not in await page.evaluate("pressed")
    assert not a["voice"]["audio_id"]
    for key in ["2","3"]:
        await kb.press("AltRight+Digit"+key)
    rows = await notes(3)
    assert all(r["start_from"] == "quick" for r in rows)
    assert not await sw.evaluate("chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})")
    assert not await page.evaluate("document.querySelector('video').paused")
    for key in ["Digit1","KeyF","ArrowRight","Space","AltRight+KeyD"]:
        await kb.press(key)
    assert set(["Digit1","KeyF","ArrowRight","Space","KeyD"]) <= set(await page.evaluate("pressed"))
    for selector in ["#search","#comment"]:
        await page.focus(selector)
        await kb.press("AltRight+Digit3")
        await kb.press("AltRight")
    await page.evaluate("document.activeElement.blur()")
    await kb.down("AltRight")
    await page.evaluate("window.dispatchEvent(new Event('blur'))")
    await kb.up("AltRight")
    await asyncio.sleep(.3)
    assert not await sw.evaluate("chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})")
    await notes(3)
    print("主键时间、反向松键、长按去重、数字和播放器快捷键放行、输入框和失焦保护通过")
    await options.bring_to_front()
    await options.select_option("#triggerKey", "KeyX")
    await options.get_by_label("按钮 1").fill("再听")
    await options.get_by_label("标注文字 1").fill("这里再听一次")
    await options.click("#shortcut-save")
    await expect(options.locator("#shortcut-msg")).to_contain_text("已保存")
    await page.bring_to_front()
    await expect(page.locator(".va-quick button").first).to_have_text("再听")
    await kb.press("AltRight+Digit1")
    await kb.press("KeyX+Digit1")
    rows = await notes(4)
    assert rows[-1]["voice"]["transcript"] == "这里再听一次"
    await kb.press("KeyX")
    await expect(page.locator("#va-mini-s")).to_contain_text("口述中")
    await asyncio.sleep(.5)
    await kb.press("KeyX")
    rows = await notes(5)
    assert rows[-1]["voice"]["audio_id"] == rows[-1]["id"]
    await options.bring_to_front()
    await options.click("#shortcut-reset")
    await page.bring_to_front()
    await expect(page.locator(".va-quick button").first).to_have_text("没听懂")
    print("修改主键、自定义快捷语、单按开始和结束录音、恢复默认通过")


async def main():
    async with async_playwright() as pw:
        with tempfile.TemporaryDirectory() as tmp:
            ext = Path(tmp)/"extension"
            shutil.copytree(EXT, ext)
            script = ext/"offscreen.js"
            script.write_text("self.SpeechRecognition=class{start(){} stop(){this.onend?.()} abort(){}};\n"+script.read_text())
            chrome = next((Path.home()/"Library/Caches/ms-playwright").glob("chromium-*/chrome-mac-*/**/*.app/Contents/MacOS/Google Chrome for Testing"), None)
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
