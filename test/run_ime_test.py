"""测输入法模式：按 Alt+A 后光标在不在右侧文本框里，往里打字（模拟豆包输入），结束后字进没进标注。
运行：uv run --with playwright python test/run_ime_test.py"""
import asyncio, glob, tempfile
from pathlib import Path
from playwright.async_api import async_playwright
EXT = str(Path(__file__).resolve().parent.parent / "extension")
OUT = Path(__file__).resolve().parent / "out"; OUT.mkdir(exist_ok=True)
CHROMIUM = (glob.glob(str(Path.home() / "Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64/*.app/Contents/MacOS/*")) or [None])[0]

async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            tempfile.mkdtemp(prefix="va-test-"), headless=True, executable_path=CHROMIUM,
            viewport={"width": 1440, "height": 900}, locale="zh-CN",
            args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}",
                  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"])
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
        ext_id = sw.url.split("/")[2]
        s = await ctx.new_page(); await s.goto(f"chrome-extension://{ext_id}/setup.html"); await s.click("#go"); await s.wait_for_timeout(1000); await s.close()
        await sw.evaluate("chrome.storage.local.set({settings: {stt: 'ime'}})")
        page = await ctx.new_page()
        await page.goto("https://www.bilibili.com/video/BV1194y1f7vr")
        V = "(document.querySelector('#bilibili-player video') || document.querySelector('video'))"
        await page.wait_for_function(f"() => {V} && {V}.readyState >= 2")
        await page.evaluate(f"() => {{ {V}.currentTime = 200; {V}.play(); }}")
        cmd = lambda c: sw.evaluate(f"sendToActiveTab({{type:'command', cmd:'{c}'}})")
        for n in range(2):  # 第一次面板刚创建，第二次面板已存在
            await cmd("toggle-record")
            await page.wait_for_timeout(1500)
            panel = page.frames[[f.url for f in page.frames].index(next(u for u in [f.url for f in page.frames] if "panel.html" in u))]
            focused = await panel.evaluate("document.activeElement && document.activeElement.id")
            print(f"第{n+1}次 口述中，右侧光标所在：", focused, "| iframe 是否有焦点：", await page.evaluate("document.activeElement && document.activeElement.id"))
            await page.keyboard.type(f"第{n+1}条：条件概率的分母为什么是 P(B)")  # 模拟输入法往焦点里打字
            await page.screenshot(path=str(OUT / f"ime_{n+1}.png"))
            await cmd("toggle-record")
            await page.wait_for_timeout(2500)
        anns = await sw.evaluate("chrome.storage.local.get(null)")
        for k, v in anns.items():
            if k.startswith("ann:"):
                for a in v: print("存储：", a["voice"]["transcript"], a["voice"].get("transcript_source"))
        print("结束后焦点回到：", await page.evaluate("document.activeElement && document.activeElement.tagName"))
        await ctx.close()
asyncio.run(main())
