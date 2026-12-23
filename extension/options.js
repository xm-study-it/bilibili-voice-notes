const DEFAULTS = { baseUrl: "https://api.deepseek.com", model: "deepseek-flash", apiKey: "" };
const $ = id => document.getElementById(id);
const msg = t => $("msg").textContent = t;

function endpoint(value) {
  try {
    const u = new URL(value.trim() || DEFAULTS.baseUrl);
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null;
    return u;
  } catch { return null; }
}

let legacyMode = false;
let keyOrigin = DEFAULTS.baseUrl;
function checkOrigin() {
  const origin = endpoint($("baseUrl").value)?.origin;
  if (origin === keyOrigin) return true;
  keyOrigin = origin;
  const hadKey = !!$("apiKey").value;
  $("apiKey").value = "";
  if (hadKey) msg("接口来源已变化，已清空输入框中的密钥。请填写新接口的 Key，保存后生效。");
  return !hadKey;
}
$("baseUrl").addEventListener("input", checkOrigin);
chrome.storage.local.get("llm").then(r => {
  const s = { ...DEFAULTS, ...(r.llm || {}) };
  legacyMode = s.mode === "local";
  if (legacyMode) {
    s.apiKey = "";
    $("legacy-model").hidden = false;
    $("model-settings").open = true;
    $("baseUrl").closest("details").open = true;
  }
  keyOrigin = endpoint(s.baseUrl)?.origin;
  for (const k of ["apiKey", "baseUrl", "model"]) $(k).value = s[k];
});

const PRESETS = {
  deepseek: { baseUrl: "https://api.deepseek.com", model: "deepseek-flash" },
  gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
};
for (const [name, p] of Object.entries(PRESETS)) {
  const btn = $("preset-" + name);
  if (btn) btn.onclick = () => {
    $("baseUrl").value = p.baseUrl;
    $("model").value = p.model;
    if (checkOrigin()) msg("已填入接口和模型，请核对 API Key 后保存。");
  };
}

async function save() {
  if (legacyMode && (!$("enable-direct").checked || !$("apiKey").value.trim())) {
    msg("仍为仅本机保存。启用直连需要勾选同意并重新填写密钥。");
    return null;
  }
  const url = endpoint($("baseUrl").value);
  if (!checkOrigin()) return null;
  if (!url) { msg("请输入有效的 HTTP 或 HTTPS 接口地址，请勿包含账号、参数或片段。"); return null; }
  const s = {
    apiKey: $("apiKey").value.trim(),
    baseUrl: url.href.replace(/\/+$/, ""),
    model: $("model").value.trim() || DEFAULTS.model,
  };
  if (url.origin !== DEFAULTS.baseUrl) {
    const origin = url.protocol + "//" + url.hostname + "/*";
    const ok = await chrome.permissions.request({ origins: [origin] });
    if (!ok) { msg("❌ 没有拿到访问 " + origin + " 的权限，没保存"); return null; }
  }
  await chrome.storage.local.set({ llm: s });
  legacyMode = false;
  $("legacy-model").hidden = true;
  return s;
}

const requested = new URLSearchParams(location.hash.slice(1));
const note = requested.get("note"), video = requested.get("video");
// 两个配置入口都保留视频标签页，返回时不刷新播放器。切过分 P 时另开原视频。
async function returnToVideo() {
  const tab = await chrome.tabs.getCurrent();
  const id = tab?.openerTabId;
  const source = id == null ? null : await chrome.tabs.sendMessage(id, { type: "video-probe" }).catch(() => null);
  if (source?.key === video) {
    const original = await chrome.tabs.update(id, { active: true });
    await chrome.windows.update(original.windowId, { focused: true });
    window.close();
    return;
  }
  const key = "ann:" + video;
  const item = (await chrome.storage.local.get(key))[key]?.find(a => a.id === note);
  const url = new URL(item?.video?.url || "about:blank");
  if (url.origin !== "https://www.bilibili.com") throw new Error("missing video");
  url.searchParams.set("t", Math.max(0, Math.floor(item.start || 0)));
  await chrome.tabs.update(tab.id, { url: url.href });
}

let submitted = false;
if (note && video) {
  $("save").textContent = "保存并生成这条卡片";
  $("model-settings").open = true;
  document.body.classList.add("api-view");
  document.title = "生成学习卡片 · 口述标注";
  $("api-intro").hidden = $("skip-api").hidden = false;
  $("apiKey").placeholder = "粘贴 API Key";
  $("skip-api").onclick = () => window.close();
  $("apiKey").focus();
  const key = "ann:" + video;
  chrome.storage.local.get(key).then(data => {
    const item = data[key]?.find(a => a.id === note);
    if (!item) {
      $("intro-status").textContent = "找不到这条标注，请返回视频查看";
      $("save").disabled = true;
      return;
    }
    const sec = Math.max(0, Math.floor(item.start || 0));
    const time = [Math.floor(sec / 60), sec % 60].map(v => String(v).padStart(2, "0")).join(":");
    const text = item.voice?.transcript?.trim() || "口述标注";
    $("intro-note").textContent = time + "  ·  " + (text.length > 80 ? text.slice(0, 80) + "…" : text);
  });
}
$("save").onclick = async () => {
  if (note && video && !$("apiKey").value.trim())
    return msg("请先填入 API Key。标注已保存在本机。");
  const button = $("save");
  button.disabled = true;
  try {
    if (submitted) return await returnToVideo();
    const s = await save();
    if (!s) return;
    if (!note || !video) return msg("已保存。已有标注可在列表中单独生成卡片。");
    const r = await chrome.runtime.sendMessage({ target: "background", type: "submit", key: video, id: note });
    if (!r || r.error || !["queued", "processing", "done", "pending"].includes(r.status))
      return msg("提交失败，请检查配置后重试。");
    submitted = true;
    button.textContent = "返回刚才的视频";
    $("skip-api").hidden = true;
    for (const field of ["apiKey", "baseUrl", "model"]) $(field).disabled = true;
    msg(r.status === "done" ? "卡片已生成。" : "已提交，卡片生成后会显示在视频侧栏。");
  } catch {
    msg(submitted ? "暂时无法返回，请再试一次。" : "保存或提交失败，请检查配置后重试。");
  } finally {
    button.disabled = false;
  }
};
$("test").onclick = async () => {
  if (!(await save())) return;
  msg("⏳ 正在用一条测试标注生成卡片…");
  const r = await chrome.runtime.sendMessage({ target: "background", type: "test-llm" });
  msg((r && r.ok ? "✅ " : "❌ ") + (r ? r.detail : "没有响应"));
};

// ---------- 我的提示词：存在 "prompts" = {global, courses: {课程id: 文字}}，和 llm 分开存，保存 Key 时不会被覆盖 ----------
const upState = { global: "", courses: {} };
const courseIdOf = a => String((a.course && a.course.id) || (a.video && (a.video.bvid || a.video.key)) || "").replace(/[^\w\-\u4e00-\u9fa5]/g, "_").slice(0, 80);
async function loadPrompts() {
  const all = await chrome.storage.local.get(null);
  Object.assign(upState, all.prompts || {});
  upState.courses = { ...((all.prompts || {}).courses || {}) };
  $("up-global").value = upState.global || "";
  const courses = new Map(); // 课程 id → 名字：来自标注和知识表
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith("ann:") && Array.isArray(v)) for (const a of v) {
      const id = courseIdOf(a);
      if (id && !courses.has(id)) courses.set(id, (a.course && a.course.title) || (a.video && a.video.title) || id);
    }
    if (k.startsWith("kn:") && v && v.course && !courses.has(k.slice(3))) courses.set(k.slice(3), v.course.title || k.slice(3));
  }
  const sel = $("up-course");
  if (courses.size) {
    sel.innerHTML = "";
    for (const [id, title] of courses) {
      const o = document.createElement("option");
      o.value = id; o.textContent = title + (upState.courses[id] ? " ✎" : "");
      sel.appendChild(o);
    }
    $("up-text").disabled = false;
  }
  showCourse();
}
function showCourse() { $("up-text").value = upState.courses[$("up-course").value] || ""; }
$("up-course").onchange = showCourse;
$("up-text").oninput = () => { const id = $("up-course").value; if (id) upState.courses[id] = $("up-text").value; };
$("up-save").onclick = async () => {
  const courses = {};
  for (const [id, t] of Object.entries(upState.courses)) if (id && String(t).trim()) courses[id] = String(t).trim();
  const prompts = { global: $("up-global").value.trim(), courses };
  await chrome.storage.local.set({ prompts });
  $("up-msg").textContent = `✅ 已保存：所有课程 ${prompts.global ? prompts.global.length + " 字" : "没填"}；单独设置了 ${Object.keys(courses).length} 门课。下一张卡片起生效。`;
  for (const o of $("up-course").options) o.textContent = o.textContent.replace(/ ✎$/, "") + (courses[o.value] ? " ✎" : "");
};
loadPrompts();

// ---------- 口述设置（和侧栏的转文字方式存在同一个 settings 里，合并写入） ----------
const IDLE_DEFAULT = 3.5;
chrome.storage.local.get("settings").then(r => {
  const s = r.settings || {};
  $("idleSec").value = s.idleSec || IDLE_DEFAULT;
  $("catchUp").checked = s.catchUp !== false;
  $("debugKeys").checked = !!s.debugKeys;
  fillShortcuts(s);
});
async function saveSpeech() {
  let idleSec = Number($("idleSec").value) || IDLE_DEFAULT;
  idleSec = Math.min(10, Math.max(1.5, idleSec));
  $("idleSec").value = idleSec;
  const cur = (await chrome.storage.local.get("settings")).settings || {};
  await chrome.storage.local.set({ settings: { ...cur, idleSec, catchUp: $("catchUp").checked, debugKeys: $("debugKeys").checked } });
  $("msg2").textContent = `✅ 已保存：停 ${idleSec} 秒算说完；${$("catchUp").checked ? "说完倒回补听" : "说完不倒回"}${$("debugKeys").checked ? "；按键调试已开（看页面控制台）" : ""}`;
}
$("idleSec").onchange = saveSpeech;
$("catchUp").onchange = saveSpeech;
$("debugKeys").onchange = saveSpeech;
// 快捷设置单独保存，不改变用户已选的听写方式和模型。
for (const [code, name] of Object.entries(VAKey.keys)) {
  if (VAKey.IS_MAC && code === "ctrlWin") continue;
  $("triggerKey").add(new Option(name, code));
}
const fields = VAKey.phrases().map((_, i) => {
  const row = document.createElement("div");
  row.className = "phrase";
  row.innerHTML = `<kbd>${i+1}</kbd><input aria-label="按钮 ${i+1}" maxlength="5" required><input aria-label="标注文字 ${i+1}" maxlength="150" required>`;
  $("phrases").append(row);
  return row.querySelectorAll("input");
});
function previewShortcuts() {
  const key = $("triggerKey").value;
  $("shortcut-preview").textContent = key === "off" ? "只用鼠标点击标记" :
    `单按 ${VAKey.label(key)} 开始或结束口述，按住加 1、2、3 快捷标记`;
  $("shortcut-msg").textContent = "";
}
function fillShortcuts(settings) {
  $("triggerKey").value = VAKey.normalize(settings.triggerKey);
  if (!$("triggerKey").value) $("triggerKey").value = "altRight";
  VAKey.phrases(settings).forEach(({label, text}, i) => {
    fields[i][0].value = label;
    fields[i][1].value = text;
  });
  previewShortcuts();
}
$("triggerKey").onchange = previewShortcuts;
$("phrases").oninput = previewShortcuts;
async function saveShortcuts() {
  const quickPhrases = fields.map(([label, text]) => ({ label: label.value.trim(), text: text.value.trim() }));
  if (quickPhrases.some(p => !p.label || !p.text)) {
    $("shortcut-msg").textContent = "名称和文字都要填写";
    return;
  }
  const { settings } = await chrome.storage.local.get("settings");
  await chrome.storage.local.set({ settings: { ...settings, triggerKey: $("triggerKey").value, quickPhrases } });
  $("shortcut-msg").textContent = "已保存，立即生效";
}
$("shortcut-save").onclick = saveShortcuts;
$("shortcut-reset").onclick = () => { fillShortcuts({}); return saveShortcuts(); };

// ---------- 导出与备份（全部课程） ----------
const classifyToggle = $("export-classify");
chrome.storage.local.get("exportClassify").then(({ exportClassify }) => {
  classifyToggle.checked = exportClassify !== false;
  classifyToggle.disabled = false;
});
classifyToggle.onchange = async () => {
  classifyToggle.disabled = true;
  try {
    await chrome.storage.local.set({ exportClassify: classifyToggle.checked });
  } catch {
    classifyToggle.checked = !classifyToggle.checked;
    $("ex-msg").textContent = "归类设置保存失败，请重试。";
  } finally { classifyToggle.disabled = false; }
};
async function exRun(fn, ...args) {
  $("ex-msg").textContent = "⏳ 处理中…";
  try { $("ex-msg").textContent = await fn(...args); }
  catch (e) { $("ex-msg").textContent = "❌ 出错了：" + (e.message || e); }
}
async function showFolder() {
  const n = await VAExportUI.folderName();
  $("ex-folder").textContent = n ? `导出到：${n}（换文件夹就再点一次“选择”）` : "还没选文件夹";
  $("ex-sync").disabled = !n;
  return n;
}
const syncNow = async () => {
  const r = await VAExportUI.syncFolder(true);
  if (r.need === "folder") return "先选一个导出文件夹";
  if (r.need === "permission") return `没有写入“${r.name}”的权限，再点一次“更新导出文件夹”并点允许`;
  return "✅ " + r.msg;
};
$("ex-pick").onclick = () => exRun(async () => {
  try { await VAExportUI.pickFolder(); } catch (e) { if (e.name === "AbortError") return "没选文件夹"; throw e; }
  await showFolder();
// 课程 → 学科（可以改）
async function showSubjects() {
  const all = await chrome.storage.local.get(null);
  const st = all.subjects || { map: {}, auto: {} };
  const courses = VAExport.collect(all);
  const box = $("subj-list");
  if (!courses.length) { box.textContent = "还没有课程"; return; }
  $("subj-names").replaceChildren(...[...new Set(Object.values(st.map || {}))].map(n => Object.assign(document.createElement("option"), { value: n })));
  box.replaceChildren(...courses.map(c => {
    const row = document.createElement("label"); row.className = "chk subj";
    const name = document.createElement("span"); name.style.flex = "1";
    name.textContent = (c.uploader ? c.uploader + " · " : "") + c.title + (st.auto && st.auto[c.id] ? "（自动）" : "");
    const inp = Object.assign(document.createElement("input"), { value: (st.map || {})[c.id] || "", placeholder: "下次导出时自动归类" });
    inp.setAttribute("list", "subj-names"); inp.style.width = "40%"; inp.dataset.id = c.id;
    inp.onchange = async () => {
      const cur = (await chrome.storage.local.get("subjects")).subjects || { map: {}, auto: {} };
      cur.map = { ...(cur.map || {}) }; cur.auto = { ...(cur.auto || {}) };
      const v = inp.value.trim();
      if (v) cur.map[c.id] = v; else delete cur.map[c.id];
      delete cur.auto[c.id];
      await chrome.storage.local.set({ subjects: cur });
      $("ex-msg").textContent = v ? `✅ “${c.title}”以后导出到“${v}”` : `“${c.title}”下次导出时重新自动归类`;
    };
    row.append(name, inp);
    return row;
  }));
}
showSubjects();
chrome.storage.onChanged.addListener(ch => { if (ch.subjects && document.activeElement?.tagName !== "INPUT") showSubjects(); });
  return await syncNow();
});
$("ex-sync").onclick = () => exRun(syncNow);
$("ex-zip").onclick = () => exRun(VAExportUI.zipProject);
showFolder();
// 课程 → 学科（可以改）
async function showSubjects() {
  const all = await chrome.storage.local.get(null);
  const st = all.subjects || { map: {}, auto: {} };
  const courses = VAExport.collect(all);
  const box = $("subj-list");
  if (!courses.length) { box.textContent = "还没有课程"; return; }
  $("subj-names").replaceChildren(...[...new Set(Object.values(st.map || {}))].map(n => Object.assign(document.createElement("option"), { value: n })));
  box.replaceChildren(...courses.map(c => {
    const row = document.createElement("label"); row.className = "chk subj";
    const name = document.createElement("span"); name.style.flex = "1";
    name.textContent = (c.uploader ? c.uploader + " · " : "") + c.title + (st.auto && st.auto[c.id] ? "（自动）" : "");
    const inp = Object.assign(document.createElement("input"), { value: (st.map || {})[c.id] || "", placeholder: "下次导出时自动归类" });
    inp.setAttribute("list", "subj-names"); inp.style.width = "40%"; inp.dataset.id = c.id;
    inp.onchange = async () => {
      const cur = (await chrome.storage.local.get("subjects")).subjects || { map: {}, auto: {} };
      cur.map = { ...(cur.map || {}) }; cur.auto = { ...(cur.auto || {}) };
      const v = inp.value.trim();
      if (v) cur.map[c.id] = v; else delete cur.map[c.id];
      delete cur.auto[c.id];
      await chrome.storage.local.set({ subjects: cur });
      $("ex-msg").textContent = v ? `✅ “${c.title}”以后导出到“${v}”` : `“${c.title}”下次导出时重新自动归类`;
    };
    row.append(name, inp);
    return row;
  }));
}
showSubjects();
chrome.storage.onChanged.addListener(ch => { if (ch.subjects && document.activeElement?.tagName !== "INPUT") showSubjects(); });
$("ex-anki").onclick = () => exRun(VAExportUI.anki);
$("ex-backup").onclick = () => exRun(VAExportUI.backup);
$("ex-restore").onclick = () => $("ex-file").click();
$("ex-file").onchange = () => { const f = $("ex-file").files[0]; $("ex-file").value = ""; if (f) exRun(VAExportUI.restore, f); };
if (location.hash === "#export") $("export").scrollIntoView();

// ---------- 提示词试跑：上一版 vs 现在，用你的 Key 跑 3 条样例 ----------
$("trial-run").onclick = async () => {
  const llm = { ...DEFAULTS, ...((await chrome.storage.local.get("llm")).llm || {}) };
  if (llm.mode === "local" || !llm.apiKey) { $("trial-msg").textContent = "❌ 先在上面填 API Key 并保存"; return; }
  $("trial-run").disabled = true; $("trial-dl").hidden = true; $("trial-out").hidden = true;
  try {
    const rows = await PromptTrial.run({ apiKey: llm.apiKey, baseUrl: llm.baseUrl, model: llm.model }, t => $("trial-msg").textContent = "⏳ " + t);
    const md = PromptTrial.report(rows);
    await chrome.storage.local.set({ prompt_trial_last: { at: new Date().toISOString(), md } });
    $("trial-out").textContent = md; $("trial-out").hidden = false;
    $("trial-msg").textContent = "✅ 跑完了，结果在下面，也可以下载。";
    $("trial-dl").hidden = false;
    $("trial-dl").onclick = () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
      a.download = "提示词试跑-新旧对比.md"; a.click();
    };
  } catch (e) { $("trial-msg").textContent = "❌ " + (e.message || e); }
  finally { $("trial-run").disabled = false; }
};
chrome.storage.local.get("prompt_trial_last").then(r => {
  const l = r.prompt_trial_last;
  if (l && l.md) { $("trial-out").textContent = l.md; $("trial-out").hidden = false; $("trial-msg").textContent = "上次试跑：" + new Date(l.at).toLocaleString(); }
});
