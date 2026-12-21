// 口述标注 · B站插件：页面里的部分（待命小框、跟着豆包开始/结束、变速降音量、补听、截帧、读字幕、跳转）
// 点一下右 Option 用豆包说话：插件跟着开始口述（视频放慢、降音量），豆包的字进一个看不见的输入框、状态显示在右上角小面板，停一会儿自动保存，
// 然后倒回开口处 1.5 倍速补听。Alt+L 标注列表；Alt+B 跳回刚才看的位置。
(() => {
  const RATE_DURING = 0.6;   // 口述时的播放速度
  const VOLUME_FACTOR = 0.2; // 口述时音量降到原来的 20%（外放时少串进录音）
  const LOOK_BACK = 3;       // 跳到标注时往前多留几秒
  const CTX_BEFORE = 30, CTX_AFTER = 10; // 标注前后取多少秒字幕
  const PANEL_ORIGIN = new URL(chrome.runtime.getURL("")).origin;
  const ORPHAN_KEY = "va-orphan-recording";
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
  const LIM = { mini: { minW: 160, maxW: 640, minH: 40, maxH: 600 }, panel: { minW: 320, maxW: 1000, minH: 300, maxH: 5000 } };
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
        pushState({ subtitleStatus: s.status, subtitleDetail: s.detail || s.lanName || "" });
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
  const storeKey = k => "ann:" + k;
  async function saveAnnotation(a) {
    // 交给后台排队写：后台同时在往同一个数组里写卡片结果，各写各的会互相覆盖
    const r = await chrome.runtime.sendMessage({ target: "background", type: "ann-add", key: a.video.key, ann: a });
    if (!r || !r.ok) throw new Error("保存失败：" + (r && r.error || "后台没响应"));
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
    if (secs >= MAX_SECONDS) stopRecord();
  }

  // 只用来“结束”：Esc、点提示条、停字自动结束、超时。不受半秒限制（刚开始就想停也要能停）
  function stopRecord() {
    if (!recording) return;
    lastToggle = 0;
    toggleRecord();
  }
  async function toggleRecord(arm) {
    // chrome.commands 和页面里的按键监听可能同时触发：半秒内只算一次
    if (Date.now() - lastToggle < 500) return;
    lastToggle = Date.now();
    if (!alive()) { orphaned(); return; }
    try { await toggleRecordInner(arm); }
    catch (e) {
      console.warn("[口述标注]", e);
      if (!alive()) orphaned();
      else if (recording) { const r = recording; recording = null; restore(r); toast("⚠️ 出错了，这条没保存：" + (e.message || e), 4000); }
    }
  }
  function restore(r) {
    clearInterval(tick); tick = null;
    const v = video();
    if (v && r) { v.playbackRate = r.rate; v.volume = r.volume; }
  }
  // 插件在 chrome://extensions 里刷新过以后，这个页面里的旧脚本就断线了
  // 插件刷新后：后台会把新版脚本重新注入这个页面（background.js 的 onInstalled）。
  // 旧脚本发现自己断线了，就把说到一半的口述暂存到页面的 localStorage，拆掉自己的待命框和侧栏，交给新脚本。
  let gone = false;
  function orphaned() {
    if (gone) return;
    gone = true;
    if (typing) closeTyping(false);
    const r = recording;
    recording = null;
    clearTimeout(idleTimer);
    restore(r);
    if (r) {
      const v = video();
      try {
        localStorage.setItem(ORPHAN_KEY, JSON.stringify({
          id: r.id, key: r.key, url: location.href, start: r.start, frame: r.frame || null,
          end: currentKey().key === r.key && v ? v.currentTime : r.start + (Date.now() - r.t0) / 1000 * RATE_DURING,
          text: imeTa ? imeTa.value.trim() : "", at: new Date().toISOString(),
        }));
      } catch (e) { /* 截图太大存不下就算了 */ }
    }
    imeBox?.remove(); imeBox = imeTa = null;
    panel?.remove(); panel = null;
    panelHandles?.remove(); panelHandles = null;
    clearDockLayout();
    if (document.documentElement.dataset.vaGen !== GEN) { mini?.remove(); return; } // 新脚本已经接手
    if (mini) mini.querySelector("#va-mini-b").style.display = "none";
    toast("插件刚更新过，请刷新这个页面（" + (IS_MAC ? "⌘+R" : "Ctrl+R") + "）再用" + (r ? "。刚才那条口述已暂存，刷新后自动补存" : ""), 6000);
  }
  setInterval(() => { if (!alive()) orphaned(); }, 1000);

  // 页面上的按键：右 Option 跟着豆包开始/结束；Esc 结束口述
  window.addEventListener("keydown", e => {
    if (typing) return; // 编辑文字时不转发给播放器
    onKey("down", e.key, e.repeat, e.code, e.ctrlKey, e.metaKey);
    if (e.key === "Escape" && recording) { e.stopPropagation(); stopRecord(); }
  }, true);
  window.addEventListener("keyup", e => { if (!typing) onKey("up", e.key, false, e.code, e.ctrlKey, e.metaKey); }, true);

  // ---------- 设置 ----------
  let stt = "ime"; // 默认用豆包等输入法转文字；"chrome" = Chrome 自带识别
  let idleMs = 3500, catchUpOn = true, debugKeys = false; // 停多久算说完；说完要不要倒回补听；按键调试日志（设置页可改）
  // 口述键：右 Option（Mac）/ 右 Alt（Windows，豆包默认）；Windows 豆包也可以改成“左 Ctrl+Win”，设置页里跟着选
  let triggerKey = "altRight";
  const keyLabel = () => triggerKey === "ctrlWin" ? "左 Ctrl+Win" : IS_MAC ? "右 Option" : "右 Alt";
  function applySettings(s = {}) {
    triggerKey = s.triggerKey === "ctrlWin" ? "ctrlWin" : "altRight";
    stt = s.stt || "ime";
    idleMs = Math.round((Number(s.idleSec) || 3.5) * 1000);
    catchUpOn = s.catchUp !== false;
    debugKeys = !!s.debugKeys;
  }
  chrome.storage.local.get("settings").then(r => applySettings(r.settings)).catch(() => {});
  chrome.storage.onChanged.addListener(ch => { if (ch.settings) applySettings(ch.settings.newValue); });

  // ---------- 右 Option：豆包的语音键 ----------
  // 右 Option 照样交给豆包（不拦），插件只是跟着它：
  //   点一下（不到 1.5 秒、中间没按别的键）→ 开始：记下按下那一刻的视频时间和截图，视频放慢（豆包同时开始听）
  //   豆包的字进框 → 角落里实时显示；停 idleMs 没新字 → 自动结束保存
  //   口述中再点一下（豆包停）→ 最后一次上屏后 1 秒结束
  //   开始后 8 秒还没出一个字 → 当成误按，取消，不存
  // Chrome 识别模式下：点一下开始，再点一下结束。
  const END_AFTER_TAP_MS = 1000;
  const tap = { downAt: 0, other: false, lastAltDown: 0 };
  const comboDown = new Set(); // 左 Ctrl+Win 模式下已经按下的那几个键
  function onKey(kind, key, repeat, code, ctrl, meta) {
    if (repeat) return;
    if (debugKeys) console.log(`[口述标注] ${kind} key=${key} code=${code}${recording ? "（口述中）" : ""}`);
    if (triggerKey === "ctrlWin") {
      // 两个键都按下 = 口述键按下；松开其中一个 = 口述键松开
      if (code === "ControlLeft" || code === "MetaLeft") {
        if (kind === "down") {
          comboDown.add(code);
          if (comboDown.size < 2) return;
        } else {
          const was = comboDown.size;
          comboDown.delete(code);
          if (was < 2) return;
          comboDown.clear();
        }
      } else { if (kind === "down") tap.other = true; return; }
    } else if (code !== "AltRight") {
      // Windows 上有些键盘布局的右 Alt 是 AltGr：会先/后跟一个假的左 Ctrl，不算“按了别的键”
      if (code === "ControlLeft" && Date.now() - tap.lastAltDown < 100) return;
      // 豆包 Windows 版“按一次 右Alt+空格”开始/结束：右 Alt 按着时的空格也不算别的键
      if (code === "Space" && tap.downAt) { return; }
      if (kind === "down") tap.other = true;
      return;
    }
    if (kind === "down") {
      if (code === "AltRight") tap.lastAltDown = Date.now();
      tap.downAt = Date.now(); tap.other = false;
      if (!recording && stt === "ime") armFromKey();
      return;
    }
    const held = Date.now() - tap.downAt;
    tap.downAt = 0;
    if (tap.other) { disarm(); return; } // Option+某个键（快捷键）：不是口述
    // 点一下、或者按住说话再松开（豆包 Windows 版默认长按右 Alt）都算：
    //   没在口述 → 从按下那一刻开始；按住期间已经出字开始了 → 松开就是说完
    if (held > 1500 && recording && stt === "ime") { endSoon(); return; }
    if (!recording) { if (stt === "ime") { if (armed) startFromArm(); } else toggleRecord(); return; }
    if (stt === "ime") endSoon(); else stopRecord();
  }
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
    standby(); // 光标万一不在待命框里，先放进去
    armed = { at: Date.now(), start: v.currentTime, frame: captureFrame(v) };
  }
  function disarm() { armed = null; }
  function startFromArm() {
    const a = armed;
    armed = null;
    lastToggle = 0;
    toggleRecord(a);
  }

  // ---------- 说完倒回补听 ----------
  // 口述时视频是 0.6 倍、小声在放，老师讲的你多半没听进去：结束后倒回开口那一刻，1.5 倍速补听到结束处，再恢复原速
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
  // 这个框完全看不见（1px、透明），只用来接住光标和豆包的字；口述状态都显示在右上角的小面板里。
  let imeBox = null, imeTa = null;
  function ensureImeBox() {
    if (!imeBox) {
      imeBox = document.createElement("div");
      imeBox.id = "va-ime";
      imeBox.innerHTML = '<textarea aria-label="口述标注：豆包的字会进这里" tabindex="-1"></textarea>';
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
      loadList();
    }
    if (imeBox.parentNode !== host()) host().appendChild(imeBox);
    ensureMini();
  }

  // ---------- 右上角小面板：只显示状态 + “看详情” ----------
  // 第一行：待命（蓝点=光标在，按右 Option 就能说；灰点=光标不在）/ 口述中 N 秒 / 刚才的提示 / 有几条没出卡 / 正在生成
  // 第二行：最新一张卡的标题（口述中换成豆包已经出的字）
  // “看详情”：打开右侧完整列表，滚到最新那张卡并展开。侧栏开着时小面板收起来。
  const BAD = ["failed", "nokey", "offline"], BUSY = ["pending", "queued", "processing"];
  let mini = null, listKey = null, list = [];
  const newCards = new Set(); // 本视频还没点开看过的新卡
  function ensureMini() {
    if (!mini) {
      mini = document.createElement("div");
      mini.id = "va-mini";
      mini.innerHTML = '<div id="va-mini-s"></div><div id="va-mini-c"></div><button id="va-mini-b" type="button">看详情</button>' +
        '<button id="va-mini-type" type="button" hidden>改为打字</button>' +
        '<button id="va-mini-r" type="button" title="回到默认位置和大小">复位</button><i id="va-mini-g" title="拖这里改大小"></i>';
      const b = mini.querySelector("#va-mini-b");
      b.addEventListener("mousedown", e => e.preventDefault()); // 不让按钮抢走光标
      b.addEventListener("click", e => { e.stopPropagation(); openDetails(); });
      mini.querySelector("#va-mini-type").addEventListener("click", async e => {
        e.stopPropagation();
        if (!recording || stt !== "ime" || imeTa?.value.trim()) return;
        const r = recording;
        await cancelRecord("已切换到打字");
        openTyping(r);
      });
      mini.querySelector("#va-mini-s").addEventListener("click", () => {
        if (recording) stopRecord();
        else if (stt === "type") toggleRecord();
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
    const ready = document.hasFocus() && imeTa && document.activeElement === imeTa;
    const bad = list.filter(a => BAD.includes(a.status));
    const busy = list.filter(a => BUSY.includes(a.status)).length;
    const done = list.filter(a => a.status === "done" && a.card);
    let st, cls;
    if (recording) {
      const secs = Math.round((Date.now() - recording.t0) / 1000);
      st = `口述中 ${secs} 秒 · ${recording.endRequested ? "马上保存" : "再点" + keyLabel() + " 保存"}`; cls = "rec";
    } else if (miniMsg) { st = miniMsg; cls = "msg"; }
    else if (bad.length) { st = `${bad.length} 条没出卡${bad.some(a => a.status === "nokey") ? "（没填 API Key）" : ""}`; cls = "bad"; }
    else if (busy) { st = `正在生成 ${busy} 张卡…`; cls = "busy"; }
    else if (stt === "type") { st = "待命 · 点" + keyLabel() + " 打字标注"; cls = "ready"; }
    else if (ready) { st = "待命 · 点" + keyLabel() + " 说话"; cls = "ready"; }
    else { st = "光标不在视频页 · 点一下视频"; cls = "idle"; }
    const last = done[done.length - 1];
    const c = recording ? (imeTa && imeTa.value.trim() ? "“" + imeTa.value.trim() + "”" : "") :
      last ? `${newCards.has(last.id) ? "新 · " : ""}${last.card.title || "学习卡片"}` : "";
    const want = {
      show: panelOpen || !video() ? "none" : "", cls, st, c, cShow: c ? "" : "none",
      b: list.length ? `看详情（${list.length}）` : "看详情",
    };
    mini.querySelector("#va-mini-type").hidden = !(recording && stt === "ime" && !imeTa?.value.trim());
    const was = miniShown;
    if (was.el === mini && Object.keys(want).every(k => want[k] === was[k])) return;
    if (was.el !== mini) miniShown = {};
    const put = (k, fn) => { if (miniShown[k] !== want[k]) fn(want[k]); };
    put("show", v => { mini.style.display = v; });
    put("cls", v => { mini.dataset.state = v; });
    put("st", v => { mini.querySelector("#va-mini-s").textContent = v; });
    put("c", v => { mini.querySelector("#va-mini-c").textContent = v; });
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
      dockActive = true;
      root.style.setProperty("--va-dock-width", width);
      root.classList.add("va-wide-dock");
      notifyPlayerResize();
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
        handle.title = "拖动调整详情窗口大小";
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
      el.style.top = clamp(R.t, 0, Math.max(0, vh - (h || 40))) + "px";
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

  function showList(l, before) {
    list = l;
    if (before) for (const a of l) if (a.status === "done" && before[a.id] !== "done") newCards.add(a.id);
    for (const id of [...newCards]) if (!l.some(a => a.id === id && a.status === "done")) newCards.delete(id);
    paintMini();
  }
  async function loadList() { // 打开视频、换分 P 时读一次
    const key = currentKey().key;
    if (listKey !== key) { newCards.clear(); list = []; }
    listKey = key;
    if (!alive()) return;
    const l = (await chrome.storage.local.get("ann:" + key))["ann:" + key] || [];
    if (listKey === key) showList(l, null);
  }
  function openDetails() {
    const done = list.filter(a => a.status === "done" && a.card);
    const target = [...newCards].pop() || (done[done.length - 1] || list[list.length - 1] || {}).id || null;
    if (target) stat("card_detail", { k: currentKey().key, id: target });
    newCards.clear();
    showCardId = target;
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
    if (stt !== "ime") return;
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
    checkWideAuto();
    if (panel || dockActive) {
      const before = dockActive;
      syncDockLayout();
      if (before !== dockActive) syncPanelHandles();
    }
    if (imeBox) { if (listKey !== currentKey().key) loadList(); else paintMini(); }
    if (stt !== "ime" || recording || !alive() || !video() || !document.hasFocus()) return;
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

  function openTyping(previous = null) {
    if (typing) return;
    const v = video();
    if (!v) return;
    const box = document.createElement("div");
    box.id = "va-typing";
    box.innerHTML = '<div class="va-typing-title">添加学习标注</div><textarea placeholder="写下你的疑问或想法…"></textarea><div class="va-typing-actions"><span>Ctrl / ⌘ + Enter 保存</span><button type="button" class="cancel">取消</button><button type="button" class="save">保存</button></div>';
    const wasPlaying = !v.paused && !v.ended;
    typing = { v, key: currentKey().key, start: previous?.start ?? v.currentTime, frame: previous?.frame || captureFrame(v), wasPlaying, box };
    if (wasPlaying) v.pause();
    host().appendChild(box);
    const ta = box.querySelector("textarea");
    box.querySelector(".cancel").onclick = () => closeTyping(false);
    box.querySelector(".save").onclick = () => closeTyping(true);
    box.addEventListener("keydown", e => {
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
      recording = { id: "ann_" + Date.now().toString(36), key: t.key, start: t.start, rate: t.v.playbackRate,
        volume: t.v.volume, frame: t.frame, t0: Date.now(), micOk: false, startFrom: "key",
        typedText: text, metaP: loadMeta(), subsP: subtitles() };
      finishRecord().catch(e => toast("⚠️ 保存失败：" + (e.message || e), 4000));
    }
    if (same && t.wasPlaying && t.v.paused && !t.v.ended) {
      const p = t.v.play(); if (p && p.catch) p.catch(() => {});
    }
  }
  async function toggleRecordInner(arm) {
    if (stt === "type" || typing) { typing ? closeTyping(true) : openTyping(); return; }
    const v = video();
    if (!v) { toast("⚠️ 这个页面上没找到视频"); return; }
    if (!recording) {
      endCatchUp("new"); // 还在补听就又开口：先恢复原速
      const id = "ann_" + Date.now().toString(36);
      // 开始时间和截图都用按下右 Option 那一刻的（没有就用现在）
      recording = { id, key: currentKey().key, start: arm ? arm.start : v.currentTime, rate: v.playbackRate, volume: v.volume, micOk: false,
        t0: arm ? arm.at : Date.now(), startFrom: arm || stt !== "ime" ? "key" : "text" };
      stat("rec_start", { k: recording.key, id, from: recording.startFrom });
      recording.metaP = loadMeta();
      recording.subsP = subtitles(); // 提前去拿字幕
      v.playbackRate = RATE_DURING;
      v.volume = recording.volume * VOLUME_FACTOR;
      recording.frame = arm && arm.frame ? arm.frame : captureFrame(v);
      showImeBox(); // 隐形输入框接字；计时和字显示在右上角小面板
      showRecordingToast();
      tick = setInterval(showRecordingToast, 1000);
      pushState();
      // 输入法模式：按下以后一直没出字，当成误按
      if (stt === "ime") {
        const r0 = recording;
        clearTimeout(noTextTimer);
        noTextTimer = setTimeout(() => {
          if (recording === r0 && !(imeTa && imeTa.value.trim()) && !composing) cancelRecord("没收到豆包的字，这次不算");
        }, NO_TEXT_CANCEL_MS);
      }
      const r = recording;
      // （stt 已经由 applySettings 跟着存储同步，不用再读一次；这里再读并用同名 const 会让上面用 stt 的地方报“初始化前访问”）
      if (r !== recording) return; // 期间已经结束（比如刚开始就按了 Esc）
      const res = await chrome.runtime.sendMessage({ target: "background", type: "rec-start", id, speech: stt !== "ime" }).catch(e => ({ error: String(e) }));
      if (r !== recording) { // 期间已经结束：刚开起来的录音要关掉，不然麦克风一直开着
        if (res && res.ok) chrome.runtime.sendMessage({ target: "background", type: "rec-stop" }).catch(() => {});
        return;
      }
      if (res && res.ok) r.micOk = true;
      else toast(res?.error === "NotAllowedError"
        ? "⚠️ 还没授权麦克风：已打开授权页。这条先只记时间和截图"
        : `⚠️ 录音没开起来（${res?.error}）。这条先只记时间和截图`, 4000);
    } else {
      await finishRecord();
    }
  }

  async function cancelRecord(why) {
    const r = recording;
    if (!r) return;
    recording = null;
    clearTimeout(idleTimer); clearTimeout(noTextTimer); composing = false;
    restore(r);
    hideImeBox();
    stat("rec_cancel", { k: r.key, id: r.id, why, sec: Math.round((Date.now() - r.t0) / 100) / 10 });
    if (r.micOk) chrome.runtime.sendMessage({ target: "background", type: "rec-stop" }).catch(() => {});
    toast("↩ " + why, 2500);
    pushState();
  }

  async function finishRecord() {
    const r = recording;
    if (!r) return;
    recording = null;
    const v = video();
    const sameVideo = currentKey().key === r.key;
    // 换了视频才结束的话，按放慢后的速度估一个结束时间
    const end = sameVideo && v ? v.currentTime : r.start + (Date.now() - r.t0) / 1000 * RATE_DURING;
    restore(r);
    clearTimeout(idleTimer); clearTimeout(noTextTimer); composing = false;
    const imeText = r.typedText || hideImeBox();
    if (panel && document.activeElement === panel) { panel.blur(); window.focus(); } // 焦点还给视频页
    paintMini();
    const frames = sameVideo ? framesFor(r.start - FB.before, end) : []; // 倒回补听前先取，补听会把进度拉回去
    if (sameVideo && startCatchUp(v, r.start, end, r.rate)) {
      toast(`✅ 已标注 · ↺ 倒回 ${fmt(r.start)}，${CATCHUP_RATE} 倍速补听到 ${fmt(end)}`, 3000);
    } else {
      toast(`✅ 已标注 ${fmt(r.start)} → ${fmt(end)}`);
    }
    const voice = r.micOk
      ? await chrome.runtime.sendMessage({ target: "background", type: "rec-stop" }).catch(e => ({ error: String(e) }))
      : null;
    const m = await r.metaP;
    const subs = await r.subsP;
    const from = r.start - CTX_BEFORE, to = end + CTX_AFTER;
    const said = (imeText || (voice && voice.ok && voice.transcript) || "").trim();
    stat("rec_save", { k: r.key, id: r.id, title: m.title || "", text: !!said, chars: said.length,
      sec: Math.round((Date.now() - r.t0) / 100) / 10, from: r.startFrom });
    await saveAnnotation({
      id: r.id,
      course: m.course || null,
      video: { key: r.key, url: location.href, bvid: m.bvid, cid: m.cid, p: m.p, title: m.title, duration: m.duration },
      start: r.start,
      start_from: r.startFrom, // key = 按右 Option 那一刻开始；text = 页面没收到按键，按豆包出字那一刻开始
      end,
      mode: "background",
      voice: imeText && !(voice && voice.ok) ? { audio_id: null, seconds: null, transcript: imeText, transcript_source: r.typedText ? "typed" : "ime" }
        : voice && voice.ok ? {
        audio_id: voice.id, seconds: voice.seconds,
        transcript: imeText || voice.transcript || null,
        transcript_source: imeText ? "ime" : voice.transcript ? "browser" : null,
        transcript_error: voice.transcript ? null : (voice.speechError || null),
      } : null,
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
      playback: { rate_during: RATE_DURING, volume_during: Math.round(r.volume * VOLUME_FACTOR * 100) / 100 },
      status: "pending",
      created_at: new Date().toISOString(),
    });
    pushState();
    // 发给本机卡片后台，后台排队生成卡片
    chrome.runtime.sendMessage({ target: "background", type: "submit", key: r.key, id: r.id }).catch(() => {});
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
      type: "state", videoKey: k.key, returnPoint, recording: !!recording, recId: recording ? recording.id : null,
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
    if (d.type === "open-video") openVideo(d.url, d.key, d.t);
    if (d.type === "focus-page") { panel.blur(); window.focus(); setTimeout(standby, 0); }
    if (d.type === "toggle-record") toggleRecord();
    if (d.type === "close") togglePanel(false);
    if (d.type === "key") onKey(d.kind, d.key, d.repeat, d.code);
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
    applyLayout();
  });

  // ---------- 课程知识表里点了别的视频的出处：打开那个视频，加载好后跳到那一刻，侧栏回到知识表 ----------
  const GOTO_KEY = "va-goto";
  function openVideo(url, key, t) {
    let u;
    try { u = new URL(url); } catch (_) { return; }
    if (u.origin !== "https://www.bilibili.com") return;
    if (recording) finishRecord();
    u.searchParams.set("t", String(Math.max(0, Math.floor(t - LOOK_BACK)))); // B站自己认 ?t=，不会再跳到上次看的位置
    sessionStorage.setItem(GOTO_KEY, JSON.stringify({ key, t, at: Date.now() }));
    location.href = u.href;
  }
  (async () => {
    let g = null;
    try { g = JSON.parse(sessionStorage.getItem(GOTO_KEY) || "null"); } catch (_) {}
    sessionStorage.removeItem(GOTO_KEY);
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
  chrome.runtime.onMessage.addListener(msg => {
    if (msg.type !== "command") return;
    if (msg.cmd === "toggle-record") toggleRecord();
    if (msg.cmd === "jump-back") jumpBack();
    if (msg.cmd === "toggle-panel") togglePanel();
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

  // 插件刷新前说到一半的口述：补存
  (async () => {
    let o = null;
    try { o = JSON.parse(localStorage.getItem(ORPHAN_KEY) || "null"); } catch (_) {}
    if (takeover) toast("插件已更新，已自动重新接上");
    if (!o) return;
    localStorage.removeItem(ORPHAN_KEY);
    const same = currentKey().key === o.key;
    const m = same ? await loadMeta() : { key: o.key, url: o.url };
    const subs = same ? await subtitles() : { status: "error", lines: [] };
    const from = o.start - CTX_BEFORE, to = o.end + CTX_AFTER;
    await saveAnnotation({
      id: o.id, course: m.course || null,
      video: { key: o.key, url: o.url, bvid: m.bvid || null, cid: m.cid || null, p: m.p || null, title: m.title || null, duration: m.duration || null },
      start: o.start, end: o.end, mode: "background",
      voice: o.text ? { audio_id: null, seconds: null, transcript: o.text, transcript_source: "ime" } : null,
      frame: o.frame,
      teacher: { source: "bilibili-subtitle", status: subs.status, detail: subs.detail || null, lan: subs.lan || null,
        range: [Math.max(0, from), to], lines: subs.lines.filter(l => l.to >= from && l.from <= to) },
      playback: { rate_during: RATE_DURING, volume_during: null },
      status: "pending", recovered: true, created_at: o.at,
    });
    toast(`✅ 已补存插件更新前的那条口述（${fmt(o.start)}）`, 4000);
    pushState();
    chrome.runtime.sendMessage({ target: "background", type: "submit", key: o.key, id: o.id }).catch(() => {});
  })().catch(e => console.warn("[口述标注] 补存失败", e));
})();
