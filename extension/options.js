const DEFAULTS = { mode: "direct", baseUrl: "https://api.deepseek.com", model: "deepseek-flash", apiKey: "" };
const $ = id => document.getElementById(id);
const msg = t => $("msg").textContent = t;

chrome.storage.local.get("llm").then(r => {
  const s = { ...DEFAULTS, ...(r.llm || {}) };
  for (const k of ["apiKey", "baseUrl", "model", "mode"]) $(k).value = s[k];
});

async function save() {
  const s = {
    apiKey: $("apiKey").value.trim(),
    baseUrl: ($("baseUrl").value.trim() || DEFAULTS.baseUrl).replace(/\/$/, ""),
    model: $("model").value.trim() || DEFAULTS.model,
    mode: $("mode").value,
  };
  // 换了别家接口：要先拿到访问那个网站的权限（DeepSeek 已经自带）
  if (s.mode === "direct" && !s.baseUrl.startsWith("https://api.deepseek.com")) {
    const origin = new URL(s.baseUrl).origin + "/*";
    const ok = await chrome.permissions.request({ origins: [origin] });
    if (!ok) { msg("❌ 没有拿到访问 " + origin + " 的权限，没保存"); return null; }
  }
  await chrome.storage.local.set({ llm: s });
  return s;
}

$("save").onclick = async () => { if (await save()) msg("✅ 已保存。回到B站视频页口述一条试试。"); };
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
  $("triggerKey").value = s.triggerKey === "ctrlWin" ? "ctrlWin" : "altRight";
  $("triggerRow").hidden = /Mac/.test(navigator.platform); // Mac 上只有右 Option
});
async function saveSpeech() {
  let idleSec = Number($("idleSec").value) || IDLE_DEFAULT;
  idleSec = Math.min(10, Math.max(1.5, idleSec));
  $("idleSec").value = idleSec;
  const cur = (await chrome.storage.local.get("settings")).settings || {};
  await chrome.storage.local.set({ settings: { ...cur, idleSec, catchUp: $("catchUp").checked, debugKeys: $("debugKeys").checked, triggerKey: $("triggerKey").value } });
  $("msg2").textContent = `✅ 已保存：停 ${idleSec} 秒算说完；${$("catchUp").checked ? "说完倒回补听" : "说完不倒回"}${$("debugKeys").checked ? "；按键调试已开（看页面控制台）" : ""}`;
}
$("idleSec").onchange = saveSpeech;
$("catchUp").onchange = saveSpeech;
$("debugKeys").onchange = saveSpeech;
$("triggerKey").onchange = saveSpeech;

// ---------- 导出与备份（全部课程） ----------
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
  if (!llm.apiKey) { $("trial-msg").textContent = "❌ 先在上面填 API Key 并保存"; return; }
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
