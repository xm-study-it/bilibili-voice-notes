// 口述标注 · B站视频页。口述时暂停，保存后恢复原播放状态。
// 支持 Chrome 语音识别、输入法和手动打字。Alt+L 标注列表，Alt+B 跳回原位置。
(() => {
  // 安装时的补注入可能与 manifest 同时执行。同一有效扩展上下文只绑定一次。
  if (globalThis.vaActiveRuntime?.id) return;
  globalThis.vaActiveRuntime = chrome.runtime;
  const RATE_DURING = 0; // 口述时暂停
  const LOOK_BACK = 3;       // 跳到标注时往前多留几秒
  const CTX_BEFORE = 30, CTX_AFTER = 10; // 标注前后取多少秒字幕
  const PANEL_ORIGIN = new URL(chrome.runtime.getURL("")).origin;
  const draftPrefix = chrome.runtime.sendMessage({ target: "drafts" }).catch(() => null);
  const GEN = Math.random().toString(36).slice(2);
  const takeover = !!document.documentElement.dataset.vaGen; // 插件刷新后被重新注入：页面上还有旧版本留下的东西
  document.documentElement.dataset.vaGen = GEN;
  if (takeover) document.querySelectorAll("#va-ime, #va-panel, #va-toast, #va-mini, #va-typing, #va-panel-resize").forEach(el => el.remove());

  let recording = null;   // { id, start, rate, volume, frame, micOk }
  let typing = null;      // 手动输入标注时的视频与编辑框
  let returnPoint = null; // 跳到标注前看到的位置（秒）
  let meta = null;        // 当前视频的信息：{ key, bvid, cid, p, title, duration }
  let metaKey = null;
  let subtitleJob = null; // Promise<{status, lan, lines}>
  let panel = null, panelReady = false, panelHandles = null, panelResize = null;
  let dockActive = false, dockResizeFrame = 0;
  let wasWideDock = false, autoWidePanel = false;
  document.documentElement.classList.remove("va-wide-dock");
  document.documentElement.style.removeProperty("--va-dock-width");
  // 小面板 / 侧栏的位置和大小（见下面“可拖动、可拉伸”一节）；放在最前面，免得启动时还没声明就被用到
  const LAYOUT_KEY = "layout";
  const LIM = { mini: { minW: 244, maxW: 640, minH: 110, maxH: 600 }, panel: { minW: 320, maxW: 1000, minH: 300, maxH: 5000 } };
  let layout = {}, justDragged = false, drag = null;

  // ---------- 工具 ----------
  const fmt = t => {
    t = Math.max(0, Math.floor(t || 0));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const p = n => String(n).padStart(2, "0");
    return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
  };
  const video = () => document.querySelector("#bilibili-player video") || document.querySelector("video");
  const host = () => document.fullscreenElement || document.body;

  // 以前是左下角浮起来的提示条；现在所有提示都写进右上角小面板的状态行（见 paintMini）
  let miniMsg = null, miniMsgTimer = null;
  function toast(text, ms = 2500) {
    miniMsg = text;
    clearTimeout(miniMsgTimer);
    if (ms) miniMsgTimer = setTimeout(() => { miniMsg = null; paintMini(); }, ms);
    paintMini();
  }

  // ---------- 当前是哪个视频（BV 号 + 分 P） ----------
  function currentKey() {
    const u = new URL(location.href);
    const m = u.pathname.match(/\/video\/(BV\w+)/);
    const bvid = m ? m[1] : u.searchParams.get("bvid");
    if (bvid) return { key: `${bvid}_p${u.searchParams.get("p") || 1}`, bvid, p: Number(u.searchParams.get("p") || 1) };
    const ep = u.pathname.match(/\/bangumi\/play\/(\w+)/);
    return { key: ep ? ep[1] : u.pathname, bvid: null, p: 1 };
  }

  async function getJSON(url) {
    const r = await fetch(url, { credentials: "include" });
    return r.json();
  }

  async function loadMeta() {
    const k = currentKey();
    if (meta && meta.key === k.key) return meta;
    const m = { ...k, cid: null, title: document.title.replace(/_哔哩哔哩.*$/, ""), duration: video()?.duration || null };
    if (k.bvid) {
      try {
        const j = await getJSON(`https://api.bilibili.com/x/web-interface/view?bvid=${k.bvid}`);
        const page = (j.data?.pages || []).find(x => x.page === k.p) || j.data?.pages?.[0];
        if (page) {
          m.cid = page.cid;
          m.duration = page.duration;
          m.title = j.data.title + (j.data.pages.length > 1 ? ` / P${page.page} ${page.part}` : "");
          // 哪门课：优先用B站合集，其次多 P 视频本身就是一门课
          const season = j.data.ugc_season;
          m.course = season
            ? { id: "season_" + season.id, title: season.title, source: "bilibili-season",
                mid: season.mid || j.data.owner?.mid || null }
            : { id: k.bvid, title: j.data.title, source: j.data.pages.length > 1 ? "bilibili-multipart" : "bilibili-video" };
          // UP 主和分区：导出时按学科归并课程要用（不同 UP 主讲的同一门课进同一个文件夹）
          m.course.uploader = j.data.owner?.name || null;
          m.course.tname = j.data.tname || null;
          m.description = String(j.data.desc || "").slice(0, 800);
          m.uploader = j.data.owner?.name || "";
          m.part = page.part || "";
        }
      } catch (e) { console.warn("[口述标注] 读视频信息失败", e); }
    }
    if (currentKey().key === k.key) meta = m;
    return m;
  }

  // ---------- B站字幕：用你自己的登录状态读，核对 cid ----------
  // 已知问题：B站播放器接口偶尔会返回别的视频的 AI 字幕，所以要核对返回的 cid/bvid，
  // 并检查字幕最后一句不超过视频时长。
  async function fetchSubtitles(m) {
    if (!m.bvid || !m.cid) return { status: "unsupported", lines: [] };
    let data = null;
    for (const api of ["x/player/wbi/v2", "x/player/v2"]) {
      try {
        const j = await getJSON(`https://api.bilibili.com/${api}?bvid=${m.bvid}&cid=${m.cid}`);
        if (j.code === 0 && j.data) { data = j.data; break; }
      } catch (e) { /* 换下一个接口 */ }
    }
    if (!data) return { status: "error", lines: [] };
    if ((data.cid && data.cid !== m.cid) || (data.bvid && data.bvid !== m.bvid)) {
      return { status: "mismatch", detail: `接口返回 cid=${data.cid}，当前视频 cid=${m.cid}`, lines: [] };
    }
    const subs = data.subtitle?.subtitles || [];
    if (!subs.length) return { status: data.need_login_subtitle ? "need-login" : "none", lines: [] };
    const pick = subs.find(s => s.lan === "zh-CN") || subs.find(s => s.lan === "ai-zh") || subs[0];
    if (!pick.subtitle_url) return { status: "need-login", lines: [] };
    const url = pick.subtitle_url.startsWith("//") ? "https:" + pick.subtitle_url : pick.subtitle_url;
    let body;
    try { body = (await (await fetch(url)).json()).body || []; }
    catch (e) { return { status: "error", detail: String(e), lines: [] }; }
    const last = body.length ? body[body.length - 1].to : 0;
    if (m.duration && last > m.duration + 5) {
      return { status: "mismatch", detail: `字幕长 ${fmt(last)}，视频只有 ${fmt(m.duration)}`, lines: [] };
    }
    return {
      status: "ok", lan: pick.lan, lanName: pick.lan_doc, cid: m.cid,
      lines: body.map(b => ({ from: b.from, to: b.to, text: b.content })),
    };
  }
  function subtitles() {
    const k = currentKey().key;
    if (!subtitleJob || subtitleJob.key !== k) {
      const p = loadMeta().then(fetchSubtitles).catch(e => ({ status: "error", detail: String(e), lines: [] }));
      subtitleJob = { key: k, p };
      p.then(s => {
        if (currentKey().key === k) pushState({ subtitleStatus: s.status, subtitleDetail: s.detail || s.lanName || "" });
        // 整份字幕交给后台，Agent 生成卡片时可以自己查
        if (s.status === "ok") chrome.runtime.sendMessage({ target: "background", type: "subtitles", key: k, lines: s.lines }).catch(() => {});
      });
    }
    return subtitleJob.p;
  }

  // ---------- 截帧 ----------
  function captureFrame(v) {
    try {
      const w = Math.min(960, v.videoWidth || 960);
      const h = Math.round(w * (v.videoHeight || 540) / (v.videoWidth || 960));
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(v, 0, 0, w, h);
      return c.toDataURL("image/jpeg", 0.75);
    } catch (e) {
      console.warn("[口述标注] 截帧失败（跨域或加密视频）", e);
      return null;
    }
  }

  // ---------- 口述前后的画面（给卡片 Agent 的 get_frames 用） ----------
  // 视频播放时在内存里留最近 40 秒的画面：每秒看一眼 16×9 的灰度小图，画面变了（翻页）就截一帧，
  // 没变也每 3 秒截一帧。暂停、页面在后台时不截。存标注时取 [开口前 30 秒, 说完] 去重后最多 12 张。
  const FB = { keep: 40, every: 3, w: 480, q: 0.6, changed: 12, same: 4, max: 12, before: 30 };
  const frameBuf = []; // [{ t, data, sig }]
  let frameKey = null;
  let sigCtx = null, fbCanvas = null;
  function sigOf(v) {
    if (!sigCtx) { const c = document.createElement("canvas"); c.width = 16; c.height = 9; sigCtx = c.getContext("2d", { willReadFrequently: true }); }
    sigCtx.drawImage(v, 0, 0, 16, 9);
    const d = sigCtx.getImageData(0, 0, 16, 9).data, g = new Uint8Array(144);
    for (let i = 0; i < 144; i++) g[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
    return g;
  }
  const sigDiff = (a, b) => { if (!a || !b) return 255; let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
  function frameTick() {
    const key = currentKey().key;
    if (frameKey !== key) { frameBuf.length = 0; frameKey = key; }
    const v = video();
    if (!v || v.paused || v.readyState < 2 || document.hidden || !v.videoWidth) return;
    const t = v.currentTime;
    // 拖进度条、倒回补听以后：不在 [t-40, t+2] 里的旧帧扔掉
    for (let i = frameBuf.length - 1; i >= 0; i--) if (frameBuf[i].t < t - FB.keep || frameBuf[i].t > t + 2) frameBuf.splice(i, 1);
    let sig;
    try { sig = sigOf(v); } catch (_) { return; } // 跨域或加密视频读不了画面
    const near = frameBuf.reduce((b, f) => !b || Math.abs(f.t - t) < Math.abs(b.t - t) ? f : b, null);
    if (near && Math.abs(near.t - t) < FB.every && sigDiff(sig, near.sig) <= FB.changed) return;
    try {
      const w = Math.min(FB.w, v.videoWidth), h = Math.round(w * v.videoHeight / v.videoWidth);
      if (!fbCanvas) fbCanvas = document.createElement("canvas");
      if (fbCanvas.width !== w || fbCanvas.height !== h) { fbCanvas.width = w; fbCanvas.height = h; }
      fbCanvas.getContext("2d").drawImage(v, 0, 0, w, h);
      frameBuf.push({ t, data: fbCanvas.toDataURL("image/jpeg", FB.q), sig });
      frameBuf.sort((a, b) => a.t - b.t);
    } catch (_) { /* 截不了就算了 */ }
  }
  setInterval(frameTick, 1000);
  function framesFor(from, to) {
    const out = [];
    for (const f of frameBuf.filter(f => f.t >= from && f.t <= to + 0.5).sort((a, b) => a.t - b.t)) {
      if (out.length && sigDiff(f.sig, out[out.length - 1].sig) < FB.same) continue; // 和上一张几乎一样
      out.push(f);
    }
    let pick = out;
    if (out.length > FB.max) { // 均匀抽，头尾一定留
      pick = Array.from({ length: FB.max }, (_, i) => out[Math.round(i * (out.length - 1) / (FB.max - 1))]);
    }
    return pick.map(f => ({ t: Math.round(f.t * 10) / 10, data: f.data }));
  }

  // ---------- 存标注 ----------
  const annotationId = () => "ann_" + Date.now().toString(36) + "_" + crypto.randomUUID();
  async function saveAnnotation(a) {
    // 交给后台排队写：后台同时在往同一个数组里写卡片结果，各写各的会互相覆盖
    const r = await chrome.runtime.sendMessage({ target: "background", type: "ann-add", key: a.video.key, ann: a });
    if (!r?.ok) throw new Error(r?.error || "后台没响应");
  }

  // ---------- 口述 ----------
  const IS_MAC = /Mac/.test(navigator.platform);
  const MAX_SECONDS = 180; // 忘了结束时自动收尾
  const alive = () => { try { return !!chrome.runtime?.id; } catch (_) { return false; } };
  // 使用统计：发给后台记在本机（不上传），出错也不影响口述
  const stat = (e, d = {}) => { try { chrome.runtime.sendMessage({ target: "background", type: "stat", ev: { e, ...d } }).catch(() => {}); } catch (_) {} };
  let lastToggle = 0, tick = null;

  // 口述中不弹大提示、不开侧栏，只在右上角小面板里显示计时和已经识别出的字
  function showRecordingToast() {
    if (!recording) return;
    const secs = Math.round((Date.now() - recording.t0) / 1000);
    updatePreview();
    if (recording.micOk && !recording.liveText && secs >= 6 && recording.stt === "chrome" && !recording.box) showVoiceEditor(recording);
    if (secs >= MAX_SECONDS && (recording.micOk || !recording.micError)) stopRecord();
  }

  // 只用来“结束”：Esc、点提示条、停字自动结束、超时。不受半秒限制（刚开始就想停也要能停）
  function stopRecord() {
    if (!recording) return;
    lastToggle = 0;
    toggleRecord();
  }
  async function toggleRecord(arm, guided = false) {
    // chrome.commands 和页面里的按键监听可能同时触发：半秒内只算一次
    if (Date.now() - lastToggle < 500) return;
    lastToggle = Date.now();
    if (!alive()) { orphaned(); return; }
    try { await toggleRecordInner(arm, guided); }
    catch (e) {
      console.warn("[口述标注]", e);
      if (!alive()) orphaned();
      else if (recording) cancelRecord("口述出错，未保存：" + (e.message || e));
      else toast("⚠️ 操作失败：" + (e.message || e), 6000);
    }
  }
  function resumeAfterRecord(r) {
    const v = video();
    if (!r || !r.wasPlaying || v !== r.video || currentKey().key !== r.key || !v.paused || v.ended) return;
    try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (_) {}
  }
  function restore(r, resume = true) {
    clearInterval(tick); tick = null;
    const v = r && r.video || video();
    if (v && r && currentKey().key === r.key) { v.playbackRate = r.rate; v.volume = r.volume; }
    if (resume) resumeAfterRecord(r);
  }
  // 插件在 chrome://extensions 里刷新过以后，这个页面里的旧脚本就断线了
  // 插件刷新后：后台会把新版脚本重新注入这个页面（background.js 的 onInstalled）。
  // 扩展失效后不能再调用存储 API，所以在录音期间先写扩展私有草稿。
  function beginDraft(r) {
    const entry = { id: r.id, key: r.key, url: r.url, start: r.start, frame: r.frame || null,
      at: new Date().toISOString(), source: stt === "ime" ? "ime" : "browser" };
    let previous;
    const save = () => {
      if (!alive() || recording !== r) { clearInterval(r.draftTimer); return; }
      const text = (r.edited ? r.editor.value : entry.source === "ime" ? imeTa?.value : r.liveText)?.trim() || "";
      if (text === previous) return;
      previous = text;
      const end = currentKey().key === r.key ? r.video.currentTime : r.start;
      draftPrefix.then(prefix => {
        if (prefix && alive() && recording === r)
          return chrome.storage.local.set({ [prefix + r.id]: { ...entry, text, end, source: r.edited ? "typed" : entry.source } });
      }).catch(() => { previous = undefined; });
    };
    save();
    r.draftTimer = setInterval(save, 500);
  }
  function discardDraft(r) {
    clearInterval(r.draftTimer);
    draftPrefix.then(prefix => prefix && chrome.storage.local.remove(prefix + r.id)).catch(() => {});
  }
  let gone = false;
  function orphaned() {
    if (gone) return;
    gone = true;
    if (typing) closeTyping(false);
    const r = recording;
    recording = null;
    clearTimeout(idleTimer);
    restore(r);
    clearInterval(r?.draftTimer);
    r?.box?.remove();
    imeBox?.remove(); imeBox = imeTa = null;
    panel?.remove(); panel = null;
    panelHandles?.remove(); panelHandles = null;
    clearDockLayout();
    if (document.documentElement.dataset.vaGen !== GEN) { mini?.remove(); return; } // 新脚本已经接手
    if (mini) mini.querySelector("#va-mini-b").style.display = "none";
    toast("插件刚更新过，请刷新这个页面（" + (IS_MAC ? "⌘+R" : "Ctrl+R") + "）再用" + (r ? "。口述已中断，请检查标注列表" : ""), 6000);
  }
  setInterval(() => { if (!alive()) orphaned(); }, 1000);

  let stt = "chrome", idleMs = 3500, catchUpOn = true, debugKeys = false;
  let triggerKey = "altRight", quickPhrases = VAKey.phrases();
  const keyLabel = () => VAKey.label(triggerKey);
  const END_AFTER_TAP_MS = 1000;
  const resetTrigger = VAKey.bind({
    trigger: () => triggerKey,
    ime: () => stt === "ime",
    active: e => {
      if (!alive() || typing || !video()) return false;
      const target = e.composedPath()[0];
      return target === imeTa || (!isEditable(target) && !isEditable(deepActive()) &&
        !target.closest?.('[role="textbox"],[contenteditable="true"]'));
    },
    begin: () => {
      if (debugKeys) console.log("[口述标注] 按下", keyLabel());
      if (!recording) armFromKey();
    },
    cancel: disarm,
    mark: index => {
      if (armed && armed.key === currentKey().key) quickMark(index, armed);
    },
    speak: () => {
      if (recording) {
        if (recording.stt === "ime") endSoon(); else stopRecord();
      } else if (armed) startFromArm();
    }
  });
  window.addEventListener("keydown", e => {
    if (e.key === "Escape" && recording && !e.isComposing && e.target !== recording.editor) {
      e.stopPropagation(); stopRecord();
    }
  }, true);
  function applySettings(s = {}) {
    const next = VAKey.normalize(s.triggerKey);
    if (triggerKey !== next || stt !== (s.stt || "chrome")) resetTrigger();
    if (imeTa && !recording && (next === "off" || s.stt !== "ime") && document.activeElement === imeTa) imeTa.blur();
    triggerKey = next;
    quickPhrases = VAKey.phrases(s);
    stt = s.stt || "chrome";
    idleMs = Math.round((Number(s.idleSec) || 3.5) * 1000);
    catchUpOn = s.catchUp !== false;
    debugKeys = !!s.debugKeys;
    if (mini) { paintQuickButtons(); paintMini(); }
    pushState();
  }
  chrome.storage.local.get("settings").then(r => applySettings(r.settings)).catch(() => {});
  chrome.storage.onChanged.addListener(ch => { if (ch.settings) applySettings(ch.settings.newValue); });

  // 口述中又点了一下右 Option：豆包停了，等它把最后的字吐完（最后一次上屏后 1 秒）就结束
  function endSoon() {
    if (!recording) return;
    recording.endRequested = true;
    scheduleIdleEnd();
  }

  // ---------- 右 Option 按下那一刻：记时间、截图 ----------
  const NO_TEXT_CANCEL_MS = 8000;
  let armed = null, noTextTimer = null;
  function armFromKey() {
    const v = video();
    if (!v) return;
    if (stt === "ime") standby();
    armed = { key: currentKey().key, at: Date.now(), start: v.currentTime, frame: captureFrame(v) };
  }
  function disarm() { armed = null; }
  function startFromArm() {
    const a = armed;
    armed = null;
    if (!a || a.key !== currentKey().key) return;
    lastToggle = 0;
    toggleRecord(a, stt === "type");
  }

  // ---------- 说完倒回补听 ----------
  // 如口述期间进度发生变化，结束后可倒回补听
  const CATCHUP_RATE = 1.5;
  let catchUp = null;
  function startCatchUp(v, from, until, rate) {
    if (!catchUpOn || !v || until - from < 1.5) return false;
    catchUp = { v, from, until, rate };
    v.currentTime = from;
    v.playbackRate = CATCHUP_RATE;
    v.addEventListener("timeupdate", onCatchUp);
    return true;
  }
  function onCatchUp() {
    const c = catchUp;
    if (!c) return;
    const t = c.v.currentTime;
    if (t >= c.until || t < c.from - 3 || t > c.until + 8) endCatchUp(t >= c.until ? "done" : "seek");
  }
  function endCatchUp(why) {
    const c = catchUp;
    if (!c) return;
    catchUp = null;
    c.v.removeEventListener("timeupdate", onCatchUp);
    c.v.playbackRate = c.rate;
    if (why === "done") toast("▶ 已追上，恢复原速", 1500);
  }

  // 输入法模式的输入框直接放在B站页面里（不放在右侧栏的 iframe 里）：
  // 跨域 iframe 里的框在真 Chrome 里拿不稳光标，豆包的字会打不进去。
  // 待命时隐藏接收框，开始听写后显示，避免用户不知道文字去了哪里。
  let imeBox = null, imeTa = null;
  function ensureImeBox() {
    if (!imeBox) {
      imeBox = document.createElement("div");
      imeBox.id = "va-ime";
      imeBox.innerHTML = '<textarea aria-label="口述标注：输入法听写" placeholder="等待听写文字，也可以直接输入…" tabindex="-1"></textarea>';
      imeTa = imeBox.querySelector("textarea");
      imeTa.addEventListener("keydown", standbyKeys);
      // 豆包往框里打字 → 自动开始口述；停一会儿没新字 → 自动结束
      imeTa.addEventListener("compositionstart", () => { composing = true; onImeText(); });
      imeTa.addEventListener("compositionupdate", onImeText);
      imeTa.addEventListener("compositionend", () => { composing = false; onImeText(); setTimeout(() => { typedByKeys = false; }, 0); });
      imeTa.addEventListener("input", onImeText);
      imeTa.addEventListener("blur", () => { paintMini(); setTimeout(standby, 80); });
      imeTa.addEventListener("focus", paintMini);
      // ⌘V 粘贴进来的不是口述：没在口述时不让它进框
      imeTa.addEventListener("paste", e => { if (!recording) e.preventDefault(); });
    }
    if (imeBox.parentNode !== host()) host().appendChild(imeBox);
    ensureMini();
  }

  // ---------- 右上角小面板：只显示状态 + “看详情” ----------
  // 第一行：待命（蓝点=光标在，按右 Option 就能说；灰点=光标不在）/ 口述中 N 秒 / 刚才的提示 / 有几条没出卡 / 正在生成
  // 第二行：最新一张卡的标题（口述中换成豆包已经出的字）
  // “看详情”：打开右侧完整列表，滚到最新那张卡并展开。侧栏开着时小面板收起来。
  const BAD = ["failed", "offline"], BUSY = ["pending", "queued", "processing"];
  let mini = null, listKey = null, list = [];
  const newCards = new Set(); // 本视频还没点开看过的新卡
  const quickButtons = [];
  function paintQuickButtons() {
    quickButtons.forEach((button, i) => {
      const phrase = quickPhrases[i];
      button.textContent = phrase.label;
      button.dataset.shortcut = triggerKey === "off" ? "" : String(i + 1);
      button.title = (triggerKey === "off" ? "" : keyLabel() + " + " + (i + 1) + " · ") + phrase.text;
    });
  }
  function ensureMini() {
    if (!mini) {
      mini = document.createElement("div");
      mini.id = "va-mini";
      mini.innerHTML = '<div id="va-mini-s"></div><div id="va-mini-c"></div>' +
        '<section class="va-actions va-quick" aria-label="快捷标记"></section>' +
        '<section class="va-actions"><button id="va-mini-say" type="button">说一句</button>' +
        '<button id="va-mini-type" type="button">写一句</button><button id="va-mini-b" type="button">看详情</button></section>' +
        '<button id="va-mini-r" type="button" title="回到默认位置和大小">复位</button><i id="va-mini-g" title="拖这里改大小"></i>';
      const quick = mini.querySelector(".va-quick");
      quickPhrases.forEach((_, index) => {
        const button = document.createElement("button");
        button.type = "button";
        quickButtons.push(button);
        button.onclick = e => { e.stopPropagation(); quickMark(index); };
        quick.appendChild(button);
      });
      paintQuickButtons();
      const b = mini.querySelector("#va-mini-b");
      b.addEventListener("mousedown", e => e.preventDefault()); // 不让按钮抢走光标
      b.addEventListener("click", e => { e.stopPropagation(); openDetails(e.isTrusted); });
      mini.querySelector("#va-mini-say").addEventListener("click", () => {
        if (recording) return stopRecord();
        if (typing) return;
        if (stt === "ime") return openTyping(null, true);
        toggleRecord(null, true);
      });
      mini.querySelector("#va-mini-type").addEventListener("click", () => {
        if (!recording) return openTyping();
        if (recording.stt === "ime") {
          const r = recording;
          if (imeTa?.value.trim()) return imeTa.focus();
          cancelRecord("已切换到打字");
          openTyping(r);
        } else showVoiceEditor(recording, true);
      });
      mini.querySelector("#va-mini-s").addEventListener("click", () => {
        if (recording) stopRecord();
        else if (stt === "ime") openTyping(null, true);
        else toggleRecord();
      });
      const r = mini.querySelector("#va-mini-r");
      r.addEventListener("click", e => { e.stopPropagation(); resetLayout("mini"); });
      // 按住小面板拖 = 挪位置，拖右下角 = 改大小。mousedown 一律 preventDefault：不让光标离开隐形的豆包输入框
      mini.addEventListener("mousedown", e => {
        if (e.button !== 0) return;
        e.preventDefault();
        if (e.target.closest("button")) return;
        startDrag("mini", e.target.id === "va-mini-g" ? "resize" : "move", e.clientX, e.clientY);
      });
      // 拖过之后松手，不算点击（不然拖状态行会结束口述）
      mini.addEventListener("click", e => { if (justDragged) { e.stopPropagation(); e.preventDefault(); } }, true);
      applyLayout();
    }
    if (mini.parentNode !== host()) host().appendChild(mini);
    paintMini();
  }
  // 每 0.3 秒会被调到一次（待命检查）：先算出要显示什么，和上次一样就不碰页面（不触发重排）
  let miniShown = {};
  function paintMini() {
    if (!mini) return;
    const panelOpen = panel && panel.style.display !== "none";
    const bad = list.filter(a => BAD.includes(a.status));
    const busy = list.filter(a => BUSY.includes(a.status)).length;
    const done = list.filter(a => a.status === "done" && a.card);
    let st, cls;
    if (recording) {
      const secs = Math.round((Date.now() - recording.t0) / 1000);
      st = recording.micError ? "未录音 · 可以打字" : !recording.micOk && recording.stt === "chrome" ? "正在打开麦克风…" : `口述中 ${secs} 秒 · ${recording.endRequested ? "马上保存" : triggerKey === "off" ? "点击保存" : "再点" + keyLabel() + " 保存"}`;
      cls = recording.micError ? "idle" : "rec";
    } else if (miniMsg) { st = miniMsg; cls = miniMsg.startsWith("⚠️") ? "bad" : "msg"; }
    else if (bad.length) { st = bad.length + " 张卡片生成失败 · 查看详情"; cls = "bad"; }
    else if (busy) { st = `正在生成 ${busy} 张卡…`; cls = "busy"; }
    else {
      st = triggerKey === "off" ? "点击下方快捷语标记" : keyLabel() + (stt === "ime" ? " 听写" : " 口述") + " · 加 1/2/3 标记";
      cls = "ready";
    }
    const latest = [...newCards].pop();
    const last = done.find(a => a.id === latest) || done[done.length - 1];
    const warning = miniMsg?.startsWith("⚠️");
    let c = last ? `${newCards.has(last.id) ? "新 · " : ""}${last.card.title || "学习卡片"}` : "";
    if (recording) {
      const text = recording.liveText || imeTa?.value.trim();
      c = warning ? miniMsg : recording.micError || (recording.speechError
        ? recording.speechError + " · 保存录音后可补文字" : text ? "“" + text + "”" : "");
    }
    const want = {
      show: (panelOpen || !video()) && !warning ? "none" : "", cls, st, c, cShow: c ? "" : "none",
      z: warning ? "2147483647" : "",
      b: list.length ? `看详情（${list.length}）` : "看详情",
    };
    const shortcuts = mini.querySelector(".va-quick");
    if (shortcuts.hidden !== !!(recording || typing)) shortcuts.hidden = !!(recording || typing);
    if (recording?.box) renderVoiceEditor(recording);
    const speak = mini.querySelector("#va-mini-say");
    const write = mini.querySelector("#va-mini-type");
    const label = recording ? "保存" : "说一句";
    if (speak.textContent !== label) speak.textContent = label;
    if (write.hidden !== !!(recording?.stt === "ime" && imeTa?.value.trim()))
      write.hidden = !!(recording?.stt === "ime" && imeTa?.value.trim());
    const was = miniShown;
    if (was.el === mini && Object.keys(want).every(k => want[k] === was[k])) return;
    if (was.el !== mini) miniShown = {};
    const put = (k, fn) => { if (miniShown[k] !== want[k]) fn(want[k]); };
    put("show", v => { mini.style.display = v; });
    put("cls", v => { mini.dataset.state = v; });
    put("z", v => { mini.style.zIndex = v; });
    put("st", v => { const line = mini.querySelector("#va-mini-s"); line.textContent = line.title = v; });
    put("c", v => { const line = mini.querySelector("#va-mini-c"); line.textContent = line.title = v; });
    put("cShow", v => { mini.querySelector("#va-mini-c").style.display = v; });
    put("b", v => { mini.querySelector("#va-mini-b").textContent = v; });
    miniShown = { ...want, el: mini };
  }
  // ---------- 小面板 / 侧栏：可拖动、可拉伸，记住位置（storage "layout"），一键复位 ----------
  // 位置按“离右边多远 + 离顶多远”存，窗口变小时夹回屏幕里（只是显示时夹，不改存的值）
  chrome.storage.local.get(LAYOUT_KEY).then(r => { layout = r[LAYOUT_KEY] || {}; applyLayout(); }).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === "local" && ch[LAYOUT_KEY] && !drag && !panelResize) { layout = ch[LAYOUT_KEY].newValue || {}; applyLayout(); }
  });
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function fitPanelRect(rect, vw, vh) {
    const lim = LIM.panel, maxW = Math.max(1, Math.min(lim.maxW, vw - 8)), maxH = Math.max(1, Math.min(lim.maxH, vh - 8));
    const w = clamp(rect.w, Math.min(lim.minW, maxW), maxW);
    const h = rect.h ? clamp(rect.h, Math.min(lim.minH, maxH), maxH) : null;
    return { w, h, r: clamp(rect.r, 0, Math.max(0, vw - w)), t: clamp(rect.t, 0, Math.max(0, vh - (h || lim.minH))) };
  }
  function resizePanelRect(base, dir, dx, dy, vw, vh) {
    const minW = Math.min(LIM.panel.minW, vw), minH = Math.min(LIM.panel.minH, vh);
    let left = vw - base.r - base.w, right = vw - base.r, top = base.t, bottom = base.t + base.h;
    if (dir.includes("w")) left = clamp(left + dx, Math.max(0, right - LIM.panel.maxW), right - minW);
    if (dir.includes("e")) right = clamp(right + dx, left + minW, Math.min(vw, left + LIM.panel.maxW));
    if (dir.includes("n")) top = clamp(top + dy, Math.max(0, bottom - LIM.panel.maxH), bottom - minH);
    if (dir.includes("s")) bottom = clamp(bottom + dy, top + minH, Math.min(vh, top + LIM.panel.maxH));
    return { r: vw - right, t: top, w: right - left, h: bottom - top };
  }
  function wideDockAvailable() {
    return !document.fullscreenElement && (document.documentElement.clientWidth || innerWidth) >= 760
      && !!document.querySelector('#mirror-vdcon .bpx-player-container[data-screen="wide"], #bilibili-player[data-screen="wide"]')
      && !!document.querySelector("#mirror-vdcon .left-container");
  }
  function dockWidth(value, vw) {
    const max = Math.max(320, Math.min(LIM.panel.maxW, vw - 416));
    return clamp(Number(value) || 360, 320, max);
  }
  function notifyPlayerResize() {
    if (dockResizeFrame) return;
    dockResizeFrame = requestAnimationFrame(() => {
      dockResizeFrame = 0;
      window.dispatchEvent(new Event("resize"));
    });
  }
  function clearDockLayout() {
    if (!dockActive) return;
    dockActive = false;
    document.documentElement.classList.remove("va-wide-dock");
    document.documentElement.style.removeProperty("--va-dock-width");
    notifyPlayerResize();
  }
  function syncDockLayout() {
    const visible = panel && panel.style.display !== "none";
    if (!visible || !wideDockAvailable()) { clearDockLayout(); return; }
    const root = document.documentElement, vw = root.clientWidth || innerWidth;
    const width = dockWidth(layout.dockWidth, vw) + "px";
    if (!dockActive || root.style.getPropertyValue("--va-dock-width") !== width) {
      const entering = !dockActive;
      dockActive = true;
      root.style.setProperty("--va-dock-width", width);
      root.classList.add("va-wide-dock");
      notifyPlayerResize();
      if (entering) requestAnimationFrame(() => {
        if (!dockActive || document.fullscreenElement) return;
        const wrap = document.querySelector("#mirror-vdcon #playerWrap") || document.querySelector("#bilibili-player");
        if (!wrap) return;
        const offset = wrap.getBoundingClientRect().top - 92;
        if (Math.abs(offset) > 4) window.scrollBy({ top: offset, behavior: "smooth" });
      });
    }
  }
  function syncPanelHandles() {
    if (!panel || panel.style.display === "none") {
      if (panelHandles) panelHandles.style.display = "none";
      return;
    }
    if (!panelHandles) {
      panelHandles = document.createElement("div");
      panelHandles.id = "va-panel-resize";
      for (const dir of ["n", "s", "e", "w", "nw", "ne", "sw", "se"]) {
        const handle = document.createElement("div");
        handle.dataset.dir = dir;
        handle.ariaLabel = "拖动调整详情窗口大小";
        handle.addEventListener("pointerdown", e => beginPanelResize(e, dir));
        panelHandles.appendChild(handle);
      }
      host().appendChild(panelHandles);
    }
    if (panelHandles.parentNode !== host()) host().appendChild(panelHandles);
    const r = panel.getBoundingClientRect();
    Object.assign(panelHandles.style, { display: "", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
  }
  function beginPanelResize(e, dir) {
    if (e.button !== 0 || !panel || panelResize) return;
    e.preventDefault(); e.stopPropagation();
    if (drag) endDrag();
    const r = panel.getBoundingClientRect(), vw = document.documentElement.clientWidth || innerWidth;
    const base = { r: vw - r.right, t: r.top, w: r.width, h: r.height };
    const handle = e.currentTarget, x = e.clientX, y = e.clientY;
    panelResize = { handle, pointerId: e.pointerId };
    handle.setPointerCapture(e.pointerId);
    const move = ev => {
      if (ev.pointerId !== e.pointerId) return;
      if (dockActive) {
        layout.dockWidth = dockWidth(base.w - (ev.clientX - x), document.documentElement.clientWidth || innerWidth);
        syncDockLayout();
        syncPanelHandles();
        return;
      }
      layout.panel = resizePanelRect(base, dir, ev.clientX - x, ev.clientY - y,
        document.documentElement.clientWidth || innerWidth, innerHeight);
      applyLayout();
    };
    const end = ev => {
      if (ev.pointerId !== e.pointerId) return;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      handle.removeEventListener("lostpointercapture", end);
      panelResize = null;
      if (layout.panel || dockActive) saveLayout();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
  }
  const elOf = which => which === "mini" ? mini : panel;
  function applyLayout() {
    syncDockLayout();
    for (const which of ["mini", "panel"]) {
      const el = elOf(which), L = layout[which];
      if (!el) continue;
      if (!L) {
        for (const p of ["top", "right", "width", "height", "max-height"]) el.style.removeProperty(p);
        delete el.dataset.custom; delete el.dataset.sized;
        continue;
      }
      const lim = LIM[which], vw = document.documentElement.clientWidth || innerWidth, vh = innerHeight;
      const R = which === "panel" ? fitPanelRect(L, vw, vh) : L;
      const w = which === "panel" ? R.w : clamp(L.w, lim.minW, Math.max(lim.minW, Math.min(lim.maxW, vw - 8)));
      const h = which === "panel" ? R.h : L.h ? clamp(L.h, lim.minH, Math.max(lim.minH, Math.min(lim.maxH, vh - 8))) : null;
      el.style.width = w + "px";
      el.style.right = clamp(R.r, 0, Math.max(0, vw - w)) + "px";
      el.style.top = clamp(R.t, 0, Math.max(0, vh - (h || 134))) + "px";
      if (h) { el.style.height = h + "px"; el.style.maxHeight = "none"; el.dataset.sized = "1"; }
      else { el.style.removeProperty("height"); el.style.removeProperty("max-height"); delete el.dataset.sized; }
      el.dataset.custom = "1";
    }
    if (panel && panelReady) pushState({ custom: !!layout.panel });
    syncPanelHandles();
  }
  function saveLayout() { chrome.storage.local.set({ [LAYOUT_KEY]: layout }).catch(() => {}); }
  function resetLayout(which) { delete layout[which]; applyLayout(); saveLayout(); paintMini(); if (which === "panel") setTimeout(standby, 0); }
  function startDrag(which, mode, x, y) {
    const el = elOf(which);
    if (!el) return;
    const r = el.getBoundingClientRect(), vw = document.documentElement.clientWidth || innerWidth;
    const base = { r: vw - r.right, t: r.top, w: r.width, h: r.height };
    // 拖动时盖一层透明罩：鼠标划过侧栏 iframe / B站播放器也照样收得到；侧栏 iframe 自己报的位移也收（哪个先到用哪个）
    // 小面板：真拖起来（动了 4px）才盖罩子，不然只是点一下（点状态行结束口述）会被罩子挡住；侧栏一按下就盖，鼠标一出 iframe 就靠它
    const shield = document.createElement("div");
    shield.style.cssText = `all:initial;position:fixed;inset:0;z-index:2147483647;cursor:${mode === "move" ? "move" : which === "mini" ? "nwse-resize" : "nesw-resize"}`;
    const cover = () => { if (!shield.parentNode) host().appendChild(shield); };
    if (which === "panel") cover();
    const mv = e => { if (e.buttons === 0) return endDrag(); dragTo(e.clientX - x, e.clientY - y); }; // 在窗口外松手：回来第一下就收尾，罩子不会卡住
    const up = () => endDrag();
    drag = { which, mode, base, moved: false, h0: layout[which] && layout[which].h, cover,
      off() { shield.remove(); removeEventListener("mousemove", mv, true); removeEventListener("mouseup", up, true); } };
    addEventListener("mousemove", mv, true); addEventListener("mouseup", up, true);
  }
  function dragTo(dx, dy) {
    if (!drag) return;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    drag.moved = true;
    drag.cover();
    const b = drag.base, L = { ...b };
    if (drag.mode === "move") { L.r = b.r - dx; L.t = b.t + dy; L.h = drag.which === "panel" ? b.h : drag.h0 || null; } // 侧栏挪动时定住高度，整块留在屏幕里
    else if (drag.which === "mini") { L.w = b.w + dx; L.r = b.r - dx; L.h = b.h + dy; } // 小面板：右下角，左上角不动
    else {
      const vw = document.documentElement.clientWidth || innerWidth, vh = innerHeight, lim = LIM.panel;
      const maxW = Math.max(1, Math.min(lim.maxW, vw - b.r)), maxH = Math.max(1, Math.min(lim.maxH, vh - b.t));
      L.w = clamp(b.w - dx, Math.min(lim.minW, maxW), maxW);
      L.h = clamp(b.h + dy, Math.min(lim.minH, maxH), maxH);
    } // 侧栏从左下角拉伸，右上角保持固定
    layout[drag.which] = drag.which === "panel"
      ? fitPanelRect(L, document.documentElement.clientWidth || innerWidth, innerHeight) : L;
    applyLayout();
  }
  function endDrag() {
    if (!drag) return;
    const moved = drag.moved, which = drag.which;
    drag.off();
    drag = null;
    if (moved) { saveLayout(); justDragged = true; setTimeout(() => { justDragged = false; }, 0); }
    paintMini();
    if (which === "panel" && panel) { panel.blur(); window.focus(); }
    setTimeout(standby, 0);
  }
  addEventListener("resize", () => applyLayout());

  let readyGlow;
  function showList(l, before) {
    list = l;
    // 只有生成任务完成时提示，首次打开、恢复备份和修改标题不提示。
    const completed = before && l.filter(a => a.status === "done" && a.card && BUSY.includes(before[a.id]));
    if (completed) for (const a of completed) newCards.add(a.id);
    for (const id of [...newCards]) if (!l.some(a => a.id === id && a.status === "done")) newCards.delete(id);
    paintMini();
    if (completed?.length && mini && mini.style.display !== "none" && !document.hidden) {
      readyGlow?.cancel();
      const glow = { outline: "2px solid #0a84ff", outlineOffset: "-2px" };
      const clear = { ...glow, outline: "2px solid transparent" };
      readyGlow = mini.animate([clear, { ...glow, offset: .18 }, { ...glow, offset: .52 }, clear],
        { duration: 1600, easing: "ease-in-out", id: "va-card-ready" });
    }
  }
  async function loadList() { // 打开视频、换分 P 时读一次
    const key = currentKey().key;
    if (listKey !== key) { newCards.clear(); list = []; }
    listKey = key;
    if (!alive()) return;
    const l = (await chrome.storage.local.get("ann:" + key).catch(() => ({})))["ann:" + key] || [];
    if (listKey === key) showList(l, null);
  }
  function openDetails(userClick) {
    const done = list.filter(a => a.status === "done" && a.card);
    const target = [...newCards].pop() || (done[done.length - 1] || list[list.length - 1] || {}).id || null;
    if (target) stat("card_detail", { k: currentKey().key, id: target });
    newCards.clear();
    showCardId = target;
    // 仅用户主动打开未生成过卡片的标注列表时引导，不打断播放或自动展开。
    if (userClick && target && !done.length && !recording && !typing) {
      chrome.runtime.sendMessage({ target: "background", type: "offer-api", key: currentKey().key, id: target }).catch(() => {});
    }
    togglePanel(true);
    pushState();
    paintMini();
    setTimeout(() => { if (panel) panel.blur(); window.focus(); standby(); }, 50);
  }
  window.addEventListener("focus", () => setTimeout(paintMini, 0));
  window.addEventListener("blur", () => setTimeout(paintMini, 0));
  chrome.storage.onChanged.addListener(ch => {
    const c = ch["ann:" + currentKey().key];
    if (!c) return;
    showList(c.newValue || [], Object.fromEntries((c.oldValue || []).map(a => [a.id, a.status])));
  });
  let composing = false, idleTimer = null;
  function onImeText(e) {
    if ((recording?.stt || stt) !== "ime" || (!recording && triggerKey === "off")) return;
    if (!recording && e && e.inputType === "insertFromPaste") { imeTa.value = ""; return; }
    if (!recording) {
      // 没按右 Option（或页面没收到）就冒出来的字：
      //  - 不是键盘打出来的 → 豆包在说，照样开始（开始时间按出字这一刻算，标注里记 start_from: "text"）
      //  - 键盘打的（中文输入法下按了 F、D、[ ] 这类B站快捷键，拼音进了框）→ 不算口述，清掉
      if (typedByKeys || !imeTa.value.trim() && !composing) { if (!composing) imeTa.value = ""; return; }
      if (armed) startFromArm(); // 按住口述键说话：字在松手前就出来了，开始时间仍按按下那一刻
      else toggleRecord();
    }
    clearTimeout(noTextTimer);
    updatePreview();
    scheduleIdleEnd();
  }
  // 停多久算说完：平时 idleMs；口述中又点过右 Option（豆包已停）就只等 1 秒
  function scheduleIdleEnd() {
    clearTimeout(idleTimer);
    if (!recording) return;
    idleTimer = setTimeout(function check() {
      if (!recording) return;
      if (composing) { idleTimer = setTimeout(check, 800); return; }
      stopRecord(); // 结束并保存
    }, recording.endRequested ? END_AFTER_TAP_MS : idleMs);
  }
  function updatePreview() { paintMini(); }
  function showImeBox() { // 口述中：显示出来
    ensureImeBox();
    imeBox.classList.remove("standby");
    imeBox.classList.add("on");
    imeBox.style.display = "";
    if (document.activeElement !== imeTa) imeTa.focus({ preventScroll: true });
  }
  function hideImeBox() {
    if (!imeBox || !imeBox.classList.contains("on")) return null;
    const text = imeTa.value.trim();
    imeBox.classList.remove("on");
    imeBox.style.display = "none";
    imeTa.value = "";
    imeTa.blur();
    return text;
  }

  // ---------- 待命：平时让光标待在一个看不见的输入框里 ----------
  // 豆包只有在光标停在输入框里时才会响应右 Option。如果等按下右 Option 再把光标挪进去，
  // 豆包那一下已经错过了，要再点一次才开始听。所以在输入法模式下，视频页上平时就把光标
  // 放在一个隐形输入框里；你点一下右 Option，豆包和插件就同时开始。
  // 代价：光标在输入框里时B站自己的快捷键收不到，所以空格、方向键由这里代为处理。
  const isEditable = el => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  const deepActive = () => { // B站新版评论框在几层 shadow DOM 里，document.activeElement 只能看到最外层的 <bili-comments>
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  };
  function standby() {
    if (!alive()) return;
    checkWideAuto();
    if (panel || dockActive) {
      const before = dockActive;
      syncDockLayout();
      if (before !== dockActive) syncPanelHandles();
    }
    if (!mini && video()) ensureMini();
    if (mini) { if (listKey !== currentKey().key) loadList(); else paintMini(); }
    if (triggerKey === "off" || stt !== "ime" || typing || recording || !video() || !document.hasFocus()) return;
    const ae = document.activeElement;
    if (ae === imeTa) return;
    if (ae && (ae === panel || ae.tagName === "IFRAME" || isEditable(ae) || isEditable(deepActive()))) return; // 你在别的框里打字，别抢
    ensureImeBox();
    imeBox.classList.remove("on");
    imeBox.classList.add("standby");
    imeBox.style.display = "";
    imeTa.value = "";
    imeTa.focus({ preventScroll: true });
  }
  setInterval(standby, 300);
  document.addEventListener("click", () => setTimeout(standby, 60), true);

  // 中文输入法下按字母键：keydown 的 keyCode 是 229，字母会变成拼音组字进框。
  // 没按右 Option 时这不是口述：取消组字（让框失焦再拿回来），把按键按它的物理键位转给B站播放器
  let typedByKeys = false;
  const CODE_KEY = c => /^Key[A-Z]$/.test(c) ? c.slice(3).toLowerCase() : /^Digit\d$/.test(c) ? c.slice(5)
    : { BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=", Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", Backquote: "`" }[c] || null;
  function forwardKey(key, code, keyCode, shiftKey) {
    const init = { key, code, keyCode, which: keyCode, shiftKey, bubbles: true, cancelable: true, composed: true };
    document.body.dispatchEvent(new KeyboardEvent("keydown", init));
    document.body.dispatchEvent(new KeyboardEvent("keyup", init));
  }
  function standbyKeys(e) {
    if (e.keyCode === 229 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      typedByKeys = true;
      if (!recording && !armed) {
        const k = CODE_KEY(e.code);
        imeTa.blur(); // 取消组字；blur 之后 standby() 会把光标放回来并清空
        if (k) forwardKey(e.shiftKey ? k.toUpperCase() : k, e.code, k.toUpperCase().charCodeAt(0), e.shiftKey);
      }
      return;
    }
    // 口述中按空格：暂停 / 播放，空格不写进口述文字
    if (recording && e.key === " " && !e.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault(); e.stopPropagation();
      const v = video(); if (v) v.paused ? v.play() : v.pause();
      return;
    }
    if (recording || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const v = video();
    if (!v) return;
    const act = {
      " ": () => (v.paused ? v.play() : v.pause()),
      ArrowLeft: () => { v.currentTime = Math.max(0, v.currentTime - 5); },
      ArrowRight: () => { v.currentTime = Math.min(v.duration || 1e9, v.currentTime + 5); },
      ArrowUp: () => { v.volume = Math.min(1, v.volume + 0.1); },
      ArrowDown: () => { v.volume = Math.max(0, v.volume - 0.1); },
      Escape: () => imeTa.blur(),
    }[e.key];
    if (act) { e.preventDefault(); e.stopPropagation(); act(); return; }
    // 真的敲了一个字符键（输入法组字时 keyCode 是 229，豆包语音上屏不产生 keydown）：
    // 不让它进框，转给B站页面，让B站自己的快捷键照常工作
    if (e.key.length === 1) {
      e.preventDefault(); e.stopPropagation();
      forwardKey(e.key, e.code, e.keyCode, e.shiftKey);
    }
  }

  // 点击口述时始终保留一个可编辑的输入框。用户接管后不再用识别结果覆盖文字。
  function showVoiceEditor(r, focus = false) {
    if (recording !== r) return;
    if (!r.box) {
      const box = r.box = document.createElement("div");
      box.id = "va-typing";
      box.innerHTML = '<div class="va-typing-title"></div><textarea aria-label="口述文字" placeholder="识别文字会显示在这里，也可以直接打字或粘贴"></textarea>' +
        '<div class="va-hint" role="status"></div><div class="va-typing-actions"><button class="retry" hidden>开始说话</button><span></span><button class="cancel">取消</button><button class="save">保存标注</button></div>';
      const ta = r.editor = box.querySelector("textarea");
      ta.value = r.liveText || "";
      const edit = () => {
        if (recording !== r) return;
        clearTimeout(idleTimer);
        r.edited = true;
        renderVoiceEditor(r);
      };
      ta.addEventListener("compositionstart", edit);
      ta.addEventListener("input", edit);
      ta.addEventListener("focus", () => clearTimeout(idleTimer));
      box.addEventListener("keydown", e => {
        e.stopPropagation();
        if (e.isComposing) return;
        if (e.key === "Escape") { e.preventDefault(); finishRecord(); }
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); finishRecord(); }
      });
      box.querySelector(".save").onclick = () => finishRecord();
      box.querySelector(".cancel").onclick = () => cancelRecord("已取消");
      box.querySelector(".retry").onclick = () => {
        if (recording !== r || !r.micError) return;
        r.micError = null;
        r.t0 = Date.now();
        renderVoiceEditor(r);
        startMicrophone(r);
      };
      host().appendChild(box);
    }
    renderVoiceEditor(r);
    if (focus) r.editor.focus({ preventScroll: true });
  }
  function renderVoiceEditor(r) {
    const secs = Math.floor((Date.now() - r.t0) / 1000);
    const text = r.editor.value.trim();
    const title = r.micError ? "未录音" : r.micOk ? "正在录音 · " + secs + " 秒" : "正在打开麦克风…";
    const hint = r.micError ? r.micError + "。可直接打字，或稍后点「开始说话」重试。"
      : !r.micOk ? "首次使用请允许麦克风。"
      : r.edited ? "已改为手动编辑，保存时会保留录音。"
      : r.speechError || (!text && secs >= 6) ? "还没收到文字。可以打字、使用听写键，或只保存录音。"
      : "说完停顿后自动保存。编辑文字后请手动保存。";
    const heading = r.box.querySelector(".va-typing-title");
    const line = fmt(r.start) + "　" + title;
    if (heading.textContent !== line) heading.textContent = line;
    const info = r.box.querySelector(".va-hint");
    if (info.textContent !== hint) info.textContent = hint;
    r.box.querySelector(".retry").hidden = !r.micError;
    const save = r.box.querySelector(".save");
    save.disabled = !text && !r.micOk;
    const label = !text && r.micOk ? "保存录音" : "保存标注";
    if (save.textContent !== label) save.textContent = label;
  }

  function openTyping(previous = null, dictation = false) {
    if (typing || recording) return;
    const v = video();
    if (!v) return;
    const box = document.createElement("div");
    box.id = "va-typing";
    box.innerHTML = '<div class="va-typing-title">添加学习标注</div><textarea placeholder="写下你的疑问或想法…"></textarea><div class="va-typing-actions"><span>Ctrl / ⌘ + Enter 保存</span><button type="button" class="cancel">取消</button><button type="button" class="save">保存</button></div>';
    const wasPlaying = !v.paused && !v.ended;
    box.querySelector(".va-typing-title").textContent = dictation ? "请按输入法的听写键，也可直接打字" : "写一句";
    box.querySelector("textarea").placeholder = "写下疑问，或按你平时用的听写键…";
    typing = { v, key: currentKey().key, url: location.href, start: previous?.start ?? v.currentTime, frame: previous?.frame || captureFrame(v), wasPlaying, box };
    if (wasPlaying) v.pause();
    host().appendChild(box);
    const ta = box.querySelector("textarea");
    box.querySelector(".cancel").onclick = () => closeTyping(false);
    box.querySelector(".save").onclick = () => closeTyping(true);
    box.addEventListener("keydown", e => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeTyping(false); }
      else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) {
        e.preventDefault(); e.stopPropagation(); closeTyping(true);
      }
    });
    ta.focus({ preventScroll: true });
  }
  function closeTyping(save) {
    const t = typing;
    if (!t) return;
    const text = t.box.querySelector("textarea").value.trim();
    if (save && !text) { t.box.querySelector("textarea").focus(); return; }
    typing = null;
    t.box.remove();
    const same = currentKey().key === t.key && video() === t.v;
    if (save && same) {
      recording = { id: annotationId(), key: t.key, url: t.url, video: t.v, start: t.start, rate: t.v.playbackRate,
        volume: t.v.volume, frame: t.frame, t0: Date.now(), micOk: false, startFrom: "key",
        typedText: text, metaP: loadMeta(), subsP: subtitles() };
      finishRecord().then(ok => {
        if (ok === false && alive() && !recording && !typing && currentKey().key === t.key && video() === t.v) {
          openTyping(t);
          typing.box.querySelector("textarea").value = text;
        }
      });
    }
    if (same && t.wasPlaying && t.v.paused && !t.v.ended) {
      const p = t.v.play(); if (p && p.catch) p.catch(() => {});
    }
  }
  async function toggleRecordInner(arm, guided = false) {
    if (recording) return finishRecord();
    const v = video();
    if (!v) { toast("⚠️ 这个页面上没找到视频"); return; }
    if (!mini) ensureMini();
    if ((!guided && stt === "type") || typing) { typing ? closeTyping(true) : openTyping(); return; }
    endCatchUp("new"); // 还在补听就又开口：先恢复原速
    const id = annotationId();
    // 开始时间和截图都用按下右 Option 那一刻的（没有就用现在）
    recording = { id, key: currentKey().key, url: location.href, stt: guided ? "chrome" : stt, video: v, wasPlaying: !v.paused && !v.ended, start: arm ? arm.start : v.currentTime, rate: v.playbackRate, volume: v.volume, micOk: false,
      t0: arm ? arm.at : Date.now(), startFrom: arm ? "key" : guided ? "click" : stt !== "ime" ? "key" : "text" };
    stat("rec_start", { k: recording.key, id, from: recording.startFrom });
    recording.metaP = loadMeta();
    recording.subsP = subtitles(); // 提前去拿字幕
    v.pause();
    recording.frame = arm && arm.frame ? arm.frame : captureFrame(v);
    if (guided) showVoiceEditor(recording);
    if (recording.stt === "ime") showImeBox(); // 快捷键听写保留原有焦点
    beginDraft(recording);
    tick = setInterval(showRecordingToast, 1000);
    showRecordingToast();
    const r = recording;
    if (!r) return;
    pushState();
    // 输入法模式：按下以后一直没出字，当成误按
    if (r.stt === "ime") {
      clearTimeout(noTextTimer);
      noTextTimer = setTimeout(() => {
        if (recording === r && !(imeTa && imeTa.value.trim()) && !composing) cancelRecord("没有收到听写文字，可点「写一句」继续");
      }, NO_TEXT_CANCEL_MS);
    }
    await startMicrophone(r);
  }

  async function startMicrophone(r) {
    const res = await micMessage("rec-start", r, { speech: r.stt !== "ime" });
    if (r !== recording) {
      if (res?.ok) micMessage("rec-cancel", r);
      return;
    }
    if (res?.ok && res.id === r.id) { r.micOk = true; paintMini(); }
    else {
      const reason = res?.error === "recording-busy" ? "已有录音进行中"
        : res?.error === "NotAllowedError" ? "请先授权麦克风" : "麦克风启动失败";
      if (r.stt !== "ime") {
        if (!r.box && res?.error === "recording-busy") return cancelRecord(reason + "，未录音", true);
        r.micError = reason;
        showVoiceEditor(r, true);
        return;
      }
      r.micError = reason + "，仅记录文字和截图";
      paintMini();
    }
  }

  async function micMessage(type, r, extra = {}) {
    try { return await chrome.runtime.sendMessage({ target: "background", type, id: r.id, ...extra }); }
    catch (e) { return { error: String(e) }; }
  }

  function cancelRecord(why, failed = false) {
    const r = recording;
    if (!r) return;
    recording = null;
    r.box?.remove();
    micMessage("rec-cancel", r); // 授权页尚未返回时也要撤销这一次请求
    discardDraft(r);
    clearTimeout(idleTimer); clearTimeout(noTextTimer); composing = false;
    restore(r);
    hideImeBox();
    stat("rec_cancel", { k: r.key, id: r.id, why, sec: Math.round((Date.now() - r.t0) / 100) / 10 });
    toast((failed ? "⚠️ " : "↩ ") + why, failed ? 6000 : 2500);
    pushState();
  }

  // 所有结束入口都在这里处理异步错误。旧标注写入失败时，不得取消正在录制的下一条。
  const pendingSaves = new Set();
  async function finishRecord() {
    const r = recording;
    if (!r) return;
    if (r.edited) r.typedText = r.editor.value.trim();
    r.box?.remove();
    if (r.stt === "chrome" && !r.micOk && !(r.edited ? r.typedText : r.liveText)) {
      cancelRecord("麦克风尚未就绪，未保存", true);
      return false;
    }
    recording = null;
    const task = saveRecord(r).then(() => true, e => {
      console.warn("[口述标注] 保存失败", e);
      if (!alive()) orphaned();
      else {
        toast(`⚠️ ${fmt(r.start)} 保存失败：${e.message || e}`, 8000);
        if (r.editor?.value.trim() && !recording && !typing && currentKey().key === r.key && video() === r.video) {
          openTyping(r);
          typing.box.querySelector("textarea").value = r.editor.value;
          typing.box.querySelector(".va-typing-title").textContent = "保存失败，请重新保存文字";
          discardDraft(r);
        }
      }
      return false;
    });
    pendingSaves.add(task);
    try { return await task; }
    finally { pendingSaves.delete(task); }
  }
  async function saveRecord(r) {
    const voiceP = r.micOk ? micMessage("rec-stop", r) : null;
    if (!r.micOk && r.stt) micMessage("rec-cancel", r);
    const v = video();
    const sameVideo = currentKey().key === r.key && v === r.video;
    const end = sameVideo ? v.currentTime : r.start;
    const elapsed = Math.round((Date.now() - r.t0) / 100) / 10;
    restore(r, false);
    clearTimeout(idleTimer); clearTimeout(noTextTimer); composing = false;
    const imeText = r.typedText || hideImeBox();
    if (panel && document.activeElement === panel) { panel.blur(); window.focus(); } // 焦点还给视频页
    const frames = frameKey === r.key ? framesFor(r.start - FB.before, end) : [];
    const replay = sameVideo && startCatchUp(v, r.start, end, r.rate);
    resumeAfterRecord(r);
    toast(replay ? `保存中 · ↺ 从 ${fmt(r.start)} 补听` : "正在保存标注…", 0);
    pushState();
    const result = await voiceP;
    const voice = result?.ok && result.id === r.id ? result : null;
    if (r.micOk && !voice) micMessage("rec-cancel", r);
    const spokenText = (voice?.transcript || r.liveText || "").trim();
    const said = r.edited ? r.typedText : (imeText || spokenText || "").trim();
    if (!voice && !said) throw new Error("未取得录音或文字");
    const m = await persistNote(r, end, frames, voice, said, r.typedText ? "typed" : imeText ? "ime" : "browser");
    discardDraft(r);
    stat("rec_save", { k: r.key, id: r.id, title: m.title || "", text: !!said, chars: said.length,
      sec: elapsed, from: r.startFrom });
    if (!voice && !r.typedText) toast(`⚠️ ${fmt(r.start)} 已保存文字，未保存录音`, 6000);
    else toast(`✅ 已标注 ${fmt(r.start)} → ${fmt(end)}`);
    pushState();
  }

  // 快捷标记只读取点击时的视频，不进入录音流程，也不改变播放状态。
  let lastQuick = null;
  async function quickMark(index, anchor = null) {
    const phrase = Number.isInteger(index) && quickPhrases[index];
    const v = video();
    if (!phrase || !v || !alive()) return;
    if (recording || typing) return pushState({ quickResult: "请先完成当前标注" });
    const key = currentKey().key, start = anchor?.start ?? v.currentTime, now = Date.now();
    if (lastQuick?.key === key && lastQuick.index === index && now - lastQuick.now < 650 && Math.abs(lastQuick.start - start) < 2) return;
    const marker = lastQuick = { index, now, key, start };
    const r = { key, start, id: annotationId(), startFrom: "quick", rate: v.paused ? 0 : v.playbackRate, url: location.href,
      frame: anchor ? anchor.frame : captureFrame(v), metaP: loadMeta(), subsP: subtitles() };
    const frames = frameKey === key ? framesFor(start - FB.before, start) : [];
    const feedback = text => {
      if (lastQuick !== marker || currentKey().key !== key) return;
      toast(text);
      pushState({ quickResult: text });
    };
    feedback(`正在标记 ${fmt(start)}…`);
    const task = persistNote(r, start, frames, null, phrase.text, "quick").then(() => {
      feedback(`已标记 ${fmt(start)} · ${phrase.label}`);
      return true;
    }, error => {
      feedback(`⚠️ ${fmt(start)} 标记失败：${error.message || error}`);
      if (lastQuick === marker) lastQuick = null;
      return false;
    });
    pendingSaves.add(task);
    try { await task; } finally { pendingSaves.delete(task); }
  }

  async function persistNote(r, end, frames, voice, said, source) {
    const m = await r.metaP;
    const subs = await r.subsP;
    const from = r.start - CTX_BEFORE, to = end + CTX_AFTER;
    await saveAnnotation({
      id: r.id,
      course: m.course || null,
      video: { key: r.key, url: r.url, bvid: m.bvid, cid: m.cid, p: m.p, title: m.title, duration: m.duration,
        description: m.description || "", uploader: m.uploader || "", part: m.part || "", course_source: m.course?.source || "" },
      start: r.start,
      start_from: r.startFrom, // key = 按右 Option 那一刻开始；text = 页面没收到按键，按豆包出字那一刻开始
      end,
      mode: "background",
      voice: {
        audio_id: voice?.id || null, seconds: voice?.seconds ?? null, transcript: said || null,
        transcript_source: said ? source : null,
        transcript_error: said ? null : (voice?.speechError || r.speechError || null),
      },
      frame: r.frame,
      frames: frames.length ? frames : undefined, // 后台另存到 frames:<id>，标注里只留张数
      teacher: {
        source: "bilibili-subtitle",
        status: subs.status,
        detail: subs.detail || null,
        lan: subs.lan || null,
        range: [Math.max(0, from), to],
        lines: subs.lines.filter(l => l.to >= from && l.from <= to),
      },
      playback: { rate_during: source === "quick" ? r.rate : RATE_DURING, volume_during: null },
      status: "pending",
      created_at: new Date().toISOString(),
    });
    // 发给本机卡片后台，后台排队生成卡片
    chrome.runtime.sendMessage({ target: "background", type: "submit", key: r.key, id: r.id }).catch(() => {});
    return m;
  }

  // ---------- 跳到标注 / 跳回 ----------
  function jumpTo(t) {
    const v = video();
    if (!v) return;
    if (returnPoint === null) returnPoint = v.currentTime; // 连续跳多条，仍然记住最早离开的位置
    v.currentTime = Math.max(0, t - LOOK_BACK);
    toast(`⏪ 跳到 ${fmt(t)}（${IS_MAC ? "Option" : "Alt"}+B 跳回 ${fmt(returnPoint)}）`);
    pushState();
  }
  function jumpBack() {
    const v = video();
    if (returnPoint === null || !v) { toast("没有可以跳回的位置"); return; }
    const t = returnPoint;
    returnPoint = null;
    v.currentTime = t;
    toast(`↩ 跳回 ${fmt(t)}`);
    pushState();
  }

  // ---------- 标注列表（扩展自己的页面，嵌在右侧） ----------
  function checkWideAuto() {
    const wide = wideDockAvailable();
    if (wide === wasWideDock) return;
    wasWideDock = wide;
    if (wide) {
      if (!panel || panel.style.display === "none") {
        autoWidePanel = true;
        togglePanel(true, { auto: true }); // 切宽屏继续播放
      }
    } else if (autoWidePanel) {
      autoWidePanel = false;
      togglePanel(false);
    }
  }
  // 只恢复由侧栏暂停的播放；用户主动播放后就把控制权交还给播放器。
  let panelPause = null;
  function releasePanelPause(resume) {
    const p = panelPause;
    if (!p) return;
    panelPause = null;
    p.v.removeEventListener("play", p.onPlay);
    if (resume && !recording && currentKey().key === p.key && video() === p.v && p.v.paused && !p.v.ended) {
      const result = p.v.play();
      if (result && result.catch) result.catch(() => {}); // 浏览器可能阻止自动播放
    }
  }
  function pauseForPanel() {
    const v = video();
    if (!v || v.paused || v.ended || recording || panelPause) return;
    const onPlay = () => releasePanelPause(false);
    panelPause = { v, key: currentKey().key, onPlay };
    v.addEventListener("play", onPlay);
    v.pause();
  }
  let showCardId = null; // 点“新卡片”后要在侧栏里滚到并展开的那张
  let openTab = null;    // 侧栏要切到的标签页（从课程知识表跳到别的视频后，回来还在知识表）
  function togglePanel(force, options = {}) {
    if (!panel && force === false) return;
    if (!panel) {
      if (!options.auto) pauseForPanel();
      panel = document.createElement("iframe");
      panel.id = "va-panel";
      panel.allow = "autoplay";
      panel.src = chrome.runtime.getURL("panel.html");
      host().appendChild(panel);
      applyLayout();
      subtitles();
      paintMini();
      return;
    }
    const show = force ?? panel.style.display === "none";
    if (show && panel.style.display === "none" && !options.auto) pauseForPanel();
    if (!show) autoWidePanel = false;
    panel.style.display = show ? "" : "none";
    if (!show) releasePanelPause(true);
    syncDockLayout();
    syncPanelHandles();
    paintMini();
    if (show) pushState();
  }
  function pushState(extra = {}) {
    if (!panel || !panelReady) return;
    const k = currentKey();
    panel.contentWindow.postMessage({
      quickPhrases, triggerKey, type: "state", videoKey: k.key, returnPoint, recording: !!recording, recId: recording ? recording.id : null,
      title: meta && meta.key === k.key ? meta.title : document.title, showCard: showCardId,
      course: meta && meta.key === k.key ? meta.course || null : null, bvid: k.bvid || null, tab: openTab, ...extra,
    }, PANEL_ORIGIN);
    showCardId = null; openTab = null;
  }
  window.addEventListener("message", e => {
    if (e.origin !== PANEL_ORIGIN || !panel || e.source !== panel.contentWindow) return;
    const d = e.data || {};
    if (d.type === "ready") {
      panelReady = true;
      pushState({ custom: !!layout.panel });
      subtitleJob?.p.then(s => pushState({ subtitleStatus: s.status, subtitleDetail: s.detail || s.lanName || "" }));
    }
    if (d.type === "jump" || d.type === "jump-back") {
      d.type === "jump" ? jumpTo(d.t) : jumpBack();
      // 点的是侧栏里的时间/截图/跳回：焦点还给页面，回到待命框，豆包才能接着往里打字
      panel.blur(); window.focus(); setTimeout(standby, 0);
    }
    if (d.type === "quick-mark" && d.key === currentKey().key) quickMark(d.index);
    if (d.type === "open-video") openVideo(d.url, d.key, d.t);
    if (d.type === "focus-page") { panel.blur(); window.focus(); setTimeout(standby, 0); }
    if (d.type === "toggle-record") toggleRecord();
    if (d.type === "close") togglePanel(false);
    if (d.type === "speak-key" && !typing) {
      if (recording) stopRecord(); else toggleRecord(null, stt === "type");
    }
    if (d.type === "drag" && d.which === "panel") {
      if (dockActive) return; // 双栏时侧栏固定在右边
      if (d.phase === "start") {
        if (drag) endDrag();
        const r = panel.getBoundingClientRect();
        startDrag("panel", d.mode === "resize" ? "resize" : "move", r.left + (+d.x || 0), r.top + (+d.y || 0));
      }
      else if (d.phase === "move") dragTo(+d.dx || 0, +d.dy || 0);
      else { dragTo(+d.dx || 0, +d.dy || 0); endDrag(); }
    }
    if (d.type === "reset-layout" && d.which === "panel") resetLayout("panel");
  });
  document.addEventListener("fullscreenchange", () => {
    // 全屏时小面板和侧栏都搬进全屏的元素里（不然被播放器盖住），z-index 已是最大
    if (panel && panel.parentNode !== host()) { panelReady = false; host().appendChild(panel); }
    if (mini) ensureMini();
    const editor = typing?.box || recording?.box;
    if (editor && editor.parentNode !== host()) host().appendChild(editor);
    applyLayout();
  });

  // ---------- 课程知识表里点了别的视频的出处：打开那个视频，加载好后跳到那一刻，侧栏回到知识表 ----------
  const GOTO_KEY = "va-goto";
  async function openVideo(url, key, t) {
    let u;
    try { u = new URL(url); } catch (_) { return; }
    if (u.origin !== "https://www.bilibili.com") return;
    const originKey = currentKey().key;
    const saves = [...pendingSaves];
    if (recording) saves.push(finishRecord());
    if (saves.length && !(await Promise.all(saves)).every(Boolean)) return;
    if (recording || pendingSaves.size || currentKey().key !== originKey) return;
    u.searchParams.set("t", String(Math.max(0, Math.floor(t - LOOK_BACK)))); // B站自己认 ?t=，不会再跳到上次看的位置
    sessionStorage.setItem(GOTO_KEY, JSON.stringify({ key, t, at: Date.now() }));
    location.href = u.href;
  }
  (async () => {
    let g = null;
    try { g = JSON.parse(sessionStorage.getItem(GOTO_KEY) || "null"); } catch (_) {}
    sessionStorage.removeItem(GOTO_KEY);
    const u = new URL(location.href);
    if (u.searchParams.has("va_jump")) {
      try {
        const incoming = JSON.parse(u.searchParams.get("va_jump"));
        if (typeof incoming.key === "string" && Number.isFinite(incoming.t) && incoming.t >= 0) {
          g = { ...incoming, at: Date.now() };
        }
      } catch (_) {}
      u.searchParams.delete("va_jump");
      history.replaceState(history.state, "", u.href);
    }
    if (!g || Date.now() - g.at > 60000 || g.key !== currentKey().key) return;
    const want = Math.max(0, g.t - LOOK_BACK);
    for (let i = 0; i < 100 && !(video() && video().readyState >= 1); i++) await new Promise(r => setTimeout(r, 150));
    const v = video();
    if (!v) return;
    if (Math.abs(v.currentTime - want) > 2) v.currentTime = want;
    setTimeout(() => { const w = video(); if (w && Math.abs(w.currentTime - want) > 5) w.currentTime = want; }, 1500);
    openTab = "course";
    togglePanel(true);
    toast(`⏪ 跳到 ${fmt(g.t)}`);
  })().catch(() => {});

  // ---------- 快捷键（由扩展的 commands 转发过来） ----------
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === "video-probe") { sendResponse({ key: currentKey().key }); return; }
    if (msg.type === "rec-probe") { sendResponse({ alive: true }); return; }
    if (msg.type === "rec-aborted" && recording && recording.id === msg.id) {
      recording.micOk = false;
      if (recording.editor?.value.trim() || recording.liveText || (recording.stt === "ime" && imeTa?.value.trim())) finishRecord();
      else cancelRecord("录音中断，未保存", true);
      return;
    }
    if (msg.type === "speech-live" && recording && recording.id === msg.id) {
      const text = [msg.final, msg.interim].filter(Boolean).join("").trim();
      if (text && text !== recording.liveText) {
        recording.liveText = text;
        if (recording.editor && !recording.edited) recording.editor.value = text;
        if (!recording.edited && (!recording.editor || document.activeElement !== recording.editor)) scheduleIdleEnd();
      }
      if (msg.error) {
        recording.speechError = msg.error;
        clearTimeout(idleTimer);
        showVoiceEditor(recording);
      }
      paintMini();
      return;
    }
    if (msg.type !== "command") return;
    if (msg.cmd === "toggle-record") toggleRecord();
    if (msg.cmd === "jump-back") jumpBack();
    if (msg.cmd === "toggle-panel") togglePanel();
  });

  window.addEventListener("pagehide", () => {
    disarm();
    if (recording) cancelRecord("离开页面，已取消录音");
  });

  // ---------- B站换分 P / 换视频不刷新页面：跟着切 ----------
  setInterval(() => {
    const k = currentKey().key;
    if (k === metaKey) return;
    if (typing && typing.key !== k) closeTyping(false);
    releasePanelPause(false); // 换视频后不再恢复上一段的播放
    if (recording && recording.key !== k) finishRecord();
    metaKey = k;
    returnPoint = null;
    meta = null;
    pushState({ subtitleStatus: "loading" });
    if (panel) subtitles();
  }, 1000);
  metaKey = currentKey().key;

  // 扩展更新时只恢复同一文档最近的草稿，忽略网页 localStorage 中的旧内容。
  async function recoverDrafts() {
    if (!takeover) return;
    toast("插件已更新，已自动重新接上");
    const prefix = await draftPrefix;
    if (!prefix) return;
    const store = chrome.storage.local;
    const keys = store.getKeys ? await store.getKeys() : Object.keys(await store.get(null));
    for (const key of keys.filter(k => k.startsWith(prefix))) {
      const o = (await store.get(key))[key];
      if (!o || o.id === recording?.id) continue;
      const annKey = "ann:" + o.key;
      if (Date.now() - Date.parse(o.at) < 5 * 60_000 &&
          !(await store.get(annKey))[annKey]?.some(a => a.id === o.id)) await recoverDraft(o);
      await store.remove(key);
    }
  }
  async function recoverDraft(o) {
    const same = currentKey().key === o.key;
    const m = same ? await loadMeta() : { key: o.key, url: o.url };
    const subs = same ? await subtitles() : { status: "error", lines: [] };
    const from = o.start - CTX_BEFORE, to = o.end + CTX_AFTER;
    await saveAnnotation({
      id: o.id, course: m.course || null,
      video: { key: o.key, url: o.url, bvid: m.bvid || null, cid: m.cid || null, p: m.p || null, title: m.title || null, duration: m.duration || null },
      start: o.start, end: o.end, mode: "background",
      voice: o.text ? { audio_id: null, seconds: null, transcript: o.text, transcript_source: o.source } : null,
      frame: o.frame,
      teacher: { source: "bilibili-subtitle", status: subs.status, detail: subs.detail || null, lan: subs.lan || null,
        range: [Math.max(0, from), to], lines: subs.lines.filter(l => l.to >= from && l.from <= to) },
      playback: { rate_during: RATE_DURING, volume_during: null },
      status: "pending", recovered: true, created_at: o.at,
    });
    toast(`✅ 已补存插件更新前的那条口述（${fmt(o.start)}）`, 4000);
    pushState();
    chrome.runtime.sendMessage({ target: "background", type: "submit", key: o.key, id: o.id }).catch(() => {});
  }
  recoverDrafts().catch(e => {
    console.warn("[口述标注] 补存失败", e);
    toast("插件更新前的口述未能补存，请检查标注列表", 5000);
  });
})();
