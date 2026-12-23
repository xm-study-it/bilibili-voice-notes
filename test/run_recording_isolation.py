"""uv run --with playwright python test/run_recording_isolation.py
隔离 Chromium、假视频页和虚拟麦克风，无需账号、网络或 API Key。
"""
import asyncio
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright

EXT = Path(__file__).resolve().parents[1] / "extension"
BASE = "https://www.bilibili.com/video/"


async def fixture(route):
    if route.request.url.startswith(BASE):
        await route.fulfill(content_type="text/html", body="""<!doctype html>
          <meta charset="utf-8"><title>测试课</title><video muted autoplay></video>
          <script>
            const c=document.createElement('canvas');
            document.querySelector('video').srcObject=c.captureStream(10);
            setInterval(()=>c.getContext('2d').fillRect(0,0,20,20),100);
          </script>""")
    else:
        await route.abort()


async def run(ctx):
    await ctx.route("https://**/*", fixture)
    sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
    setup = await ctx.new_page()
    await setup.goto(sw.url.replace("background.js", "setup.html"))
    await setup.click("#go")
    await setup.get_by_text("已授权").wait_for(timeout=6000)

    async def video(name):
        p = await ctx.new_page()
        p.on("pageerror", lambda e: print("page error:", e))
        await p.goto(BASE + name)
        await p.wait_for_function("document.querySelector('video').readyState >= 2 && !!document.querySelector('#va-mini')", timeout=6000)
        tab = await sw.evaluate("async url => (await chrome.tabs.query({url}))[0].id", p.url)
        return p, tab

    async def audio_keys():
        return await setup.evaluate("""async () => new Promise((resolve,reject)=>{
          const req=indexedDB.open("voice-annotate");
          req.onsuccess=()=>{const db=req.result;
            const keys=db.transaction("audio").objectStore("audio").getAllKeys();
            keys.onsuccess=()=>{db.close();resolve(keys.result)};keys.onerror=reject};
          req.onerror=reject})""")

    b, tb = await video("BVTestB")
    await sw.evaluate("chrome.storage.local.set({settings:{stt:'ime',idleSec:30}})")
    await b.bring_to_front()
    await sw.evaluate("id=>chrome.tabs.sendMessage(id,{type:'command',cmd:'toggle-record'})", tb)
    await b.wait_for_selector("#va-ime textarea", state="attached", timeout=5000)
    await b.eval_on_selector("#va-ime textarea", """el=>{el.value='测试草稿'; el.dispatchEvent(new InputEvent('input',{bubbles:true}))}""")
    await asyncio.sleep(1.2)
    drafts = await sw.evaluate("async()=>Object.entries(await chrome.storage.local.get(null)).filter(([k])=>k.startsWith('draft:'))")
    assert len(drafts) == 1 and drafts[0][1]["text"] == "测试草稿", [k for k,v in drafts]
    assert await b.evaluate("localStorage.getItem('va-orphan-recording')") is None
    await b.evaluate("history.pushState({},'', '?p=2')")
    await asyncio.sleep(2)
    data = await setup.evaluate("chrome.storage.local.get(null)")
    ann, = [a for a in data["ann:BVTestB_p1"] if not a.get("recovered")]
    assert ann["video"]["url"] == BASE+"BVTestB" and ann["voice"]["transcript"] == "测试草稿", ann["video"]
    assert ann["voice"]["audio_id"] == ann["id"], (ann["voice"], await b.inner_text("#va-mini-s"))
    assert ann["id"] in await audio_keys()
    assert not any(k.startswith("draft:") for k in data)
    print("通过：页面口述、私有草稿、切分 P 保留原链接、保存后清理")


    # 恢复一条没有对应标注的同文档草稿，同时确认其他文档的草稿不会被接管。
    key, draft = drafts[0]
    prefix = key.rsplit(":",1)[0]
    sample = {**draft, "id":"interrupted", "text":"中断的口述"}
    other = "draft:0:other:other"
    await sw.evaluate("items=>chrome.storage.local.set(items)", {
        prefix+":interrupted":sample, other:{**sample, "id":"other"}})
    # 模拟更新后新扩展的隔离世界，不继承旧的运行时引用。
    await sw.evaluate("tabId=>chrome.scripting.executeScript({target:{tabId},func:()=>{delete globalThis.vaActiveRuntime}})",tb)
    await sw.evaluate("tabId=>chrome.scripting.executeScript({target:{tabId},files:['keyname.js','content.js']})",tb)
    for _ in range(50):
        data = await sw.evaluate("chrome.storage.local.get(null)")
        if prefix+":interrupted" not in data:
            break
        await asyncio.sleep(.1)
    restored, = [a for a in data["ann:BVTestB_p1"] if a.get("recovered")]
    assert restored["voice"]["transcript"] == "中断的口述"
    assert other in data and prefix+":interrupted" not in data
    print("通过：重新注入内容脚本恢复同文档草稿、保留其他文档草稿")


async def main():
    async with async_playwright() as pw:
        with tempfile.TemporaryDirectory() as profile:
            cache = Path.home() / "Library/Caches/ms-playwright"
            chrome = next(cache.glob("chromium-*/chrome-mac-arm64/*.app/Contents/MacOS/Google Chrome for Testing"), None)
            ctx = await pw.chromium.launch_persistent_context(profile, executable_path=chrome, channel="chromium", headless=True,
                args=[f"--disable-extensions-except={EXT}",f"--load-extension={EXT}",
                      "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                      "--autoplay-policy=no-user-gesture-required"])
            try:
                await run(ctx)
            finally:
                await ctx.close()


if __name__ == "__main__":
    asyncio.run(main())
