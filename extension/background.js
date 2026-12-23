// 后台：转发快捷键；管理 offscreen 页（录麦克风只能在扩展自己的页面里做）；排队生成卡片。
importScripts("keyname.js", "simple-agent.js");
importScripts("drafts.js");
importScripts("usage-analytics.js");
importScripts("stats.js"); // 使用数据统计（只存本机）
try { importScripts("agent.js"); } catch (e) { /* 完整 Agent 还没放进来，就用简单版 */ }
importScripts("export.js");
importScripts("course-classifier.js");
function logUsage(event, data) {
  return Promise.all([Stats.log(event, data), UsageAnalytics.send(event)]).then(([result]) => result);
}
const OFFSCREEN = "offscreen.html";

async function ensureOffscreen() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (ctx.length) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN, reasons: ["USER_MEDIA"], justification: "录制口述标注",
  });
}

let openingOffscreen = null;
async function toOffscreen(msg) {
  // 共用同一次创建，避免两个页面同时创建文档，也让紧随 start 的取消按顺序到达。
  if (msg.type === "start" || msg.type === "delete") {
    openingOffscreen ||= ensureOffscreen().finally(() => { openingOffscreen = null; });
  }
  if (openingOffscreen) await openingOffscreen;
  return chrome.runtime.sendMessage({ target: "offscreen", ...msg });
}

async function sendToActiveTab(msg) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id) chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
}

chrome.commands.onCommand.addListener(cmd => sendToActiveTab({ type: "command", cmd }));
chrome.action.onClicked.addListener(() => sendToActiveTab({ type: "command", cmd: "toggle-panel" }));

// 插件安装 / 刷新后：已经打开的B站视频页里还是旧脚本（已断线），把新脚本注入进去，不用手动刷新页面
chrome.runtime.onInstalled.addListener(async details => {
  chrome.contextMenus.remove("va-settings", () => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create({ id: "va-settings", title: "设置", contexts: ["action"] });
  });
  // 第一次安装：打开首次使用引导
  if (details && details.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") }).catch(() => {});
  const tabs = await chrome.tabs.query({ url: ["https://www.bilibili.com/video/*", "https://www.bilibili.com/list/*", "https://www.bilibili.com/bangumi/play/*"] }).catch(() => []);
  for (const t of tabs) {
    chrome.scripting.insertCSS({ target: { tabId: t.id }, files: ["content.css"] }).catch(() => {});
    chrome.scripting.executeScript({ target: { tabId: t.id }, files: ["keyname.js", "content.js"] }).catch(() => {});
  }
});

chrome.contextMenus.onClicked.addListener(info => {
  if (info.menuItemId === "va-settings") chrome.tabs.create({ url: chrome.runtime.getURL("options.html") });
});

// 由仍持有麦克风的 offscreen 页核对归属，后台休眠再唤醒也能释放。关页时不新建文档。
function releaseTabRecording(tabId) {
  toOffscreen({ type: "release-tab", tabId }).catch(() => {});
}
chrome.tabs.onRemoved.addListener(releaseTabRecording);
chrome.tabs.onReplaced.addListener((added, removed) => releaseTabRecording(removed));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  // pushState 切分 P 也会进入 loading。等导航完成再确认原文档是否还在，给页面正常收尾的机会。
  if (change.status === "complete") toOffscreen({ type: "probe-tab", tabId }).catch(() => {});
});
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== "background") return;
  (async () => {
    if (["rec-start", "rec-stop", "rec-cancel"].includes(msg.type)) {
      const tabId = sender.tab?.id;
      if (tabId == null || typeof msg.id !== "string" || !msg.id) return { error: "invalid-session" };
      const res = await toOffscreen({ type: msg.type.slice(4), id: msg.id, speech: msg.speech,
        tabId, documentId: sender.documentId });
      if (msg.type === "rec-start" && msg.speech !== false && res?.error === "NotAllowedError") {
        chrome.tabs.create({ url: chrome.runtime.getURL("setup.html") });
      }
      return res;
    }
    if (["speech-live", "rec-aborted", "rec-probe"].includes(msg.type)) {
      if (sender.url !== chrome.runtime.getURL(OFFSCREEN) || sender.tab) return { error: "invalid-source" };
      const response = chrome.tabs.sendMessage(msg.tabId, { type: msg.type, id: msg.id,
        final: msg.final, interim: msg.interim, error: msg.error },
        msg.documentId ? { documentId: msg.documentId } : { frameId: 0 }).catch(() => {});
      if (msg.type === "rec-probe") return (await response) || { alive: false };
      return { ok: true };
    }
    if (msg.type === "submit") return submit(msg.key, msg.id, msg.force);
    if (msg.type === "ann-add") return addAnn(msg.key, msg.ann);
    if (msg.type === "ann-delete") return deleteAnn(msg.key, msg.id);
    if (msg.type === "merge-subject") return mergeSubject(msg.ids, msg.subject);
    if (msg.type === "stat") { const { e, t, ...rest } = msg.ev || {}; return e ? logUsage(String(e), rest) : null; }
    if (msg.type === "ann-transcript") {
      const a = await updateAnn(msg.key, msg.id, x => {
        x.voice = x.voice || { audio_id: null, seconds: null, transcript: null };
        x.voice.transcript = msg.text;
        x.voice.transcript_source = msg.source;
      });
      return { ok: !!a };
    }
    if (msg.type === "ann-sync") { // 本机后台模式：侧栏轮询到的状态
      for (const s of msg.items || []) {
        let fresh = false;
        await updateAnn(msg.key, s.id, x => { x.status = s.status; x.error = s.error || null; if (s.card) { fresh = !x.card; x.card = s.card; if (fresh) x.card_at = Date.now(); } });
        if (fresh) logUsage("card_done", { k: msg.key, id: s.id, local: true });
        else if (s.status === "failed") logUsage("card_fail", { k: msg.key, id: s.id, status: "failed", err: String(s.error || "").slice(0, 120) });
      }
      return { ok: true };
    }
    if (msg.type === "subtitles") return self.CardAgent?.saveTranscript?.(msg.key, msg.lines);
    if (msg.type === "course-notes") return self.CardAgent?.courseNotes ? CardAgent.courseNotes(msg.courseId) : null;
    if (msg.type === "test-llm") return testLLM();
    if (msg.type === "restore") return restoreBackup(msg.storage);
    if (msg.type === "classify-subjects") return classifySubjects(msg.courses, msg.existing);
    if (msg.type === "offer-api" || msg.type === "open-api") {
      const { llm, apiIntroSeen } = await chrome.storage.local.get(["llm", "apiIntroSeen"]);
      if ((msg.type === "offer-api" && apiIntroSeen) || llm?.apiKey || llm?.mode === "local") return;
      const a = await getAnn(msg.key, msg.id);
      if (!a || a.card) return;
      const params = new URLSearchParams({ video: msg.key, note: msg.id });
      await chrome.tabs.create({ url: chrome.runtime.getURL("options.html") + "#" + params,
        openerTabId: sender.tab.id, windowId: sender.tab.windowId });
      await chrome.storage.local.set({ apiIntroSeen: true });
      return { ok: true };
    }
    if (msg.type === "open-options") return chrome.tabs.create({ url: chrome.runtime.getURL("options.html") });
    if (msg.type === "stats-clear") return Stats.clear().then(() => ({ ok: true }));
    if (msg.type === "open-stats") return chrome.tabs.create({ url: chrome.runtime.getURL("stats.html") });
    if (msg.type === "delete-audio") return toOffscreen({ type: "delete", id: msg.id });
  })().then(sendResponse, e => sendResponse({ error: String(e) }));
  return true;
});

// ---------- 生成卡片 ----------
// 默认：插件直接调模型（填 API Key 就能用）。高级：发给本机 card-agent 后台（settings.mode = "local"）。
const CARD_SERVER = "http://127.0.0.1:8766";
const DEFAULTS = { mode: "direct", baseUrl: "https://api.deepseek.com", model: "deepseek-flash", apiKey: "" };
const MAX_RUNNING = 2;
const agent = () => self.CardAgent || self.SimpleAgent;

async function llmSettings() {
  return { ...DEFAULTS, ...((await chrome.storage.local.get("llm")).llm || {}) };
}

// 同一个视频的标注存在一个数组里（ann:<视频>），读-改-写必须排队，否则两次写会互相覆盖（卡片丢、刚存的标注丢）。
// 页面（content.js）和侧栏（panel.js）不再自己写 ann:，都发消息到这里写。
const annLocks = new Map();
function withAnnLock(key, fn) {
  const prev = annLocks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  annLocks.set(key, next.catch(() => {}));
  return next;
}
// ---------- 截图单独存：shot:<标注 id>（dataURL 字符串） ----------
// 以前截图放在 ann:<视频> 数组里，每次改一条的状态都要把整组截图重写一遍，标注多了很慢。
// 现在数组里只留 shot: true，截图要用时再按 id 取。旧数据在后台启动时自动搬过去。
const shotKey = id => "shot:" + id;
async function keysWith(prefix) {
  if (chrome.storage.local.getKeys) return (await chrome.storage.local.getKeys()).filter(k => k.startsWith(prefix));
  return Object.keys(await chrome.storage.local.get(null)).filter(k => k.startsWith(prefix));
}
async function getPrefixed(prefix, extra = []) { // 只读需要的键，不再 get(null) 把截图、字幕全读出来
  return chrome.storage.local.get([...(await keysWith(prefix)), ...extra]);
}
function takeShot(a) { // 把标注里的截图拿出来，返回要另存的键值
  if (typeof a.frame !== "string" || !a.frame) return null;
  const set = { [shotKey(a.id)]: a.frame };
  delete a.frame; a.shot = true;
  return set;
}
async function splitShots(k) { // 调用方要已经拿着这个视频的锁
  const cur = (await chrome.storage.local.get(k))[k];
  if (!Array.isArray(cur)) return 0;
  const shots = {};
  for (const a of cur) Object.assign(shots, takeShot(a) || {});
  const n = Object.keys(shots).length;
  if (!n) return 0;
  await chrome.storage.local.set(shots);       // 先存截图，再改数组：中途断了也不丢图
  await chrome.storage.local.set({ [k]: cur });
  return n;
}
async function migrateShots() {
  let n = 0;
  for (const k of await keysWith("ann:")) n += await withAnnLock(k.slice(4), () => splitShots(k));
  return n;
}
const shotsReady = migrateShots().catch(e => console.warn("[口述标注] 搬截图失败", e));
// 生成卡片、本机后台要用完整标注：把截图放回去（只放进副本）
async function withFrame(a) {
  if (!a || !a.shot || a.frame) return a;
  const f = (await chrome.storage.local.get(shotKey(a.id)))[shotKey(a.id)];
  return f ? { ...a, frame: f } : a;
}

async function addAnn(key, a) {
  return withAnnLock(key, async () => {
    const k = "ann:" + key;
    const cur = (await chrome.storage.local.get(k))[k] || [];
    // 更新补存和正常保存可能交错，同一条只追加一次。
    if (cur.some(item => item.id === a.id)) return { ok: true };
    const changes = takeShot(a) || {};
    if (Array.isArray(a.frames)) {
      if (a.frames.length) {
        changes["frames:" + a.id] = a.frames;
        a.frames = a.frames.length;
      } else delete a.frames;
    }
    cur.push(a);
    cur.sort((x, y) => x.start - y.start);
    try {
      // 一次写入标注和截图，避免留下只有图片的记录。
      await chrome.storage.local.set({ ...changes, [k]: cur });
    } catch (error) {
      // 音频已先写入 IndexedDB。只回滚本次会话，不能删除已有标注的录音。
      if (a.id && a.voice?.audio_id === a.id) {
        await toOffscreen({ type: "delete", id: a.id }).catch(e => console.warn("清理录音失败", e));
      }
      throw error;
    }
    return { ok: true };
  });
}
async function deleteAnn(key, id) {
  return withAnnLock(key, async () => {
    const k = "ann:" + key;
    const all = (await chrome.storage.local.get(k))[k] || [];
    const gone = all.find(x => x.id === id);
    const cur = all.filter(x => x.id !== id);
    await chrome.storage.local.set({ [k]: cur });
    await chrome.storage.local.remove([shotKey(id), "frames:" + id]);
    if (gone) logUsage("card_delete", { k: key, id, had_card: !!gone.card, card_title: gone.card?.title || "",
      said: (gone.voice?.transcript || "").slice(0, 60), title: gone.video?.title || "",
      age: gone.card_at ? Date.now() - gone.card_at : null });
    return { ok: true };
  });
}

async function getAnn(key, id) {
  const k = "ann:" + key;
  return ((await chrome.storage.local.get(k))[k] || []).find(x => x.id === id) || null;
}
async function updateAnn(key, id, patch) {
  return withAnnLock(key, async () => {
    const k = "ann:" + key;
    const cur = (await chrome.storage.local.get(k))[k] || [];
    const a = cur.find(x => x.id === id);
    if (!a) return null;
    if (typeof patch === "function") patch(a); else Object.assign(a, patch);
    await chrome.storage.local.set({ [k]: cur });
    return a;
  });
}
// 从备份恢复（设置页发来 backup.storage）：本机已有的不动，多的补进来。ann: 走同一把锁，免得和正在出卡的写互相覆盖
async function restoreBackup(storage) {
  const stats = { annotations: 0, kept: 0, knowledge: 0, subtitles: 0, settings: 0 };
  const add = s => { for (const k in stats) stats[k] += s[k] || 0; };
  const rest = {};
  for (const [k, v] of Object.entries(storage || {})) {
    if (!k.startsWith("ann:")) { rest[k] = v; continue; }
    await withAnnLock(k.slice(4), async () => {
      const cur = await chrome.storage.local.get(k);
      const m = VAExport.mergeBackup({ format: VAExport.BACKUP_FORMAT, storage: { [k]: v } }, cur);
      add(m.stats);
      if (Object.keys(m.set).length) await chrome.storage.local.set(m.set);
      await splitShots(k);
    });
  }
  const cur = await chrome.storage.local.get(Object.keys(rest));
  const m = VAExport.mergeBackup({ format: VAExport.BACKUP_FORMAT, storage: rest }, cur);
  add(m.stats);
  if (Object.keys(m.set).length) await chrome.storage.local.set(m.set);
  await migrateShots(); // 备份里的截图是放在标注里的：恢复后照样拆出去
  return { ok: true, stats };
}
// 口述文字或时间段变了才需要重新生成
const fingerprint = a => JSON.stringify([a.voice?.transcript || "", a.start, a.end]);
const courseRoutes = new Map();
async function mergeSubject(ids, subject) {
  const target = CourseClassifier.subjectFromTitle(subject);
  if (!target || !Array.isArray(ids) || ids.length < 1) return { error: "学科或课程编号无效" };
  const wanted = new Set(ids);
  const all = await getPrefixed("ann:");
  let count = 0;
  for (const [k, items] of Object.entries(all)) {
    if (!Array.isArray(items)) continue;
    for (const a of items) {
      const id = a.course?.id || a.video?.bvid || k.slice(4);
      if (!wanted.has(id)) continue;
      await updateAnn(k.slice(4), a.id, x => {
        if ((x.course?.id || x.video?.bvid || k.slice(4)) !== id) return;
        x.previous_course = x.previous_course || x.course || null;
        x.course = { ...target };
        if (x.card) x.card.course_id = target.id;
      });
      if (a.video?.bvid) await chrome.storage.local.set({ ["course-manual:" + a.video.bvid]: target });
      count++;
    }
  }
  return { ok: true, count };
}
async function routeCourse(key, ann, settings, signal) {
  const bvid = ann.video?.bvid;
  if (bvid) {
    const manual = (await chrome.storage.local.get("course-manual:" + bvid))["course-manual:" + bvid];
    if (manual?.id) return await updateAnn(key, ann.id, a => { a.course = manual; }) || ann;
  }
  // B站已经明确提供合集时，直接使用其合集编号。
  if (!bvid || ["bilibili-season", "bilibili-multipart"].includes(ann.video?.course_source || ann.course?.source)) return ann;
  const obvious = CourseClassifier.obviousSubject(ann);
  if (obvious) return await updateAnn(key, ann.id, a => { a.course = obvious; }) || ann;
  if (!settings.apiKey) return ann;
  const cacheKey = "course-route:v2:" + bvid;
  if (!courseRoutes.has(bvid)) {
    const job = (async () => {
      const cached = (await chrome.storage.local.get(cacheKey))[cacheKey];
      if (cached?.course?.id) return cached;
      const all = await getPrefixed("ann:");
      const decision = await CourseClassifier.classify(ann, all, settings, signal);
      await chrome.storage.local.set({ [cacheKey]: { ...decision, at: new Date().toISOString() } });
      return decision;
    })();
    courseRoutes.set(bvid, job);
    job.finally(() => courseRoutes.delete(bvid)).catch(() => {});
  }
  try {
    const decision = await courseRoutes.get(bvid);
    const updated = await updateAnn(key, ann.id, a => { a.course = { ...decision.course }; });
    return updated || ann;
  } catch (e) {
    if (signal?.aborted) throw e;
    console.warn("[口述标注] 课程归类失败，暂按原课程保存", e);
    return ann; // 失败不写缓存，下次可以重试。
  }
}

const waiting = [];          // [{ key, id }]
const running = new Map();   // id → AbortController

async function submit(key, id, force = false) {
  const s = await llmSettings();
  if (s.mode === "local") return submitLocal(key, id);
  const a = await getAnn(key, id);
  if (!a) return { error: "not-found" };
  if (!s.apiKey) {
    await updateAnn(key, id, { status: "nokey", error: null });
    return { status: "nokey" };
  }
  if (!force && a.card && a.card_fp === fingerprint(a) && a.status === "done") return { status: "done" };
  if (running.has(id)) {
    const job = running.get(id);
    if (job.fp !== fingerprint(a)) job.ctrl.abort(); // 生成中改了文字：中止旧请求，run() 会重新排队
    return { status: "processing" };
  }
  if (!waiting.some(j => j.id === id)) waiting.push({ key, id });
  await updateAnn(key, id, { status: "queued", error: null });
  pump();
  return { status: "queued" };
}

function pump() {
  while (running.size < MAX_RUNNING && waiting.length) run(waiting.shift());
}

async function run({ key, id }) {
  const ctrl = new AbortController();
  const job = { ctrl, fp: null };
  running.set(id, job);
  try {
    const s = await llmSettings();
    let a = await getAnn(key, id);
    if (!a) return;
    a = await routeCourse(key, a, s, ctrl.signal);
    const fp = job.fp = fingerprint(a);
    const t0 = Date.now();
    await updateAnn(key, id, { status: "processing", error: null });
    const card = await agent().generate(await withFrame(a), { apiKey: s.apiKey, model: s.model, baseUrl: s.baseUrl, signal: ctrl.signal });
    const now = await getAnn(key, id);
    if (!now) return;
    if (fingerprint(now) !== fp) { waiting.push({ key, id }); return; } // 生成期间你改了文字：这张作废，重来
    await updateAnn(key, id, { status: "done", error: null, card, card_fp: fp, card_at: Date.now() });
    logUsage("card_done", { k: key, id, ms: Date.now() - t0 });
  } catch (e) {
    if (ctrl.signal.aborted) { if (!waiting.some(j => j.id === id)) waiting.push({ key, id }); return; } // 改了文字被中止：重来
    await updateAnn(key, id, { status: "failed", error: e.message || String(e) });
    logUsage("card_fail", { k: key, id, status: "failed", err: String(e.message || e).slice(0, 120) });
  } finally {
    running.delete(id);
    pump();
  }
}

// Service worker 被浏览器回收后，之前排队/生成中的会卡住：醒来时接着做
async function resume() {
  await shotsReady;
  const all = await getPrefixed("ann:");
  for (const [k, items] of Object.entries(all)) {
    if (!k.startsWith("ann:")) continue;
    for (const a of items) {
      if ((a.status === "queued" || a.status === "processing") && !running.has(a.id)) submit(k.slice(4), a.id, true);
    }
  }
}
resume();

// 导出前给新课程归学科（一次请求归一批）：不同 UP 主讲的同一门课归到同一个学科文件夹。
// 没填 Key 或请求失败：返回 null，调用方就用课程名当学科。
async function classifySubjects(courses, existing) {
  const s = await llmSettings();
  if (!s.apiKey || s.mode === "local" || !Array.isArray(courses) || !courses.length) return null;
  const sys = `你帮大学生把B站视频课归到“学科”文件夹。同一门大学课程归到同一个学科，不管是哪个 UP 主讲的、叫什么标题（比如“湖科大教书匠 计算机网络微课堂”和“王道 计网”都归到“计算机网络”）。
学科名用通用的课程名（如 计算机网络、计算机组成原理、操作系统、数据结构、编译原理、高等数学、线性代数），不带 UP 主、学校、年份、“考研”“期末”等字样。
已有学科能用就用，名字要一字不差。实在看不出是哪门课，就用课程标题本身。
只输出 JSON 对象：{"<课程 id>": "<学科名>", ...}，每个课程 id 都要有。`;
  const user = `已有学科：${(existing || []).join("、") || "（还没有）"}\n\n要归类的课程：\n` + courses.map(c =>
    `- id: ${c.id}\n  标题: ${c.title}\n  UP 主: ${c.uploader || "未知"}\n  B站分区: ${c.tname || "未知"}\n  视频: ${(c.videos || []).slice(0, 5).join("；")}\n  卡片标题: ${(c.cards || []).slice(0, 8).join("、") || "（无）"}`).join("\n");
  try {
    const r = await fetch(`${s.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.apiKey}` },
      body: JSON.stringify({ model: s.model, temperature: 0, response_format: { type: "json_object" }, thinking: { type: "disabled" },
        messages: [{ role: "system", content: sys }, { role: "user", content: user }] }),
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    const out = JSON.parse(j.choices?.[0]?.message?.content || "{}");
    const map = {};
    for (const c of courses) if (typeof out[c.id] === "string" && out[c.id].trim()) map[c.id] = out[c.id].trim().slice(0, 30);
    return map;
  } catch (e) { return null; }
}

async function testLLM() {
  const s = await llmSettings();
  if (s.mode === "local") {
    try { return { ok: true, detail: JSON.stringify(await (await fetch(CARD_SERVER + "/health")).json()) }; }
    catch (e) { return { ok: false, detail: "连不上本机后台 " + CARD_SERVER }; }
  }
  const t0 = Date.now();
  try {
    const card = await agent().generate({
      id: "test", start: 60, end: 65, video: { title: "测试：概率论 1.1 随机事件", url: "" },
      voice: { transcript: "随机试验的可重复性是什么意思？" },
      teacher: { range: [30, 75], lines: [{ from: 40, to: 45, text: "随机试验有三个特点，第一是可以在相同条件下重复进行" }] },
    }, { apiKey: s.apiKey, model: s.model, baseUrl: s.baseUrl });
    return { ok: true, detail: `用 ${Date.now() - t0}ms 生成了一张测试卡片：《${card.title}》` };
  } catch (e) {
    return { ok: false, detail: e.message || String(e) };
  }
}

// ---------- 高级：本机 card-agent 后台 ----------
async function submitLocal(key, id) {
  const a = await withFrame(await getAnn(key, id));
  if (!a) return { error: "not-found" };
  try {
    const r = await fetch(CARD_SERVER + "/annotations", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(a),
    });
    const res = await r.json();
    await updateAnn(key, id, { status: res.status, error: res.error || null, ...(res.card ? { card: res.card, card_at: Date.now() } : {}) });
    if (res.card) logUsage("card_done", { k: key, id, local: true });
    return res;
  } catch (e) {
    await updateAnn(key, id, { status: "offline", error: "连不上本机卡片后台（127.0.0.1:8766）" });
    logUsage("card_fail", { k: key, id, status: "offline" });
    return { error: "offline" };
  }
}

// 旧标注由用户在侧栏逐条生成，保存密钥不触发批量上传。
// ---------- 工具栏图标角标：有失败 的标注时显示红色数字，都好了就清空 ----------
let badgeTimer = null;
const BADGE_WINDOW_MS = 24 * 3600 * 1000; // 只算最近 24 小时的，老的失败不一直挂着
const annTime = a => (a.created_at && Date.parse(a.created_at)) || parseInt(String(a.id || "").replace(/^ann_/, ""), 36) || 0;
const BAD_STATUS = ["failed", "offline"];
const badByKey = new Map(); // ann:<视频> → 最近 24 小时没出卡的 id 和时间
let badgeLoaded = null;
function noteBad(k, items) {
  const bad = (Array.isArray(items) ? items : []).filter(a => BAD_STATUS.includes(a.status)).map(a => annTime(a));
  if (bad.length) badByKey.set(k, bad); else badByKey.delete(k);
}
async function updateBadge() {
  // 第一次读一遍全部标注（截图已经拆出去，数组很小）；之后只用变化通知里带的新值，不再每次读全部历史
  badgeLoaded = badgeLoaded || getPrefixed("ann:").then(all => { for (const [k, v] of Object.entries(all)) if (!badByKey.has(k)) noteBad(k, v); });
  await badgeLoaded;
  const since = Date.now() - BADGE_WINDOW_MS;
  let bad = 0;
  for (const ts of badByKey.values()) bad += ts.filter(t => t >= since).length;
  await chrome.action.setBadgeBackgroundColor({ color: "#e0245e" });
  await chrome.action.setBadgeText({ text: bad ? String(bad) : "" });
  await chrome.action.setTitle({ title: bad ? `口述标注：最近 24 小时有 ${bad} 条卡片没生成出来，点开列表看看` : await idleTitle() });
}
// 图标提示里的按键名：Mac 右 Option / Option+B，Windows 右 Alt（或设置的左 Ctrl+Win）/ Alt+B
let isMac = null;
async function idleTitle() {
  if (isMac === null) isMac = await chrome.runtime.getPlatformInfo().then(i => i.os === "mac").catch(() => true);
  const { triggerKey, stt } = (await chrome.storage.local.get("settings")).settings || {};
  const action = stt === "ime" ? "用输入法口述" : "开始口述";
  const alt = isMac ? "Option" : "Alt";
  const key = VAKey.label(triggerKey);
  const tip = triggerKey === "off" ? "点击快捷语标记" : `单按${key}${action}，按住加 1/2/3 标记`;
  return `口述标注：${tip}，${alt}+L 标注列表，${alt}+B 跳回`;
}
chrome.storage.onChanged.addListener(ch => {
  if (ch.settings) updateBadge().catch(() => {}); // 换了口述键：图标提示跟着改
  const ks = Object.keys(ch).filter(k => k.startsWith("ann:"));
  if (!ks.length) return;
  for (const k of ks) noteBad(k, ch[k].newValue);
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => updateBadge().catch(() => {}), 200);
});
updateBadge().catch(() => {});

