"""在一个临时的 Chromium（不是你的 Chrome）里加载扩展，用B站概率论课程视频走一遍流程。
运行：uv run --with playwright python test/run_test.py
麦克风用 Chromium 的假设备（会录到一段测试音），不碰真麦克风。"""
import asyncio, json, sys, tempfile, time
from pathlib import Path
from playwright.async_api import async_playwright

EXT = str(Path(__file__).resolve().parent.parent / "extension")
import glob
CHROMIUM = (glob.glob(str(Path.home() / "Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64/*.app/Contents/MacOS/*")) or [None])[0]
OUT = Path(__file__).resolve().parent / "out"
OUT.mkdir(exist_ok=True)
log = lambda *a: print(*a, flush=True)

async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            tempfile.mkdtemp(prefix="va-test-"), channel="chromium", headless=True, executable_path=CHROMIUM,
            viewport={"width": 1440, "height": 900}, locale="zh-CN",
            args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}",
                  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                  "--autoplay-policy=no-user-gesture-required"])
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
        ext_id = sw.url.split("/")[2]
        log("扩展已加载", ext_id)

        # 授予扩展麦克风（等于在 setup.html 里点一次“允许”）
        setup = await ctx.new_page()
        await setup.goto(f"chrome-extension://{ext_id}/setup.html")
        await setup.click("#go")
        await setup.wait_for_timeout(2000)
        log("授权页：", await setup.inner_text("#msg"))
        await setup.close()

        page = await ctx.new_page()
        await page.goto("https://search.bilibili.com/all?keyword=" + (sys.argv[1] if len(sys.argv) > 1 else "概率论与数理统计 课程"))
        await page.wait_for_selector("a[href*='/video/BV']", timeout=20000)
        hrefs = await page.eval_on_selector_all("a[href*='/video/BV']", "els => els.map(e => e.href)")
        url = "https://www.bilibili.com/video/" + hrefs[0].split("/video/")[1].split("/")[0].split("?")[0]
        log("搜索到的第一个视频：", url)
        await page.goto(url)
        await page.wait_for_function("() => { const v = document.querySelector('video'); return v && v.readyState >= 2 && v.duration > 0; }", timeout=30000)
        log("标题：", await page.title())
        V = "document.querySelector('#bilibili-player video') || document.querySelector('video')"
        st = lambda: page.evaluate(f"() => {{ const v = {V}; return {{t: +v.currentTime.toFixed(1), rate: v.playbackRate, vol: +v.volume.toFixed(2), dur: v.duration, paused: v.paused}}; }}")
        await page.evaluate(f"() => {{ const v = {V}; v.muted = false; v.volume = 0.8; v.play(); }}")
        cmd = lambda c: sw.evaluate(f"sendToActiveTab({{type:'command', cmd:'{c}'}})")
        await page.bring_to_front()

        results = {"url": url}
        for i, at in enumerate([60, 150]):
            # 未登录时B站会弹登录框并暂停视频：测试里把它关掉，让视频真的在播
            await page.evaluate(f"() => {{ document.querySelectorAll('.bili-mini-mask, .login-tip, .bili-mini-close-icon').forEach(e => e.remove()); const v = {V}; v.currentTime = {at}; v.play(); }}")
            await page.wait_for_timeout(1500)
            before = await st()
            await cmd("toggle-record")
            await page.wait_for_timeout(1000)
            during = await st()
            await page.screenshot(path=str(OUT / f"recording_{i+1}.png"))
            await page.evaluate(f"() => {{ document.querySelectorAll('.bili-mini-mask').forEach(e => e.remove()); ({V}).play(); }}")
            await page.wait_for_timeout(5000)
            await cmd("toggle-record")
            await page.wait_for_timeout(2500)
            after = await st()
            log(f"标注{i+1}: 前 {before} | 口述中 {during} | 结束后 {after}")
            results[f"ann{i+1}"] = {"before": before, "during": during, "after": after}

        await page.evaluate(f"() => {{ const v = {V}; v.currentTime = 300; }}")
        await page.wait_for_timeout(1500)
        await cmd("toggle-panel")
        await page.wait_for_timeout(4000)
        panel = page.frame_locator("#va-panel")
        await page.screenshot(path=str(OUT / "panel.png"))
        log("列表头：", await panel.locator("header").inner_text())
        await panel.locator(".t").nth(0).click(); await page.wait_for_timeout(1200)
        a = await st(); log("点 #1 后：", a)
        await panel.locator(".t").nth(1).click(); await page.wait_for_timeout(1200)
        b = await st(); log("再点 #2 后：", b)
        log("跳回按钮：", await panel.locator("#back").inner_text())
        await page.screenshot(path=str(OUT / "panel_jumped.png"))
        await cmd("jump-back"); await page.wait_for_timeout(1200)
        c = await st(); log("Alt+B 跳回后：", c)
        results["jumps"] = {"after_click_1": a, "after_click_2": b, "after_back": c}

        anns = await sw.evaluate("chrome.storage.local.get(null)")
        for k, items in anns.items():
            for x in items:
                log(f"存储 {k}: {x['start']:.1f}→{x['end']:.1f} 录音={x['voice']} 截帧={len(x['frame'] or '')}字节 字幕={x['teacher']['status']} {x['teacher']['detail']} {len(x['teacher']['lines'])}句 cid={x['video']['cid']}")
                if x["teacher"]["lines"]:
                    log("   字幕样例：", x["teacher"]["lines"][:3])
        slim = {k: [{**x, "frame": (x["frame"] or "")[:60] + "…"} for x in v] for k, v in anns.items()}
        (OUT / "annotations.json").write_text(json.dumps(slim, ensure_ascii=False, indent=2))
        (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2))
        await ctx.close()

asyncio.run(main())
