// 侧栏和设置页共用的导出 / 备份 / 恢复动作（需要先加载 export.js、db.js）。
const VAExportUI = (() => {
  const X = self.VAExport;
  const getAll = async () => X.inlineShots(await chrome.storage.local.get(null)); // 截图从 shot: 放回标注里
  function download(name, data, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  const label = (courses, courseId) => courseId && courses.length === 1 ? X.safeName(courses[0].title) : "全部课程";

  // ---------- 导出到文件夹（Agent 项目）：选一次文件夹，之后一键增量更新 ----------
  // 文件夹句柄存在扩展自己的 IndexedDB 里（va-export / h / "dir"）
  function hdb(mode, fn) {
    return new Promise((ok, no) => {
      const req = indexedDB.open("va-export", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("h");
      req.onerror = () => no(req.error);
      req.onsuccess = () => { const tx = req.result.transaction("h", mode); const r = fn(tx.objectStore("h")); tx.oncomplete = () => ok(r && r.result); tx.onerror = () => no(tx.error); };
    });
  }
  const getDir = () => hdb("readonly", s => s.get("dir")).catch(() => null);
  const setDir = h => hdb("readwrite", s => s.put(h, "dir"));
  async function pickFolder() {
    if (!self.showDirectoryPicker) throw new Error("这个浏览器不支持直接写文件夹，用下面的“下载 zip”");
    const h = await showDirectoryPicker({ id: "va-export", mode: "readwrite" });
    await setDir(h);
    return h.name;
  }
  async function folderName() { const h = await getDir(); return h ? h.name : null; }
  // 在 FileSystemDirectoryHandle 上实现 export.js 要的 read / write
  function dirFs(root) {
    const parts = p => p.split("/").filter(Boolean);
    async function dirOf(p, create) {
      let d = root;
      for (const n of parts(p).slice(0, -1)) d = await d.getDirectoryHandle(n, { create });
      return d;
    }
    return {
      async read(p) {
        try { const f = await (await (await dirOf(p, false)).getFileHandle(parts(p).pop())).getFile(); return new Uint8Array(await f.arrayBuffer()); }
        catch (e) { if (e.name === "NotFoundError" || e.name === "TypeMismatchError") return null; throw e; }
      },
      async write(p, data) {
        const fh = await (await dirOf(p, true)).getFileHandle(parts(p).pop(), { create: true });
        const w = await fh.createWritable();
        await w.write(data); await w.close();
      },
    };
  }
  // ask=true：在有用户点击的页面里可以弹权限框；侧栏里没权限就返回 need-permission，让调用方打开设置页
  // 学科归并：storage "subjects" = { map: { 课程 id: 学科名 }, auto: { 课程 id: true（模型归的） } }
  // 还没归过的课程一次问模型；没 Key 或失败就先按课程名，不记下来，下次再试
  async function resolveSubjects(all) {
    const st = (await chrome.storage.local.get("subjects")).subjects || { map: {}, auto: {} };
    st.map = st.map || {}; st.auto = st.auto || {};
    const courses = X.collect(all);
    const todo = courses.filter(c => !st.map[c.id]);
    let note = "";
    if (todo.length && all.exportClassify !== false) {
      const existing = [...new Set(Object.values(st.map))];
      const req = todo.map(c => ({ id: c.id, title: c.title, uploader: c.uploader, tname: c.tname,
        videos: c.videos.map(v => v.title || v.key), cards: c.videos.flatMap(v => v.items.map(a => a.card && a.card.title)).filter(Boolean) }));
      const got = await chrome.runtime.sendMessage({ target: "background", type: "classify-subjects", courses: req, existing }).catch(() => null);
      if (got && typeof got === "object" && !got.error) {
        const fresh = (await chrome.storage.local.get("subjects")).subjects || { map: {}, auto: {} }; // 合并写入
        fresh.map = { ...(fresh.map || {}) }; fresh.auto = { ...(fresh.auto || {}) };
        const said = [];
        for (const c of todo) if (got[c.id] && !fresh.map[c.id]) { fresh.map[c.id] = got[c.id]; fresh.auto[c.id] = true; said.push(`“${c.title}”→${got[c.id]}`); }
        await chrome.storage.local.set({ subjects: fresh });
        Object.assign(st, fresh);
        if (said.length) note = `新课程归到：${said.join("，")}（不对就到设置页改）`;
      } else note = "没能自动归学科（没填 API Key 或请求失败），先按课程名分文件夹";
    }
    return { map: st.map, note };
  }
  async function syncFolder(ask) {
    const h = await getDir();
    if (!h) return { need: "folder" };
    let p = await h.queryPermission({ mode: "readwrite" });
    if (p !== "granted" && ask) p = await h.requestPermission({ mode: "readwrite" }).catch(() => "denied");
    if (p !== "granted") return { need: "permission", name: h.name };
    const all = await getAll();
    if (!X.collect(all).length) return { msg: "还没有标注，没东西可导出" };
    const subj = await resolveSubjects(all);
    const r = await X.syncProject(dirFs(h), all, { subjectMap: subj.map });
    const parts = [`已更新“${h.name}”：${r.courses} 个学科，写了 ${r.written.length} 个文件，${r.unchanged} 个没变`];
    if (subj.note) parts.push(subj.note);
    if (r.conflicts.length) parts.push(`${r.conflicts.length} 个你改过的没覆盖，新版本存成了 .new 文件：${r.conflicts.slice(0, 3).join("、")}${r.conflicts.length > 3 ? " 等" : ""}`);
    return { msg: parts.join("；"), result: r };
  }
  // 不能写文件夹时：同样的目录结构打成 zip 下载
  async function zipProject() {
    const all = await getAll();
    if (!X.collect(all).length) return "还没有标注，没东西可导出";
    const subj = await resolveSubjects(all);
    const { files, subjects: courses } = X.agentProjectFiles(all, { subjectMap: subj.map });
    download(`口述标注-${X.today()}.zip`, X.zip(files.map(f => ({ name: f.path, data: f.data }))), "application/zip");
    return `已下载 zip：${courses.length} 个学科，每个学科一个文件夹（解压后用 Claude Code / OpenCode 打开）`;
  }
  async function anki(courseId) {
    const all = await getAll();
    const courses = X.collect(all, courseId);
    const r = X.ankiText(all, { courseId });
    if (!r.count) return "还没有生成好的卡片，没东西可导出" + (r.skipped ? `（${r.skipped} 条标注还没出卡）` : "");
    download(`口述标注-Anki-${label(courses, courseId)}-${X.today()}.txt`, r.text, "text/plain");
    return `已导出 ${r.count} 张 Anki 卡片${r.skipped ? `，${r.skipped} 条还没出卡的跳过了` : ""}。在 Anki 里“文件 → 导入”选这个文件，牌组和正反面会自动对上`;
  }
  const blobToDataUrl = b => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(b); });
  async function backup() {
    const all = await getAll();
    const audio = {};
    for (const items of Object.entries(all).filter(([k]) => k.startsWith("ann:")).map(([, v]) => v)) {
      for (const a of Array.isArray(items) ? items : []) {
        const id = a.voice && a.voice.audio_id;
        if (!id || audio[id]) continue;
        const b = await audioDB.get(id).catch(() => null);
        if (b) audio[id] = await blobToDataUrl(b);
      }
    }
    const data = X.makeBackup(all, audio);
    download(`口述标注-备份-${X.today()}.json`, JSON.stringify(data), "application/json");
    return `已备份 ${data.counts.annotations} 条标注、${data.counts.audio} 段录音（API Key 不在备份里）`;
  }
  async function restore(file) {
    let b;
    try { b = X.checkBackup(JSON.parse(await file.text())); } catch (e) { return "❌ 读不了这个文件：" + (e.message || e); }
    const r = await chrome.runtime.sendMessage({ target: "background", type: "restore", storage: b.storage, version: b.version });
    if (!r || !r.ok) return "❌ 恢复失败：" + ((r && r.error) || "后台没有响应");
    let audio = 0;
    for (const [id, url] of Object.entries(b.audio || {})) {
      if (await audioDB.get(id).catch(() => null)) continue;
      const blob = await (await fetch(url)).blob();
      await audioDB.put(id, blob); audio++;
    }
    const s = r.stats;
    return `✅ 已恢复 ${s.annotations} 条标注（本机已有的 ${s.kept} 条没动）、${audio} 段录音、${s.knowledge} 份知识表、${s.subtitles} 份字幕`;
  }
  return { resolveSubjects, pickFolder, folderName, syncFolder, zipProject, dirFs, anki, backup, restore };
})();
