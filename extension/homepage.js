// B站非播放页面显示已标注的视频，并提供按时间跳转的入口。
(() => {
  const isPlaybackPage = () => /^\/(?:video|list)\//.test(location.pathname) ||
    /^\/(?:bangumi|cheese|medialist)\/play\//.test(location.pathname);
  const host = document.createElement("div");
  host.id = "va-home";
  host.hidden = isPlaybackPage();
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
    :host { position:fixed; right:20px; top:100px; z-index:2147483000; font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; color:#222; }
    * { box-sizing:border-box } button,a { font:inherit; cursor:pointer }
    .box { width:min(340px,85vw); background:white; border:1px solid #ddd; border-radius:12px; box-shadow:0 4px 20px #0002; overflow:hidden }
    header { display:flex; justify-content:space-between; align-items:center; padding:10px 12px; background:#f5f8fa; font-weight:600; cursor:grab; touch-action:none; user-select:none }
    header.dragging { cursor:grabbing }
    button { border:0; border-radius:6px; background:#e8f3fa; color:#12628b; padding:3px 9px }
    .list { max-height:55vh; overflow:auto; padding:4px 12px 10px }
    section { padding:9px 0; border-bottom:1px solid #eee }
    a { color:#1677a4; text-decoration:none; overflow-wrap:anywhere }
    a:hover { text-decoration:underline }
    .title { font-weight:600 }
    .course-head { display:flex; align-items:start; justify-content:space-between; gap:8px }
    .search { width:calc(100% - 24px); margin:8px 12px 0; padding:6px 8px; border:1px solid #ddd; border-radius:6px; font:inherit }
    .tools { padding:6px 12px 0 }
    .merge-box { padding:10px; margin:6px 0; border:1px solid #ccc; border-radius:8px; background:#fafafa }
    .merge-box label { display:block; padding:4px 0 }
    .video { margin:8px 0 0 6px }
    .note { display:block; padding:3px 0 3px 8px; font-size:12px }
    .empty { color:#666; padding:12px 0 }
    [hidden] { display:none !important }
  </style><div class="box"><header><span>口述标注 · 视频记录</span><button type="button" aria-expanded="true">收起</button></header><input class="search" type="search" placeholder="搜索课程或视频" aria-label="搜索课程或视频"><div class="tools"><button class="organize">整理同学科</button></div><div class="list"></div></div>`;
  const list = root.querySelector(".list");
  const button = root.querySelector("header button");
  const search = root.querySelector(".search");
  const organize = root.querySelector(".organize");
  const header = root.querySelector("header");
  const POSITION_KEY = "va-home-position";
  let drag = null, moved = false;
  function place(x, y) {
    const rect = host.getBoundingClientRect();
    const left = Math.max(0, Math.min(x, Math.max(0, innerWidth - rect.width)));
    const top = Math.max(0, Math.min(y, Math.max(0, innerHeight - header.getBoundingClientRect().height)));
    Object.assign(host.style, { left: left + "px", top: top + "px", right: "auto" });
    return { x: left, y: top };
  }
  header.addEventListener("pointerdown", e => {
    if (e.button !== 0 || e.target.closest("button, a, input")) return;
    const r = host.getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: r.left, top: r.top };
    moved = false;
    header.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  header.addEventListener("pointermove", e => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true; header.classList.add("dragging");
    drag.position = place(drag.left + dx, drag.top + dy);
  });
  function endDrag(e) {
    if (!drag || drag.id !== e.pointerId) return;
    if (moved && drag.position) chrome.storage.local.set({ [POSITION_KEY]: drag.position }).catch(() => {});
    drag = null; moved = false; header.classList.remove("dragging");
  }
  header.addEventListener("pointerup", endDrag);
  header.addEventListener("pointercancel", endDrag);
  header.addEventListener("lostpointercapture", endDrag);
  window.addEventListener("resize", () => {
    if (!host.isConnected || host.hidden) return;
    const r = host.getBoundingClientRect(); place(r.left, r.top);
  });
  button.onclick = () => {
    list.hidden = !list.hidden;
    search.hidden = list.hidden;
    root.querySelector(".tools").hidden = list.hidden;
    button.textContent = list.hidden ? "展开" : "收起";
    button.setAttribute("aria-expanded", String(!list.hidden));
  };
  const fmt = t => {
    const n = Math.max(0, Math.floor(Number(t) || 0));
    return String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
  };
  function videoURL(key, items) {
    const video = items.find(a => a?.video?.bvid || a?.video?.url)?.video || {};
    const match = String(video.bvid || key).match(/^(BV[a-zA-Z0-9]+)/);
    if (!match) return null;
    const p = Number(video.p || String(key).match(/_p(\d+)$/)?.[1] || 1);
    const url = new URL("https://www.bilibili.com/video/" + match[1]);
    if (Number.isInteger(p) && p > 1) url.searchParams.set("p", String(p));
    return url;
  }
  function link(text, url, key, time) {
    const a = document.createElement("a");
    a.textContent = text;
    const target = new URL(url);
    if (time != null) target.searchParams.set("va_jump", JSON.stringify({ key, t: time }));
    a.href = target.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }
  search.addEventListener("input", () => render().catch(() => {}));
  let revision = 0;
  function showMerge(courses) {
    list.querySelector(".merge-box")?.remove();
    const box = document.createElement("div"); box.className = "merge-box";
    list.prepend(box);
    const groups = new Map();
    for (const c of courses.values()) {
      const subject = CourseClassifier.subjectFromTitle(c.title);
      if (!subject) continue;
      if (!groups.has(subject.title)) groups.set(subject.title, []);
      groups.get(subject.title).push(c);
    }
    let found = false;
    for (const [subject, rows] of groups) {
      if (rows.length < 2) continue;
      found = true;
      const heading = document.createElement("strong"); heading.textContent = "合并到「" + subject + "」"; box.append(heading);
      const checks = [];
      for (const c of rows) {
        const label = document.createElement("label"), input = document.createElement("input");
        input.type = "checkbox"; input.checked = true; checks.push([input, c.id]);
        label.append(input, document.createTextNode(" " + c.title)); box.append(label);
      }
      const save = document.createElement("button"); save.textContent = "确认合并所选";
      save.onclick = async () => {
        const ids = checks.filter(([input]) => input.checked).map(([, id]) => id);
        if (!ids.length) return;
        save.disabled = true; save.textContent = "合并中…";
        try {
          const res = await chrome.runtime.sendMessage({ target: "background", type: "merge-subject", ids, subject });
          if (!res?.ok) throw new Error(res?.error || "合并失败");
          await render();
        } catch (e) { save.textContent = e.message || "合并失败"; save.disabled = false; }
      };
      box.append(save);
    }
    if (!found) box.textContent = "没有找到标题学科相同的记录。";
    const close = document.createElement("button"); close.textContent = "关闭"; close.onclick = () => box.remove(); box.append(close);
  }
  async function render() {
    const rev = ++revision;
    const keys = chrome.storage.local.getKeys
      ? (await chrome.storage.local.getKeys()).filter(k => k.startsWith("ann:")) : null;
    const data = await chrome.storage.local.get(keys || null);
    if (rev !== revision) return;
    const rows = Object.entries(data).filter(([k, v]) => k.startsWith("ann:") && Array.isArray(v) && v.length)
      .map(([k, items]) => ({ key: k.slice(4), items: items.filter(a => a && typeof a === "object") }))
      .filter(r => r.items.length)
      .map(r => ({ ...r, url: videoURL(r.key, r.items), date: Math.max(...r.items.map(a => Date.parse(a.created_at) || 0)) }))
      .filter(r => r.url).sort((a, b) => b.date - a.date);
    list.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "empty"; empty.textContent = "还没有可跳转的 B站视频标注。"; list.append(empty); return;
    }
    const courses = new Map();
    for (const r of rows) {
      for (const item of r.items) {
        const id = item.course?.id || item.video?.bvid || r.key;
        if (!courses.has(id)) courses.set(id, { id, title: item.course?.title || item.video?.title || r.key, videos: new Map() });
        const c = courses.get(id);
        if (!c.videos.has(r.key)) c.videos.set(r.key, { ...r, items: [] });
        c.videos.get(r.key).items.push(item);
      }
    }
    organize.onclick = () => showMerge(courses);
    const query = search.value.trim().toLowerCase();
    let shown = 0;
    for (const c of courses.values()) {
      if (query && !c.title.toLowerCase().includes(query) &&
          ![...c.videos.values()].some(v => v.items.some(a => String(a.video?.title || "").toLowerCase().includes(query)))) continue;
      shown++;
      const section = document.createElement("section");
      const head = document.createElement("div");
      head.className = "course-head";
      const title = document.createElement("strong");
      title.textContent = c.title;
      head.append(title); section.append(head);
      for (const r of c.videos.values()) {
        const video = document.createElement("div"); video.className = "video";
        const title = r.items.find(a => a.video?.title)?.video.title || r.key;
        video.append(link(title + " · " + r.items.length + " 条", r.url, r.key));
        for (const item of [...r.items].sort((a, b) => (a.start || 0) - (b.start || 0))) {
          const t = Math.max(0, Number(item.start) || 0);
          const url = new URL(r.url);
          url.searchParams.set("t", String(Math.max(0, Math.floor(t - 3))));
          const label = item.card?.title || item.voice?.transcript || "口述标注";
          const a = link(fmt(t) + " · " + String(label).slice(0, 55), url, r.key, t);
          a.className = "note"; video.append(a);
        }
        section.append(video);
      }
      list.append(section);
    }
    if (!shown) {
      const empty = document.createElement("div"); empty.className = "empty";
      empty.textContent = "没有找到匹配的课程。"; list.append(empty);
    }
  }
  document.body.append(host);
  function showRecords() {
    chrome.storage.local.get(POSITION_KEY).then(data => {
      const p = data[POSITION_KEY];
      if (!host.hidden && !drag && p && Number.isFinite(p.x) && Number.isFinite(p.y)) place(p.x, p.y);
    }).catch(() => {});
    render().catch(() => { list.textContent = "读取标注失败，请刷新页面重试。"; });
  }
  if (!host.hidden) showRecords();
  chrome.storage.onChanged.addListener(changes => {
    if (!host.hidden && Object.keys(changes).some(k => k.startsWith("ann:"))) render().catch(() => {});
  });
  // B站站内导航可能不重新加载脚本，跟随页面类型切换显示。
  setInterval(() => {
    const hidden = isPlaybackPage();
    if (host.hidden === hidden) return;
    host.hidden = hidden;
    if (!hidden) showRecords();
  }, 500);
})();
