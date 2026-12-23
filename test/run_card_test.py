"""测卡片链路：口述两条 → 后台生成卡片 → 侧栏显示；改第 1 条的文字 → 重新生成。
先启动后台：cd ~/口播记录/card-agent && AGENT=mock uv run --with fastapi --with uvicorn main.py
运行：uv run --with playwright python test/run_card_test.py"""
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
        page = await ctx.new_page()
        await page.goto("https://www.bilibili.com/video/BV1194y1f7vr")
        V = "(document.querySelector('#bilibili-player video') || document.querySelector('video'))"
        await page.wait_for_function(f"() => {V} && {V}.readyState >= 2")
        cmd = lambda c: sw.evaluate(f"sendToActiveTab({{type:'command', cmd:'{c}'}})")
        for at in (100, 230):
            await page.evaluate(f"() => {{ {V}.currentTime = {at}; {V}.play(); }}")
            await page.wait_for_timeout(800)
            await cmd("toggle-record"); await page.wait_for_timeout(3000); await cmd("toggle-record")
            await page.wait_for_timeout(2500)
        panel = page.frame_locator("#va-panel")
        await page.wait_for_timeout(8000)
        print("卡片状态：", await panel.locator(".meta").all_inner_texts())
        print("卡片 1：", (await panel.locator(".ai").first.inner_text())[:200])
        await page.screenshot(path=str(OUT / "cards.png"))
        ta = panel.locator(".card textarea").first
        await ta.fill("条件概率里分母为什么是 P(B)")
        await panel.locator(".card .meta").first.click()  # 让文本框失去焦点
        await page.wait_for_timeout(9000)
        print("改字后卡片 1：", (await panel.locator(".ai").first.inner_text())[:120])
        await ctx.close()
asyncio.run(main())
