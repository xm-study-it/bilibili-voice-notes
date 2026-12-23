"""测实时转文字和改文字：用一个假的语音识别（测试用 Chromium 连不上 Google 语音服务）。
运行：uv run --with playwright python test/run_speech_test.py"""
import asyncio, glob, tempfile
from pathlib import Path
from playwright.async_api import async_playwright

EXT = str(Path(__file__).resolve().parent.parent / "extension")
OUT = Path(__file__).resolve().parent / "out"; OUT.mkdir(exist_ok=True)
CHROMIUM = (glob.glob(str(Path.home() / "Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64/*.app/Contents/MacOS/*")) or [None])[0]
FAKE_SR = """
if (location.protocol === 'chrome-extension:') {
  window.webkitSpeechRecognition = class {
    start() { const words = ['这里的', '样本空间', '是不是就是', '所有可能结果的集合'];
      let i = 0, acc = '';
      this.t = setInterval(() => { if (i >= words.length) return; acc += words[i++];
        const fin = i === words.length;
        const r = [{ transcript: acc }]; r.isFinal = fin;
        this.onresult && this.onresult({ resultIndex: 0, results: [r] }); }, 700); }
    stop() { clearInterval(this.t); setTimeout(() => this.onend && this.onend(), 100); }
  };
}"""

async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            tempfile.mkdtemp(prefix="va-test-"), channel="chromium", headless=True, executable_path=CHROMIUM,
            viewport={"width": 1440, "height": 900}, locale="zh-CN",
            args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}",
                  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                  "--autoplay-policy=no-user-gesture-required"])
        await ctx.add_init_script(FAKE_SR)
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
        ext_id = sw.url.split("/")[2]
        s = await ctx.new_page(); await s.goto(f"chrome-extension://{ext_id}/setup.html"); await s.click("#go"); await s.wait_for_timeout(1500); await s.close()
        page = await ctx.new_page()
        await page.goto("https://www.bilibili.com/video/BV1194y1f7vr")
        V = "(document.querySelector('#bilibili-player video') || document.querySelector('video'))"
        await page.wait_for_function(f"() => {V} && {V}.readyState >= 2")
        await page.evaluate(f"() => {{ {V}.currentTime = 90; {V}.play(); }}")
        await page.wait_for_timeout(1000)
        cmd = lambda c: sw.evaluate(f"sendToActiveTab({{type:'command', cmd:'{c}'}})")
        await cmd("toggle-record")
        await page.wait_for_timeout(2200)
        panel = page.frame_locator("#va-panel")
        print("口述中，右侧实时显示：", await panel.locator("#live-text").inner_text())
        print("口述中音量：", await page.evaluate(f"() => {V}.volume"))
        await page.screenshot(path=str(OUT / "live_transcript.png"))
        await page.wait_for_timeout(2000)
        await cmd("toggle-record")
        await page.wait_for_timeout(3000)
        ta = panel.locator("textarea").first
        print("说完后标注里的文字：", await ta.input_value())
        await ta.fill("样本空间 = 所有可能结果的集合，记作 Ω")
        await page.wait_for_timeout(1500)
        anns = await sw.evaluate("chrome.storage.local.get(null)")
        for k, v in anns.items():
            for a in v: print("存储：", a["voice"])
        await page.screenshot(path=str(OUT / "edited_transcript.png"))
        await ctx.close()

asyncio.run(main())
