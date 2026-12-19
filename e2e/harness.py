"""端到端测试的公共部分：假B站（页面 + 接口 + 字幕）、假 DeepSeek、加载扩展的 Chrome。"""
import asyncio, json, os, re, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.async_api import async_playwright

EXT = os.environ.get("EXT", str(Path(__file__).resolve().parent.parent / "extension"))
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
VIDEO_FILE = Path(os.environ.get("VIDEO_FILE") or (Path(__file__).parent / "assets/v.webm"))
VIDEO_BYTES = VIDEO_FILE.read_bytes()
BV = "BV1TEST0001"
CID = 777001
V = "(document.querySelector('#bilibili-player video') || document.querySelector('video'))"

# ---------------- 假B站 ----------------
CONF = {"cid_reply": None, "sub_len": 400, "need_login": False, "pages": 2, "sub_delay": 0}

PAGE = """<!DOCTYPE html><html><head><meta charset="utf-8"><title>计算机网络 TCP 三次握手_哔哩哔哩_bilibili</title>
<style>body{margin:0;font-family:sans-serif} #bilibili-player{width:960px;height:540px;background:#000} video{width:100%;height:100%}</style></head>
<body>
<div id="bilibili-player"><video id="v" src="/fakevideo/v.webm" muted></video></div>
<div id="comments">
  <textarea id="plain-comment" placeholder="普通评论框"></textarea>
  <bili-comments id="bc"></bili-comments>
</div>
<script>
// 模仿B站新版评论区：评论框在好几层 shadow DOM 里
customElements.define('bili-comments', class extends HTMLElement {
  connectedCallback() {
    const r1 = this.attachShadow({mode: 'open'});
    r1.innerHTML = '<bili-comment-box></bili-comment-box>';
  }
});
customElements.define('bili-comment-box', class extends HTMLElement {
  connectedCallback() {
    const r2 = this.attachShadow({mode: 'open'});
    r2.innerHTML = '<div id="editor" contenteditable="true" style="border:1px solid #ccc;min-height:40px;width:400px">发一条友善的评论</div>';
  }
});
// 模仿B站播放器自己的快捷键：document 上冒泡阶段监听，输入框里的按键不管
window.__bkeys = [];
document.addEventListener('keydown', e => {
  const t = e.composedPath()[0];
  if (t && (t.isContentEditable || /INPUT|TEXTAREA/.test(t.tagName))) return;
  window.__bkeys.push(e.key);
  const v = document.querySelector('video');
  if (e.key === ' ') { e.preventDefault(); v.paused ? v.play() : v.pause(); }
  if (e.key === 'f') window.__fullscreenAsked = (window.__fullscreenAsked || 0) + 1;
});
</script></body></html>"""


def view_json():
    pages = [{"cid": CID + i, "page": i + 1, "part": f"第{i+1}节", "duration": 400} for i in range(CONF["pages"])]
    return {"code": 0, "data": {"bvid": BV, "title": "计算机网络 TCP 三次握手", "pages": pages,
                                "ugc_season": {"id": 42, "title": "计算机网络（谢希仁）"}}}


def player_json(url):
    m = re.search(r"cid=(\d+)", url)
    cid = int(m.group(1)) if m else CID
    reply_cid = CONF["cid_reply"] or cid
    subs = [] if CONF["need_login"] else [{"lan": "ai-zh", "lan_doc": "中文（自动生成）", "subtitle_url": f"//aisubtitle.hdslb.com/bfs/ai_subtitle/{cid}.json"}]
    return {"code": 0, "data": {"bvid": BV, "cid": reply_cid, "need_login_subtitle": CONF["need_login"], "subtitle": {"subtitles": subs}}}


def subtitle_json():
    n = CONF["sub_len"] // 4
    body = [{"from": i * 4, "to": i * 4 + 4, "content": ("TCP 建立连接要三次握手" if i == 25 else f"第{i}句讲解")} for i in range(n)]
    return {"body": body}


async def install_bilibili(ctx):
    async def page_route(route):
        url = route.request.url
        if "/fakevideo/" in url:
            rng = route.request.headers.get("range")
            total = len(VIDEO_BYTES)
            if rng:
                a, b = re.match(r"bytes=(\d*)-(\d*)", rng).groups()
                a = int(a or 0); b = int(b) if b else total - 1
                await route.fulfill(status=206, body=VIDEO_BYTES[a:b + 1], headers={
                    "Content-Type": "video/webm", "Accept-Ranges": "bytes", "Content-Range": f"bytes {a}-{b}/{total}"})
            else:
                await route.fulfill(status=200, body=VIDEO_BYTES, headers={"Content-Type": "video/webm", "Accept-Ranges": "bytes"})
            return
        await route.fulfill(status=200, body=PAGE, headers={"Content-Type": "text/html; charset=utf-8"})

    async def api_route(route):
        url = route.request.url
        hdr = {"Content-Type": "application/json", "Access-Control-Allow-Origin": "https://www.bilibili.com",
               "Access-Control-Allow-Credentials": "true"}
        if "web-interface/view" in url:
            body = view_json()
        elif "x/player" in url:
            if CONF["sub_delay"]:
                await asyncio.sleep(CONF["sub_delay"])
            body = player_json(url)
        else:
            body = {"code": -404}
        await route.fulfill(status=200, body=json.dumps(body, ensure_ascii=False), headers=hdr)

    async def sub_route(route):
        await route.fulfill(status=200, body=json.dumps(subtitle_json(), ensure_ascii=False),
                            headers={"Content-Type": "application/json", "Access-Control-Allow-Origin": "*"})

    await ctx.route("https://www.bilibili.com/**", page_route)
    await ctx.route("https://api.bilibili.com/**", api_route)
    await ctx.route("https://aisubtitle.hdslb.com/**", sub_route)
    # 其它外网一律断掉（云端也连不上），免得等超时
    await ctx.route(re.compile(r"https://(?!www\.bilibili|api\.bilibili|aisubtitle).*"), lambda r: r.abort())


# ---------------- 假 DeepSeek ----------------
class DS:
    gets = []            # 引导页验证 Key 的 GET 请求
    reqs = []            # 每次请求：{t, said, n_assistant, has_image, model}
    active = 0
    max_active = 0
    delay = 0.0
    lock = threading.Lock()
    mode = "agent"       # agent: 先查字幕再交卡；fail: 500
    subject = "计算机网络"  # 归学科请求一律回这个
    subject_reqs = []

    @classmethod
    def reset(cls, delay=0.0, mode="agent"):
        cls.reqs = []; cls.gets = []; cls.subject_reqs = []; cls.active = 0; cls.max_active = 0; cls.delay = delay; cls.mode = mode


def _said(body):
    for m in body["messages"]:
        if m["role"] != "user":
            continue
        c = m["content"]
        if isinstance(c, list):
            c = "".join(x.get("text", "") for x in c if x.get("type") == "text")
        if "学生口述" in c:
            mm = re.search(r"学生口述[^\n]*?[:：]\s*(.*)", c)
            return mm.group(1).strip() if mm else c[:40]
    return ""


class FakeDeepSeek(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*"); self.send_header("Access-Control-Allow-Headers", "*")

    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.send_header("Content-Length", "0"); self.end_headers()

    def do_GET(self):
        """首次使用引导验证 Key：/user/balance。sk-bad → 401，sk-poor → 余额不足，其它 → 可用。"""
        auth = self.headers.get("Authorization", "")
        DS.gets.append({"path": self.path, "auth": auth})
        if self.path.startswith("/user/balance") and "sk-bad" not in auth:
            out = json.dumps({"is_available": "sk-poor" not in auth,
                              "balance_infos": [{"currency": "CNY", "total_balance": "0.00" if "sk-poor" in auth else "9.50"}]}).encode()
            code = 200
        else:
            out, code = b'{"error":{"message":"Authentication Fails"}}', 401
        self.send_response(code); self._cors(); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        with DS.lock:
            DS.active += 1; DS.max_active = max(DS.max_active, DS.active)
        try:
            n = sum(1 for m in body["messages"] if m["role"] == "assistant")
            has_image = any(isinstance(m.get("content"), list) and any(x.get("type") == "image_url" for x in m["content"])
                            for m in body["messages"])
            said = _said(body)
            rec = {"t": time.time(), "said": said, "n": n, "has_image": has_image, "model": body.get("model"),
                   "tools": bool(body.get("tools"))}
            DS.reqs.append(rec)
            time.sleep(DS.delay)
            if DS.mode == "fail":
                out = b'{"error":"boom"}'
                self.send_response(500); self._cors(); self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out); return
            sys0 = body["messages"][0].get("content") if body["messages"] else ""
            if isinstance(sys0, str) and "学科" in sys0 and "课程 id" in sys0:
                ids = re.findall(r"- id: (\S+)", body["messages"][1]["content"])
                DS.subject_reqs.append(body["messages"][1]["content"])
                msg = {"role": "assistant", "content": json.dumps({i: DS.subject for i in ids}, ensure_ascii=False)}
            elif isinstance(sys0, str) and "只做事实核对" in sys0:
                msg = {"role": "assistant", "content": json.dumps({"why_facts_ok": True, "why_is_motive": True, "answer_ok": True, "why": "", "answer": "", "note": ""})}
            elif not body.get("tools"):
                card = {"title": "卡:" + said[:8], "question": said, "answer": "简单版解释", "key_points": ["要点"], "check": "题", "check_answer": "答", "links": []}
                msg = {"role": "assistant", "content": json.dumps(card, ensure_ascii=False)}
            elif n == 0:
                msg = {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "type": "function", "function": {
                    "name": "search_transcript", "arguments": json.dumps({"keyword": "三次握手"}, ensure_ascii=False)}}]}
            else:
                card = {"title": "卡:" + said[:10], "question": said[:60],
                        "why": "两次握手时服务器没法确认客户端收到了自己的序号，旧连接请求会让服务器白白建连接。",
                        "answer": "第三次握手让客户端确认收到服务器的初始序号，双方的序号都被对方确认过，连接才算可靠建立。",
                        "analogy": "打电话时双方都说一句“听得到”。",
                        "terms": [{"term": "SYN", "explain": "请求建立连接的标志位"}],
                        "key_points": ["三次握手确认双方序号", "防止旧请求误建连接"], "pitfalls": ["不是为了多发一次数据"],
                        "teacher": "老师讲了三次握手的过程。", "links": [],
                        "check": "只握两次会出什么问题？", "check_answer": "旧的连接请求可能让服务器建立无用连接。"}
                msg = {"role": "assistant", "content": "", "tool_calls": [{"id": "c2", "type": "function", "function": {
                    "name": "submit_card", "arguments": json.dumps(card, ensure_ascii=False)}}]}
            out = json.dumps({"model": body.get("model"), "choices": [{"message": msg}],
                              "usage": {"prompt_tokens": 1000, "completion_tokens": 100, "total_tokens": 1100}}, ensure_ascii=False).encode()
            self.send_response(200); self._cors(); self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)
        finally:
            with DS.lock:
                DS.active -= 1

    def log_message(self, *a): pass


DS_PORT = int(os.environ.get("DS_PORT", "18999"))
_srv = None


def start_ds():
    global _srv
    if _srv is None:
        _srv = ThreadingHTTPServer(("127.0.0.1", DS_PORT), FakeDeepSeek)
        threading.Thread(target=_srv.serve_forever, daemon=True).start()


# ---------------- 浏览器 ----------------
class Env:
    pass


async def open_env(p, key=True, stt="ime", ext=EXT, catch_up=False, idle=None):
    start_ds()
    e = Env()
    e.ctx = await p.chromium.launch_persistent_context(
        tempfile.mkdtemp(prefix="va-e2e-"), headless=True, executable_path=CHROME,
        viewport={"width": 1440, "height": 900}, locale="zh-CN", accept_downloads=True,
        args=[f"--disable-extensions-except={ext}", f"--load-extension={ext}",
              "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
              "--autoplay-policy=no-user-gesture-required"])
    await install_bilibili(e.ctx)
    e.sw = e.ctx.service_workers[0] if e.ctx.service_workers else await e.ctx.wait_for_event("serviceworker")
    e.ext_id = e.sw.url.split("/")[2]
    # 安装时会自动打开首次使用引导页；其它场景用不到，关掉（s_onboarding_* 自己查）
    for _ in range(20):
        w = [pg for pg in e.ctx.pages if pg.url.endswith("/welcome.html")]
        if w:
            e.welcome_opened = True
            for pg in w: await pg.close()
            break
        await asyncio.sleep(0.1)
    else:
        e.welcome_opened = False
    s = await e.ctx.new_page()
    await s.goto(f"chrome-extension://{e.ext_id}/setup.html")
    await s.click("#go"); await s.wait_for_timeout(600); await s.close()
    st = {"settings": {"stt": stt, "catchUp": catch_up}}
    if idle:
        st["settings"]["idleSec"] = idle
    if key:
        st["llm"] = {"apiKey": "sk-test", "baseUrl": f"http://127.0.0.1:{DS_PORT}", "model": "deepseek-flash", "mode": "direct"}
    await e.sw.evaluate(f"chrome.storage.local.set({json.dumps(st)})")
    return e


async def open_video(e, p=1, at=100):
    page = e.ctx.pages[0] if e.ctx.pages and e.ctx.pages[0].url == "about:blank" else await e.ctx.new_page()
    await page.goto(f"https://www.bilibili.com/video/{BV}?p={p}")
    await page.bring_to_front()
    await page.wait_for_function(f"() => {V} && {V}.readyState >= 2", timeout=20000)
    await page.evaluate(f"() => {{ {V}.currentTime = {at}; {V}.volume = 0.8; return {V}.play(); }}")
    e.page = page
    e.cdp = await e.ctx.new_cdp_session(page)
    return page


async def wait_for(fn, timeout=10.0, step=0.1):
    t0 = time.time()
    while time.time() - t0 < timeout:
        v = await fn()
        if v:
            return v
        await asyncio.sleep(step)
    return None


async def anns(e):
    all_ = await e.sw.evaluate("chrome.storage.local.get(null)")
    out = []
    for k, v in all_.items():
        if k.startswith("ann:"):
            # 截图单独存在 shot:<id>：测试里照旧用 a["frame"] 看截图，这里放回去（a["shot"] 还在，能看出是分开存的）
            out += [{**a, "frame": all_.get("shot:" + a["id"], a.get("frame"))} if isinstance(a, dict) and a.get("shot") else a for a in v]
    return out


async def active_id(page):
    return await page.evaluate("(() => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a ? (a.id || a.tagName) : null; })()")


async def ime_compose(e, text, chunks=3, gap=0.3, commit=True):
    """模拟豆包：先 compositionstart/update 逐段出字，最后上屏（compositionend + input）。"""
    step = max(1, len(text) // chunks)
    for i in range(step, len(text) + step, step):
        part = text[:i]
        await e.cdp.send("Input.imeSetComposition", {"text": part, "selectionStart": len(part), "selectionEnd": len(part)})
        await asyncio.sleep(gap)
    if commit:
        await e.cdp.send("Input.insertText", {"text": text})


async def rec_state(page):
    return await page.evaluate(f"""() => ({{ rate: {V}.playbackRate, vol: {V}.volume, t: {V}.currentTime, paused: {V}.paused,
      toast: (document.getElementById('va-mini-s')||{{}}).textContent || '', rec: !!document.querySelector('#va-ime.on'),
      ime: (() => {{ const b = document.getElementById('va-ime'); return b ? b.className + '|' + b.style.display : null; }})() }})""")
