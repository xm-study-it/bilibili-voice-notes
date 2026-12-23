"""B站插件端到端场景。每个场景开一个全新的 Chrome（临时用户目录），返回 (是否通过, 说明)。"""
import asyncio, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import *


async def new_sw(e, old=None):
    old = old or e.sw
    async def f():
        ws = [w for w in e.ctx.service_workers if w is not old]
        return ws[-1] if ws else None
    w = await wait_for(f, 10)
    if not w:
        raise Fail("插件刷新后 10 秒内没有新的后台")
    return w


async def open_panel(e):
    """按 Alt+L（扩展快捷键）打开侧栏，等它准备好。"""
    if not await e.page.evaluate("(() => { const p = document.getElementById('va-panel'); return !!p && p.style.display !== 'none'; })()"):
        await e.sw.evaluate("sendToActiveTab({type:'command', cmd:'toggle-panel'})")
    await e.page.wait_for_selector("#va-panel", timeout=5000)
    await e.page.frame_locator("#va-panel").locator("#list").wait_for(timeout=5000)
    await asyncio.sleep(0.8)


class Fail(Exception):
    pass


def check(cond, msg):
    if not cond:
        raise Fail(msg)


async def note(e, text, gap=0.25, wait_saved=True):
    """口述一条：模拟豆包出字，等自动结束并保存。返回新标注。"""
    before = {a["id"] for a in await anns(e)}
    await ime_compose(e, text, gap=gap)
    if not wait_saved:
        return None
    new = await wait_for(lambda: _new(e, before), 10)
    check(new, f"口述“{text}”后 8 秒内没存下标注")
    return new


async def _new(e, before):
    for a in await anns(e):
        if a["id"] not in before:
            return a
    return None


async def key(e, typ, key_, code, vk, location=0, text=None):
    params = {"type": typ, "key": key_, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk, "location": location}
    if text:
        params["text"] = text
    await e.cdp.send("Input.dispatchKeyEvent", params)


async def press(e, key_, code, vk, text=None):
    await key(e, "keyDown" if text else "rawKeyDown", key_, code, vk, text=text)
    await key(e, "keyUp", key_, code, vk)


# ---------------- 1. 豆包待命 ----------------
MINI = "(() => { const m = document.getElementById('va-mini'); if (!m) return null; const r = m.getBoundingClientRect(); const b = document.getElementById('va-ime').getBoundingClientRect(); return { state: m.dataset.state, s: m.querySelector('#va-mini-s').textContent, c: getComputedStyle(m.querySelector('#va-mini-c')).display === 'none' ? '' : m.querySelector('#va-mini-c').textContent, shown: getComputedStyle(m).display !== 'none', rect: [r.left, r.top, innerWidth - r.right, r.width, r.height], ime: [b.width, b.height, getComputedStyle(document.getElementById('va-ime')).opacity], focus: document.activeElement === document.querySelector('#va-ime textarea'), fsIn: !!document.fullscreenElement && document.fullscreenElement.contains(m) }; })()"


async def s_standby(p):
    """待命：豆包用的输入框完全看不见但拿着光标；右上角一个小面板写着“待命”。"""
    e = await open_env(p); page = await open_video(e)
    ok = await wait_for(lambda: page.evaluate("(() => { const b = document.getElementById('va-ime'); const t = b && b.querySelector('textarea'); return b && b.classList.contains('standby') && document.activeElement === t; })()"), 3)
    check(ok, "打开视频 3 秒内隐形输入框没拿到焦点")
    m = await wait_for(lambda: page.evaluate(f"(() => {{ const m = {MINI}; return m && m.state === 'ready' ? m : null; }})()"), 2)
    check(m, f"小面板没显示“待命”：{await page.evaluate(MINI)}")
    check(m["ime"][0] <= 1 and m["ime"][1] <= 1 and m["ime"][2] == "0", f"豆包输入框看得见：{m['ime']}")
    x, top, right, w, h = m["rect"]
    check(top < 120 and right < 40 and w <= 260 and h <= 100, f"小面板不在右上角或太大：{m['rect']}")
    await page.click("#bilibili-player")
    back = await wait_for(lambda: page.evaluate("document.activeElement && document.activeElement.closest && !!document.activeElement.closest('#va-ime')"), 2)
    check(back, "点视频后焦点没回到输入框")
    await e.ctx.close()
    return f"输入框隐形，右上角小面板 {w:.0f}x{h:.0f}：{m['s']}"


async def s_right_option_ignored(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    for _ in range(3):
        await key(e, "rawKeyDown", "Alt", "AltRight", 18, location=2)
        await asyncio.sleep(0.1)
        await key(e, "keyUp", "Alt", "AltRight", 18, location=2)
        await asyncio.sleep(0.6)
    s = await rec_state(page)
    check(not s["rec"] and s["rate"] == 1, f"点右 Option 插件自己开始了口述：{s}")
    await e.ctx.close()
    return "点 3 次右 Option，插件没有反应（交给豆包）"


async def s_compose_flow(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    DS.reset()
    t0 = time.time()
    await e.cdp.send("Input.imeSetComposition", {"text": "为什", "selectionStart": 2, "selectionEnd": 2})
    started = await wait_for(lambda: page.evaluate(f"{V}.playbackRate === 0.6"), 2, 0.02)
    t_start = time.time() - t0
    check(started, "compositionstart 后 2 秒内没开始口述")
    s = await rec_state(page)
    check(abs(s["vol"] - 0.16) < 0.01 and s["rec"] and "on" in s["ime"].split("|")[0].split(), f"口述中状态不对：{s}")
    await ime_compose(e, "为什么TCP要三次握手", gap=0.4)
    t_last = time.time()
    a = await wait_for(lambda: _new(e, set()), 8)
    t_end = time.time() - t_last
    check(a, "没存下标注")
    check(a["voice"]["transcript"] == "为什么TCP要三次握手" and a["voice"]["transcript_source"] == "ime", f"文字不对：{a['voice']}")
    s = await rec_state(page)
    check(s["rate"] == 1 and abs(s["vol"] - 0.8) < 0.01 and not s["rec"], f"结束后没恢复：{s}")
    check(3.3 < t_end < 5.0, f"最后一个字后 {t_end:.1f} 秒才结束（应约 3.5 秒）")
    back_standby = await wait_for(lambda: page.evaluate("document.getElementById('va-ime').classList.contains('standby') && document.activeElement === document.querySelector('#va-ime textarea')"), 2)
    check(back_standby, "结束后没回到待命")
    await e.ctx.close()
    return f"开始延迟 {t_start*1000:.0f}ms，停字后 {t_end:.2f}s 自动结束"


async def s_plain_input(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await e.cdp.send("Input.insertText", {"text": "直接上屏的一句话"})
    a = await wait_for(lambda: _new(e, set()), 8)
    check(a and a["voice"]["transcript"] == "直接上屏的一句话", f"只有 input（没有 composition）时：{a and a['voice']}")
    await e.ctx.close()
    return "没有 composition、直接上屏也能开始并保存"


async def s_long_composition(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await e.cdp.send("Input.imeSetComposition", {"text": "说了很久还没上屏", "selectionStart": 8, "selectionEnd": 8})
    await asyncio.sleep(5)
    s = await rec_state(page)
    check(s["rec"], "豆包还在出字（composition 没结束）时 5 秒就被结束了")
    await e.cdp.send("Input.insertText", {"text": "说了很久还没上屏"})
    a = await wait_for(lambda: _new(e, set()), 8)
    check(a and a["voice"]["transcript"] == "说了很久还没上屏", f"上屏后没存对：{a and a['voice']}")
    await e.ctx.close()
    return "输入法组字中 5 秒不结束，上屏后正常结束"


async def s_pause_in_middle(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await ime_compose(e, "第一句，", gap=0.2)
    await asyncio.sleep(1.8)
    await ime_compose(e, "第二句", gap=0.2)
    await asyncio.sleep(6)
    items = await anns(e)
    check(len(items) == 1 and items[0]["voice"]["transcript"] == "第一句，第二句", f"停顿 1.8 秒后接着说，存成了：{[a['voice']['transcript'] for a in items]}")
    await e.ctx.close()
    return "中途停 1.8 秒再说，仍是一条"


async def s_esc_ends(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await ime_compose(e, "按Esc结束", gap=0.3)
    await asyncio.sleep(0.8)
    await press(e, "Escape", "Escape", 27)
    t0 = time.time()
    a = await wait_for(lambda: _new(e, set()), 3)
    check(a, "按 Esc 后 3 秒内没结束")
    dt = time.time() - t0
    check(dt < 1.5, f"按 Esc 后 {dt:.1f}s 才结束")
    s = await rec_state(page)
    check(s["rate"] == 1, f"Esc 后没恢复速度：{s}")
    await e.ctx.close()
    return f"Esc 后 {dt*1000:.0f}ms 结束并保存（Esc 是“结束并保存”，不是“取消不存”）"


async def s_esc_right_after_start(p):
    """开始后 0.3 秒内按 Esc（比如说错了马上想停）"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await e.cdp.send("Input.insertText", {"text": "说"})
    await asyncio.sleep(0.25)
    await press(e, "Escape", "Escape", 27)
    await asyncio.sleep(0.6)
    s = await rec_state(page)
    await e.ctx.close()
    check(not s["rec"], "开始后 0.25 秒按 Esc 没反应（被“半秒内只算一次”吞掉），要等 2.5 秒自动结束")
    return "开始后马上按 Esc 能结束"


async def s_toast_click(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await ime_compose(e, "点提示条结束", gap=0.3)
    await asyncio.sleep(0.6)
    await page.click("#va-mini-s")
    a = await wait_for(lambda: _new(e, set()), 2)
    check(a, "点角落的“● 口述中”后 2 秒内没结束")
    await e.ctx.close()
    return "点角落的“● 口述中”能结束"


async def s_esc_while_composing(p):
    """豆包还在出字时按 Esc：之后豆包把剩下的字上屏，会不会又开一条新的口述？"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await e.cdp.send("Input.imeSetComposition", {"text": "说到一半", "selectionStart": 4, "selectionEnd": 4})
    await asyncio.sleep(0.8)
    await press(e, "Escape", "Escape", 27)
    await asyncio.sleep(0.3)
    await e.cdp.send("Input.insertText", {"text": "说到一半按了Esc"})
    await asyncio.sleep(5.5)
    items = await anns(e)
    texts = [a["voice"]["transcript"] if a.get("voice") else None for a in items]
    await e.ctx.close()
    check(len(items) == 1, f"按 Esc 后输入法又上屏，多出了一条：{texts}")
    return f"只存一条：{texts}"


async def s_keys_forwarded(p):
    e = await open_env(p); page = await open_video(e, at=200)
    await page.wait_for_timeout(1200)
    p0 = await page.evaluate(f"{V}.paused")
    await press(e, " ", "Space", 32, text=" ")
    await asyncio.sleep(0.3)
    p1 = await page.evaluate(f"{V}.paused")
    check(p1 != p0, "待命时按空格没暂停/播放")
    await press(e, " ", "Space", 32, text=" ")
    await asyncio.sleep(0.3)
    t0 = await page.evaluate(f"{V}.currentTime")
    await press(e, "ArrowRight", "ArrowRight", 39)
    await asyncio.sleep(0.2)
    t1 = await page.evaluate(f"{V}.currentTime")
    await press(e, "ArrowLeft", "ArrowLeft", 37)
    await asyncio.sleep(0.2)
    t2 = await page.evaluate(f"{V}.currentTime")
    v0 = await page.evaluate(f"{V}.volume")
    await press(e, "ArrowDown", "ArrowDown", 40)
    v1 = await page.evaluate(f"{V}.volume")
    s = await rec_state(page)
    val = await page.evaluate("document.querySelector('#va-ime textarea').value")
    bk = await page.evaluate("window.__bkeys")
    await e.ctx.close()
    check(4 < t1 - t0 < 6.5 and 3.5 < t1 - t2 < 6, f"方向键快进/快退不对：{t0:.1f}→{t1:.1f}→{t2:.1f}")
    check(v1 < v0, "下方向键没降音量")
    check(not s["rec"] and val == "", f"按空格/方向键误开了口述或框里留了字：rec={s['rec']} value={val!r}")
    check(" " not in bk, f"空格被插件和B站各处理了一次：{bk}")
    return f"空格暂停/播放、→ +{t1-t0:.1f}s、← -{t1-t2:.1f}s、↓ 降音量"


async def s_letter_shortcut(p):
    """待命时按 B站自己的字母快捷键（f 全屏、d 弹幕、m 静音、[ ] 调速）"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await press(e, "f", "KeyF", 70, text="f")
    await asyncio.sleep(4.5)
    items = await anns(e)
    bk = await page.evaluate("window.__bkeys")
    await e.ctx.close()
    check(not items, f"按一下 f 被当成豆包出字，存了一条口述：{[a['voice'] for a in items]}")
    check("f" in bk, "B站自己的 f（全屏）快捷键收不到")
    return "字母键交给B站"


async def s_plain_comment(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await page.click("#plain-comment")
    await page.keyboard.type("老师讲得好", delay=80)
    await asyncio.sleep(1.5)
    a = await active_id(page)
    val = await page.evaluate("document.getElementById('plain-comment').value")
    await e.ctx.close()
    check(a == "plain-comment" and val == "老师讲得好", f"普通评论框被抢焦点：焦点在 {a}，框里 {val!r}")
    return "普通评论框不抢焦点"


async def s_shadow_comment(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await page.locator("#bc").locator("#editor").click()   # playwright 能穿透 shadow DOM
    await page.keyboard.type("abc", delay=80)
    await asyncio.sleep(1.5)
    a = await active_id(page)
    txt = await page.evaluate("document.getElementById('bc').shadowRoot.querySelector('bili-comment-box').shadowRoot.getElementById('editor').textContent")
    items = await anns(e)
    await e.ctx.close()
    check(a == "editor" and "abc" in txt, f"B站新版评论框（在 shadow DOM 里）被抢焦点：焦点在 {a}，评论框里 {txt!r}，误存口述 {len(items)} 条")
    return "shadow DOM 评论框不抢焦点"


# ---------------- 2. 标注内容、侧栏跳转 ----------------
async def s_annotation_content(p):
    e = await open_env(p); page = await open_video(e, at=110)
    await page.wait_for_timeout(1200)
    a = await note(e, "三次握手的第三次是干嘛的")
    t = a["teacher"]
    check(a["frame"] and a["frame"].startswith("data:image/jpeg;base64,") and len(a["frame"]) > 2000, "截图缺失")
    check(t["status"] == "ok" and t["lines"], f"字幕：{t['status']} {t.get('detail')}")
    check(all(l["to"] >= a["start"] - 30 and l["from"] <= a["end"] + 10 for l in t["lines"]), "字幕片段超出 [开始-30s, 结束+10s]")
    check(any("三次握手" in l["text"] for l in t["lines"]), "字幕片段里没有 100 秒处那句")
    check(a["video"]["cid"] == CID and a["course"]["id"] == "season_42", f"cid/课程不对：{a['video']} {a['course']}")
    sub = await e.sw.evaluate(f"chrome.storage.local.get('sub:{BV}_p1')")
    check(sub and len(sub[f"sub:{BV}_p1"]["lines"]) == 100, "整份字幕没交给后台（sub:<视频>）")
    await e.ctx.close()
    return f"截图 {len(a['frame'])//1024}KB，字幕 {len(t['lines'])} 句，cid={a['video']['cid']}"


async def s_cid_mismatch(p):
    out = []
    for conf, want in [({"cid_reply": 999}, "mismatch"), ({"sub_len": 1000}, "mismatch"), ({"need_login": True}, "need-login")]:
        CONF.update({"cid_reply": None, "sub_len": 400, "need_login": False}); CONF.update(conf)
        e = await open_env(p); page = await open_video(e)
        await page.wait_for_timeout(1200)
        a = await note(e, "测试字幕校验")
        await e.ctx.close()
        out.append(f"{conf}→{a['teacher']['status']}")
        check(a["teacher"]["status"] == want and not a["teacher"]["lines"], f"{conf} 应为 {want}，实际 {a['teacher']['status']}，{len(a['teacher']['lines'])} 句")
    CONF.update({"cid_reply": None, "sub_len": 400, "need_login": False})
    return "；".join(out)


async def s_panel_jump(p):
    e = await open_env(p); page = await open_video(e, at=60)
    await page.wait_for_timeout(1200)
    a1 = await note(e, "第一条")
    await page.evaluate(f"{V}.currentTime = 150")
    await asyncio.sleep(0.5)
    a2 = await note(e, "第二条")
    await page.evaluate(f"{V}.currentTime = 300")
    await asyncio.sleep(0.5)
    await open_panel(e)
    panel = page.frame_locator("#va-panel")
    await panel.locator(".card .t").nth(0).click()
    await asyncio.sleep(0.4)
    t = await page.evaluate(f"{V}.currentTime")
    check(abs(t - (a1["start"] - 3)) < 1.0, f"点第 1 条跳到 {t:.1f}，应为 {a1['start']-3:.1f}")
    await panel.locator(".card .t").nth(1).click()
    await asyncio.sleep(0.4)
    t = await page.evaluate(f"{V}.currentTime")
    check(abs(t - (a2["start"] - 3)) < 1.0, f"点第 2 条跳到 {t:.1f}")
    back_txt = await panel.locator("#back").inner_text()
    check("05:0" in back_txt, f"跳回按钮应显示 05:00 附近：{back_txt}")
    back_visible = await panel.locator("#back").is_visible()
    # 侧栏按钮看不见时，用 Alt+B 快捷键（扩展 command）跳回
    if back_visible:
        await panel.locator("#back").click()
    else:
        await e.sw.evaluate("sendToActiveTab({type:'command', cmd:'jump-back'})")
    await asyncio.sleep(0.4)
    t = await page.evaluate(f"{V}.currentTime")
    check(299 < t < 302.5, f"跳回到 {t:.1f}，应回到 300")
    again = await page.frame_locator("#va-panel").locator("#back").evaluate("b => b.style.display")
    check(again == "none", "跳回后按钮没收起")
    # 截图也能点
    await panel.locator(".card .thumb").nth(0).click()
    await panel.locator(".card .shot").nth(0).wait_for(state="visible", timeout=3000)
    await panel.locator(".card .shot").nth(0).click()
    await asyncio.sleep(0.4)
    t2 = await page.evaluate(f"{V}.currentTime")
    check(abs(t2 - (a1["start"] - 3)) < 1.0, "点截图没跳")
    # 侧栏点完以后，焦点要回到待命框，否则豆包打不进去
    ok = await wait_for(lambda: page.evaluate("document.activeElement === document.querySelector('#va-ime textarea')"), 3)
    await e.ctx.close()
    check(back_visible, "侧栏里的“↩ 跳回”按钮一直看不见（文字已更新，但 CSS 把它藏住了）；Alt+B 跳回正常")
    check(ok, "点过侧栏后焦点一直停在侧栏 iframe 里，待命框拿不回焦点（豆包的字会打进侧栏或打不进去）")
    return "点时间/截图跳到前 3 秒，连跳两条仍回最早位置，跳回后按钮消失"


# ---------------- 3. 卡片 ----------------
async def s_card_basic(p):
    DS.reset()
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    a = await note(e, "为什么要三次握手")
    done = await wait_for(lambda: _status(e, a["id"], "done"), 10)
    check(done, f"卡片 10 秒内没生成：{await _status(e, a['id'], None)}")
    reqs = [r for r in DS.reqs if r["said"].startswith("为什么要三次握手") and r["tools"]]
    check(len(reqs) == 2 and reqs[0]["has_image"] and not reqs[1]["has_image"], f"截图应只在第一轮：{[(r['n'], r['has_image']) for r in reqs]}")
    check(all(r["model"] == "deepseek-flash" for r in reqs), "模型名不对")
    card = (await _ann(e, a["id"]))["card"]
    check(card["_meta"]["agent"] == "deepseek-agent" and card["_meta"]["rounds"] == 2, f"_meta：{card['_meta']}")
    check(card["_meta"].get("verify", {}).get("fixed") == [], f"交卡后核对没跑：{card['_meta'].get('verify')}")
    await open_panel(e)
    txt = await page.frame_locator("#va-panel").locator(".ai-t").first.inner_text()
    check("卡:" in txt, f"侧栏没显示卡片：{txt}")
    await e.ctx.close()
    return f"2 轮出卡，截图只在第 1 轮，侧栏显示《{txt.strip()}》"


async def _ann(e, id_):
    for a in await anns(e):
        if a["id"] == id_:
            return a
    return None


async def _status(e, id_, want):
    a = await _ann(e, id_)
    if want is None:
        return a and (a.get("status"), a.get("error"))
    return a and a.get("status") == want


async def s_queue_concurrency(p):
    """直接塞 6 条标注、同时提交：最多并发 2 条，6 条都要出卡、一条都不能丢。"""
    DS.reset(delay=0.6)
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(800)
    key_ = f"{BV}_p1"
    base = {"course": {"id": "season_42", "title": "计算机网络"}, "video": {"key": key_, "bvid": BV, "cid": CID, "p": 1, "title": "TCP"},
            "status": "pending", "teacher": {"status": "ok", "range": [0, 60], "lines": []}}
    items = [{**base, "id": f"q{i}", "start": 10 * i, "end": 10 * i + 5, "voice": {"transcript": f"问题{i}"}} for i in range(6)]
    await e.sw.evaluate(f"chrome.storage.local.set({{'ann:{key_}': {json.dumps(items, ensure_ascii=False)}}})")
    await e.sw.evaluate(f"Promise.all({json.dumps([i['id'] for i in items])}.map(id => submit('{key_}', id)))")
    ok = await wait_for(lambda: _all_done(e, 6), 25)
    st = [(a["id"], a.get("status"), bool(a.get("card"))) for a in await anns(e)]
    await e.ctx.close()
    check(DS.max_active <= 2, f"同时在跑 {DS.max_active} 个请求（应 ≤ 2）")
    check(ok, f"6 条没有全部出卡：{st}（请求 {len(DS.reqs)} 次）")
    return f"最多并发 {DS.max_active}，6 条全部出卡，共 {len(DS.reqs)} 次请求"


async def _all_done(e, n):
    a = await anns(e)
    return len(a) == n and all(x.get("status") == "done" and x.get("card") for x in a)


async def s_notes_while_generating(p):
    """连续口述 3 条，前一条的卡片正在生成：新标注和卡片都不能被覆盖丢失。"""
    DS.reset(delay=1.2)
    e = await open_env(p); page = await open_video(e, at=50)
    await page.wait_for_timeout(1200)
    ids = []
    for i in range(3):
        a = await note(e, f"连续第{i+1}条", gap=0.15)
        ids.append(a["id"])
        await asyncio.sleep(0.3)
    ok = await wait_for(lambda: _all_done(e, 3), 25)
    st = [(a["id"], a.get("status"), bool(a.get("card"))) for a in await anns(e)]
    await e.ctx.close()
    check(ok, f"3 条没全部出卡/有丢失：{st}")
    return "边口述边出卡，3 条都在"


async def s_edit_during_generation(p):
    DS.reset(delay=2.0)
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    a = await note(e, "旧的说法")
    await wait_for(lambda: _status(e, a["id"], "processing"), 5)
    await open_panel(e)
    panel = page.frame_locator("#va-panel")
    ta = panel.locator(".card textarea").first
    await ta.fill("新的说法：为什么不是两次握手")
    await panel.locator(".card .meta").first.click()
    ok = await wait_for(lambda: _card_title_has(e, a["id"], "新的说法"), 25)
    final = await _ann(e, a["id"])
    olds = [r for r in DS.reqs if r["said"].startswith("旧的说法")]
    news = [r for r in DS.reqs if r["said"].startswith("新的说法")]
    shown = await panel.locator(".ai-t").first.inner_text()
    await e.ctx.close()
    check(ok, f"改字后卡片没换成新的：{final.get('status')} {final.get('card', {}).get('title')}")
    check("新的说法" in shown, f"侧栏还显示旧卡片：{shown}")
    return f"改字后重新生成（旧文字请求 {len(olds)} 次没被中止、新文字 {len(news)} 次），最终《{final['card']['title']}》"


async def _card_title_has(e, id_, s):
    a = await _ann(e, id_)
    return a and a.get("status") == "done" and s in (a.get("card") or {}).get("title", "")


async def s_nokey_then_options(p):
    DS.reset()
    e = await open_env(p, key=False); page = await open_video(e)
    # 先只存 baseUrl（指向假 DeepSeek），Key 留空
    await page.wait_for_timeout(1200)
    a = await note(e, "没填Key时的一条")
    ok = await wait_for(lambda: _status(e, a["id"], "nokey"), 5)
    check(ok, f"没填 Key 时状态：{await _status(e, a['id'], None)}")
    await open_panel(e)
    txt = await page.frame_locator("#va-panel").locator(".ai.err").first.inner_text()
    check("API Key" in txt, f"侧栏没提示去填 Key：{txt}")
    # 打开设置页，填 Key（Base URL 用默认 DeepSeek，云端连不上，只看保存和自动补交）
    op = await e.ctx.new_page()
    await op.goto(f"chrome-extension://{e.ext_id}/options.html")
    await op.fill("#apiKey", "sk-abc")
    await op.click("#save")
    msg = await wait_for(lambda: op.inner_text("#msg"), 3)
    llm = (await e.sw.evaluate("chrome.storage.local.get('llm')"))["llm"]
    check(llm["apiKey"] == "sk-abc" and llm["model"] == "deepseek-flash" and llm["baseUrl"] == "https://api.deepseek.com", f"存的设置：{llm}")
    moved = await wait_for(lambda: _status_not(e, a["id"], "nokey"), 5)
    st = await _status(e, a["id"], None)
    await e.ctx.close()
    check(moved, "填了 Key 以后之前的标注没自动补交")
    return f"设置页保存：{msg.strip()}；补交后状态 {st[0]}"


async def _status_not(e, id_, s):
    a = await _ann(e, id_)
    return a and a.get("status") != s


async def s_options_custom_baseurl(p):
    """设置页改成别家接口：会弹权限请求。"""
    e = await open_env(p, key=False)
    op = await e.ctx.new_page()
    await op.goto(f"chrome-extension://{e.ext_id}/options.html")
    await op.fill("#apiKey", "sk-abc")
    await op.click("details.adv summary")
    await op.fill("#baseUrl", f"http://127.0.0.1:{DS_PORT}")
    t0 = time.time()
    await op.click("#test")
    msg = await wait_for(lambda: _nonempty_not_wait(op), 20)
    dt = time.time() - t0
    await e.ctx.close()
    return f"{dt:.1f}s 后提示：{msg}"


async def _nonempty_not_wait(op):
    t = (await op.inner_text("#msg")).strip()
    return t if t and not t.startswith("⏳") else None


def _unzip(path):
    import zipfile
    z = zipfile.ZipFile(path)
    check(z.testzip() is None, "zip 损坏")
    return {n: z.read(n) for n in z.namelist()}


def _anki_rows(text):
    return [l.split("\t") for l in text.strip().split("\n") if not l.startswith("#")]


# 测试里用浏览器自带的私有文件系统（OPFS）当“导出文件夹”：真实文件夹要弹系统选择框，无头浏览器弹不了
SET_OPFS = """(async () => {
  const root = await navigator.storage.getDirectory();
  const h = await root.getDirectoryHandle('导出', { create: true });
  await new Promise((ok, no) => { const r = indexedDB.open('va-export', 1); r.onupgradeneeded = () => r.result.createObjectStore('h');
    r.onsuccess = () => { const tx = r.result.transaction('h', 'readwrite'); tx.objectStore('h').put(h, 'dir'); tx.oncomplete = ok; tx.onerror = no; }; });
})()"""
LIST_OPFS = """(async () => {
  const out = {};
  async function walk(d, pre) { for await (const [n, h] of d.entries()) { if (h.kind === 'directory') await walk(h, pre + n + '/');
    else { const f = await h.getFile(); out[pre + n] = /\\.(md|json)$/.test(n) ? await f.text() : f.size; } } }
  await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('导出'), '');
  return out;
})()"""


async def _ex_msg(panel, prev=None):
    t = (await panel.locator("#ex-msg").inner_text()).strip()
    return t if t and not t.startswith("⏳") and t != prev else None


async def s_export(p):
    """侧栏“导出”：第一次打开设置页选文件夹；选好后一键导出成 Agent 项目（课程/视频文件夹、AGENTS.md、截图）；
    再导出只写变了的；自己改过的笔记不覆盖，新版本写成 .new.md。"""
    DS.reset()
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    a = await note(e, "为什么要三次握手")
    await wait_for(lambda: _status(e, a["id"], "done"), 10)
    await open_panel(e)
    panel = page.frame_locator("#va-panel")
    async with e.ctx.expect_page() as pi:
        await panel.locator("#export").click()
    op = await pi.value
    await op.wait_for_load_state()
    m0 = await wait_for(lambda: _ex_msg(panel), 5)
    check("#export" in op.url and m0 and "选" in m0, f"没选文件夹时应打开设置页：{op.url} {m0}")
    await op.evaluate(SET_OPFS)
    await op.reload(); await op.wait_for_timeout(300)
    folder = await op.inner_text("#ex-folder")
    check("导出" in folder, f"设置页没显示导出文件夹：{folder}")
    await panel.locator("#export").click()
    m1 = await wait_for(lambda: _ex_msg(panel, m0), 10)
    files = await op.evaluate(LIST_OPFS)
    check(m1 and m1.startswith("✅"), f"导出结果：{m1}")
    check(".export-manifest.json" in files, "没写清单")
    course = sorted({k.split("/")[0] for k in files if "/" in k})
    check(len(course) == 1, f"课程文件夹：{course}")
    c = course[0]
    for f in ["README.md", "AGENTS.md", "CLAUDE.md", "学习进度.md", "错题与薄弱点.md", "插件知识表/知识点.md", "插件知识表/自测题.md"]:
        check(f"{c}/{f}" in files, f"少了 {f}：{sorted(files)[:20]}")
    notes = [k for k in files if k.endswith("/笔记.md")]
    imgs = [k for k in files if "/img/" in k and k.endswith(".jpg")]
    check(len(notes) == 1 and "/P01" in notes[0] and notes[0].startswith("计算机网络/视频/") and "为什么要三次握手" in files[notes[0]], f"视频笔记：{notes}")
    check(len(imgs) == 1 and files[imgs[0]] > 1000, f"截图：{imgs}")
    check(files[f"{c}/CLAUDE.md"].strip() == "@AGENTS.md" and "一个视频一个会话" in files[f"{c}/AGENTS.md"], "AGENTS.md/CLAUDE.md 内容不对")
    # 再导出一次：什么都不写
    await panel.locator("#export").click()
    m2 = await wait_for(lambda: _ex_msg(panel, m1), 10)
    check(m2 and "写了 0 个文件" in m2, f"没变化时应一个都不写：{m2}")
    # 我改了笔记，又口述了一条 → 笔记不覆盖，写 笔记.new.md
    await op.evaluate("""(async (p) => { let d = await (await navigator.storage.getDirectory()).getDirectoryHandle('导出');
      const parts = p.split('/'); for (const n of parts.slice(0, -1)) d = await d.getDirectoryHandle(n);
      const fh = await d.getFileHandle(parts.at(-1)); const old = await (await fh.getFile()).text();
      const w = await fh.createWritable(); await w.write(old + '\\n我自己加的\\n'); await w.close(); })""", notes[0])
    await page.bring_to_front()
    b = await note(e, "两次握手会怎样")
    await wait_for(lambda: _status(e, b["id"], "done"), 10)
    await panel.locator("#export").click()
    m3 = await wait_for(lambda: _ex_msg(panel, m2), 10)
    files2 = await op.evaluate(LIST_OPFS)
    await e.ctx.close()
    newp = notes[0].replace("笔记.md", "笔记.new.md")
    check("我自己加的" in files2[notes[0]] and "两次握手会怎样" not in files2[notes[0]], "改过的笔记被覆盖了")
    check(newp in files2 and "两次握手会怎样" in files2[newp], f"新版本没写到 笔记.new.md：{m3}")
    check(m3 and "没覆盖" in m3, f"提示里没说有改过的文件：{m3}")
    return f"{len(files)} 个文件；再导出：{m2[:30]}…；改过后：{m3[:60]}"


async def s_export_subjects(p):
    """两个 UP 主讲的计网（两门B站课程）：导出时问一次模型归学科，进同一个“计算机网络”文件夹，按 UP 主分层；
    再导出不再问；设置页能看到并改归类。"""
    DS.reset()
    e = await open_env(p)
    def ann(i, cid, title, up, key):
        return {"id": f"s{i}", "start": 30 + i, "end": 35 + i, "status": "done", "created_at": "2026-12-18T00:00:00Z",
                "course": {"id": cid, "title": title, "uploader": up}, "video": {"key": key, "bvid": key.split("_")[0], "p": 1, "title": title + " 第1讲", "url": f"https://www.bilibili.com/video/{key.split('_')[0]}?p=1"},
                "voice": {"transcript": f"第{i}条"}, "card": {"title": f"卡{i}", "answer": "答"}}
    await e.sw.evaluate(f"chrome.storage.local.set({json.dumps({'ann:BVa_p1': [ann(1, 'season_a', '计算机网络微课堂', '湖科大教书匠', 'BVa_p1')], 'ann:BVb_p1': [ann(2, 'BVb', '王道计算机网络', '王道', 'BVb_p1')]}, ensure_ascii=False)})")
    op = await e.ctx.new_page()
    await op.goto(f"chrome-extension://{e.ext_id}/options.html#export")
    await op.evaluate(SET_OPFS)
    await op.reload(); await op.wait_for_timeout(300)
    await op.click("#ex-sync")
    m1 = await wait_for(lambda: _done_msg(op), 10)
    files = await op.evaluate(LIST_OPFS)
    n_req = len(DS.subject_reqs)
    st = (await e.sw.evaluate("chrome.storage.local.get('subjects')"))["subjects"]
    await op.click("#ex-sync")
    m2 = await wait_for(lambda: _done_msg(op, m1), 10)
    n_req2 = len(DS.subject_reqs)
    await op.reload(); await op.wait_for_timeout(500)
    await op.click("#subj-box summary")
    rows = await op.locator("#subj-list input").count()
    # 改一门课的学科
    inp = op.locator("#subj-list input[data-id='BVb']")
    await inp.fill("王道专用"); await inp.dispatch_event("change")
    await asyncio.sleep(0.5)
    st2 = (await e.sw.evaluate("chrome.storage.local.get('subjects')"))["subjects"]
    await e.ctx.close()
    tops = sorted({k.split("/")[0] for k in files if "/" in k})
    notes = sorted(k for k in files if k.endswith("笔记.md"))
    check(n_req == 1 and "season_a" in DS.subject_reqs[0] and "BVb" in DS.subject_reqs[0] and "王道" in DS.subject_reqs[0], f"应一次请求归两门课：{n_req}")
    check(st["map"] == {"season_a": "计算机网络", "BVb": "计算机网络"} and st["auto"].get("BVb"), f"归类没记下：{st}")
    check(tops == ["计算机网络"], f"应只有一个学科文件夹：{tops}")
    check(len(notes) == 2 and any("湖科大教书匠 · 计算机网络微课堂/" in n for n in notes) and any("王道 · 王道计算机网络/" in n for n in notes), f"视频没按 UP 主分层：{notes}")
    check("新课程归到" in m1, f"提示里没说归到哪：{m1}")
    check(n_req2 == 1 and "写了 0 个文件" in m2, f"再导出不该再问模型、不该写文件：{n_req2} {m2}")
    check(rows == 2 and st2["map"]["BVb"] == "王道专用" and "BVb" not in st2["auto"], f"设置页改归类：{rows} {st2}")
    return f"{tops[0]}/ 下 {len(notes)} 个视频；{m1[:60]}"


async def s_backup_restore(p):
    """设置页：完整备份 → 换一个全新的浏览器恢复 → 标注、卡片、截图都回来；再恢复一次不重复。"""
    DS.reset()
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    a = await note(e, "备份这一条")
    await wait_for(lambda: _status(e, a["id"], "done"), 10)
    op = await e.ctx.new_page()
    await op.goto(f"chrome-extension://{e.ext_id}/options.html#export")
    async with op.expect_download() as d:
        await op.click("#ex-backup")
    dl = await d.value
    import shutil, tempfile
    bak = os.path.join(tempfile.mkdtemp(prefix="va-bak-"), "backup.json")
    shutil.copy(await dl.path(), bak)  # 浏览器关掉后下载的临时文件会被删
    raw = open(bak, encoding="utf-8").read()
    data = json.loads(raw)
    check(data["format"] == "voice-annotate-backup" and data["counts"]["annotations"] == 1, f"备份内容：{data.get('counts')}")
    check("sk-" not in raw, "备份里带了 API Key")
    async with op.expect_download() as d2:
        await op.click("#ex-zip")
    files = _unzip(await (await d2.value).path())
    check(any(n.endswith("/AGENTS.md") for n in files) and any("/img/" in n for n in files), f"zip：{list(files)}")
    await e.ctx.close()
    # 全新浏览器，没有任何标注
    e2 = await open_env(p)
    op2 = await e2.ctx.new_page()
    await op2.goto(f"chrome-extension://{e2.ext_id}/options.html")
    check(not await anns(e2), "新浏览器不该有标注")
    await op2.set_input_files("#ex-file", bak)
    msg = await wait_for(lambda: _done_msg(op2), 10)
    got = await anns(e2)
    await op2.set_input_files("#ex-file", bak)
    await asyncio.sleep(0.3)
    msg2 = await wait_for(lambda: _done_msg(op2, msg), 10)
    got2 = await anns(e2)
    await e2.ctx.close()
    check(msg and "恢复" in msg, f"恢复提示：{msg}")
    check(len(got) == 1 and got[0]["id"] == a["id"] and got[0].get("card") and got[0].get("frame"), f"恢复后的标注：{[(x['id'], bool(x.get('card'))) for x in got]}")
    check(len(got2) == 1, f"再恢复一次变成了 {len(got2)} 条")
    return f"{msg.strip()}；再恢复：{(msg2 or '').strip()[:30]}"


async def _done_msg(op, prev=None):
    t = (await op.inner_text("#ex-msg")).strip()
    return t if t and not t.startswith("⏳") and t != prev else None


# ---------------- 4. 插件刷新、3 分钟 ----------------
async def s_ext_reload_standby(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await note(e, "刷新前的一条")
    try:
        await e.sw.evaluate("chrome.runtime.reload()")
    except Exception:
        pass
    e.sw = await new_sw(e)
    await asyncio.sleep(2.5)
    toast = await page.evaluate("(document.getElementById('va-mini-s')||{}).textContent || ''")
    panel_hidden = await page.evaluate("(() => { const p = document.getElementById('va-panel'); return !p || p.style.display === 'none'; })()")
    # 断线后在评论框里打字，旧脚本会不会捣乱
    await e.cdp.send("Input.insertText", {"text": "断线后打字"})
    await asyncio.sleep(0.5)
    toast2 = await page.evaluate("(document.getElementById('va-mini-s')||{}).textContent || ''")
    # 刷新页面后恢复
    await page.reload()
    await page.wait_for_function(f"() => {V} && {V}.readyState >= 2", timeout=20000)
    await page.evaluate(f"{V}.play()")
    e.cdp = await e.ctx.new_cdp_session(page)
    await page.wait_for_timeout(1500)
    before = {a["id"] for a in await anns(e)}
    await ime_compose(e, "刷新页面后的一条", gap=0.25)
    a = await wait_for(lambda: _new(e, before), 8)
    await e.ctx.close()
    check("插件刚更新过" in toast or "插件刚更新过" in toast2, f"插件刷新后页面没提示：{toast!r} / {toast2!r}")
    check(panel_hidden, "插件刷新后侧栏没隐藏")
    check(a, "刷新页面后口述不能用")
    return f"提示“{(toast or toast2)[:22]}…”，刷新页面后恢复"


async def s_ext_reload_recording(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await e.cdp.send("Input.imeSetComposition", {"text": "口述到一半", "selectionStart": 5, "selectionEnd": 5})
    await wait_for(lambda: page.evaluate(f"{V}.playbackRate === 0.6"), 2)
    try:
        await e.sw.evaluate("chrome.runtime.reload()")
    except Exception:
        pass
    await asyncio.sleep(2.5)
    s = await rec_state(page)
    await e.ctx.close()
    check(s["rate"] == 1 and abs(s["vol"] - 0.8) < 0.01, f"口述中插件刷新，视频没恢复原速原音量：{s}")
    check("没保存" in s["toast"], f"没告诉用户这条没保存：{s['toast']}")
    return f"恢复原速原音量；提示“{s['toast']}”"


async def s_three_minutes(p):
    e = await open_env(p); page = await open_video(e, at=10)
    await page.wait_for_timeout(1200)
    t0 = time.time()
    await e.cdp.send("Input.imeSetComposition", {"text": "一直在说", "selectionStart": 4, "selectionEnd": 4})
    a = await wait_for(lambda: _new(e, set()), 200, 1.0)
    dt = time.time() - t0
    s = await rec_state(page)
    await e.ctx.close()
    check(a, "200 秒内没自动结束")
    check(175 < dt < 186, f"{dt:.0f} 秒才自动结束")
    check(s["rate"] == 1, "自动结束后没恢复速度")
    return f"{dt:.0f} 秒自动保存，文字：{a['voice'] and a['voice']['transcript']!r}"


async def s_switch_part(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await e.cdp.send("Input.imeSetComposition", {"text": "换P", "selectionStart": 2, "selectionEnd": 2})
    await asyncio.sleep(0.8)
    await page.evaluate(f"history.pushState(null, '', '/video/{BV}?p=2')")
    a = await wait_for(lambda: _new(e, set()), 4)
    await e.ctx.close()
    check(a and a["video"]["p"] == 1, f"口述中换分 P 没自动结束：{a}")
    return f"换分 P 自动结束，存在 P{a['video']['p']}"


ALL = [s_standby, s_compose_flow, s_plain_input, s_long_composition, s_pause_in_middle,
       s_esc_ends, s_esc_right_after_start, s_toast_click, s_esc_while_composing, s_keys_forwarded, s_letter_shortcut,
       s_plain_comment, s_shadow_comment, s_annotation_content, s_cid_mismatch, s_panel_jump,
       s_card_basic, s_queue_concurrency, s_notes_while_generating, s_edit_during_generation, s_nokey_then_options,
       s_options_custom_baseurl, s_export, s_export_subjects, s_backup_restore, s_switch_part]


async def s_esc_mic_leak(p):
    """第一次口述（录音页还没建好）开始 0.6 秒就按 Esc：麦克风录音会不会一直开着？"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await e.cdp.send("Input.insertText", {"text": "说"})
    await asyncio.sleep(0.6)
    await press(e, "Escape", "Escape", 27)
    await asyncio.sleep(3)
    s = await rec_state(page)
    r = await e.sw.evaluate("toOffscreen({type:'stop'})")
    box = await page.evaluate("document.getElementById('va-ime').className")
    await e.ctx.close()
    check(not s["rec"], "Esc 没结束口述")
    check(r.get("error") == "not-recording", f"口述已结束，麦克风还在录：{r}")
    check("on" not in box.split(), f"口述已结束，大输入框还开着：{box}")
    return "早按 Esc 后麦克风已关"


async def s_reload_recovers(p):
    """插件刷新：不刷新页面能不能接着用；说到一半的那条能不能补存。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await e.cdp.send("Input.imeSetComposition", {"text": "刷新前说到一半", "selectionStart": 7, "selectionEnd": 7})
    await wait_for(lambda: page.evaluate(f"{V}.playbackRate === 0.6"), 2)
    await asyncio.sleep(0.5)
    try:
        await e.sw.evaluate("chrome.runtime.reload()")
    except Exception:
        pass
    e.sw = await new_sw(e)
    await asyncio.sleep(3)
    rec = await wait_for(lambda: _recovered(e), 5)
    n_boxes = await page.evaluate("document.querySelectorAll('#va-ime').length")
    before = {a["id"] for a in await anns(e)}
    await e.cdp.send("Input.insertText", {"text": "不刷新页面接着说"})
    a = await wait_for(lambda: _new(e, before), 8)
    await e.ctx.close()
    check(rec, "插件刷新前说到一半的那条没补存")
    check(a, "插件刷新后不刷新页面，口述用不了（要手动 ⌘+R）")
    check(n_boxes == 1, f"页面上有 {n_boxes} 个待命框")
    return f"补存“{rec['voice'] and rec['voice']['transcript']}”，不刷新页面接着能用"


async def _recovered(e):
    for a in await anns(e):
        if a.get("recovered"):
            return a
    return None


ALL += [s_esc_mic_leak]


async def orphan_old_script(e):
    """模拟插件刷新：让页面里旧脚本的 chrome.runtime.id 变成 undefined（和真断线时一样）。"""
    ctxs = []
    e.cdp.on("Runtime.executionContextCreated", lambda ev: ctxs.append(ev["context"]))
    await e.cdp.send("Runtime.enable")
    await asyncio.sleep(0.3)
    iso = [c for c in ctxs if c.get("auxData", {}).get("type") == "isolated" and "口述" in c["name"]]
    await e.cdp.send("Runtime.evaluate", {"contextId": iso[0]["id"], "expression":
        "Object.defineProperty(chrome.runtime, 'id', {get(){return undefined}, configurable:true})"})


async def s_orphan_standby(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await orphan_old_script(e)
    await asyncio.sleep(2)
    s = await rec_state(page)
    await e.ctx.close()
    check("插件刚更新过" in s["toast"], f"断线后没提示：{s['toast']!r}")
    return f"提示：{s['toast']}"


async def s_orphan_recording(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await ime_compose(e, "插件刷新前说到一半", commit=True, gap=0.2)
    await asyncio.sleep(0.5)
    await orphan_old_script(e)
    await asyncio.sleep(2)
    s = await rec_state(page)
    stash = await page.evaluate("localStorage.getItem('va-orphan-recording')")
    await e.ctx.close()
    check(s["rate"] == 1 and abs(s["vol"] - 0.8) < 0.01, f"口述中断线，视频没恢复原速原音量：{s}")
    check(stash and "插件刷新前说到一半" in stash, f"说到一半的口述没暂存，丢了（提示：{s['toast']}）")
    return f"恢复原速原音量，已暂存；提示：{s['toast']}"


async def s_takeover(p):
    """新脚本被重新注入（插件刷新后后台做的事）：清掉旧脚本留下的框，补存暂存的口述，接着能用。"""
    e = await open_env(p)
    page = await e.ctx.new_page()
    await page.goto(f"https://www.bilibili.com/festival/x?bvid={BV}&p=1")   # 这个地址不在自动注入范围里
    await page.wait_for_function(f"() => {V} && {V}.readyState >= 2", timeout=20000)
    await page.evaluate(f"{V}.currentTime = 120; {V}.volume = 0.8; {V}.play()")
    e.page = page; e.cdp = await e.ctx.new_cdp_session(page)
    stash = {"id": "ann_orphan1", "key": f"{BV}_p1", "url": page.url, "start": 95.0, "end": 101.0, "frame": None,
             "text": "插件刷新前说到一半", "at": "2026-12-18T10:00:00Z"}
    await page.evaluate(f"""() => {{ document.documentElement.dataset.vaGen = 'old';
        localStorage.setItem('va-orphan-recording', {json.dumps(json.dumps(stash, ensure_ascii=False))});
        const d = document.createElement('div'); d.id = 'va-ime'; d.innerHTML = '<textarea></textarea>'; document.body.appendChild(d); }}""")
    tab = await e.sw.evaluate("chrome.tabs.query({url: 'https://www.bilibili.com/festival/*'}).then(ts => ts[0].id)")
    has_scripting = await e.sw.evaluate("!!chrome.scripting")
    check(has_scripting, "manifest 没有 scripting 权限，插件刷新后没法把新脚本注入已打开的页面")
    await e.sw.evaluate(f"""Promise.all([chrome.scripting.insertCSS({{target: {{tabId: {tab}}}, files: ['content.css']}}),
        chrome.scripting.executeScript({{target: {{tabId: {tab}}}, files: ['content.js']}})])""")
    rec = await wait_for(lambda: _ann(e, "ann_orphan1"), 6)
    await asyncio.sleep(1.5)
    n_boxes = await page.evaluate("document.querySelectorAll('#va-ime').length")
    before = {a["id"] for a in await anns(e)}
    await ime_compose(e, "接上以后接着说", gap=0.2)
    a = await wait_for(lambda: _new(e, before), 8)
    await e.ctx.close()
    check(rec and rec["voice"]["transcript"] == "插件刷新前说到一半" and rec["teacher"]["status"] == "ok", f"暂存的口述没补存好：{rec and (rec.get('voice'), rec['teacher']['status'])}")
    check(n_boxes == 1, f"页面上有 {n_boxes} 个待命框（旧的没清掉）")
    check(a, "新脚本接手后口述用不了")
    return "补存成功（带字幕），旧框已清，接着能口述"


ALL += [s_orphan_standby, s_orphan_recording, s_takeover]


async def s_two_cards_overlap(p):
    """连着口述两条，两张卡片同时在生成（真实使用最常见的并发）。"""
    DS.reset(delay=1.5)
    e = await open_env(p); page = await open_video(e, at=40)
    await page.wait_for_timeout(1200)
    await note(e, "第一条重叠", gap=0.15)
    await note(e, "第二条重叠", gap=0.15)
    ok = await wait_for(lambda: _all_done(e, 2), 20)
    st = [(a["voice"]["transcript"], a.get("status"), bool(a.get("card"))) for a in await anns(e)]
    await e.ctx.close()
    check(ok, f"两张卡片同时生成，结果被覆盖：{st}")
    return f"最多并发 {DS.max_active}，2 张都在"


async def s_nokey_batch(p):
    """先没填 Key 口述了 3 条，再去设置页填 Key：3 条应该都补出卡片。"""
    DS.reset(delay=0.5)
    e = await open_env(p, key=False); page = await open_video(e, at=40)
    await e.sw.evaluate(f"chrome.storage.local.set({{llm: {{apiKey: '', baseUrl: 'http://127.0.0.1:{DS_PORT}', model: 'deepseek-flash', mode: 'direct'}}}})")
    await page.wait_for_timeout(1200)
    for i in range(3):
        await note(e, f"没Key第{i+1}条", gap=0.15)
    await asyncio.sleep(1)
    await e.sw.evaluate(f"chrome.storage.local.get('llm').then(r => chrome.storage.local.set({{llm: {{...r.llm, apiKey: 'sk-new'}}}}))")
    ok = await wait_for(lambda: _all_done(e, 3), 20)
    st = [(a["voice"]["transcript"], a.get("status"), bool(a.get("card"))) for a in await anns(e)]
    await e.ctx.close()
    check(ok, f"填 Key 后补交的 3 条没全部出卡：{st}")
    return "填 Key 后 3 条都补出卡片"


ALL += [s_two_cards_overlap, s_nokey_batch]


# ---------------- 第 2 轮（锐评）：不打断、右 Option 起算、补听、卡片两层 ----------------
async def right_option(e, hold=0.1):
    await key(e, "rawKeyDown", "Alt", "AltRight", 18, location=2)
    await asyncio.sleep(hold)
    await key(e, "keyUp", "Alt", "AltRight", 18, location=2)


async def s_option_start(p):
    """按右 Option → 马上放慢；1.5 秒后豆包才出字（含英文开头）；开始时间和截图都按按键那一刻算。"""
    e = await open_env(p); page = await open_video(e, at=120)
    await page.wait_for_timeout(1200)
    t_key = await page.evaluate(f"{V}.currentTime")
    await right_option(e)
    slowed = await wait_for(lambda: page.evaluate(f"{V}.playbackRate === 0.6"), 1, 0.02)
    await asyncio.sleep(1.5)
    await ime_compose(e, "TCP 为什么要三次握手", gap=0.3)
    a = await wait_for(lambda: _new(e, set()), 10)
    await e.ctx.close()
    check(slowed, "按右 Option 后 1 秒内视频没放慢")
    check(a, "按右 Option 后豆包出字（英文开头），没存下标注")
    check(abs(a["start"] - t_key) < 0.5, f"开始时间 {a['start']:.1f}，按键时是 {t_key:.1f}（应从按键那一刻算）")
    check(a["frame"] and a["voice"]["transcript"].startswith("TCP"), f"截图或文字不对：{a['voice']}")
    return f"开始时间误差 {abs(a['start']-t_key):.2f}s，英文开头也认"


async def s_option_no_text(p):
    """按了右 Option 但一直没出字（误按、豆包没听到）：8 秒后取消，不存，恢复原速。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await right_option(e)
    await asyncio.sleep(9.5)
    s = await rec_state(page)
    items = await anns(e)
    await e.ctx.close()
    check(not items, f"没出字也存了 {len(items)} 条")
    check(s["rate"] == 1 and abs(s["vol"] - 0.8) < 0.01 and not s["rec"], f"取消后没恢复：{s}")
    return f"8 秒后取消：{s['toast']}"


async def s_pinyin_letter(p):
    """中文输入法下按 f（keydown 229 + 拼音组字 f）：不能开始口述，f 要转给B站播放器。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await key(e, "rawKeyDown", "Process", "KeyF", 229)
    await e.cdp.send("Input.imeSetComposition", {"text": "f", "selectionStart": 1, "selectionEnd": 1})
    await key(e, "keyUp", "f", "KeyF", 70)
    await asyncio.sleep(0.4)
    # 拼音输入法可能还会把 f 上屏
    await e.cdp.send("Input.insertText", {"text": "f"})
    await asyncio.sleep(4.5)
    items = await anns(e)
    s = await rec_state(page)
    bk = await page.evaluate("window.__bkeys")
    val = await page.evaluate("document.querySelector('#va-ime textarea').value")
    await e.ctx.close()
    check(not items and not s["rec"], f"中文输入法下按 f 误开了口述：{[a['voice'] for a in items]}")
    check("f" in bk, f"f 没转给B站播放器：{bk}")
    check(val == "", f"框里留了字：{val!r}")
    return "拼音组字被丢掉，f 转给了播放器"


async def s_no_interrupt_ui(p):
    """口述中：不弹侧栏、页面上不出任何框，只有右上角小面板写“口述中 N 秒”和豆包已出的字。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await right_option(e)
    await asyncio.sleep(0.5)
    await ime_compose(e, "这里老师讲得太快了", gap=0.3, commit=False)
    m = await page.evaluate(MINI)
    pn = await page.evaluate("(() => { const p = document.getElementById('va-panel'); return !!p && p.style.display !== 'none'; })()")
    await e.ctx.close()
    check(not pn, "口述时侧栏弹出来了")
    check(m["state"] == "rec" and m["s"].startswith("口述中"), f"小面板没写口述中：{m}")
    check("老师讲得太快" in m["c"], f"小面板没有实时文字：{m['c']!r}")
    check(m["ime"][0] <= 1 and m["ime"][2] == "0", f"口述时输入框露出来了：{m['ime']}")
    check(m["rect"][3] <= 260 and m["rect"][4] <= 100, f"小面板太大：{m['rect']}")
    return f"小面板：{m['s']} / {m['c']}"


async def s_catch_up(p):
    """说完倒回开口那一刻，1.5 倍速补听，到说完的地方恢复原速。"""
    e = await open_env(p, catch_up=True); page = await open_video(e, at=200)
    await page.wait_for_timeout(1200)
    await right_option(e)
    await asyncio.sleep(0.3)
    await ime_compose(e, "补听测试这一句", gap=0.5)
    a = await wait_for(lambda: _new(e, set()), 10)
    check(a, "没存下标注")
    await asyncio.sleep(0.3)
    s1 = await page.evaluate(f"({{t: {V}.currentTime, r: {V}.playbackRate, v: {V}.volume}})")
    span = a["end"] - a["start"]
    done = await wait_for(lambda: page.evaluate(f"{V}.playbackRate === 1"), span / 1.5 + 4, 0.1)
    s2 = await page.evaluate(f"({{t: {V}.currentTime, r: {V}.playbackRate}})")
    await e.ctx.close()
    check(abs(s1["t"] - a["start"]) < 1.0 and s1["r"] == 1.5 and abs(s1["v"] - 0.8) < 0.01, f"说完没倒回到 {a['start']:.1f}、1.5 倍速：{s1}")
    check(done and s2["t"] >= a["end"] - 0.5, f"补听到 {a['end']:.1f} 后没恢复原速：{s2}")
    return f"倒回 {a['start']:.1f}，1.5 倍补听 {span:.1f}s 内容，到 {s2['t']:.1f} 恢复原速"


async def s_catch_up_seek_cancel(p):
    """补听中你自己拖了进度条：补听取消，恢复原速。"""
    e = await open_env(p, catch_up=True); page = await open_video(e, at=200)
    await page.wait_for_timeout(1200)
    await right_option(e)
    await asyncio.sleep(0.3)
    await ime_compose(e, "拖进度条测试", gap=0.5)
    await wait_for(lambda: _new(e, set()), 10)
    await asyncio.sleep(0.3)
    await page.evaluate(f"{V}.currentTime = 50")
    ok = await wait_for(lambda: page.evaluate(f"{V}.playbackRate === 1"), 2)
    await e.ctx.close()
    check(ok, "补听中拖进度条后没恢复原速")
    return "拖进度条后补听取消"


async def s_idle_setting(p):
    e = await open_env(p, idle=2); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await ime_compose(e, "停顿两秒就结束", gap=0.2)
    t0 = time.time()
    a = await wait_for(lambda: _new(e, set()), 8, 0.05)
    dt = time.time() - t0
    await e.ctx.close()
    check(a and 1.8 < dt < 3.0, f"设成 2 秒，实际 {dt:.1f} 秒结束")
    return f"设 2 秒 → {dt:.2f} 秒结束"


async def s_options_speech(p):
    """设置页改停顿秒数、关补听：和侧栏的转文字方式合并保存，互不覆盖。"""
    e = await open_env(p)
    await e.sw.evaluate("chrome.storage.local.set({settings: {stt: 'ime'}})")
    op = await e.ctx.new_page()
    await op.goto(f"chrome-extension://{e.ext_id}/options.html")
    await op.wait_for_timeout(400)
    v0 = await op.input_value("#idleSec"); c0 = await op.is_checked("#catchUp")
    await op.fill("#idleSec", "5"); await op.press("#idleSec", "Tab")
    await op.uncheck("#catchUp")
    await op.wait_for_timeout(500)
    st = (await e.sw.evaluate("chrome.storage.local.get('settings')"))["settings"]
    await e.ctx.close()
    check(v0 == "3.5" and c0, f"默认值不对：{v0} {c0}")
    check(st.get("idleSec") == 5 and st.get("catchUp") is False and st.get("stt") == "ime", f"保存结果：{st}")
    return f"保存为 {st}"


async def s_card_front(p):
    """侧栏卡片：正面只有标题、结论、老师原话（时间可点）、一个要点；其余在“展开”里，空的不显示。"""
    e = await open_env(p, key=False); page = await open_video(e, at=60)
    await page.wait_for_timeout(1200)
    a = await note(e, "卡片两层测试")
    card = {"title": "三次握手", "answer": "第三次握手让双方的初始序号都被确认，连接才可靠。",
            "teacher": "[01:40] TCP 建立连接要三次握手", "key_points": ["双方序号都要被确认"],
            "question": "为什么不是两次", "detail": "", "why": "防止旧请求误建连接", "analogy": "",
            "terms": [], "example": "", "pitfalls": [], "check": "两次会怎样？", "check_answer": "旧请求可能建出无用连接",
            "links": [], "layout": {"front": ["title", "answer", "teacher", "key_points"],
                                    "fold": ["question", "detail", "why", "analogy", "terms", "example", "pitfalls", "check", "check_answer"]}}
    key_ = a["video"]["key"]
    await e.sw.evaluate(f"updateAnn('{key_}', '{a['id']}', {{status: 'done', card: {json.dumps(card, ensure_ascii=False)}}})")
    await open_panel(e)
    panel = page.frame_locator("#va-panel")
    ai = panel.locator(".card .ai").first
    await ai.wait_for(timeout=5000)
    front = await ai.evaluate("el => [...el.children].filter(c => c.tagName !== 'DETAILS' && !c.classList.contains('ai-f')).map(c => c.innerText).join(' | ')")
    more_open = await ai.locator("details.more").evaluate("d => d.open")
    fold = await ai.locator("details.more").evaluate("d => d.textContent")
    await ai.locator(".tjump").click()
    await asyncio.sleep(0.4)
    t = await page.evaluate(f"{V}.currentTime")
    # 全部展开字段都空：不显示“展开”
    card2 = {k: v for k, v in card.items()}
    for f in ["question", "why", "check", "check_answer"]:
        card2[f] = ""
    await e.sw.evaluate(f"updateAnn('{key_}', '{a['id']}', {{card: {json.dumps(card2, ensure_ascii=False)}}})")
    await asyncio.sleep(1)
    n_more = await panel.locator(".card .ai details.more").count()
    await e.ctx.close()
    check("第三次握手" in front and "老师原话" in front and "双方序号" in front, f"正面缺内容：{front}")
    check("为什么" not in front and "自测" not in front and "你想问" not in front, f"展开里的内容跑到正面了：{front}")
    check(not more_open and "防止旧请求" in fold and "自测" in fold and "打个比方" not in fold, f"展开区不对：open={more_open} {fold!r}")
    check(abs(t - 100) < 1.5, f"点老师原话里的 [01:40] 跳到 {t:.1f}，应到 100 左右")
    check(n_more == 0, "展开字段全空时还显示了“展开”")
    return "正面 4 项、展开区只放有内容的字段、[01:40] 可点"


ALL += [s_option_start, s_option_no_text, s_pinyin_letter, s_no_interrupt_ui, s_catch_up, s_catch_up_seek_cancel,
        s_idle_setting, s_options_speech, s_card_front]


# ---------------- 锐评第 2 轮 ----------------
async def s_text_start_unarmed(p):
    """页面没收到右 Option（豆包把键吃了）：豆包直接出英文开头的字也照样开始，标注记 start_from=text。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await ime_compose(e, "TCP 的拥塞窗口怎么算", gap=0.3)
    a = await wait_for(lambda: _new(e, set()), 10)
    await open_panel(e)
    lab = await page.frame_locator("#va-panel").locator(".card .from").all_inner_texts()
    await e.ctx.close()
    check(a, "没按键、豆包出英文开头的字，没存下标注")
    check(a.get("start_from") == "text" and a["voice"]["transcript"].startswith("TCP"), f"start_from/文字不对：{a.get('start_from')} {a['voice']}")
    check(lab and "按出字计时" in lab[0], f"侧栏没显示“按出字计时”：{lab}")
    return "英文开头也开始，start_from=text，侧栏小字提示"


async def s_option_start_from_key(p):
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await right_option(e)
    await asyncio.sleep(0.5)
    a = await note(e, "按键开始的这一条")
    await open_panel(e)
    n = await page.frame_locator("#va-panel").locator(".card .from").count()
    await e.ctx.close()
    check(a.get("start_from") == "key", f"按右 Option 开始，start_from={a.get('start_from')}")
    check(n == 0, "按键开始的也显示了“按出字计时”")
    return "start_from=key，侧栏不提示"


async def s_second_tap_ends(p):
    """说完再点一下右 Option：最后一个字之后约 1 秒就保存（不用等 3.5 秒）。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await right_option(e)
    await asyncio.sleep(0.4)
    await ime_compose(e, "再点一下就结束", gap=0.3)
    t_last = time.time()
    await asyncio.sleep(0.2)
    await right_option(e)
    a = await wait_for(lambda: _new(e, set()), 6, 0.05)
    dt = time.time() - t_last
    s = await rec_state(page)
    await e.ctx.close()
    check(a and a["voice"]["transcript"] == "再点一下就结束", f"第二次点后没存对：{a and a['voice']}")
    check(dt < 2.0, f"第二次点右 Option 后 {dt:.1f} 秒才保存（应约 1 秒）")
    check(not s["rec"] and s["rate"] == 1, f"保存后没恢复：{s}")
    return f"最后一个字后 {dt:.2f}s 保存"


async def s_second_tap_while_talking(p):
    """点了第二下后豆包还在出字（尾巴上屏）：等字停了 1 秒再存，不丢尾巴。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await right_option(e)
    await asyncio.sleep(0.4)
    await e.cdp.send("Input.imeSetComposition", {"text": "尾巴", "selectionStart": 2, "selectionEnd": 2})
    await right_option(e)
    await asyncio.sleep(0.6)
    await e.cdp.send("Input.imeSetComposition", {"text": "尾巴不能丢", "selectionStart": 5, "selectionEnd": 5})
    await asyncio.sleep(0.3)
    await e.cdp.send("Input.insertText", {"text": "尾巴不能丢"})
    a = await wait_for(lambda: _new(e, set()), 6, 0.05)
    await e.ctx.close()
    check(a and a["voice"]["transcript"] == "尾巴不能丢", f"尾巴丢了：{a and a['voice']}")
    return "第二下之后上屏的字也收进来了"


async def s_space_pause(p):
    """口述中按空格：视频暂停/继续，空格不写进文字。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await right_option(e)
    await asyncio.sleep(0.3)
    await ime_compose(e, "先说半句", gap=0.2)
    await press(e, " ", "Space", 32, text=" ")
    await asyncio.sleep(0.3)
    paused1 = await page.evaluate(f"{V}.paused")
    val = await page.evaluate("document.querySelector('#va-ime textarea').value")
    await press(e, " ", "Space", 32, text=" ")
    await asyncio.sleep(0.3)
    paused2 = await page.evaluate(f"{V}.paused")
    await ime_compose(e, "再说半句", gap=0.2)
    a = await wait_for(lambda: _new(e, set()), 10)
    await e.ctx.close()
    check(paused1 and not paused2, f"空格没有暂停/继续：{paused1} {paused2}")
    check(" " not in val and a and " " not in a["voice"]["transcript"], f"空格写进了文字：{val!r} / {a and a['voice']}")
    return f"暂停/继续正常，文字：{a['voice']['transcript']}"


async def _badge(e):
    return await e.sw.evaluate("chrome.action.getBadgeText({})")


async def s_badge(p):
    """没填 Key 的卡片：插件图标上红色数字；生成好了数字消失。"""
    e = await open_env(p, key=False); page = await open_video(e)
    await page.wait_for_timeout(1200)
    a = await note(e, "红点数字测试")
    b1 = await wait_for(lambda: _badge(e), 5)
    title = await e.sw.evaluate("chrome.action.getTitle({})")
    await e.sw.evaluate(f"updateAnn('{a['video']['key']}', '{a['id']}', {{status: 'done', card: {{title: 'x', answer: 'y'}}}})")
    b2 = await wait_for(lambda: e.sw.evaluate("chrome.action.getBadgeText({}).then(t => t === '' ? 'empty' : null)"), 3)
    await e.ctx.close()
    check(b1 == "1" and "没生成" in title, f"没 Key 时角标不对：{b1!r} {title}")
    check(b2 == "empty", "卡片生成好后角标没消失")
    return f"角标 {b1} → 清空"


async def s_fullscreen(p):
    """全屏看视频：小面板跟进全屏元素，在右上角看得见；输入框仍隐形。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await e.cdp.send("Runtime.evaluate", {"expression": "document.querySelector('#bilibili-player').requestFullscreen()", "userGesture": True, "awaitPromise": True})
    await asyncio.sleep(0.8)
    await right_option(e)
    await asyncio.sleep(0.3)
    await ime_compose(e, "全屏也能看见", gap=0.3, commit=False)
    m = await page.evaluate(MINI)
    await e.cdp.send("Input.insertText", {"text": "全屏也能看见"})
    a = await wait_for(lambda: _new(e, set()), 10)
    await e.ctx.close()
    check(m["fsIn"] and m["shown"], f"全屏时小面板不在全屏元素里：{m}")
    check(m["rect"][1] < 40 and m["rect"][2] < 40 and m["state"] == "rec", f"全屏时小面板不在右上角：{m}")
    check(a, "全屏口述没存下")
    return f"全屏右上角：{m['s']}"


async def s_flash_done(p):
    """卡片生成好：小面板第二行显示“新 · 卡片标题”，一直留着；点“看详情”打开侧栏、滚到那张卡并展开，光标回到页面。"""
    e = await open_env(p, key=False); page = await open_video(e)
    await page.wait_for_timeout(1200)
    a1 = await note(e, "第一条")
    await note(e, "第二条")
    await e.sw.evaluate(f"updateAnn('{a1['video']['key']}', '{a1['id']}', {{status: 'done', card: {{title: '握手卡', answer: 'y', why: '展开里的为什么'}}}})")
    m = await wait_for(lambda: page.evaluate(f"(() => {{ const m = {MINI}; return m.c.includes('握手卡') ? m : null; }})()"), 3, 0.05)
    await asyncio.sleep(3)
    still = await page.evaluate(MINI)
    await page.click("#va-mini-b")
    panel = page.frame_locator("#va-panel")
    await panel.locator(f'.card[data-id="{a1["id"]}"]').wait_for(timeout=5000)
    await asyncio.sleep(1.0)
    opened = await panel.locator(f'.card[data-id="{a1["id"]}"] details.more').evaluate("d => d.open")
    hid = await page.evaluate(MINI)
    focus = await wait_for(lambda: page.evaluate("document.activeElement === document.querySelector('#va-ime textarea')"), 2)
    await open_panel(e)  # 再按 Alt+L 关掉侧栏（open_panel 只在关着时打开）
    await e.sw.evaluate("sendToActiveTab({type:'command', cmd:'toggle-panel'})")
    await asyncio.sleep(0.5)
    after = await page.evaluate(MINI)
    await e.ctx.close()
    check(m and m["c"].startswith("新") , f"小面板没显示新卡：{m}")
    check("握手卡" in still["c"] and still["shown"], "新卡过 3 秒自己没了（应一直留着）")
    check(opened, "点看详情后那张卡的“展开”没打开")
    check(not hid["shown"], "侧栏开着时小面板还在（会重叠）")
    check(focus, "点看详情后光标没回到页面")
    check(after["shown"] and not after["c"].startswith("新") and "握手卡" in after["c"], f"关侧栏后小面板不对：{after}")
    return f"“{m['c']}”常驻，看详情展开那张卡，看过后去掉“新”"


async def s_debug_keys(p):
    """设置里开“按键调试”：页面控制台记下收到的右 Option。"""
    e = await open_env(p)
    logs = []
    await e.sw.evaluate("chrome.storage.local.get('settings').then(r => chrome.storage.local.set({settings: {...(r.settings||{}), debugKeys: true}}))")
    page = await open_video(e)
    page.on("console", lambda m: logs.append(m.text))
    await page.wait_for_timeout(1200)
    await right_option(e)
    await asyncio.sleep(0.5)
    op = await e.ctx.new_page()
    await op.goto(f"chrome-extension://{e.ext_id}/options.html")
    await op.wait_for_timeout(400)
    checked = await op.is_checked("#debugKeys")
    await op.uncheck("#debugKeys")
    await op.wait_for_timeout(400)
    st = (await e.sw.evaluate("chrome.storage.local.get('settings')"))["settings"]
    await e.ctx.close()
    hits = [l for l in logs if "[口述标注]" in l and "AltRight" in l]
    check(hits, f"控制台没记到右 Option：{logs[-5:]}")
    check(checked and st.get("debugKeys") is False and st.get("stt") == "ime", f"设置页开关不对：{checked} {st}")
    return f"控制台：{hits[0]}"


ALL += [s_text_start_unarmed, s_option_start_from_key, s_second_tap_ends, s_second_tap_while_talking, s_space_pause,
        s_badge, s_fullscreen, s_flash_done, s_debug_keys]


# ---------------- 锐评第 3 轮 ----------------
async def s_dot_focus(p):
    """小面板第一行：光标在（能说）= 蓝点“待命”；点了评论框（光标不在）= 灰点提示点视频；点回视频又是待命。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1500)
    d1 = await page.evaluate(MINI)
    await page.click("#plain-comment")
    await asyncio.sleep(0.5)
    d2 = await page.evaluate(MINI)
    await page.click("#bilibili-player")
    d3 = await wait_for(lambda: page.evaluate(f"(() => {{ const d = {MINI}; return d.state === 'ready' ? d : null; }})()"), 2)
    await e.ctx.close()
    check(d1["state"] == "ready" and "待命" in d1["s"], f"待命时不是“待命”：{d1}")
    check(d2["state"] == "idle" and "点一下视频" in d2["s"] and not d2["focus"], f"点评论框后没提示光标不在：{d2}")
    check(d3, "点回视频后没变回待命")
    return f"“{d1['s']}” → “{d2['s']}” → 待命"


async def s_panel_click_focus(p):
    """侧栏里点空白、按钮（不是输入框）后，光标自动回到页面的小点；点口述文字框改字时不抢。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await note(e, "侧栏焦点测试")
    await open_panel(e)
    panel = page.frame_locator("#va-panel")
    await panel.locator(".card textarea").first.click()
    await asyncio.sleep(0.6)
    in_ta = await page.evaluate("document.activeElement && document.activeElement.id === 'va-panel'")
    await panel.locator(".card .head").first.click(position={"x": 120, "y": 5})
    back = await wait_for(lambda: page.evaluate(f"(() => {{ const d = {MINI}; return d.focus && d.state === 'ready'; }})()"), 2)
    await e.ctx.close()
    check(in_ta, "点侧栏的文字框后光标被抢走了")
    check(back, "点侧栏空白处后光标没回到小点")
    return "改字时不抢，点别处光标回来"


async def s_bad_dot(p):
    """当前视频有没出卡的标注：小面板写“1 条没出卡（没填 API Key）”；重开视频也一样。"""
    e = await open_env(p, key=False); page = await open_video(e)
    await page.wait_for_timeout(1200)
    await note(e, "红点测试")
    m = await wait_for(lambda: page.evaluate(f"(() => {{ const m = {MINI}; return m.state === 'bad' ? m : null; }})()"), 6, 0.1)
    await page.reload()
    await page.wait_for_function(f"() => {V} && {V}.readyState >= 2", timeout=20000)
    m2 = await wait_for(lambda: page.evaluate(f"(() => {{ const m = {MINI}; return m && m.state === 'bad' ? m : null; }})()"), 4)
    await e.ctx.close()
    check(m and m["s"] == "1 条没出卡（没填 API Key）", f"小面板没提示没出卡：{m}")
    check(m2, "重开视频后不提示没出卡")
    return f"小面板：{m['s']}"


async def s_flash_after_note(p):
    """口述中有卡片生成好：说的时候小面板第二行是正在说的字，说完换成“新 · 卡片标题”。"""
    e = await open_env(p, key=False); page = await open_video(e)
    await page.wait_for_timeout(1200)
    a1 = await note(e, "第一条")
    await right_option(e)
    await asyncio.sleep(0.3)
    await ime_compose(e, "说的时候出卡", gap=0.3)
    await e.sw.evaluate(f"updateAnn('{a1['video']['key']}', '{a1['id']}', {{status: 'done', card: {{title: '早出的卡', answer: 'y'}}}})")
    await asyncio.sleep(0.4)
    during = await page.evaluate(MINI)
    after = await wait_for(lambda: page.evaluate(f"(() => {{ const m = {MINI}; return m.state !== 'rec' && m.c.includes('早出的卡') ? m : null; }})()"), 8, 0.05)
    await e.ctx.close()
    check(during["state"] == "rec" and "说的时候出卡" in during["c"], f"口述中第二行不是正在说的字：{during}")
    check(after and after["c"].startswith("新"), f"说完没显示新卡：{after}")
    return f"说完：{after['c']}"


async def s_ui_small(p):
    """页面就算有和我们同名的通用类（show/rec/fs/on/standby）的大样式，整个流程里我们的东西都不会变大。"""
    e = await open_env(p, catch_up=True); page = await open_video(e, at=200)
    await page.add_style_tag(content=".show,.rec,.fs,.on,.standby,.ready,.bad{height:80vh;width:80vw;min-height:500px;background:#333;position:fixed;top:0;bottom:0}")
    await page.wait_for_timeout(1200)
    sizes = []
    async def sample(n, gap=0.2):
        for _ in range(n):
            m = await page.evaluate(MINI)
            if m: sizes.append((m["rect"][3], m["rect"][4], m["ime"][0], m["ime"][1]))
            await asyncio.sleep(gap)
    await sample(3)
    await right_option(e)
    await asyncio.sleep(0.3)
    await ime_compose(e, "补听的时候也不能变大", gap=0.3)
    await sample(10)
    await wait_for(lambda: _new(e, set()), 10)
    await sample(15)  # 补听、提示都在这段
    big = [x for x in sizes if x[0] > 260 or x[1] > 100 or x[2] > 1 or x[3] > 1]
    others = await page.evaluate("[...document.querySelectorAll('[id^=va-]')].filter(el => el.id !== 'va-panel' && !el.closest('#va-mini') && !el.closest('#va-ime')).map(el => el.id)")
    await e.ctx.close()
    check(sizes, "没取到小面板大小")
    check(not big, f"小面板或输入框变大了：{big[:3]}")
    check(not others, f"页面上多了别的框：{others}")
    mx = max(x[1] for x in sizes)
    return f"采样 {len(sizes)} 次，小面板最高 {mx:.0f}px，输入框始终 1px"


async def s_badge_24h(p):
    """角标只算最近 24 小时：两天前没出卡的不算。"""
    e = await open_env(p, key=False); page = await open_video(e)
    await page.wait_for_timeout(1200)
    old = int(time.time() * 1000) - 2 * 86400 * 1000
    await e.sw.evaluate(f"chrome.storage.local.set({{'ann:BVold_p1': [{{id: 'ann_old', created_at: {old}, status: 'nokey', video: {{key: 'BVold_p1'}}}}]}})")
    await asyncio.sleep(0.8)
    b0 = await _badge(e)
    await note(e, "新的一条")
    b1 = await wait_for(lambda: _badge(e), 5)
    await e.ctx.close()
    check(b0 == "", f"两天前的也算进角标了：{b0!r}")
    check(b1 == "1", f"新的没出卡角标应为 1：{b1!r}")
    return "两天前的不算，新的算 1"


async def s_paste_no_start(p):
    """待命时 ⌘V 粘贴：不开始口述，框里不留字。"""
    e = await open_env(p); page = await open_video(e)
    await e.ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin="https://www.bilibili.com")
    await page.wait_for_timeout(1200)
    await page.evaluate("navigator.clipboard.writeText('粘贴进来的一段话')")
    await e.cdp.send("Input.dispatchKeyEvent", {"type": "rawKeyDown", "key": "v", "code": "KeyV", "windowsVirtualKeyCode": 86, "modifiers": 4, "commands": ["paste"]})
    await e.cdp.send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "v", "code": "KeyV", "windowsVirtualKeyCode": 86, "modifiers": 4})
    # 万一有的地方 paste 事件拦不住：直接以“粘贴”方式写进框
    await page.evaluate("(() => { const t = document.querySelector('#va-ime textarea'); t.value = '另一段粘贴'; t.dispatchEvent(new InputEvent('input', {inputType: 'insertFromPaste', bubbles: true})); })()")
    await asyncio.sleep(4.5)
    items = await anns(e)
    s = await rec_state(page)
    val = await page.evaluate("document.querySelector('#va-ime textarea').value")
    await e.ctx.close()
    check(not items and not s["rec"], f"粘贴误开了口述：{[a['voice'] for a in items]}")
    check(val == "", f"框里留了粘贴的字：{val!r}")
    return "粘贴不开始、不留字"


ALL += [s_dot_focus, s_panel_click_focus, s_bad_dot, s_flash_after_note, s_badge_24h, s_paste_no_start, s_ui_small]


# ---------------- 首次使用引导 ----------------
async def _welcome(e):
    w = await e.ctx.new_page()
    await w.goto(f"chrome-extension://{e.ext_id}/welcome.html")
    await w.wait_for_timeout(300)
    return w


async def _ok(w, step):
    return await w.evaluate(f"document.getElementById('s-{step}').classList.contains('ok')")


async def s_onboarding_open_on_install(p):
    """装好插件会自动打开引导页；设置页有链接能重新打开。"""
    e = await open_env(p, key=False)
    opened = e.welcome_opened
    op = await e.ctx.new_page()
    await op.goto(f"chrome-extension://{e.ext_id}/options.html")
    async with e.ctx.expect_page() as pi:
        await op.click("#welcome")
    w = await pi.value
    await w.wait_for_load_state()
    welcome_ok = w.url.endswith("/welcome.html") and await w.locator("#go-bili").is_visible() and "没听懂" in await w.inner_text("main")
    await e.ctx.close()
    check(opened, "安装后没有自动打开引导页")
    check(welcome_ok, "引导页缺少快捷标记说明或 B 站入口")
    return "安装即打开；设置页能重新打开"


async def s_onboarding_ime_alt(p):
    """第 1 步豆包上屏（模拟组字）和第 2 步右 Option；粘贴、左 Option 不算；刷新后还是打勾。"""
    e = await open_env(p, key=False)
    w = await _welcome(e)
    cdp = await e.ctx.new_cdp_session(w)
    # 粘贴汉字不算
    await w.focus("#imeBox")
    await w.evaluate("""() => { const b = document.getElementById('imeBox'); const dt = new DataTransfer(); dt.setData('text/plain', '你好');
        b.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true})); b.value = '你好';
        b.dispatchEvent(new InputEvent('input', {inputType: 'insertFromPaste', data: '你好', bubbles: true})); }""")
    check(not await _ok(w, "ime"), "粘贴的汉字也打勾了")
    await w.evaluate("document.getElementById('imeBox').value = ''")
    # 豆包组字上屏
    for part in ["你", "你好", "你好世界"]:
        await cdp.send("Input.imeSetComposition", {"text": part, "selectionStart": len(part), "selectionEnd": len(part)})
        await asyncio.sleep(0.15)
    check(not await _ok(w, "ime"), "组字还没上屏就打勾了")
    await cdp.send("Input.insertText", {"text": "你好世界"})
    check(await wait_for(lambda: _ok(w, "ime"), 3), f"豆包上屏后没打勾：{await w.inner_text('#imeSt')}")
    # 左 Option 不算，右 Option 算
    await cdp.send("Input.dispatchKeyEvent", {"type": "rawKeyDown", "key": "Alt", "code": "AltLeft", "windowsVirtualKeyCode": 18, "location": 1})
    await cdp.send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Alt", "code": "AltLeft", "windowsVirtualKeyCode": 18, "location": 1})
    left = await w.inner_text("#altSt")
    check(not await _ok(w, "alt") and "左边" in left, f"左 Option：{left}")
    await cdp.send("Input.dispatchKeyEvent", {"type": "rawKeyDown", "key": "Alt", "code": "AltRight", "windowsVirtualKeyCode": 18, "location": 2})
    await cdp.send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Alt", "code": "AltRight", "windowsVirtualKeyCode": 18, "location": 2})
    check(await wait_for(lambda: _ok(w, "alt"), 3), "按右 Option 没打勾")
    check(not await w.evaluate("document.getElementById('done').classList.contains('on')"), "还没填 Key 就显示全部完成")
    await w.reload(); await w.wait_for_timeout(400)
    kept = await _ok(w, "ime") and await _ok(w, "alt")
    ob = (await e.sw.evaluate("chrome.storage.local.get('onboarding')"))["onboarding"]
    await e.ctx.close()
    check(kept, "刷新后打勾丢了")
    return f"存的状态：{ob}"


async def s_onboarding_key(p):
    """第 3 步：错 Key 不保存；余额不足提示但保存；对的 Key 保存并打勾，三步都过显示完成。不碰真接口。"""
    DS.reset()
    e = await open_env(p, key=False)
    # 引导页按当前设置的接口地址验证：指向假 DeepSeek
    await e.sw.evaluate(f"chrome.storage.local.set({{llm: {{apiKey: '', baseUrl: 'http://127.0.0.1:{DS_PORT}', model: 'deepseek-flash', mode: 'direct'}}, onboarding: {{ime: true, alt: true}}}})")
    w = await _welcome(e)
    await w.fill("#key", "abc")
    await w.click("#check")
    check("不像" in await w.inner_text("#keySt") and not DS.gets, "格式不对的 Key 也发请求了")
    await w.fill("#key", "sk-bad123456")
    await w.click("#check")
    st = await wait_for(lambda: _nonempty_not_wait_sel(w, "#keySt"), 8)
    llm = (await e.sw.evaluate("chrome.storage.local.get('llm')"))["llm"]
    check(st and st.startswith("❌") and not llm["apiKey"] and not await _ok(w, "key"), f"错 Key：{st}，存的 {llm['apiKey']!r}")
    await w.fill("#key", "sk-poor123456")
    await w.click("#check")
    st2 = await wait_for(lambda: _nonempty_not_wait_sel(w, "#keySt"), 8)
    check(st2 and "余额不足" in st2 and not await _ok(w, "key"), f"余额不足：{st2}")
    await w.fill("#key", "sk-good123456")
    await w.click("#check")
    st3 = await wait_for(lambda: _nonempty_not_wait_sel(w, "#keySt", must="9.50"), 8)
    llm = (await e.sw.evaluate("chrome.storage.local.get('llm')"))["llm"]
    done = await w.evaluate("document.getElementById('done').classList.contains('on')")
    gets = list(DS.gets); posts = len(DS.reqs)
    await e.ctx.close()
    check(st3 and st3.startswith("✅"), f"对的 Key：{st3}")
    check(llm["apiKey"] == "sk-good123456" and llm["baseUrl"] == f"http://127.0.0.1:{DS_PORT}" and llm["model"] == "deepseek-flash", f"存的设置：{llm}")
    check(done, "三步都过了没显示完成")
    check(all(g["path"] == "/user/balance" for g in gets) and posts == 0, f"验证不该调生成接口：GET {gets} POST {posts}")
    return f"{len(gets)} 次查余额，0 次生成；{st3}"


async def _nonempty_not_wait_sel(w, sel, must=None):
    t = (await w.inner_text(sel)).strip()
    if not t or t.startswith("⏳") or (must and must not in t):
        return None
    return t


ALL += [s_onboarding_open_on_install, s_onboarding_ime_alt, s_onboarding_key]

# ---------------- 课程知识表 ----------------
async def s_course_table(p):
    """侧栏“课程知识表”：按五级显示知识点和进度，点出处跳到那一刻；别的分 P 的出处会打开那个视频再跳，侧栏回到知识表。"""
    DS.reset()
    e = await open_env(p); page = await open_video(e, at=100)
    await page.wait_for_timeout(1200)
    a1 = await note(e, "为什么要三次握手")
    check(await wait_for(lambda: _status(e, a1["id"], "done"), 10), "卡片没生成")
    # 另一 P 的一条标注（直接写存储），再用真 agent.js 的 record_knowledge 写知识表
    a2 = {"id": "p2ann", "course": {"id": "season_42", "title": "计算机网络（谢希仁）"}, "start": 200, "end": 205,
          "video": {"key": f"{BV}_p2", "url": f"https://www.bilibili.com/video/{BV}?p=2", "bvid": BV, "p": 2, "title": "计算机网络 TCP 三次握手 / P2 第2节"},
          "card": {"title": "滑动窗口怎么动"}, "status": "done"}
    await e.sw.evaluate(f"chrome.storage.local.set({{'ann:{BV}_p2': [{json.dumps(a2, ensure_ascii=False)}]}})")
    async def record(ann_id, key, items):
        js = f"""(async () => {{ const st = chrome.storage.local; const ann = ((await st.get('ann:{key}'))['ann:{key}'] || []).find(a => a.id === '{ann_id}');
          return CardAgent._internal.toolRecordKnowledge({{ st, ann, courseId: CardAgent.courseIdOf(ann), recorded: [] }}, {{ items: {json.dumps(items, ensure_ascii=False)} }}); }})()"""
        return await e.sw.evaluate(js)
    await record(a1["id"], f"{BV}_p1", [{"kind": "concept", "name": "三次握手", "content": "确认双方序号", "status": "已理解", "evidence": "要让双方都确认序号"},
                                        {"kind": "question", "name": "两次为什么不够", "content": "旧请求"}])
    await record("p2ann", f"{BV}_p2", [{"kind": "concept", "name": "滑动窗口", "content": "流量控制", "status": "已接触"},
                                       {"kind": "concept", "name": "三次握手", "status": "已接触"}])
    await open_panel(e)
    panel = page.frame_locator("#va-panel")
    await panel.locator("#tab-course").click()
    await asyncio.sleep(0.6)
    prog = await panel.locator(".kprog-t").inner_text()
    check("1/2" in prog and "50%" in prog and "2 个视频" in prog, f"进度不对：{prog}")
    secs = await panel.locator("details.ksec > summary").all_inner_texts()
    check(secs[:2] == ["已接触（1）", "已理解（1）"] and any("1 个待解决" in s for s in secs), f"分组不对：{secs}")
    check(not await panel.locator("#course-pick").is_visible(), "只有一门课时不该显示选课下拉框")
    check(not await panel.locator("#list").is_visible(), "切到知识表后本节标注列表应该藏起来")
    hs = panel.locator(".kn:has(.kn-n:text-is('三次握手'))")
    srcs = await hs.locator(".src").all_inner_texts()
    check(len(srcs) == 2 and srcs[0].startswith("P1") and "滑动窗口怎么动" in srcs[1], f"三次握手的出处不对：{srcs}")
    ev = await hs.locator(".kev").inner_text()
    check("要让双方都确认序号" in ev, f"没显示原话证据：{ev}")
    # 知识表变了，侧栏跟着变
    await record(a1["id"], f"{BV}_p1", [{"kind": "concept", "name": "拥塞控制", "content": "慢启动"}])
    await asyncio.sleep(1.0)
    prog2 = await panel.locator(".kprog-t").inner_text()
    check("1/3" in prog2, f"新知识点没实时出现：{prog2}")
    # 同一个视频的出处：直接跳
    await page.evaluate(f"{V}.currentTime = 350")
    await hs.locator(".src").nth(0).click()
    await asyncio.sleep(0.5)
    t = await page.evaluate(f"{V}.currentTime")
    check(abs(t - (a1["start"] - 3)) < 1.0, f"点本视频出处跳到 {t:.1f}，应为 {a1['start']-3:.1f}")
    check("p=1" in page.url, "点本视频出处不该换页面")
    # 另一 P 的出处：打开 P2，跳到 197 秒，侧栏打开且停在知识表
    await hs.locator(".src").nth(1).click()
    await page.wait_for_url(lambda u: "p=2" in u, timeout=10000)
    await page.wait_for_function(f"() => {V} && {V}.readyState >= 1", timeout=20000)
    url = page.url
    t2 = await wait_for(lambda: page.evaluate(f"(() => {{ const t = {V}.currentTime; return t > 195 && t < 203 ? t : null; }})()"), 8)
    await page.wait_for_selector("#va-panel", timeout=5000)
    on = await wait_for(lambda: page.frame_locator("#va-panel").locator("#tab-course.on").count(), 5)
    prog3 = await page.frame_locator("#va-panel").locator(".kprog-t").inner_text() if on else ""
    others = await page.evaluate("[...document.querySelectorAll('[id^=va-]')].filter(el => el.id !== 'va-panel' && !el.closest('#va-mini') && !el.closest('#va-ime')).map(el => el.id)")
    await e.ctx.close()
    check("t=197" in url, f"打开 P2 的地址没带 ?t=：{url}")
    check(t2, "打开 P2 后没跳到 197 秒附近")
    check(on and "1/3" in prog3, f"打开 P2 后侧栏没停在知识表：{prog3}")
    check(not others, f"页面上多了别的框：{others}")
    return f"进度 {prog2.split('个')[0].strip()}，本视频出处跳到 {t:.0f}s，P2 出处打开后到 {t2:.0f}s 且侧栏在知识表"


async def s_course_pick(p):
    """有好几门课的知识表时：默认显示当前视频这门课，可以下拉切换；本节标注标签页照常能用。"""
    DS.reset()
    e = await open_env(p); page = await open_video(e, at=100)
    await page.wait_for_timeout(1200)
    other = {"course": {"id": "BVOTHER", "title": "编译原理"}, "updated_at": "2099-01-01T00:00:00Z",
             "items": {"concept:词法分析": {"kind": "concept", "name": "词法分析", "status": "已理解", "evidence": "把字符流切成记号", "sources": []}}}
    mine = {"course": {"id": "season_42", "title": "计算机网络（谢希仁）"}, "updated_at": "2026-01-01T00:00:00Z",
            "items": {"concept:tcp": {"kind": "concept", "name": "TCP", "status": "已接触", "sources": []}}}
    await e.sw.evaluate(f"chrome.storage.local.set({{'kn:BVOTHER': {json.dumps(other, ensure_ascii=False)}, 'kn:season_42': {json.dumps(mine, ensure_ascii=False)}}})")
    await open_panel(e)
    panel = page.frame_locator("#va-panel")
    await panel.locator("#tab-course").click()
    await asyncio.sleep(0.6)
    check(await panel.locator("#course-pick").is_visible(), "两门课时应能选课")
    first = await panel.locator(".kn-n").all_inner_texts()
    check(first == ["TCP"], f"默认应显示当前视频这门课（计算机网络），实际：{first}")
    await panel.locator("#course-pick").select_option("BVOTHER")
    await asyncio.sleep(0.4)
    second = await panel.locator(".kn-n").all_inner_texts()
    check(second == ["词法分析"], f"切换课程没生效：{second}")
    await panel.locator("#tab-video").click()
    await asyncio.sleep(0.3)
    vis = await panel.locator("#list").is_visible() and not await panel.locator("#course").is_visible()
    await e.ctx.close()
    check(vis, "切回本节标注没生效")
    return "默认当前课程，下拉切到编译原理，切回本节标注正常"


ALL += [s_course_table, s_course_pick]

# ---------------- 使用统计（feat/stats） ----------------
async def _stats(e):
    return await e.sw.evaluate("Stats.read().then(l => ({ log: l, s: Stats.summarize(l) }))")


async def s_stats(p):
    """使用统计只记在本机：误开取消、保存、出卡、侧栏看到、回看（生成 10 分钟后又看）、展开、删除都记上；统计页能打开、显示对数。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    els_before = await page.evaluate("[...document.querySelectorAll('[id^=va-]')].map(x => x.id).sort().join(',')")
    # 1) 误按右 Option，一直没出字 → 自动取消
    await right_option(e)
    await asyncio.sleep(9.5)
    # 2) 两条正常口述，等出卡
    a1 = await note(e, "为什么要三次握手")
    await asyncio.sleep(1.5)
    a2 = await note(e, "两次握手会怎样")
    ok = await wait_for(lambda: _all_done(e, 2), 20)
    check(ok, f"两张卡 20 秒内没都生成：{[(a.get('status'), a.get('error')) for a in await anns(e)]}")
    a2s = await _ann(e, a2["id"])
    check(a2s.get("card_at"), "出卡后标注上没有 card_at")
    # 第二张假装是 1 小时前生成的（打开侧栏看到它就算回看）
    key_ = a2["video"]["key"]
    await e.sw.evaluate(f"updateAnn('{key_}', '{a2['id']}', {{card_at: Date.now() - 3600e3}})")
    await open_panel(e)
    panel = page.frame_locator("#va-panel")
    for a in (a1, a2):
        await panel.locator(f'.card[data-id="{a["id"]}"] .ai-t').scroll_into_view_if_needed()
        await asyncio.sleep(2.6)
    # 3) 展开第一张，再删掉它
    more = panel.locator(f'.card[data-id="{a1["id"]}"] details.more > summary')
    if await more.count():
        await more.click()
    await panel.locator(f'.card[data-id="{a1["id"]}"] .del').click()
    await wait_for(lambda: _deleted(e), 5)
    r = await _stats(e)
    s, log = r["s"], r["log"]
    # 4) 统计页
    sp = await e.ctx.new_page()
    await sp.goto(f"chrome-extension://{e.ext_id}/stats.html")
    await sp.wait_for_selector("#sum", timeout=5000)
    txt = await sp.inner_text("body")
    await sp.click("text=清空统计"); await sp.click("text=再点一次确认清空")
    cleared = await wait_for(lambda: e.sw.evaluate("Stats.read().then(l => l.length === 0)"), 3)
    opts = await e.ctx.new_page()
    await opts.goto(f"chrome-extension://{e.ext_id}/options.html")
    has_link = await opts.locator("#stats-link").count()
    els_after = await page.evaluate("[...document.querySelectorAll('[id^=va-]')].map(x => x.id).filter(x => x !== 'va-panel').sort().join(',')")  # 侧栏本来就有
    await e.ctx.close()
    kinds = [x["e"] for x in log]
    check(s["starts"] == 3 and s["cancels"] == 1 and s["saves"] == 2 and s["emptySaves"] == 0, f"口述计数不对：{ {k: s[k] for k in ['starts','cancels','saves','emptySaves']} }")
    check(s["mistakes"] == 1, f"误开应为 1：{s['mistakes']}")
    check(s["cardsDone"] == 2, f"出卡应为 2：{s['cardsDone']}")
    check(s["viewed"] == 2 and s["revisited"] == 1, f"看过/回看不对：viewed={s['viewed']} revisited={s['revisited']} {[x for x in log if x['e']=='card_view']}")
    check(s["deleted"] == 1 and s["deletedList"][0]["card_title"], f"删除没记上：{s['deletedList']}")
    check("card_expand" not in kinds or s["opened"] >= 1, "展开没算进点开")
    check(all(x.get("k") for x in log), f"有事件没带视频：{[x for x in log if not x.get('k')]}")
    check("误开" in txt and "删掉的卡片" in txt and "计算机网络" in txt, f"统计页内容不对：{txt[:300]}")
    check(cleared, "点两次清空后统计没清掉")
    check(has_link == 1, "设置页没有统计入口")
    check(els_before == els_after, f"视频页上多了元素：{els_before} → {els_after}")
    return f"记了 {len(log)} 条：开口 3、误开 1、出卡 2、看过 2、回看 1、删 1；统计页、清空、设置入口都正常"


async def _deleted(e):
    return await e.sw.evaluate("Stats.read().then(l => l.some(x => x.e === 'card_delete'))")


ALL += [s_stats]


# ---------------- 性能：截图单独存 ----------------
async def s_shot_split(p):
    """新存的标注：ann: 数组里没有截图（只有 shot: true），截图在 shot:<id>；侧栏照样显示；删除时截图也删掉。"""
    e = await open_env(p, key=False); page = await open_video(e)
    await page.wait_for_timeout(1200)
    a = await note(e, "截图分开存")
    raw = await e.sw.evaluate(f"chrome.storage.local.get(['ann:{a['video']['key']}', 'shot:{a['id']}'])")
    item = raw[f"ann:{a['video']['key']}"][0]
    await open_panel(e)
    panel = page.frame_locator("#va-panel")
    src = await wait_for(lambda: panel.locator(f'img[data-shot="{a["id"]}"]').evaluate("i => i.naturalWidth > 0 && i.src.startsWith('data:image/jpeg') ? i.src.length : 0"), 4)
    await e.sw.evaluate(f"deleteAnn('{a['video']['key']}', '{a['id']}')")
    left = await e.sw.evaluate(f"chrome.storage.local.get('shot:{a['id']}')")
    await e.ctx.close()
    check("frame" not in item and item.get("shot") is True, f"标注里还带着截图：{list(item.keys())}")
    check(str(raw.get(f"shot:{a['id']}", "")).startswith("data:image/jpeg"), "shot: 里没有截图")
    check(src, "侧栏没显示截图")
    check(not left, "删了标注，截图还留着")
    return f"数组里只有 shot:true，截图 {src//1024}KB 在 shot:，删除一并清掉"


async def s_shot_migrate(p):
    """旧版数据（截图在数组里）：插件启动后自动搬到 shot:，卡片照常带图生成。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1000)
    key = (await page.evaluate("location.pathname")).split("/")[2] + "_p1"
    fr = "data:image/jpeg;base64," + "A" * 4000
    old = [{"id": f"ann_old{i}", "video": {"key": key, "bvid": key.split("_")[0], "title": "旧数据"}, "start": 10 + i * 30, "end": 15 + i * 30,
            "status": "nokey", "frame": fr, "voice": {"transcript": f"旧的第 {i} 条"}, "teacher": {"status": "none", "lines": [], "range": [0, 0]}} for i in range(3)]
    await e.sw.evaluate("x => chrome.storage.local.set(x)", {f"ann:{key}": old})
    n = await e.sw.evaluate("migrateShots()")
    raw = await e.sw.evaluate("chrome.storage.local.get(null)")
    items = raw[f"ann:{key}"]
    # 搬完以后重新生成：发给模型的请求里要带图
    import harness as H
    H.DS.reset()
    await e.sw.evaluate(f"submit('{key}', 'ann_old0', true)")
    done = await wait_for(lambda: e.sw.evaluate(f"chrome.storage.local.get('ann:{key}').then(r => r['ann:{key}'].find(a => a.id === 'ann_old0').status === 'done')"), 15)
    img = any(r.get("has_image") for r in H.DS.reqs)
    await e.ctx.close()
    check(n == 3 and all("frame" not in a and a.get("shot") for a in items), f"没搬干净：n={n} {[list(a.keys()) for a in items]}")
    check(all(raw.get(f"shot:ann_old{i}") == fr for i in range(3)), "shot: 里的截图不对")
    check(done and img, f"搬完后出卡没带图：done={done} img={img}")
    return "3 条旧数据搬到 shot:，出卡仍带截图"


async def s_shot_backup(p):
    """导出（Agent 项目）带截图、备份文件里截图在标注里（和旧格式一样）；恢复后又拆回 shot:。"""
    e = await open_env(p, key=False); page = await open_video(e)
    await page.wait_for_timeout(1200)
    a = await note(e, "备份带截图")
    op = await e.ctx.new_page()
    await op.goto(f"chrome-extension://{e.ext_id}/options.html")
    await op.wait_for_timeout(500)
    b = await op.evaluate("(async () => { const all = VAExport.inlineShots(await chrome.storage.local.get(null)); const bk = VAExport.makeBackup(all, {}); const md = VAExport.agentProjectFiles(all, {}); return {bk, imgs: md.files.filter(f => /img\\//.test(f.path)).length}; })()")
    k = f"ann:{a['video']['key']}"
    inbk = b["bk"]["storage"][k][0]
    # 清空后恢复
    await e.sw.evaluate("chrome.storage.local.clear()")
    r = await e.sw.evaluate("s => restoreBackup(s)", b["bk"]["storage"])
    raw = await e.sw.evaluate("chrome.storage.local.get(null)")
    await e.ctx.close()
    check(inbk.get("frame", "").startswith("data:image/jpeg") and "shot" not in inbk, f"备份里的标注没带截图：{list(inbk.keys())}")
    check(b["imgs"] >= 1, "Markdown 导出没有截图")
    item = raw[k][0]
    check(r.get("ok") and "frame" not in item and item.get("shot") and raw.get("shot:" + a["id"], "").startswith("data:image/jpeg"), f"恢复后没拆回 shot:：{list(item.keys())}")
    return f"Markdown {b['imgs']} 张图，备份带图，恢复后拆回 shot:"


async def s_mini_quiet(p):
    """待命时右上角小面板内容没变就不碰页面：10 秒里小面板子树没有任何改动。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(2500)
    await page.evaluate("(() => { window.__mut = 0; new MutationObserver(m => { window.__mut += m.length; }).observe(document.getElementById('va-mini'), {subtree: true, childList: true, characterData: true, attributes: true}); })()")
    await asyncio.sleep(10)
    n = await page.evaluate("window.__mut")
    await e.ctx.close()
    check(n == 0, f"内容没变，小面板 10 秒里被改了 {n} 次")
    return "10 秒 0 次改动"


ALL += [s_shot_split, s_shot_migrate, s_shot_backup, s_mini_quiet]


# ---------------- 口述前后的画面（frames:<id>） ----------------
async def s_frames_saved(p):
    """看了 20 秒再口述：frames:<id> 里有开口前 30 秒到说完的帧（按时间排、宽 ≤480、≤12 张），标注记张数；删标注一起删。"""
    e = await open_env(p, key=False); page = await open_video(e, at=100)
    await page.wait_for_timeout(20000)
    a = await note(e, "前后画面")
    k = f"frames:{a['id']}"
    fr = (await e.sw.evaluate(f"chrome.storage.local.get('{k}')")).get(k) or []
    dims = await page.evaluate("async (u) => { const i = new Image(); i.src = u; await i.decode(); return [i.naturalWidth, i.naturalHeight]; }", fr[0]["data"]) if fr else None
    await e.sw.evaluate(f"deleteAnn('{a['video']['key']}', '{a['id']}')")
    left = await e.sw.evaluate(f"chrome.storage.local.get('{k}')")
    await e.ctx.close()
    ts = [f["t"] for f in fr]
    check(3 <= len(fr) <= 12, f"帧数不对：{len(fr)}")
    check(a.get("frames") == len(fr), f"标注里的张数 {a.get('frames')} ≠ {len(fr)}")
    check(ts == sorted(ts) and ts[0] >= a["start"] - 30.5 and ts[-1] <= a["end"] + 0.6, f"时间不在 [开口前 30 秒, 说完] 里：{ts} start={a['start']:.1f} end={a['end']:.1f}")
    check(all(f["data"].startswith("data:image/jpeg") for f in fr) and dims and dims[0] <= 480, f"格式不对：{dims}")
    check(not left, "删了标注，frames 还留着")
    return f"{len(fr)} 帧 {ts[0]}–{ts[-1]}s（开口 {a['start']:.1f}），{dims[0]}x{dims[1]}，约 {sum(len(f['data']) for f in fr)//1024}KB"


async def s_frames_paused(p):
    """视频暂停时不截帧：暂停 20 秒后口述，frames 里没有暂停期间多出来的帧（最多 1 张）。"""
    e = await open_env(p, key=False); page = await open_video(e, at=100)
    await page.evaluate(f"{V}.pause()")
    await page.wait_for_timeout(20000)
    a = await note(e, "暂停时")
    await e.ctx.close()
    check((a.get("frames") or 0) <= 1, f"暂停时也在截帧：{a.get('frames')} 张")
    return f"暂停 20 秒：{a.get('frames') or 0} 张"


ALL += [s_frames_saved, s_frames_paused]


# ---------------- 小面板 / 侧栏：拖动、拉伸、复位、全屏在最上层 ----------------
RECT = "(id) => { const m = document.getElementById(id); const r = m.getBoundingClientRect(); return [Math.round(innerWidth - r.right), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }"


async def _drag(page, x, y, dx, dy):
    await page.mouse.move(x, y); await page.mouse.down()
    for i in range(1, 9):
        await page.mouse.move(x + dx * i / 8, y + dy * i / 8)
    await page.mouse.up()
    await page.wait_for_timeout(300)


async def s_drag_mini(p):
    """右上角小面板：拖动挪位置、拖右下角改大小，光标一直留在隐形输入框；刷新后还在原处；点“复位”回默认；窗口缩小时夹在屏幕里。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(2000)
    r0 = await page.evaluate(RECT, "va-mini")
    rst0 = await page.evaluate("getComputedStyle(document.getElementById('va-mini-r')).display")
    box = await page.locator("#va-mini").bounding_box()
    await _drag(page, box["x"] + 40, box["y"] + 10, -300, 200)
    r1 = await page.evaluate(RECT, "va-mini")
    focus1 = await page.evaluate("document.activeElement === document.querySelector('#va-ime textarea')")
    g = await page.locator("#va-mini-g").bounding_box()
    await _drag(page, g["x"] + 7, g["y"] + 7, 120, 80)
    r2 = await page.evaluate(RECT, "va-mini")
    saved = (await e.sw.evaluate("chrome.storage.local.get('layout')")).get("layout") or {}
    focus2 = await wait_for(lambda: page.evaluate("document.activeElement === document.querySelector('#va-ime textarea')"), 2)
    await page.reload(); await page.wait_for_timeout(2500)
    r3 = await page.evaluate(RECT, "va-mini")
    await page.set_viewport_size({"width": 700, "height": 500}); await page.wait_for_timeout(400)
    r4 = await page.evaluate(RECT, "va-mini")
    await page.set_viewport_size({"width": 1280, "height": 800}); await page.wait_for_timeout(400)
    await page.locator("#va-mini-r").click(); await page.wait_for_timeout(400)
    r5 = await page.evaluate(RECT, "va-mini")
    saved2 = (await e.sw.evaluate("chrome.storage.local.get('layout')")).get("layout") or {}
    await e.ctx.close()
    check(rst0 == "none", "没挪过时不该出现“复位”")
    check(abs((r1[0] - r0[0]) - 300) <= 3 and abs((r1[1] - r0[1]) - 200) <= 3, f"拖动没挪对：{r0} → {r1}")
    check(focus1 and focus2, "拖完光标不在隐形输入框里（豆包会打不进字）")
    check(abs(r2[2] - r1[2] - 120) <= 3 and abs(r2[3] - r1[3] - 80) <= 6 and abs((r2[0] + r2[2]) - (r1[0] + r1[2])) <= 3, f"拉伸不对（左边应不动）：{r1} → {r2}")
    check("mini" in saved, f"位置没存：{saved}")
    check(all(abs(a - b) <= 3 for a, b in zip(r3, r2)), f"刷新后位置变了：{r2} → {r3}")
    check(r4[0] >= 0 and r4[0] + r4[2] <= 700 + 1 and r4[1] + r4[3] <= 500 + 1, f"窗口变小后小面板跑出屏幕：{r4}")
    check(all(abs(a - b) <= 2 for a, b in zip(r5, r0)) and "mini" not in saved2, f"复位没回默认：{r0} vs {r5}，{saved2}")
    return f"默认 {r0} → 拖后 {r1} → 拉伸 {r2} → 复位 {r5}"


async def s_drag_panel(p):
    """右侧栏：拖头部挪位置、拖左下角改宽高；出现“复位”，点了回默认。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1500)
    await open_panel(e)
    fr = page.frame_locator("#va-panel")
    r0 = await page.evaluate(RECT, "va-panel")
    reset0 = await fr.locator("#reset").is_visible()
    pb = await page.locator("#va-panel").bounding_box()
    await _drag(page, pb["x"] + 150, pb["y"] + 14, -200, 20)
    r1 = await page.evaluate(RECT, "va-panel")
    gb = await fr.locator("#grip").bounding_box()
    await _drag(page, gb["x"] + 6, gb["y"] + 10, -100, -150)
    r2 = await page.evaluate(RECT, "va-panel")
    reset1 = await wait_for(lambda: fr.locator("#reset").is_visible(), 2)
    if not reset1:
        await e.ctx.close(); check(False, f"拖完侧栏没出现“复位”：{r0} → {r1} → {r2}")
    await fr.locator("#reset").click(); await page.wait_for_timeout(500)
    r3 = await page.evaluate(RECT, "va-panel")
    reset2 = await fr.locator("#reset").is_visible()
    await e.ctx.close()
    check(not reset0, "没挪过时侧栏不该有“复位”")
    check(abs((r1[0] - r0[0]) - 200) <= 3 and abs((r1[1] - r0[1]) - 20) <= 3, f"拖头部没挪对：{r0} → {r1}")
    check(abs(r2[2] - r1[2] - 100) <= 4 and abs(r2[3] - r1[3] + 150) <= 4 and abs(r2[0] - r1[0]) <= 2, f"拖左下角改大小不对（右边应不动）：{r1} → {r2}")
    check(reset1 and not reset2, "复位按钮显示不对")
    check(all(abs(a - b) <= 2 for a, b in zip(r3, r0)), f"复位没回默认：{r0} vs {r3}")
    return f"默认 {r0} → 拖 {r1} → 拉 {r2} → 复位 {r3}"


async def s_drag_fullscreen(p):
    """挪过的小面板和侧栏全屏后都在全屏元素里、在屏幕内、在最上层（视频中间点到的是它们自己）。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(2000)
    await e.sw.evaluate("chrome.storage.local.set({layout: {mini: {r: 500, t: 300, w: 260, h: 90}}})")
    await page.wait_for_timeout(500)
    await e.cdp.send("Runtime.evaluate", {"expression": "document.querySelector('#bilibili-player').requestFullscreen()", "userGesture": True, "awaitPromise": True})
    await page.wait_for_timeout(1200)
    m = await page.evaluate("(() => { const m = document.getElementById('va-mini'); const r = m.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { fsIn: !!document.fullscreenElement && document.fullscreenElement.contains(m), top: !!top && m.contains(top), r: [r.left, r.top, r.right, r.bottom], vw: innerWidth, vh: innerHeight }; })()")
    await open_panel(e)
    pn = await page.evaluate("(() => { const p = document.getElementById('va-panel'); const r = p.getBoundingClientRect(); const top = document.elementFromPoint(r.left + 20, r.top + 20); return { fsIn: !!document.fullscreenElement && document.fullscreenElement.contains(p), top: top === p }; })()")
    await e.ctx.close()
    check(m["fsIn"] and m["top"], f"全屏时小面板不在最上层：{m}")
    check(m["r"][0] >= 0 and m["r"][2] <= m["vw"] + 1 and m["r"][3] <= m["vh"] + 1, f"全屏时小面板出了屏幕：{m}")
    check(pn["fsIn"] and pn["top"], f"全屏时侧栏不在最上层：{pn}")
    return "全屏：小面板、侧栏都在最上层"


async def s_export_scrolled(p):
    """侧栏列表往下滚了以后点“导出”：提示要在看得见的地方（以前提示在头部下面，滚走了就像没反应）。"""
    e = await open_env(p); page = await open_video(e)
    await page.wait_for_timeout(1200)
    for i in range(6):
        await note(e, f"导出滚动测试 {i} " + "很长的一段口述内容" * 6)
    await open_panel(e)
    fr = page.frame_locator("#va-panel")
    await fr.locator("body").evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
    await page.wait_for_timeout(300)
    sy = await fr.locator("body").evaluate("() => scrollY")
    await fr.locator("#export").click()
    await page.wait_for_timeout(800)
    vis = await fr.locator("#ex-msg").evaluate("el => { const r = el.getBoundingClientRect(); return { text: el.textContent, top: r.top, h: r.height, vh: innerHeight }; }")
    await e.ctx.close()
    check(sy > 50, f"列表没滚下去（scrollY={sy}），测不到")
    check(vis["text"] and vis["h"] > 0 and 0 <= vis["top"] < vis["vh"], f"导出提示看不见：{vis}")
    return f"滚到 {sy}px 后点导出，提示在 y={vis['top']:.0f}：{vis['text'][:30]}"


ALL += [s_drag_mini, s_drag_panel, s_drag_fullscreen, s_export_scrolled]


# ---------------- Windows：右 Alt（按住说话 / 右 Alt+空格 / AltGr）、左 Ctrl+Win、按系统显示键名 ----------------
async def kev(e, typ, key_, code, vk, location=0, modifiers=0, target=None):
    await (target or e.cdp).send("Input.dispatchKeyEvent", {"type": typ, "key": key_, "code": code, "windowsVirtualKeyCode": vk,
                                                          "nativeVirtualKeyCode": vk, "location": location, "modifiers": modifiers})


async def s_win_hold_alt(p):
    """豆包 Windows 默认：按住右 Alt 说话（按住时就出字），松开结束；开始时间按按下那一刻。"""
    e = await open_env(p); page = await open_video(e, at=120)
    await page.wait_for_timeout(1200)
    t_key = await page.evaluate(f"{V}.currentTime")
    await kev(e, "rawKeyDown", "Alt", "AltRight", 18, 2, 1)
    await asyncio.sleep(0.8)
    await ime_compose(e, "为什么要三次握手呢", gap=0.4)
    await asyncio.sleep(0.8)  # 按住超过 1.5 秒
    rec = await page.evaluate("!!document.querySelector('#va-ime.on')")
    t_up = time.time()
    await kev(e, "keyUp", "Alt", "AltRight", 18, 2)
    a = await wait_for(lambda: _new(e, set()), 6)
    dt = time.time() - t_up
    await e.ctx.close()
    check(rec, "按住右 Alt 出字时没开始口述")
    check(a, "松开右 Alt 后没保存")
    check(a.get("start_from") == "key" and abs(a["start"] - t_key) < 0.6, f"开始 {a['start']:.1f}（{a.get('start_from')}），按下时 {t_key:.1f}")
    check(dt < 3, f"松开后 {dt:.1f}s 才保存（应约 1 秒，不等 3.5 秒停顿）")
    return f"松开后 {dt:.1f}s 保存，start_from={a.get('start_from')}"


async def s_win_alt_space(p):
    """豆包 Windows：按一次 右 Alt+空格 开始、再按一次结束；空格不能让B站暂停。"""
    e = await open_env(p); page = await open_video(e, at=120)
    await page.wait_for_timeout(1200)

    async def alt_space():
        await kev(e, "rawKeyDown", "Alt", "AltRight", 18, 2, 1)
        await kev(e, "keyDown", " ", "Space", 32, 0, 1)
        await kev(e, "keyUp", " ", "Space", 32, 0, 1)
        await kev(e, "keyUp", "Alt", "AltRight", 18, 2)
    t_key = await page.evaluate(f"{V}.currentTime")
    await alt_space()
    slowed = await wait_for(lambda: page.evaluate(f"{V}.playbackRate === 0.6"), 1.5, 0.05)
    await asyncio.sleep(0.6)
    await ime_compose(e, "滑动窗口怎么控制流量", gap=0.3)
    paused = await page.evaluate(f"{V}.paused")
    t_end = time.time()
    await alt_space()
    a = await wait_for(lambda: _new(e, set()), 6)
    dt = time.time() - t_end
    bkeys = await page.evaluate("window.__bkeys")
    await e.ctx.close()
    check(slowed, "右 Alt+空格 后视频没放慢")
    check(not paused and " " not in bkeys, f"空格漏给了B站：paused={paused} keys={bkeys}")
    check(a and abs(a["start"] - t_key) < 0.6, f"标注：{a and (a['start'], t_key)}")
    check(dt < 3, f"第二次 右 Alt+空格 后 {dt:.1f}s 才保存")
    return f"第二次按后 {dt:.1f}s 保存"


async def s_win_altgr(p):
    """有些 Windows 键盘布局的右 Alt 是 AltGr：先来一个假的左 Ctrl 再来 AltRight（key=AltGraph），照样算点一下。"""
    e = await open_env(p); page = await open_video(e, at=120)
    await page.wait_for_timeout(1200)
    await kev(e, "rawKeyDown", "Control", "ControlLeft", 17, 1, 2)
    await kev(e, "rawKeyDown", "AltGraph", "AltRight", 18, 2, 3)
    await asyncio.sleep(0.1)
    await kev(e, "keyUp", "Control", "ControlLeft", 17, 1, 1)
    await kev(e, "keyUp", "AltGraph", "AltRight", 18, 2)
    slowed = await wait_for(lambda: page.evaluate(f"{V}.playbackRate === 0.6"), 1.5, 0.05)
    await ime_compose(e, "拥塞控制和流量控制的区别", gap=0.3)
    a = await wait_for(lambda: _new(e, set()), 8)
    await e.ctx.close()
    check(slowed, "AltGr 没开始口述")
    check(a and a.get("start_from") == "key", f"标注：{a and a.get('start_from')}")
    return "AltGr 按键开始口述"


async def s_win_ctrl_win(p):
    """设置口述键为 左 Ctrl+Win：组合键开始；这时单按右 Alt 不再开始。"""
    e = await open_env(p)
    await e.sw.evaluate("chrome.storage.local.get('settings').then(r => chrome.storage.local.set({settings: {...(r.settings||{}), triggerKey: 'ctrlWin'}}))")
    page = await open_video(e, at=120)
    await page.wait_for_timeout(1200)
    await kev(e, "rawKeyDown", "Alt", "AltRight", 18, 2, 1)
    await kev(e, "keyUp", "Alt", "AltRight", 18, 2)
    alt_started = await wait_for(lambda: page.evaluate(f"{V}.playbackRate === 0.6"), 1, 0.05)
    await kev(e, "rawKeyDown", "Control", "ControlLeft", 17, 1, 2)
    await kev(e, "rawKeyDown", "Meta", "MetaLeft", 91, 1, 6)
    await asyncio.sleep(0.1)
    await kev(e, "keyUp", "Meta", "MetaLeft", 91, 1, 2)
    await kev(e, "keyUp", "Control", "ControlLeft", 17, 1)
    slowed = await wait_for(lambda: page.evaluate(f"{V}.playbackRate === 0.6"), 1.5, 0.05)
    mini = await page.evaluate(MINI)
    await ime_compose(e, "什么是慢启动", gap=0.3)
    a = await wait_for(lambda: _new(e, set()), 8)
    await e.ctx.close()
    check(not alt_started, "设成 左 Ctrl+Win 后单按右 Alt 也开始了")
    check(slowed, "左 Ctrl+Win 没开始口述")
    check("左 Ctrl+Win" in mini["s"], f"小面板状态：{mini['s']}")
    check(a and a.get("start_from") == "key", f"标注：{a and a.get('start_from')}")
    return f"小面板：{mini['s']}"


async def _as_windows(e, page):
    c = await e.ctx.new_cdp_session(page)
    ua = await page.evaluate("navigator.userAgent")
    await c.send("Emulation.setUserAgentOverride", {"userAgent": ua.replace("X11; Linux x86_64", "Windows NT 10.0; Win64; x64"), "platform": "Win32"})
    return c


async def s_win_labels(p):
    """Windows 上界面写“右 Alt”：引导页（含口述键选择）、设置页、视频页小面板；Mac/Linux 默认页面不受影响。"""
    e = await open_env(p, key=False)
    w = await e.ctx.new_page()
    await _as_windows(e, w)
    await w.goto(f"chrome-extension://{e.ext_id}/welcome.html")
    await w.wait_for_timeout(400)
    plat = await w.evaluate("navigator.platform")
    h2 = await w.inner_text("#s-alt h2")
    win_help = await w.is_visible("#winHelp")
    await w.select_option("#trigger", "ctrlWin")
    await w.wait_for_timeout(300)
    st = (await e.sw.evaluate("chrome.storage.local.get('settings')"))["settings"]
    h2b = await w.inner_text("#s-alt h2")
    await w.select_option("#trigger", "altRight")
    await w.wait_for_timeout(300)
    op = await e.ctx.new_page()
    await _as_windows(e, op)
    await op.goto(f"chrome-extension://{e.ext_id}/options.html")
    await op.wait_for_timeout(300)
    opt_dbg = await op.inner_text("label:has(#debugKeys)")
    trig_vis = await op.is_visible("#triggerKey")
    page = await e.ctx.new_page()
    await _as_windows(e, page)
    await page.goto(f"https://www.bilibili.com/video/{BV}?p=1")
    await page.bring_to_front()
    await page.wait_for_function(f"() => {V} && {V}.readyState >= 2", timeout=20000)
    await page.wait_for_timeout(1500)
    mini = await page.evaluate(MINI)
    await e.ctx.close()
    check(plat == "Win32", f"没模拟成 Windows：{plat}")
    check("右 Alt" in h2 and "Option" not in h2 and win_help, f"引导页：{h2}，Windows 说明显示={win_help}")
    check(st.get("triggerKey") == "ctrlWin" and "左 Ctrl+Win" in h2b, f"引导页选口述键：{st} / {h2b}")
    check("右 Alt" in opt_dbg and trig_vis, f"设置页：{opt_dbg}，口述键选项显示={trig_vis}")
    check("右 Alt" in mini["s"] or "点一下视频" in mini["s"], f"小面板：{mini['s']}")
    return f"引导页「{h2.strip()}」；小面板「{mini['s']}」"


async def s_mac_labels_default(p):
    """非 Windows 默认（云端是 Linux，按“不是 Mac”显示右 Alt）；模拟 Mac 时显示右 Option、隐藏 Windows 说明。"""
    e = await open_env(p, key=False)
    w = await e.ctx.new_page()
    c = await e.ctx.new_cdp_session(w)
    ua = await w.evaluate("navigator.userAgent")
    await c.send("Emulation.setUserAgentOverride", {"userAgent": ua.replace("X11; Linux x86_64", "Macintosh; Intel Mac OS X 10_15_7"), "platform": "MacIntel"})
    await w.goto(f"chrome-extension://{e.ext_id}/welcome.html")
    await w.wait_for_timeout(400)
    h2 = await w.inner_text("#s-alt h2")
    win_help = await w.is_visible("#winHelp")
    await e.ctx.close()
    check("右 Option" in h2 and not win_help, f"Mac 引导页：{h2}，Windows 说明显示={win_help}")
    return h2.strip()


ALL += [s_win_hold_alt, s_win_alt_space, s_win_altgr, s_win_ctrl_win, s_win_labels, s_mac_labels_default]


async def s_model_isolation(p):
    e = await open_env(p)
    try:
        op = await e.ctx.new_page()
        await op.goto(f"chrome-extension://{e.ext_id}/options.html")
        await op.click("#model-settings > summary")
        await op.click("#model-settings details.adv > summary")
        check(await op.input_value("#apiKey") == "sk-test", "未加载旧密钥")
        await op.click("#preset-gemini")
        check(not await op.input_value("#apiKey"), "切换 Gemini 时残留密钥")
        await op.fill("#apiKey", "fixture-only")
        await op.click("#preset-deepseek")
        check(not await op.input_value("#apiKey"), "切回 DeepSeek 时残留密钥")
        await op.fill("#apiKey", "fixture-only")
        await op.fill("#baseUrl", f"http://127.0.0.1:{DS_PORT}")
        check(not await op.input_value("#apiKey"), "手改地址后残留密钥")
        check(await e.sw.evaluate("llmSettings().then(s=>s.apiKey==='sk-test')"), "未保存就改写了配置")
        await op.uncheck("#export-classify")
        await op.wait_for_function("async () => (await chrome.storage.local.get('exportClassify')).exportClassify === false")
        DS.reset()
        await e.sw.evaluate("classifySubjects([{id:'demo',title:'课程'}],[])")
        check(not DS.reqs, "关闭归类后仍请求模型")
        return "双向切换、手改来源、未保存隔离、关闭导出归类"
    finally:
        await e.ctx.close()


async def s_local_migration(p):
    DS.reset()
    e = await open_env(p, stt="chrome")
    try:
        await e.sw.evaluate("""async () => {
            const {llm} = await chrome.storage.local.get('llm');
            await chrome.storage.local.set({llm:{...llm, mode:'local'}, apiIntroSeen:true,
              'ann:demo':[{id:'old',status:'processing',video:{key:'demo'},voice:{transcript:'历史任务'}}]});
            await resume();
        }""")
        async def blocked():
            return await e.sw.evaluate("getAnn('demo','old').then(a=>a.status==='nokey')")
        check(await wait_for(blocked), "旧队列未暂停")
        page = await open_video(e)
        await page.wait_for_timeout(1000)
        await page.locator(".va-quick button").first.click()
        async def saved():
            return any(a["id"] != "old" and a["status"] == "nokey" for a in await anns(e))
        check(await wait_for(saved), "本机标注没有保存")
        check(await page.evaluate(f"!{V}.paused"), "快捷标记暂停了视频")
        await e.sw.evaluate("classifySubjects([{id:'demo'}],[])")
        op = await e.ctx.new_page()
        await op.goto(f"chrome-extension://{e.ext_id}/options.html")
        await op.wait_for_selector("#legacy-model")
        check(not await op.input_value("#apiKey"), "旧密钥被回填")
        await op.click("#trial-run")
        check("保存" in await op.inner_text("#trial-msg"), "试跑没有拦截")
        await op.fill("#apiKey", "new-fixture")
        await op.click("#save")
        check(await blocked() and not DS.reqs and await e.sw.evaluate("llmSettings().then(s=>s.mode==='local')"), "未经同意直连")
        await op.check("#enable-direct")
        await op.click("#preset-deepseek")
        await op.fill("#apiKey", "fixture-only")
        await op.click("#save")
        await op.wait_for_function("async () => (await chrome.storage.local.get('llm')).llm.apiKey==='fixture-only'")
        check(await blocked() and not DS.reqs, "启用后重发旧标注")
        return "旧队列、新标注、归类、试跑均拦截，确认后不补发"
    finally:
        await e.ctx.close()


async def s_voice_and_type(p):
    e = await open_env(p, stt="chrome")
    try:
        page = await open_video(e)
        await page.wait_for_timeout(1000)
        for button, action in [("say","save"), ("say","cancel"), ("type","save")]:
            before = {a["id"] for a in await anns(e)}
            await page.click("#va-mini-" + button)
            await page.wait_for_selector("#va-typing textarea")
            check(await page.evaluate(f"{V}.paused"), "没有暂停")
            if button == "say":
                await page.wait_for_timeout(1300)
            await page.fill("#va-typing textarea", button + action)
            await page.click("#va-typing ." + action)
            await page.wait_for_function(f"() => !{V}.paused")
            if action == "cancel":
                await page.wait_for_timeout(700)
                check(not await _new(e, before), "取消后多出标注")
            else:
                a = await wait_for(lambda: _new(e, before))
                check(a and a["voice"]["transcript"] == button + action, "文字未保存")
                if button == "say":
                    check(a["voice"].get("audio_id"), "录音丢失")
        check(len(await anns(e)) == 2, "标注数量不符")
        return "口述校对、录音、取消、文字保存、暂停与恢复"
    finally:
        await e.ctx.close()


ALL += [s_model_isolation, s_local_migration, s_voice_and_type]
