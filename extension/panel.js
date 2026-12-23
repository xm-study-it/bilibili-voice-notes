// 标注列表：嵌在B站页面右侧的扩展页面。读 chrome.storage 里的标注、IndexedDB 里的录音。
const $ = id => document.getElementById(id);
const fmt = t => { t = Math.max(0, Math.floor(t || 0)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  const p = n => String(n).padStart(2, "0"); return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const CARD_SERVER = "http://127.0.0.1:8766";
const STATUS_TEXT = { pending: "待发送", queued: "排队中…", processing: "AI 正在生成卡片…", done: "卡片已生成",
  failed: "生成失败", offline: "后台没开", nokey: "已存到本机" };
const SUB_TEXT = {
  loading: "字幕：读取中…", ok: "字幕：已读到", none: "字幕：这个视频没有字幕",
  "need-login": "字幕：要登录B站才能读（AI 字幕）", mismatch: "字幕：⚠️ 接口返回的不是这个视频，已丢弃",
  error: "字幕：读取失败", unsupported: "字幕：这类页面暂不支持",
};

let state = { videoKey: null, returnPoint: null };
const send = msg => parent.postMessage(msg, "https://www.bilibili.com");

$("back").onclick = () => send({ type: "jump-back" });
$("rec").onclick = () => send({ type: "toggle-record" });
$("close").onclick = () => send({ type: "close" });
$("reset").onclick = () => send({ type: "reset-layout", which: "panel" });
// 拖头部空白处 = 移动侧栏；拖左下角 = 改宽高。iframe 自己收鼠标，算好位移发给页面去挪
function dragFrom(e, mode) {
  if (e.button !== 0) return;
  e.preventDefault();
  const el = e.currentTarget, sx = e.screenX, sy = e.screenY;
  el.setPointerCapture(e.pointerId);
  send({ type: "drag", which: "panel", mode, phase: "start", x: e.clientX, y: e.clientY });
  const mv = ev => send({ type: "drag", which: "panel", mode, phase: "move", dx: ev.screenX - sx, dy: ev.screenY - sy });
  const up = ev => {
    el.removeEventListener("pointermove", mv); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up);
    send({ type: "drag", which: "panel", mode, phase: "end", dx: ev.screenX - sx, dy: ev.screenY - sy });
  };
  el.addEventListener("pointermove", mv); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
}
document.querySelector("header").addEventListener("pointerdown", e => {
  if (e.target.closest("button, select, input, textarea, a")) return;
  dragFrom(e, "move");
});
$("gear").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("options.html") });
$("stats").onclick = () => chrome.runtime.sendMessage({ target: "background", type: "open-stats" });
// 使用统计：只记在本机，不上传
const stat = (e, d = {}) => chrome.runtime.sendMessage({ target: "background", type: "stat", ev: { e, k: state.videoKey, ...d } }).catch(() => {});
// 导出：这门课的 Markdown（zip，含截图）和 Anki；全部课程、完整备份和恢复在设置页
// 导出：一键把全部课程增量更新到导出文件夹（Agent 项目）。没选过文件夹或没权限时打开设置页那一节
const openExportPage = () => chrome.tabs.create({ url: chrome.runtime.getURL("options.html#export") });
$("export").onclick = async () => {
  $("ex-msg").textContent = "⏳ 正在导出…";
  try {
    const r = await VAExportUI.syncFolder(false);
    if (r.need) {
      $("ex-msg").textContent = r.need === "folder" ? "第一次导出：在打开的设置页里选一个文件夹" : `要重新允许写入“${r.name}”：在打开的设置页里点“更新导出文件夹”`;
      openExportPage();
    } else $("ex-msg").textContent = "✅ " + r.msg;
  } catch (e) { $("ex-msg").textContent = "❌ 导出失败：" + (e.message || e); }
  setTimeout(() => { if (!$("ex-msg").textContent.startsWith("⏳")) $("ex-msg").textContent = ""; }, 15000);
};

async function load() {
  if (!state.videoKey) return [];
  const k = "ann:" + state.videoKey;
  return (await chrome.storage.local.get(k))[k] || [];
}

let pendingRender = false;
async function render() {
  // 正在改某条文字时不整体重画，免得光标丢掉
  const ae = document.activeElement;
  if (ae && ae.tagName === "TEXTAREA" && ae.id !== "live-input" && document.hasFocus()) { pendingRender = true; return; }
  pendingRender = false;
  const items = await load();
  const list = $("list");
  const expanded = new Set([...list.querySelectorAll(".more[open]")].map(d => d.closest(".card").dataset.id));
  viewObs.disconnect();
  list.querySelectorAll("audio[src]").forEach(audio => URL.revokeObjectURL(audio.src));
  list.innerHTML = items.length ? "" :
    `<div class="empty"><strong>记下第一个时间点</strong>点上方任意一句，标记当前进度。<br>之后点时间就能回来。</div>`;
  $("count").textContent = items.length + " 条";
  items.forEach(a => {
    const el = document.createElement("div");
    el.className = "card";
    el.dataset.id = a.id;
    const subs = a.teacher?.lines || [];
    const start = fmt(a.start), end = fmt(a.end ?? a.start);
    const source = a.start_from === "quick" ? "快捷标记" : a.voice?.seconds ? `口述 ${a.voice.seconds} 秒` : "文字标注";
    el.innerHTML = `
      <div class="head">
        <button class="t" title="跳到这个时间点">${start === end ? start : start + " – " + end}</button>
        <span class="meta">${esc(source)}</span>
        <button class="icon edit" title="编辑标注" aria-label="编辑标注"><svg viewBox="0 0 24 24"><path d="m4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1zM14 6l4 4"/></svg></button>
        <button class="icon del" title="删除标注" aria-label="删除标注"><svg viewBox="0 0 24 24"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg></button>
      </div>
      ${a.start_from === "text" ? `<div class="from" title="页面没收到${self.VAKey.current}按键，开始时间可能比开口晚一两秒">按出字计时</div>` : ""}
      ${a.voice?.transcript_error ? `<div class="err">转文字失败：${esc(a.voice.transcript_error)}</div>` : ""}
      ${a.status === "pending" ? '<div class="wait">待发送</div>' : ""}
      <button class="note" title="点击编辑标注">${esc(a.voice?.transcript || "")}</button>
      <textarea hidden aria-label="标注原文" placeholder="补充你的想法…">${esc(a.voice?.transcript || "")}</textarea>
      ${cardHTML(a)}
      <div class="media">
        <div class="media-bar">
          ${a.frame || a.shot ? '<button data-media="shot" aria-expanded="false">截图</button>' : ""}
          ${subs.length ? `<button data-media="subs" aria-expanded="false">字幕 · ${subs.length}</button>` : ""}
          ${a.voice?.audio_id ? '<button data-media="audio" aria-expanded="false" hidden>录音</button>' : ""}
        </div>
        ${a.voice?.audio_id ? '<audio class="audio" controls hidden></audio>' : ""}
        ${a.frame || a.shot ? `<img class="shot" hidden data-shot="${esc(a.id)}" alt="视频截图" title="跳到这里">` : ""}
        ${subs.length ? `<div class="subs" hidden>
          ${subs.map(l => `<div class="line ${l.to >= a.start && l.from <= a.end ? "in" : ""}"><b data-t="${l.from}">${fmt(l.from)}</b>${esc(l.text)}</div>`).join("")}
        </div>` : ""}
      </div>`;
    const media = el.querySelectorAll("[data-media]");
    function selectMedia(selected) {
      for (const b of media) {
        const part = el.querySelector("." + b.dataset.media);
        part.hidden = b !== selected;
        b.setAttribute("aria-expanded", String(!part.hidden));
        if (part.hidden && part.tagName === "AUDIO") part.pause();
      }
    }
    media.forEach(b => b.onclick = () => selectMedia(b.getAttribute("aria-expanded") === "true" ? null : b));
    el.querySelector(".t").onclick = () => send({ type: "jump", t: a.start });
    const img = el.querySelector(".shot"); if (img) img.onclick = () => send({ type: "jump", t: a.start });
    el.querySelectorAll(".line b").forEach(b => b.onclick = () => send({ type: "jump", t: Number(b.dataset.t) + 3 }));
    el.querySelectorAll(".retry").forEach(b => b.onclick = () => { stat("card_retry", { id: a.id, status: a.status }); resubmit(a.id, true); });
    const more = el.querySelector("details.more");
    if (more) {
      const summary = more.querySelector("summary");
      summary.after(el.querySelector(".note"));
      more.querySelector(".ai-f").append(el.querySelector(".del"));
      const thumb = summary.querySelector(".thumb");
      if (thumb) thumb.onclick = e => {
        e.preventDefault();
        more.open = true;
        selectMedia(el.querySelector('[data-media="shot"]'));
        el.querySelector(".shot").scrollIntoView({ block: "center" });
      };
      more.querySelector(".collapse").onclick = () => {
        more.open = false;
        summary.focus({ preventScroll: true });
        if (el.getBoundingClientRect().top < document.querySelector("header").offsetHeight) alignCard(el);
      };
      let restoring = expanded.has(a.id);
      more.open = restoring;
      more.ontoggle = () => {
        if (!more.open) selectMedia(null);
        else if (!restoring) stat("card_expand", { id: a.id });
        restoring = false;
      };
    }
    const ans = el.querySelector("details.ans"); if (ans) ans.ontoggle = () => ans.open && stat("card_answer", { id: a.id });
    const generate = el.querySelector(".generate");
    if (generate) generate.onclick = async () => {
      const key = state.videoKey;
      const { llm } = await chrome.storage.local.get("llm");
      if (llm?.apiKey || llm?.mode === "local") {
        return chrome.runtime.sendMessage({ target: "background", type: "submit", key, id: a.id, force: true });
      }
      return chrome.runtime.sendMessage({ target: "background", type: "open-api", key, id: a.id });
    };
    el.querySelectorAll(".link").forEach(b => b.onclick = () => jumpToAnn(b.dataset.id));
    el.querySelectorAll(".tjump").forEach(b => b.onclick = () => send({ type: "jump", t: Number(b.dataset.t) + 3 }));
    el.querySelector(".del").onclick = async () => {
      fetch(`${CARD_SERVER}/annotations/${a.id}`, { method: "DELETE" }).catch(() => {});
      await chrome.runtime.sendMessage({ target: "background", type: "ann-delete", key: state.videoKey, id: a.id });
      if (a.voice?.audio_id) await audioDB.del(a.voice.audio_id).catch(() => {});
    };
    const ta = el.querySelector("textarea");
    const note = el.querySelector(".note");
    el.querySelector(".edit").onclick = note.onclick = () => {
      note.hidden = true;
      ta.hidden = false;
      ta.style.height = Math.min(ta.scrollHeight + 2, 240) + "px";
      ta.focus();
    };
    let timer;
    ta.oninput = () => { clearTimeout(timer); timer = setTimeout(() => saveTranscript(a.id, ta.value, el), 600); };
    ta.onblur = () => {
      note.textContent = ta.value;
      note.hidden = false;
      ta.hidden = true;
      if (pendingRender) setTimeout(render, 300);
    };
    if (a.voice?.audio_id) audioDB.get(a.voice.audio_id).then(b => {
      if (!b || !el.isConnected) return;
      el.querySelector("audio").src = URL.createObjectURL(b);
      el.querySelector('[data-media="audio"]').hidden = false;
    });
    list.appendChild(el);
    if (a.card) watchView(el, a);
  });
  fillShots(items);
}
// 截图单独存在 shot:<标注 id>：只取这个视频还没取过的，取过的记在内存里，重画时不再读
const shotCache = new Map();
async function fillShots(items) {
  for (const a of items) if (a.frame) shotCache.set(a.id, a.frame); // 旧数据（还没搬走）直接用
  const need = items.filter(a => a.shot && !shotCache.has(a.id)).map(a => "shot:" + a.id);
  if (need.length) {
    const got = await chrome.storage.local.get(need);
    for (const [k, v] of Object.entries(got)) shotCache.set(k.slice(5), v);
  }
  document.querySelectorAll("img[data-shot]").forEach(img => {
    const f = shotCache.get(img.dataset.shot);
    if (f && img.getAttribute("src") !== f) img.src = f;
  });
}

// 卡片在侧栏里露出一大半、停留 2 秒，算“看过一次”；同一张 30 分钟内只记一次。
// 记下离卡片生成过了多久（age），统计页据此算“回看”（生成 10 分钟以后又看）。
const viewTimers = new Map(), lastView = new Map();
const viewObs = new IntersectionObserver(entries => {
  for (const en of entries) {
    const id = en.target.dataset.id;
    clearTimeout(viewTimers.get(id)); viewTimers.delete(id);
    if (!en.isIntersecting || en.intersectionRatio < 0.5) continue;
    const at = Number(en.target.dataset.cardAt) || 0;
    viewTimers.set(id, setTimeout(() => {
      viewTimers.delete(id);
      if (document.visibilityState !== "visible" || !en.target.isConnected) return;
      if (Date.now() - (lastView.get(id) || 0) < 30 * 60 * 1000) return;
      lastView.set(id, Date.now());
      stat("card_view", { id, age: at ? Date.now() - at : null });
    }, 2000));
  }
}, { threshold: [0, 0.5] });
function watchView(el, a) {
  el.dataset.cardAt = a.card_at || Date.parse(a.created_at || "") || "";
  viewObs.observe(el);
}

window.addEventListener("message", e => {
  if (e.origin !== "https://www.bilibili.com" || e.source !== parent) return;
  const d = e.data || {};
  if (d.type !== "state") return;
  const keyChanged = d.videoKey !== state.videoKey;
  if (keyChanged) $("quick-result").textContent = "";
  if (d.quickResult) $("quick-result").textContent = d.quickResult;
  if (d.quickPhrases && (d.triggerKey !== state.triggerKey || JSON.stringify(d.quickPhrases) !== JSON.stringify(state.quickPhrases))) {
    $("quick").replaceChildren();
    $("shortcut").textContent = d.triggerKey === "off" ? "" : VAKey.label(d.triggerKey) + " + 数字";
    d.quickPhrases.forEach(({ label, text }, index) => {
      const button = document.createElement("button");
      if (d.triggerKey !== "off") {
        const cap = document.createElement("kbd");
        cap.textContent = index + 1;
        cap.setAttribute("aria-hidden", "true");
        button.append(cap);
      }
      button.append(label);
      button.title = (d.triggerKey === "off" ? "" : VAKey.label(d.triggerKey) + " + " + (index + 1) + " · ") + text;
      button.onclick = () => send({ type: "quick-mark", key: state.videoKey, index });
      $("quick").appendChild(button);
    });
  }
  state = { ...state, ...d };
  $("title").textContent = d.title || "口述标注";
  $("title").title = $("title").textContent;
  if ("custom" in d) $("reset").hidden = !d.custom;
  if (d.subtitleStatus) {
    const sub = $("subtitle");
    sub.dataset.status = d.subtitleStatus;
    sub.title = (SUB_TEXT[d.subtitleStatus] || d.subtitleStatus) + (d.subtitleDetail ? "（" + d.subtitleDetail + "）" : "");
    sub.textContent = ({ ok: "字幕已就绪", none: "暂无字幕", loading: "读取字幕中…", "need-login": "登录后可读字幕" })[d.subtitleStatus] || sub.title;
  }
  $("back").style.display = d.returnPoint == null ? "none" : "inline-block";
  $("back").textContent = `↩ 跳回 ${fmt(d.returnPoint)}`;
  $("rec").classList.toggle("on", !!d.recording);
  $("rec").hidden = !d.recording; // 口述靠右 Option + 豆包开始；这里只在口述中给一个“结束”按钮
  $("rec").textContent = "⏹ 结束口述";
  if (d.recId && !speech.id) speech.start(d.recId);
  if (!d.recId && speech.id) speech.stop();
  if (d.showCard) setTab("video");
  else if (d.tab) setTab(d.tab);
  if (keyChanged || d.showCard) render().then(() => d.showCard && showCard(d.showCard));
  if (tab === "course" && (keyChanged || d.tab || d.course)) renderCourse();
});
// 点了页面右上角小面板的“看详情”：只定位最新卡片，保留列表的紧凑视图
function alignCard(el) {
  const header = document.querySelector("header");
  el.style.scrollMarginTop = (getComputedStyle(header).position === "sticky" ? header.offsetHeight : 0) + 10 + "px";
  el.scrollIntoView({ block: "start" });
}
function showCard(id) {
  const el = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
  if (!el) return;
  alignCard(el);
  el.classList.add("hl"); setTimeout(() => el.classList.remove("hl"), 1800);
}
chrome.storage.onChanged.addListener(changes => {
  if (tab === "course" && Object.keys(changes).some(k => k.startsWith("kn:") || k.startsWith("ann:"))) renderCourseSoon();
  const c = changes["ann:" + state.videoKey];
  if (!c) return;
  const busy = new Set((c.oldValue || []).filter(a => ["pending", "queued", "processing"].includes(a.status)).map(a => a.id));
  const ready = (c.newValue || []).filter(a => busy.has(a.id) && a.status === "done" && a.card);
  const key = state.videoKey;
  render().then(() => {
    if (!ready.length || document.hidden || key !== state.videoKey) return;
    const top = document.querySelector("header").getBoundingClientRect().bottom;
    const targets = new Set();
    for (const a of ready) {
      const card = document.querySelector(`.card[data-id="${CSS.escape(a.id)}"]`);
      const box = card?.getBoundingClientRect();
      // 卡片在屏幕外时只提示页签，避免打断正在读的内容。
      targets.add(box && box.bottom > top && box.top < innerHeight ? card : $("tab-video"));
    }
    for (const target of targets) {
      const glow = { boxShadow: "inset 0 0 0 2px #0a84ff", backgroundColor: "#edf6ff" };
      target.animate([{}, { ...glow, offset: .18 }, { ...glow, offset: .52 }, {}],
        { duration: 1600, easing: "ease-in-out", id: "va-card-ready" });
    }
  });
  flush();
});

// ---------- 卡片 ----------
// 卡片两层：正面 30 秒读完（结论、老师原话、一个要点），其余放进“展开”。字段分层由 agent.js 的 card.layout 给出
const DEFAULT_LAYOUT = { front: ["title", "answer", "teacher", "key_points"],
  fold: ["question", "detail", "why", "analogy", "terms", "example", "pitfalls", "check", "check_answer"] };
const toSec = s => s.split(":").map(Number).reduce((x, y) => x * 60 + y, 0);
// “[03:20] 老师说的话” → 时间可以点，跳过去
const withTimes = s => esc(s).replace(/\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g, (_, t) => `<span class="tjump" data-t="${toSec(t)}">[${t}]</span>`);
function fieldHTML(f, c) {
  const v = c[f];
  const list = Array.isArray(v) ? v.filter(Boolean) : null;
  if (list ? !list.length : !String(v || "").trim()) return "";
  switch (f) {
    case "title": return "";
    case "answer": return `<div class="ai-a">${esc(v)}</div>`;
    case "teacher": return `<div class="ai-s ai-teacher"><b>老师原话：</b>${withTimes(v)}</div>`;
    case "key_points": return `<ul>${list.map(k => `<li>${esc(k)}</li>`).join("")}</ul>`;
    case "question": return `<div class="ai-q">你想问：${esc(v)}</div>`;
    case "detail": return `<div class="ai-s">${esc(v)}</div>`;
    case "why": return `<div class="ai-s"><b>为什么</b>${esc(v)}</div>`;
    case "place": return `<div class="ai-s ai-place"><b>知识位置</b>${esc(v)}</div>`;
    case "analogy": return `<div class="ai-s"><b>打个比方：</b>${esc(v)}</div>`;
    case "example": return `<div class="ai-s"><b>例题：</b><div class="ex">${esc(v)}</div></div>`;
    case "terms": return `<div class="ai-s"><b>术语：</b>${list.filter(t => t && t.term).map(t => `${esc(t.term)}：${esc(t.explain || "")}`).join("；")}</div>`;
    case "pitfalls": return `<div class="ai-s"><b>容易错：</b>${list.map(esc).join("；")}</div>`;
    case "check": return `<div class="ai-s"><b>自测：</b>${esc(v)}</div>`;
    case "check_answer": return `<details class="ans"><summary>看答案</summary>${esc(v)}</details>`;
    case "links": return `<div class="ai-s"><b>和前面的联系：</b>${list.filter(l => l && l.id).map(l => `<span class="link" data-id="${esc(l.id)}">↗</span>${esc(l.why || "")}`).join("；")}</div>`;
    default: return typeof v === "string" ? `<div class="ai-s">${esc(v)}</div>` : "";
  }
}
function cardHTML(a) {
  const c = a.card;
  if (a.status === "nokey") {
    return `<div class="ai"><button class="generate">生成学习卡片</button></div>`;
  }
  if (a.status === "failed" || a.status === "offline") {
    return `<div class="ai err">${esc(STATUS_TEXT[a.status])}：${esc(a.error || "")} <button class="retry">重试</button></div>`;
  }
  if (!c) return a.status === "queued" || a.status === "processing" ? `<div class="ai wait">${STATUS_TEXT[a.status]}</div>` : "";
  const redo = a.status === "queued" || a.status === "processing" ? `<div class="wait">你改了文字，正在重新生成…</div>` : "";
  const layout = c.layout && Array.isArray(c.layout.front) ? c.layout : DEFAULT_LAYOUT;
  const front = layout.front.map(f => fieldHTML(f, c)).join("");
  const fold = [...(layout.fold || []), "links"].filter(f => !layout.front.includes(f)).map(f => fieldHTML(f, c)).join("");
  const preview = c.answer || c.why || c.key_points?.[0] || c.detail || a.voice?.transcript || "查看讲解";
  return `<details class="more">
    <summary>
      <span class="ai-t">${esc(c.title || "学习卡片")}</span>
      <span class="preview">${esc(preview)}</span>
      ${a.frame || a.shot ? `<img class="thumb" data-shot="${esc(a.id)}" alt="">` : ""}
    </summary>
    <div class="ai">${redo}${front}${fold}
      <div class="ai-f"><button class="collapse">收起讲解</button><button class="retry"><svg viewBox="0 0 24 24"><path d="M4 11a8 8 0 1 1 2 7M4 5v6h6"/></svg>重新生成</button></div>
    </div>
  </details>`;
}

async function jumpToAnn(id) {
  const items = await load();
  const a = items.find(x => x.id === id);
  if (a) send({ type: "jump", t: a.start });
}

// 发给本机后台（后台在 background.js 里发，这里只是触发）
function resubmit(id, force) {
  return chrome.runtime.sendMessage({ target: "background", type: "submit", key: state.videoKey, id, force: !!force });
}
const resubmitTimers = {};
function resubmitLater(id) {
  clearTimeout(resubmitTimers[id]);
  resubmitTimers[id] = setTimeout(() => resubmit(id), 2000); // 停手 2 秒再发，免得边打字边重做
}

// 有标注在排队或生成中时，每 3 秒问一次后台
async function poll() {
  const llm = (await chrome.storage.local.get("llm")).llm || {};
  if (llm.mode !== "local") return; // 默认模式下插件自己生成，不用问本机后台
  const items = await load();
  if (!items.some(a => a.status === "queued" || a.status === "processing")) return;
  let res;
  try { res = await (await fetch(`${CARD_SERVER}/videos/${encodeURIComponent(state.videoKey)}/cards`)).json(); }
  catch (e) { return; }
  const byId = Object.fromEntries((res.items || []).map(x => [x.id, x]));
  const changed = items.map(a => byId[a.id]).filter((s, i) => s && (s.status !== items[i].status
    || (s.card && JSON.stringify(s.card) !== JSON.stringify(items[i].card)) || s.error !== (items[i].error || null)));
  if (changed.length) await chrome.runtime.sendMessage({ target: "background", type: "ann-sync", key: state.videoKey, items: changed });
}
setInterval(poll, 3000);

// 改完文字存回标注
async function saveTranscript(id, text, el, source = "browser") {
  // browser = Chrome 识别，ime = 输入法，edited = 你改过。写存储统一交给后台排队，免得和卡片结果互相覆盖
  const r = await chrome.runtime.sendMessage({ target: "background", type: "ann-transcript", key: state.videoKey, id, text,
    source: el ? "edited" : source }).catch(() => null);
  if (!r || !r.ok) return false;
  resubmitLater(id); // 文字变了，让后台重新生成这张卡片
  if (el) {
    const tip = el.querySelector(".saved") || el.querySelector(".head").appendChild(Object.assign(document.createElement("span"), { className: "saved" }));
    tip.textContent = "已保存";
    stat("note_edit", { id });
    setTimeout(() => tip.textContent = "", 1200);
  }
  return true;
}

// 实时转文字：识别在 offscreen 页里跑，这里只显示
let liveId = null;
chrome.runtime.onMessage.addListener(msg => {
  if (msg.target !== "panel" || msg.type !== "live" || msg.id !== liveId) return;
  $("live-text").innerHTML = esc(msg.final || "") + (msg.interim ? `<i>${esc(msg.interim)}</i>` : "")
    + (msg.error ? `<i>（实时转文字出错：${esc(msg.error)}）</i>` : "") || "<i>说吧，我在听…</i>";
});
let stt = "chrome";
chrome.storage.local.get("settings").then(r => { stt = (r.settings || {}).stt || "chrome"; $("stt").value = stt; });
$("stt").onchange = async () => { // 合并写入：settings 里还有停顿秒数、补听开关
  stt = $("stt").value;
  const cur = (await chrome.storage.local.get("settings")).settings || {};
  chrome.storage.local.set({ settings: { ...cur, stt } });
};

let pending = null; // 输入法模式：说完后等标注存好，再把文本框里的字写进去
async function flush() {
  const p = pending;
  if (!p) return;
  if (!p.text) { pending = null; return; }
  if (await saveTranscript(p.id, p.text, null, "ime")) pending = null;
}
const speech = {
  get id() { return liveId; },
  start(id) {
    liveId = id; $("live").hidden = false;
    const ime = stt === "ime";
    if (ime) { $("live").hidden = true; return; } // 输入法模式的输入框在视频页上，这里不用显示
    $("live-h").textContent = ime ? "🎙 口述中：使用你的语音输入法" : "🎙 正在听你说…";
    $("live-text").hidden = ime; $("live-input").hidden = !ime;
    $("live-text").innerHTML = "<i>说吧，我在听…</i>";
    if (ime) { $("live-input").value = ""; $("live-input").focus(); }
  },
  stop() {
    const id = liveId, ime = stt === "ime";
    liveId = null;
    $("live").hidden = true;
    return; // 文字由页面上的输入框直接存进标注
    // 给输入法一点时间把最后几个字吐完
    setTimeout(() => {
      pending = { id, text: $("live-input").value.trim() };
      $("live").hidden = true;
      flush();
    }, 800);
  },
};
// 光标在右侧栏里时（比如输入法模式），Esc 也能结束口述
window.addEventListener("keydown", e => {
  if (e.key === "Escape" && liveId) send({ type: "toggle-record" });

}, true);
// 在侧栏里点完（不是在改文字）：焦点还给视频页，小面板变回“待命”，豆包才能接着打字
window.addEventListener("mouseup", e => {
  const t = e.target;
  if (t.closest && t.closest(".edit, .note, input, textarea, select, [contenteditable=''], [contenteditable='true']")) return;
  if (getSelection().toString()) return; // 在选字复制，别打断
  setTimeout(() => send({ type: "focus-page" }), 0);
});
// 侧栏只传操作，编辑文字时不向视频页转发按键。
const resetShortcut = VAKey.bind({
  trigger: () => VAKey.triggerKey,
  active: e => !e.target.closest("textarea,input,select,[contenteditable],[role=textbox]"),
  begin() {}, cancel() {}, ime: () => stt === "ime",
  speak: () => send({ type: "speak-key" }),
  mark: index => send({ type: "quick-mark", index, key: state.videoKey }),
});
chrome.storage.onChanged.addListener(ch => { if (ch.settings) resetShortcut(); });
// ---------- 课程知识表（第二个标签页）：只读 agent.js 写的 kn:<课程> ----------
let tab = "video", pickedCourse = null, courseTimer = null;
function setTab(t) {
  tab = t === "course" ? "course" : "video";
  $("tab-video").classList.toggle("on", tab === "video");
  $("tab-course").classList.toggle("on", tab === "course");
  $("list").hidden = tab !== "video";
  $("course").hidden = tab !== "course";
}
$("tab-video").onclick = () => { setTab("video"); render(); };
$("tab-course").onclick = () => { setTab("course"); renderCourse(); };
$("course-pick").onchange = () => { pickedCourse = $("course-pick").value; renderCourse(); };
const courseIdOf = a => self.CardAgent?.courseIdOf ? CardAgent.courseIdOf(a)
  : String((a.course || {}).id || (a.video || {}).bvid || (a.video || {}).key || "").replace(/[^\w\-\u4e00-\u9fa5]/g, "_").slice(0, 80);
function renderCourseSoon() { clearTimeout(courseTimer); courseTimer = setTimeout(renderCourse, 300); }
const seasonLookups = new Map();
async function updateCourseLink(id, course, anns) {
  const row = $("course-link-row"), link = $("course-link");
  row.dataset.course = id || "";
  row.hidden = true;
  link.removeAttribute("href");
  if (!id) return;
  const ann = anns.find(a => courseIdOf(a) === id && a.video?.bvid);
  const current = state.course?.id === id ? state.course : null;
  const c = { ...(ann?.course || {}), ...(course || {}), ...(current || {}), id };
  const v = ann?.video || (current ? { bvid: state.bvid } : null);
  const show = dest => {
    if (row.dataset.course !== id || !dest) return;
    link.href = dest.url;
    link.textContent = dest.label;
    row.hidden = false;
  };
  show(CourseView.coursePageUrl(c, v));
  if (!/^season_\d+$/.test(id) || c.mid || !v?.bvid) return;
  // 旧标注可能没有 UP 主 UID，点击前先补查合集信息。
  if (!seasonLookups.has(v.bvid)) {
    seasonLookups.set(v.bvid, fetch("https://api.bilibili.com/x/web-interface/view?bvid=" + encodeURIComponent(v.bvid))
      .then(r => r.json()).then(j => j.data || null).catch(() => null));
  }
  const data = await seasonLookups.get(v.bvid);
  if (String(data?.ugc_season?.id) !== id.slice(7)) return;
  show(CourseView.coursePageUrl({ ...c, mid: data.ugc_season.mid || data.owner?.mid }, v));
}
async function renderCourse() {
  // 只读标注和知识表（截图、字幕、统计都不读）
  const keys = chrome.storage.local.getKeys ? (await chrome.storage.local.getKeys()).filter(k => k.startsWith("ann:") || k.startsWith("kn:")) : null;
  const all = await chrome.storage.local.get(keys);
  const anns = Object.entries(all).filter(([k, v]) => k.startsWith("ann:") && Array.isArray(v)).flatMap(([, v]) => v).filter(a => a && a.id);
  const courses = Object.entries(all).filter(([k, v]) => k.startsWith("kn:") && v && v.items)
    .map(([k, v]) => ({ id: k.slice(3), title: (v.course || {}).title || k.slice(3), updated_at: v.updated_at || "" }));
  // 当前视频属于哪门课：页面告诉的课程信息，没有就看这个视频的标注
  const here = state.course || state.bvid ? courseIdOf({ course: state.course || {}, video: { bvid: state.bvid, key: state.videoKey } })
    : (anns.find(a => (a.video || {}).key === state.videoKey) && courseIdOf(anns.find(a => (a.video || {}).key === state.videoKey)));
  if (here && !courses.some(c => c.id === here)) courses.unshift({ id: here, title: (state.course || {}).title || state.title || here, updated_at: "" });
  courses.sort((a, b) => (b.id === here) - (a.id === here) || String(b.updated_at).localeCompare(String(a.updated_at)));
  const id = courses.some(c => c.id === pickedCourse) ? pickedCourse : (here || (courses[0] || {}).id);
  const pick = $("course-pick");
  pick.hidden = courses.length < 2;
  pick.innerHTML = courses.map(c => `<option value="${esc(c.id)}">${esc(c.title)}${c.id === here ? "（当前视频）" : ""}</option>`).join("");
  if (id) pick.value = id;
  const body = $("course-body");
  updateCourseLink(id, (all["kn:" + id] || {}).course, anns);
  if (!id) { body.innerHTML = CourseView.viewHTML(CourseView.buildCourseView(null, [])); return; }
  const view = CourseView.buildCourseView(all["kn:" + id], anns);
  // 重画时保留各分组的展开/收起（同一门课）
  const was = body.dataset.course === id ? Object.fromEntries([...body.querySelectorAll("details.ksec")].map(d => [d.dataset.k, d.open])) : {};
  body.innerHTML = CourseView.viewHTML(view);
  body.querySelectorAll("details.ksec").forEach(d => { if (d.dataset.k in was) d.open = was[d.dataset.k]; });
  body.dataset.course = id;
  const byId = Object.fromEntries(anns.map(a => [a.id, a]));
  body.querySelectorAll(".src[data-ann]").forEach(el => el.onclick = () => openSource(byId[el.dataset.ann]));
}
// 点知识点的出处：同一个视频就直接跳；别的视频（另一 P、合集里另一集）就让页面打开那个视频再跳
function openSource(a) {
  if (!a) return;
  const v = a.video || {};
  if (!v.key || v.key === state.videoKey) return send({ type: "jump", t: a.start });
  if (v.url) send({ type: "open-video", url: v.url, key: v.key, t: a.start });
}

send({ type: "ready" });
