"""用临时扩展和离线视频检查详情侧栏。uv run --with playwright python test/run_panel_layout.py"""
import asyncio
from urllib.parse import quote
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright, expect
from run_recording_isolation import EXT, BASE, fixture


async def run(ctx):
    await ctx.route("https://**/*", fixture)
    ctx.set_default_timeout(6000)
    sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
    p = await ctx.new_page()
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    await p.set_viewport_size(dict(width=1200, height=920))
    await p.goto(BASE+"BVFirst")
    await p.wait_for_selector("#va-mini-b")
    await p.evaluate("document.title='计算机网络 · 传输层与 TCP 连接'")
    key = "ann:BVFirst_p1"
    card = dict(title="套接字 socket", why="光有 IP 只能找到机器。一台机器上同时开着好几个程序，数据不知道该交给谁。",
                answer="IP 地址和端口号合起来叫套接字，握手之前先靠它把两端对上号。",
                place="属于传输层 · TCP 连接。前面靠端口号，后面用它学 TCP 三次握手。",
                example="浏览器和服务器分别有自己的端口。", layout=dict(front=["title","why","answer","place"], fold=["example"]))
    lines = [{"from": i, "to": i+1, "text": word} for i, word in enumerate(["套接字", "端口号", "连接"])]
    items = []
    for i, (title, answer, color) in enumerate([
        (card["title"], card["answer"], "#2e5574"),
        ("TCP 三次握手", "连接建立前，双方需要确认彼此能正常收发数据，并同步初始序列号。", "#426b68"),
        ("滑动窗口", "发送方可以连续发送多个报文段，无需每发一个就等待一次确认。", "#775987"),
    ]):
        slide = f'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="{color}"/><text x="24" y="58" font-size="28" fill="white">{title}</text><path stroke="white" d="M30 85H290M30 105H240M30 125H166" stroke-width="5"/></svg>'
        items.append(dict(video=dict(key="BVFirst_p1"), status="done", teacher=dict(status="ok", range=[0,11], lines=lines),
                             id=f"demo{i}", start=1+i*83, end=1+i*83, frame="data:image/svg+xml,"+quote(slide),
                             card=dict(card, title=title, answer=answer), voice=dict(seconds=1, transcript="为什么？")))
    items.append(dict(id="a2", video=dict(key="BVFirst_p1"), start=315, end=315, status="nokey", start_from="quick",
                      voice=dict(transcript="这里有点不懂，请用简单的话再讲一遍。")))
    items[0]["voice"]["audio_id"] = "missing"
    await sw.evaluate("data=>chrome.storage.local.set(data)", {key:items})
    await expect(p.locator("#va-mini-b")).to_contain_text("4")
    await p.click("#va-mini-b")
    panel = p.frame_locator("#va-panel")
    await expect(panel.locator(".ai-t").first).to_be_visible()
    await expect(panel.locator(".more[open]")).to_have_count(0)
    await panel.locator("html").evaluate("el => el.scrollTop = 0")
    await p.wait_for_timeout(1900)
    for w in [280,320,420]:
        await p.eval_on_selector("#va-panel","(el,w)=>{el.style.cssText='width:'+w+'px!important;min-width:0!important;height:580px!important'}", w)
        assert await panel.locator("html").evaluate("(el,w)=>el.clientWidth===w && el.scrollWidth<=w",w)
        await expect(panel.locator(".thumb").first).to_be_visible()
        await expect(panel.locator(".shot").first).to_be_hidden()
        height = await panel.locator(".card").first.evaluate("el=>el.offsetHeight")
        bottom = await panel.locator(".card").nth(2).evaluate("el=>el.getBoundingClientRect().bottom")
        print(w, height, bottom)
        assert bottom <= 580
        await p.locator("#va-panel").screenshot(path=f"test/out/notes-{w}.png")
    await p.eval_on_selector("#va-panel", "el=>el.removeAttribute('style')")
    await expect(panel.locator(".t").first).to_have_text("00:01")
    await expect(panel.locator("audio")).to_be_hidden()
    first = panel.locator(".card").first
    await first.locator(".ai-t").click()
    await expect(first.locator(".ex")).to_be_visible()
    await expect(first.locator(".thumb")).to_be_hidden()
    await first.locator("[data-media=shot]").click()
    await expect(first.locator(".shot")).to_be_visible()
    await first.locator("[data-media=subs]").click()
    await expect(first.locator(".shot")).to_be_hidden()
    await expect(first.locator(".line").first).to_be_visible()
    await first.locator(".ai-t").click()
    await expect(first.locator(".media")).to_be_hidden()
    await first.locator(".thumb").click()
    await expect(first.locator(".shot")).to_be_visible()
    await first.locator(".collapse").click()
    await expect(first.locator(".thumb")).to_be_in_viewport()
    await expect(first.locator(".shot")).to_be_hidden()
    await panel.locator(".edit").last.click()
    editor = panel.locator(".card textarea").last
    await editor.fill("补充一句")
    await editor.blur()
    await expect(panel.locator(".note").last).to_have_text("补充一句")
    await p.wait_for_timeout(900)
    assert (await sw.evaluate("k=>chrome.storage.local.get(k)", key))[key][-1]["voice"]["transcript"] == "补充一句"
    await panel.locator("#tab-course").click()
    await expect(panel.locator("#course")).to_be_visible()
    await panel.locator("#tab-video").click()
    await panel.locator(".t").first.click()
    await expect(panel.locator("#back")).to_be_visible()
    async def finish_card(index):
        await sw.evaluate("""async ([key,index])=>{
            const rows = (await chrome.storage.local.get(key))[key];
            rows[index].status = "processing";
            await chrome.storage.local.set({[key]:rows});
            rows[index].status = "done";
            await chrome.storage.local.set({[key]:rows});
        }""", [key,index])

    glow = 'el => el.getAnimations().some(a => a.id === "va-card-ready")'
    await panel.locator("html").evaluate("el => el.scrollTop = 0")
    await finish_card(0)
    await p.wait_for_timeout(350)
    assert await first.evaluate(glow)
    await panel.locator("#tab-course").click()
    await finish_card(1)
    await p.wait_for_timeout(350)
    assert await panel.locator("#tab-video").evaluate(glow)
    await panel.locator("#close").click()
    mini = p.locator("#va-mini")
    await expect(mini).to_be_visible()
    assert not await mini.evaluate(glow)
    await finish_card(0)
    await p.wait_for_timeout(400)
    assert await mini.evaluate(glow)
    await mini.screenshot(path="test/out/mini-ready.png")
    await p.wait_for_timeout(1650)
    assert not await mini.evaluate(glow)
    print("卡片、页签、小面板完成提示及自动消退通过")
    assert not errors, errors
    print("侧栏宽度、首屏、展开、编辑保存、切换和回跳通过")


async def main():
    async with async_playwright() as pw:
        with tempfile.TemporaryDirectory() as tmp:
            cache = Path.home()/"Library/Caches/ms-playwright"
            chrome = next(cache.glob("chromium-*/chrome-mac-*/**/*.app/Contents/MacOS/Google Chrome for Testing"), None)
            ctx = await pw.chromium.launch_persistent_context(tmp, channel="chromium", headless=True, executable_path=chrome,
                args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}", "--autoplay-policy=no-user-gesture-required"])
            try:
                await run(ctx)
            finally:
                await ctx.close()


if __name__ == "__main__":
    asyncio.run(main())
