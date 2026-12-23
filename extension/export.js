// 导出与备份：Markdown（按课程分文件夹，带截图，打成 zip）、Anki（文本导入文件）、完整 JSON 备份 / 恢复。
// 纯函数，不碰 chrome.*：侧栏、设置页、后台和 node 测试都用这一份。
(function (root) {
  "use strict";
  const fmt = t => { t = Math.max(0, Math.floor(t || 0)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
    const p = n => String(n).padStart(2, "0"); return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`; };
  const str = v => v == null ? "" : String(v);
  const esc = s => str(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // 文件名里不能有的字符换掉，太长截断
  const safeName = (s, fallback = "未命名") => (str(s).replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "") || fallback).slice(0, 60);
  const today = () => new Date().toISOString().slice(0, 10);

  // ---------- 整理：按课程 → 视频 → 标注 ----------
  // all = chrome.storage.local.get(null) 的结果。课程按 course.id，没有就按视频（和 agent.js 一致）
  function collect(all, onlyCourseId) {
    const courses = new Map();
    for (const [k, items] of Object.entries(all || {})) {
      if (!k.startsWith("ann:") || !Array.isArray(items) || !items.length) continue;
      const videoKey = k.slice(4);
      for (const a of items) {
        const cid = (a.course && a.course.id) || (a.video && a.video.bvid) || videoKey;
        if (onlyCourseId && cid !== onlyCourseId) continue;
        if (!courses.has(cid)) courses.set(cid, { id: cid, title: "", videos: new Map() });
        const c = courses.get(cid);
        c.title = c.title || (a.course && a.course.title) || (a.video && a.video.title) || "";
        c.uploader = c.uploader || (a.course && a.course.uploader) || null;
        c.tname = c.tname || (a.course && a.course.tname) || null;
        if (!c.videos.has(videoKey)) c.videos.set(videoKey, { key: videoKey, title: "", url: "", p: null, items: [] });
        const v = c.videos.get(videoKey);
        v.title = v.title || (a.video && a.video.title) || "";
        v.url = v.url || (a.video && a.video.url) || "";
        v.p = v.p || (a.video && a.video.p) || null;
        v.items.push(a);
      }
    }
    return [...courses.values()].map(c => ({
      ...c, title: c.title || c.id,
      videos: [...c.videos.values()].sort((x, y) => (x.p || 0) - (y.p || 0) || x.key.localeCompare(y.key))
        .map(v => ({ ...v, items: v.items.sort((x, y) => (x.start || 0) - (y.start || 0)) })),
    })).sort((x, y) => x.title.localeCompare(y.title));
  }
  // 截图单独存在 shot:<标注 id> 里（标注里只有 shot: true）：导出、备份前先放回标注里，
  // 备份文件的格式就和以前一样（截图在标注里），旧版插件也能恢复
  function inlineShots(all) {
    const out = {};
    for (const [k, v] of Object.entries(all || {})) {
      if (k.startsWith("shot:")) continue;
      out[k] = k.startsWith("ann:") && Array.isArray(v)
        ? v.map(a => a && a.shot && !a.frame && typeof all["shot:" + a.id] === "string" ? (({ shot, ...rest }) => ({ ...rest, frame: all["shot:" + a.id] }))(a) : a)
        : v;
    }
    return out;
  }
  const courseIdOf = a => (a && a.course && a.course.id) || (a && a.video && a.video.bvid) || null;

  // 跳到视频的这一秒（B站认 ?t=秒）
  function timeUrl(a, v) {
    const base = (a.video && a.video.url) || (v && v.url) || "";
    if (!base) return "";
    try {
      const u = new URL(base);
      for (const k of [...u.searchParams.keys()]) if (!["p"].includes(k)) u.searchParams.delete(k);
      u.searchParams.set("t", String(Math.max(0, Math.floor(a.start || 0))));
      return u.toString();
    } catch (e) { return base; }
  }
  const cleanUrl = u => { try { const x = new URL(u); for (const k of [...x.searchParams.keys()]) if (k !== "p") x.searchParams.delete(k); return x.toString(); } catch (e) { return u || ""; } };
  const partLabel = v => (v.p ? `P${v.p} ` : "") + (v.title || v.key);

  // ---------- 导出成 Agent 项目（Claude Code / OpenCode 打开课程文件夹就能用） ----------
  // 一门课一个文件夹 = 一个项目；一个视频一个子文件夹 = 一个会话的材料。
  // 文件夹名第一次定下后记在清单（manifest）里，标题变了也沿用，免得再导出时多出一份。
  const quote = s => str(s).split(/\n/).map(l => "> " + l).join("\n");
  const pad2 = n => String(n).padStart(2, "0");
  function cardMd(c) {
    const out = [];
    if (c.answer) out.push(c.answer);
    if (c.place) out.push(`**在知识体系里：** ${c.place}`);
    if (c.key_points && c.key_points.length) out.push(c.key_points.filter(Boolean).map(k => "- " + k).join("\n"));
    if (c.teacher) out.push(`**老师原话：** ${c.teacher}`);
    if (c.question) out.push(`**我想问的：** ${c.question}`);
    if (c.detail) out.push(c.detail);
    if (c.why) out.push(`**为什么：** ${c.why}`);
    if (c.analogy) out.push(`**打个比方：** ${c.analogy}`);
    if (c.terms && c.terms.length) out.push("**术语：** " + c.terms.filter(t => t && t.term).map(t => `${t.term}：${t.explain || ""}`).join("；"));
    if (c.example) out.push("**例题：**\n\n```\n" + c.example + "\n```");
    if (c.pitfalls && c.pitfalls.length) out.push("**容易错：** " + c.pitfalls.filter(Boolean).join("；"));
    if (c.check) out.push(`**自测：** ${c.check}` + (c.check_answer ? `\n\n<details><summary>看答案</summary>\n\n${c.check_answer}\n\n</details>` : ""));
    return out.join("\n\n");
  }
  const imgName = a => `img/${safeName(a.id, "frame")}.${/^data:image\/png/.test(a.frame) ? "png" : "jpg"}`;
  // 一个视频的笔记：每条口述 + 卡片 + 截图；没有整份字幕时附上标注前后的字幕片段
  function videoNotes(course, v, hasSubs) {
    const lines = [`# ${v.title || v.key}`, "", `${v.course ? `课程：${v.course.title}${v.course.uploader ? `（UP 主：${v.course.uploader}）` : ""} · 学科：${course.title}` : `课程：${course.title}`}${v.p ? ` · P${v.p}` : ""}${v.url ? ` · [B站原视频](${cleanUrl(v.url)})` : ""}`, "",
      `${v.items.length} 条口述标注。时间链接点了跳回B站那一秒。${hasSubs ? "整份字幕在 字幕.md。" : "这个视频没有整份字幕，每条下面附了老师那段的字幕片段。"}`, ""];
    v.items.forEach((a, i) => {
      const c = a.card || null, t = fmt(a.start), url = timeUrl(a, v);
      lines.push(`## ${i + 1}. ${t} ${c && c.title ? c.title : (str(a.voice && a.voice.transcript).slice(0, 20) || "标注")}`, "");
      lines.push(url ? `[▶ ${t} → ${fmt(a.end)}](${url})` : `${t} → ${fmt(a.end)}`, "");
      if (a.frame && /^data:image\//.test(a.frame)) lines.push(`![${t}](${imgName(a)})`, "");
      lines.push(quote("我说：" + (str(a.voice && a.voice.transcript).trim() || "（没转出文字）")), "");
      if (c) lines.push(cardMd(c), "");
      else lines.push(`*（还没生成卡片：${a.status || "无"}）*`, "");
      const sub = (a.teacher && a.teacher.lines) || [];
      if (!hasSubs && sub.length) lines.push("<details><summary>老师这段讲了什么</summary>\n", sub.map(l => `- [${fmt(l.from)}] ${l.text}`).join("\n"), "\n</details>", "");
    });
    return lines.join("\n").replace(/\n{3,}/g, "\n\n");
  }
  function subtitlesMd(v, sub) {
    return `# ${v.title || v.key} · 字幕\n\n> B站字幕（多是语音识别，可能有错字）。共 ${sub.lines.length} 句。\n\n` +
      sub.lines.map(l => `[${fmt(l.from)}] ${l.text}`).join("\n") + "\n";
  }
  // 给 Agent 读的原始数据：不带截图和录音
  function cardsJson(v) {
    return JSON.stringify(v.items.map(a => {
      const card = a.card ? (({ _meta, layout, ...rest }) => rest)(a.card) : null;
      return { id: a.id, start: a.start, end: a.end, time: fmt(a.start), url: timeUrl(a, v), said: (a.voice && a.voice.transcript) || "",
        status: a.status || null, created_at: a.created_at || null, screenshot: a.frame ? imgName(a) : null, card };
    }), null, 2) + "\n";
  }
  // ---------- 知识表（照用户计组、编译原理学习项目的格式） ----------
  const LEVELS = ["未学习", "已接触", "已理解", "会做题", "能迁移"];
  const ERROR_TYPES_DOC = ["概念没有理解", "前置知识缺失", "公式使用错误", "计算或推导错误", "理解正确但表达不清晰"];
  const cell = s => str(s).replace(/\|/g, "\\|").replace(/\s*\n+\s*/g, " ");
  const day = iso => str(iso).slice(0, 10);
  const srcOf = it => [...new Set((it.sources || []).map(s => `${s.p ? "P" + s.p + " " : ""}${s.time || ""}`.trim()).filter(Boolean))].slice(-3).join("、");
  const knItems = (kn, kind) => Object.values((kn && kn.items) || {}).filter(i => i && i.kind === kind)
    .sort((a, b) => str(a.created_at).localeCompare(str(b.created_at)) || str(a.name).localeCompare(str(b.name)));
  function nextStep(st) {
    return { "未学习": "—", "已接触": "回看出处，在会话里用自己的话讲一遍", "已理解": "做 1–2 道题确认会做", "会做题": "换情境做一道综合题", "能迁移": "章节结束时复查" }[st] || "—";
  }
  // 插件这边看到的知识点（只读快照，每次导出更新）
  function knowledgeMd(course, kn) {
    const cs = knItems(kn, "concept");
    const stamp = `> 插件根据看视频时的口述自动记录，导出日期 ${today()}。**这是只读快照，每次导出会更新**；长期记录在课程根目录的 \`学习进度.md\`。\n> 口述最多只能证明到“已理解”，会做题、能迁移要在会话里做题才算。`;
    const count = LEVELS.map(l => `| ${l} | ${cs.filter(c => (c.status || "已接触") === l).length} |`).join("\n");
    const rows = cs.map((c, i) => `| K${pad2(i + 1)} | ${cell(c.name)} | ${c.status || "已接触"} | ${cell(c.evidence ? `${day((c.history || []).slice(-1)[0]?.at || c.updated_at)} 口述：“${c.evidence}”` : (c.content || "—"))} | ${cell(srcOf(c) || "—")} | ${day(c.created_at)} |`);
    const log = cs.flatMap(c => (c.history || []).map(h => ({ ...h, name: c.name }))).sort((a, b) => str(a.at).localeCompare(str(b.at)));
    const byDay = {};
    for (const h of log) (byDay[day(h.at)] = byDay[day(h.at)] || []).push(`- ${h.name}：${h.from} → ${h.to}（${h.p ? "P" + h.p + " " : ""}${h.time || ""}${h.evidence ? `，“${h.evidence}”` : ""}）`);
    return `# ${course.title} · 插件记录的知识点\n\n${stamp}\n\n## 状态统计\n\n| 状态 | 数量 |\n|---|---:|\n${count}\n\n` +
      `## 知识点\n\n| ID | 知识点 | 状态 | 最近证据 | 出处（视频 时间） | 首次记录 |\n|---|---|---|---|---|---|\n${rows.join("\n") || "| | （还没有） | | | | |"}\n\n` +
      `## 日志\n\n${Object.entries(byDay).map(([d, l]) => `### ${d}\n\n${l.join("\n")}`).join("\n\n") || "（还没有）"}\n`;
  }
  function mistakesMd(course, kn) {
    const ms = knItems(kn, "misconception");
    return `# ${course.title} · 插件记录的错误\n\n> 看视频时口述里说错的地方，插件自动记录，导出日期 ${today()}。只读快照；长期记录在 \`错题与薄弱点.md\`。\n\n` +
      `| 日期 | 出处 | 知识点 | 错误类型 | 具体表现 | 提示/补救 | 复查安排 | 结果 |\n|---|---|---|---|---|---|---|---|\n` +
      (ms.map(m => `| ${day(m.created_at)} | ${cell(srcOf(m) || "—")} | ${cell(m.name)} | ${cell(m.error_type || "—")} | ${cell(m.content)}${m.evidence ? `（原话：“${cell(m.evidence)}”）` : ""}${m.count > 1 ? `，出现 ${m.count} 次` : ""} | ${cell(m.remedy)} | ${cell(m.review)} | ${cell(m.result || "待复查")} |`).join("\n") || "| | | （还没有） | | | | | |") + "\n";
  }
  function questionsMd(course, kn) {
    const qs = knItems(kn, "question");
    const li = q => `- **${q.name}**：${q.content || ""}（${srcOf(q) || "—"}）`;
    return `# ${course.title} · 看视频时的疑问\n\n> 插件自动记录，导出日期 ${today()}。只读快照。\n\n## 待解决\n\n${qs.filter(q => !q.answered).map(li).join("\n") || "（没有）"}\n\n## 卡片已解答\n\n${qs.filter(q => q.answered).map(li).join("\n") || "（没有）"}\n`;
  }
  function formulasMd(course, kn) {
    const fs = knItems(kn, "formula");
    if (!fs.length) return null;
    return `# ${course.title} · 公式\n\n> 插件自动记录，导出日期 ${today()}。只读快照。\n\n| 公式 | 说明 | 出处 |\n|---|---|---|\n` + fs.map(f => `| ${cell(f.name)} | ${cell(f.content)} | ${cell(srcOf(f) || "—")} |`).join("\n") + "\n";
  }
  // 卡片里的自测题：题面和答案分两份（和练习题库 / 练习题答案与解析一样）
  function quizzes(course) {
    const out = [];
    for (const v of course.videos) {
      let n = 0;
      const multi = course.courses && course.courses.length > 1 && v.course;
      const ci = multi ? `C${course.courses.indexOf(v.course) + 1}-` : "";
      const cl = multi ? courseLabel(v.course) + " " : "";
      for (const a of v.items) if (a.card && a.card.check) out.push({ id: `${ci}${v.p ? "P" + v.p : "V"}-${pad2(++n)}`, src: `${cl}${v.p ? "P" + v.p + " " : ""}${fmt(a.start)}`, title: a.card.title || "", q: a.card.check, ans: a.card.check_answer || "" });
    }
    return out;
  }
  function quizMd(course, qs) {
    return `# ${course.title} · 视频自测题\n\n> 从卡片里收集的自测题，只放题面，答案在 \`自测题答案.md\`。插件导出，只读快照。\n\n| ID | 出处 | 卡片 | 题面 |\n|---|---|---|---|\n` +
      (qs.map(q => `| ${q.id} | ${q.src} | ${cell(q.title)} | ${cell(q.q)} |`).join("\n") || "| | | | （还没有） |") + "\n";
  }
  function quizAnsMd(course, qs) {
    return `# ${course.title} · 视频自测题答案\n\n> 先在 \`自测题.md\` 做题，做完再来对。\n\n| ID | 答案与思路 |\n|---|---|\n` + (qs.map(q => `| ${q.id} | ${cell(q.ans || "（卡片没给答案）")} |`).join("\n") || "| | （还没有） |") + "\n";
  }
  // 课程根目录的长期文件：只在第一次导出时建，之后归你和 Agent 维护，插件不再写
  function progressSeed(course, kn) {
    const cs = knItems(kn, "concept");
    return `# ${course.title}学习进度\n\n> 最后更新：${today()}（插件第一次导出时建立，之后由学习会话维护）  \n> 原则：讲过不等于掌握；只有真实回答、推导或做题证据才能升级状态。\n\n` +
      `## 知识点状态\n\n| ID | 知识点 | 状态 | 最近证据 | 下一步 |\n|---|---|---|---|---|\n` +
      (cs.map((c, i) => `| K${pad2(i + 1)} | ${cell(c.name)} | ${c.status || "已接触"} | ${cell(c.evidence ? `${day(c.updated_at)} 看视频时口述（${srcOf(c)}）：“${c.evidence}”` : `看视频时接触（${srcOf(c) || "—"}）`)} | ${nextStep(c.status || "已接触")} |`).join("\n") || "| | （还没有） | | | |") +
      `\n\n## 学习日志\n\n### ${today()}\n\n- 从“口述标注”插件导入：${cs.length} 个知识点。\n`;
  }
  function mistakesSeed(course, kn) {
    const ms = knItems(kn, "misconception");
    return `# 错题与薄弱点\n\n> 最后更新：${today()}。\n\n## 错题记录\n\n| 日期 | 题号 | 错误类型 | 具体表现 | 提示/补救 | 复查安排 | 结果 |\n|---|---|---|---|---|---|---|\n` +
      ms.map(m => `| ${day(m.created_at)} | 视频 ${cell(srcOf(m))} | ${cell(m.error_type || "概念没有理解")} | ${cell(m.content)}${m.evidence ? `（原话：“${cell(m.evidence)}”）` : ""} | ${cell(m.remedy)} | ${cell(m.review)} | ${cell(m.result || "待复查")} |`).join("\n") +
      `\n\n错误类型只使用以下分类：\n\n${ERROR_TYPES_DOC.map(t => "- " + t).join("\n")}\n`;
  }

  // README：写给接手的 agent 和自己看的总览（每次导出更新）
  function readmeMd(course, dirs, kn) {
    const n = course.videos.reduce((s, v) => s + v.items.length, 0);
    const cs = knItems(kn, "concept");
    const cnt = LEVELS.map(l => [l, cs.filter(c => (c.status || "已接触") === l).length]).filter(([, k]) => k).map(([l, k]) => `${l} ${k}`).join("、");
    const open = knItems(kn, "question").filter(q => !q.answered).length;
    const mis = knItems(kn, "misconception").length;
    return `# ${course.title}

> 写给接手的 agent：先读完本文件和 \`AGENTS.md\` 再动手。本文件由“口述标注”B站插件导出，导出日期 ${today()}，每次导出会更新。

- **来源**：B站视频课。我看视频时不暂停，按键口述疑问和想法；插件记下时间、截图、老师那段字幕，并生成了学习卡片。
- **规模**：${course.videos.length} 个视频，${n} 条口述标注${course.courses && course.courses.length > 1 ? `，来自 ${course.courses.length} 个B站课程：${course.courses.map(courseLabel).join("；")}` : ""}。
- **插件记录的进度**：${cs.length ? cnt : "还没有知识点"}${open ? `；${open} 个疑问待解决` : ""}${mis ? `；${mis} 处说错` : ""}。长期进度以 \`学习进度.md\` 为准。

## 目录

| 路径 | 内容 | 谁来写 |
|---|---|---|
| \`AGENTS.md\`（\`CLAUDE.md\` 引用它） | 怎么教、怎么记、一个视频一个会话 | 插件 |
| \`学习进度.md\` | 每个知识点的状态、证据、下一步，以及按天的学习日志 | 学习会话（插件只在第一次导出时建） |
| \`错题与薄弱点.md\` | 错题、错因、复查安排 | 学习会话（同上） |
| \`视频/<P01 标题>/\` | 一个视频一个文件夹：\`笔记.md\`（口述 + 卡片 + 截图）、\`字幕.md\`、\`卡片.json\`、\`img/\` | 插件 |
| \`插件知识表/\` | 插件从口述里记下的知识点、错误、疑问、公式、自测题（题面和答案分开） | 插件（只读快照） |

## 视频

| 视频 | 标注 | 卡片 |
|---|---:|---|
${course.videos.map(v => `| [${cell((course.courses && course.courses.length > 1 && v.course ? courseLabel(v.course) + " · " : "") + (v.p ? "P" + v.p + " " : "") + (v.title || v.key))}](<${dirs[v.key]}/笔记.md>) | ${v.items.length} | ${cell(v.items.map(a => a.card && a.card.title).filter(Boolean).join("、"))} |`).join("\n")}

## 怎么用 Agent 学

1. 一个视频开一个会话：进到 \`视频/\` 下那个视频的文件夹，运行 \`claude\`（或 \`opencode\`），说“开始”。
2. Agent 先读这个视频的笔记、\`学习进度.md\` 和待复查的错题，告诉你要过哪几个知识点。
3. 一个知识点一个知识点地一问一答：先讲原因和例子，再出 1–3 道题；答错先给提示。
4. 学完 Agent 更新 \`学习进度.md\` 和 \`错题与薄弱点.md\`。看完新视频，在B站侧栏点“导出”，这里会增量更新。

## 已知缺口

- 只有视频，没有课件和教材。字幕多是B站语音识别，可能有错字。
- 插件只凭口述记录状态，最多到“已理解”。会做题、能迁移要在学习会话里做题才能升级。
`;
  }
  function agentsMd(course) {
    return `# ${course.title} · 学习会话说明

我是学生。这门课是B站视频课，看的时候口述了疑问和想法，插件导出成了这个文件夹（目录见 \`README.md\`）。
你是这门课的辅导老师：用一问一答把每个知识点讲透、查实，最后形成扎实的知识体系。

## 一个视频一个会话

- 一个视频开一个会话：进到 \`视频/<那个视频>/\` 文件夹再启动（Claude Code 运行 \`claude\`，OpenCode 运行 \`opencode\`），这份说明会自动加载。也可以在课程根目录开会话，说“学 P3”。
- 会话开始：读那个视频的 \`笔记.md\`，再看 \`学习进度.md\` 里相关知识点的状态和 \`错题与薄弱点.md\` 里待复查的错题。先用三五行告诉我：这个视频我标了哪几处、涉及哪些知识点、各自什么状态、打算按什么顺序过。
- 需要老师原话时，按时间去 \`字幕.md\` 里查那一段，不要一次读完整份字幕。
- 涉及以前的视频，查 \`插件知识表/知识点.md\` 的出处，再读那个视频的 \`笔记.md\`。
- 这个学科可能合并了几个 UP 主的课程（\`视频/\` 下按“UP 主 · 课程”分开）。同一个知识点不同老师讲法不同时，可以对照着讲。

## 怎么教、怎么记（照我计组、编译原理的学法）

- 一次只推进一个知识点：先讲原因和直觉，再给完整例子，再出 1–3 道题。我还不会时不要直接出题。
- 读者是“没听课的自己”：先讲为什么，再讲是什么；大白话加比喻；术语、符号第一次出现就解释；例题一步不跳，数值自己验算。
- 纯概念少出题，重点放在计算题和要准确记忆的内容。
- 先让我用自己的话说，再纠正。答错先给提示，不直接给完整答案。
- 题面和答案分开：出题时不带答案，我答完再给。卡片里的自测题在 \`插件知识表/自测题.md\`，答案在 \`自测题答案.md\`，做之前不要打开答案。
- 字幕可能有错字；和正确知识矛盾时按正确的讲，并指出来。
- 不说客套话和空话，直接给结论。

## 状态和记录

- 状态：未学习 → 已接触 → 已理解 → 会做题 → 能迁移。**讲过不等于掌握**，有我本人作答证据才能升级。只是问过 = 已接触；我用自己的话把原因和边界说对 = 已理解；独立做对题 = 会做题；能用到新情境、综合题 = 能迁移。
- 每次学完更新 \`学习进度.md\`：状态、最近证据（写我的原话或作答，带日期和视频时间）、下一步，并在学习日志里记一笔。
- 错题写进 \`错题与薄弱点.md\`：日期、题号（或视频时间）、错误类型、具体表现、提示/补救、复查安排、结果。错误类型只用：${ERROR_TYPES_DOC.join("、")}。
- \`学习进度.md\` 里还没有、但 \`插件知识表/知识点.md\` 里有的知识点（新导出的视频），先补进来，状态照插件的，证据写“看视频时口述”。

## 插件再次导出时

- 插件只写有变化的文件，没变的不碰，**从不删除文件**。
- \`学习进度.md\`、\`错题与薄弱点.md\` 只在第一次导出时建，之后插件不再写，放心改。
- 插件写的文件（\`视频/\`、\`插件知识表/\`、\`README.md\`、本文件）如果被改过，插件不会覆盖，会把新版本存成旁边的 \`xxx.new.md\`。自己的整理请写进上面两个文件，或新建文件（比如 \`视频/P03 …/我的笔记.md\`）。
`;
  }
  // 学科：同一门课（不同 UP 主、不同合集）归到一个文件夹。subjectMap = { 课程 id: 学科名 }，没有的就用课程名
  const courseLabel = c => (c.uploader ? c.uploader + " · " : "") + c.title;
  function groupSubjects(courses, subjectMap) {
    const by = new Map();
    for (const c of courses) {
      const name = (subjectMap && subjectMap[c.id]) || c.title;
      if (!by.has(name)) by.set(name, { id: name, title: name, courses: [], videos: [] });
      const g = by.get(name);
      g.courses.push(c);
      for (const v of c.videos) g.videos.push({ ...v, course: c });
    }
    return [...by.values()];
  }
  // 几门课的知识表合成一份：同名知识点取最高状态，出处、历史合并
  function mergeKn(list) {
    const items = {};
    let updated = null;
    for (const kn of list.filter(Boolean)) {
      if (kn.updated_at && (!updated || kn.updated_at > updated)) updated = kn.updated_at;
      for (const [k, it] of Object.entries(kn.items || {})) {
        const cur = items[k];
        if (!cur) { items[k] = { ...it, sources: [...(it.sources || [])], history: [...(it.history || [])] }; continue; }
        const hi = LEVELS.indexOf(it.status || "") > LEVELS.indexOf(cur.status || "");
        items[k] = { ...cur, ...(hi ? { status: it.status, evidence: it.evidence || cur.evidence, updated_at: it.updated_at } : {}),
          content: cur.content || it.content, answered: cur.answered || it.answered,
          created_at: [cur.created_at, it.created_at].filter(Boolean).sort()[0],
          sources: [...(cur.sources || []), ...(it.sources || [])], history: [...(cur.history || []), ...(it.history || [])].sort((a, b) => str(a.at).localeCompare(str(b.at))) };
      }
    }
    return { items, updated_at: updated };
  }
  // 学科 → 文件列表 [{ path, data, seed? }]。manifest 里记着以前定下的文件夹名（会被更新），标题变了也沿用
  function agentProjectFiles(all, opts = {}) {
    const m = opts.manifest || {};
    m.subjects = m.subjects || {}; m.videos = m.videos || {};
    const courses = collect(all, opts.courseId);
    const subjects = groupSubjects(courses, opts.subjectMap);
    const files = [];
    const taken = new Set(Object.values(m.subjects));
    for (const c of subjects) {
      let dir = m.subjects[c.id];
      if (!dir) {
        dir = safeName(c.title);
        for (let n = 2; taken.has(dir); n++) dir = safeName(c.title) + " " + n;
        m.subjects[c.id] = dir; taken.add(dir);
      }
      const takenVideo = new Set(Object.values(m.videos).filter(d => d.startsWith(dir + "/")));
      const vdirs = {};
      for (const v of c.videos) {
        let vd = m.videos[v.key];
        if (!vd || !vd.startsWith(dir + "/")) {
          // 一个学科里只有一门同名课程：视频直接放 视频/ 下；归并了别的课程：再按“UP 主 · 课程”分一层
          const nest = c.courses.length > 1 || v.course.title !== c.title;
          const base = `${dir}/视频/${nest ? safeName(courseLabel(v.course)) + "/" : ""}${safeName((v.p ? "P" + pad2(v.p) + " " : "") + (v.title || v.key), v.key)}`;
          vd = takenVideo.has(base) ? base + " " + safeName(v.key) : base;
          m.videos[v.key] = vd; takenVideo.add(vd);
        }
        vdirs[v.key] = vd.slice(dir.length + 1);
        const sub = all["sub:" + v.key];
        const hasSubs = !!(sub && Array.isArray(sub.lines) && sub.lines.length);
        files.push({ path: `${vd}/笔记.md`, data: videoNotes(c, v, hasSubs) });
        if (hasSubs) files.push({ path: `${vd}/字幕.md`, data: subtitlesMd(v, sub) });
        files.push({ path: `${vd}/卡片.json`, data: cardsJson(v) });
        for (const a of v.items) if (a.frame && /^data:image\//.test(a.frame)) files.push({ path: `${vd}/${imgName(a)}`, data: dataUrlBytes(a.frame) });
      }
      const kn = mergeKn(c.courses.map(x => all["kn:" + x.id]));
      files.push({ path: `${dir}/README.md`, data: readmeMd(c, vdirs, kn) });
      files.push({ path: `${dir}/AGENTS.md`, data: agentsMd(c) });
      files.push({ path: `${dir}/CLAUDE.md`, data: "@AGENTS.md\n" }); // Claude Code 读 CLAUDE.md，用 @ 引入同一份说明
      files.push({ path: `${dir}/学习进度.md`, data: progressSeed(c, kn), seed: true });
      files.push({ path: `${dir}/错题与薄弱点.md`, data: mistakesSeed(c, kn), seed: true });
      const K = `${dir}/插件知识表`;
      files.push({ path: `${K}/知识点.md`, data: knowledgeMd(c, kn) });
      files.push({ path: `${K}/错误.md`, data: mistakesMd(c, kn) });
      files.push({ path: `${K}/疑问.md`, data: questionsMd(c, kn) });
      const fm = formulasMd(c, kn); if (fm) files.push({ path: `${K}/公式.md`, data: fm });
      const qs = quizzes(c);
      files.push({ path: `${K}/自测题.md`, data: quizMd(c, qs) });
      files.push({ path: `${K}/自测题答案.md`, data: quizAnsMd(c, qs) });
    }
    return { files, courses, subjects, manifest: m };

  }

  // ---------- 增量同步：只写有变化的，被改过的不覆盖（写 xxx.new.md），从不删除 ----------
  const MANIFEST = ".export-manifest.json";
  const bytesOf = d => typeof d === "string" ? enc(d) : d;
  const hashOf = d => { const b = bytesOf(d); return crc32(b).toString(16).padStart(8, "0") + "-" + b.length; };
  const newName = p => { const i = p.lastIndexOf("."), s = p.lastIndexOf("/"); return i > s ? p.slice(0, i) + ".new" + p.slice(i) : p + ".new"; };
  // fs = { read(path) → Uint8Array | null, write(path, data) }（路径用 / 分隔，write 自己建目录）
  async function syncFiles(fs, files, manifest) {
    const last = (manifest && manifest.files) || {};
    const out = { ...last };
    const r = { written: [], unchanged: 0, conflicts: [], created: 0 };
    for (const f of files) {
      const h = hashOf(f.data);
      if (last[f.path] === h) { r.unchanged++; continue; }        // 和上次导出一样：不读不写
      if (f.seed && last[f.path]) { r.unchanged++; continue; }   // 只建一次的文件：建过就归学习会话管
      const disk = await fs.read(f.path);
      if (f.seed && disk) { out[f.path] = hashOf(disk); r.unchanged++; continue; }
      const dh = disk ? hashOf(disk) : null;
      if (dh === h) { out[f.path] = h; r.unchanged++; continue; }  // 磁盘上已经是这个内容
      if (disk && dh !== (last[f.path] || null)) {                 // 被改过（或不是插件写的）：不覆盖
        await fs.write(newName(f.path), f.data);
        r.conflicts.push(f.path);
        continue;
      }
      await fs.write(f.path, f.data);
      out[f.path] = h;
      r.written.push(f.path);
      if (!disk) r.created++;
    }
    return { result: r, files: out };
  }
  async function syncProject(fs, all, opts = {}) {
    let manifest = {};
    try { const raw = await fs.read(MANIFEST); if (raw) manifest = JSON.parse(new TextDecoder().decode(raw)); } catch (e) { manifest = {}; }
    const { files, subjects, manifest: m } = agentProjectFiles(all, { ...opts, manifest });
    const { result, files: hashes } = await syncFiles(fs, files, m);
    m.files = hashes; m.version = 1; m.exported_at = new Date().toISOString();
    await fs.write(MANIFEST, JSON.stringify(m, null, 1));
    return { ...result, courses: subjects.length, total: files.length };
  }

  // ---------- Anki ----------
  // Anki（2.1.55 起）的文本导入：文件头写明分隔符、HTML、笔记类型、牌组列、标签列、GUID 列。
  // 每张卡：正面 = 问题，背面 = 答案。有自测题的再多一张（正面题目，背面答案）。GUID 用标注 id，重复导入会更新而不是重复。
  const cellAnki = s => str(s).replace(/\t/g, " ").replace(/\r?\n/g, "<br>");
  const tagSafe = s => safeName(s).replace(/\s+/g, "_");
  function ankiNotes(all, opts = {}) {
    const notes = [];
    let skipped = 0;
    for (const c of collect(all, opts.courseId)) {
      const deck = "口述标注::" + safeName(c.title, c.id).replace(/::/g, ":");
      for (const v of c.videos) for (const a of v.items) {
        const card = a.card;
        if (!card || !(card.answer || (card.key_points || []).length)) { skipped++; continue; }
        const src = `<div style="color:#888;font-size:12px">${esc(c.title)} · ${esc(partLabel(v))} · ${fmt(a.start)}</div>`;
        const q = card.question || str(a.voice && a.voice.transcript) || card.title;
        const front = `<div>${esc(q)}</div>` + src;
        const link = timeUrl(a, v);
        const back = [
          card.title ? `<b>${esc(card.title)}</b>` : "",
          card.answer ? `<div>${esc(card.answer)}</div>` : "",
          card.place ? `<div style="color:#555">在知识体系里：${esc(card.place)}</div>` : "",
          (card.key_points || []).length ? `<ul>${card.key_points.filter(Boolean).map(k => `<li>${esc(k)}</li>`).join("")}</ul>` : "",
          card.teacher ? `<div style="color:#555">老师原话：${esc(card.teacher)}</div>` : "",
          card.why ? `<div style="color:#555">为什么：${esc(card.why)}</div>` : "",
          opts.images !== false && a.frame && /^data:image\//.test(a.frame) ? `<img src="${a.frame}">` : "",
          link ? `<div><a href="${esc(link)}">▶ 回到视频 ${fmt(a.start)}</a></div>` : "",
        ].filter(Boolean).join("");
        const tags = ["口述标注", tagSafe(c.title)].join(" ");
        notes.push({ front, back, deck, tags, guid: "va-" + a.id });
        if (card.check && card.check_answer) {
          notes.push({ front: `<div>自测：${esc(card.check)}</div>` + src, back: `<div>${esc(card.check_answer)}</div>`, deck, tags: tags + " 自测", guid: "va-" + a.id + "-check" });
        }
      }
    }
    return { notes, skipped };
  }
  function ankiText(all, opts = {}) {
    const { notes, skipped } = ankiNotes(all, opts);
    const head = ["#separator:tab", "#html:true", "#notetype:Basic", "#deck column:3", "#tags column:4", "#guid column:5"];
    const body = notes.map(n => [n.front, n.back, n.deck, n.tags, n.guid].map(cellAnki).join("\t"));
    return { text: head.concat(body).join("\n") + "\n", count: notes.length, skipped };
  }

  // ---------- JSON 备份 / 恢复 ----------
  const BACKUP_FORMAT = "voice-annotate-backup";
  const BACKUP_KEYS = /^(ann:|kn:|sub:|settings$|llm$|prompts$|subjects$)/;
  // audio：{ audio_id: dataURL }（录音在 IndexedDB 里，调用方读好传进来）。API Key 不进备份。
  function withoutSecrets(value) {
    const { apiKey, api_key, deepseekKey, ...rest } = value || {};
    return rest;
  }
  function makeBackup(all, audio) {
    const storage = {};
    for (const [k, v] of Object.entries(all || {})) {
      if (!BACKUP_KEYS.test(k)) continue;
      if (k === "llm" || k === "settings") { storage[k] = withoutSecrets(v); continue; }
      storage[k] = v;
    }
    const n = Object.entries(storage).filter(([k]) => k.startsWith("ann:")).reduce((s, [, v]) => s + (Array.isArray(v) ? v.length : 0), 0);
    return { format: BACKUP_FORMAT, version: 1, exported_at: new Date().toISOString(), counts: { annotations: n, audio: Object.keys(audio || {}).length }, storage, audio: audio || {} };
  }
  function checkBackup(b) {
    if (!b || typeof b !== "object" || b.format !== BACKUP_FORMAT || !b.storage || typeof b.storage !== "object") {
      // 兼容旧版侧栏“导出 JSON”：一个视频的标注数组
      if (Array.isArray(b) && b.length && b[0] && b[0].id && b[0].video && b[0].video.key) {
        return { format: BACKUP_FORMAT, version: 0, storage: { ["ann:" + b[0].video.key]: b }, audio: {} };
      }
      throw new Error("这不是口述标注的备份文件");
    }
    return b;
  }
  // 合并：本机已有的不覆盖（同 id 的标注、已有的字幕/设置），备份里多的补进来。返回要写入的键值和统计。
  function mergeBackup(backup, current) {
    const b = checkBackup(backup);
    const set = {};
    const stats = { annotations: 0, kept: 0, knowledge: 0, subtitles: 0, settings: 0, audio: Object.keys(b.audio || {}).length };
    for (const [k, v] of Object.entries(b.storage)) {
      if (!BACKUP_KEYS.test(k)) continue;
      const cur = current ? current[k] : undefined;
      if (k.startsWith("ann:")) {
        if (!Array.isArray(v)) continue;
        const have = new Set((cur || []).map(a => a.id));
        const add = v.filter(a => a && a.id && !have.has(a.id))
          // 恢复回来的不要自动重新排队生成：没出卡的标成失败，用户在侧栏点“重试”
          .map(a => ["queued", "processing", "pending"].includes(a.status) ? { ...a, status: a.card ? "done" : "failed", error: a.card ? a.error : "从备份恢复，未生成" } : a);
        stats.kept += v.length - add.length;
        if (!add.length) continue;
        stats.annotations += add.length;
        set[k] = (cur || []).concat(add).sort((x, y) => (x.start || 0) - (y.start || 0));
      } else if (k.startsWith("kn:")) {
        if (!cur) { set[k] = v; stats.knowledge++; continue; }
        const items = { ...(v.items || {}), ...(cur.items || {}) };
        if (Object.keys(items).length !== Object.keys(cur.items || {}).length) { set[k] = { ...v, ...cur, items }; stats.knowledge++; }
      } else if (k.startsWith("sub:")) {
        if (!cur) { set[k] = v; stats.subtitles++; }
      } else { // settings、llm（不含 Key）：只补本机没有的字段
        // 不把备份里的地址和当前密钥拼在一起，也不接受文件注入的密钥。
        if (k === "llm" && cur) continue;
        const incoming = k === "llm" || k === "settings" ? withoutSecrets(v) : v;
        const merged = { ...incoming, ...(cur || {}) };
        if (JSON.stringify(merged) !== JSON.stringify(cur || {})) { set[k] = merged; stats.settings++; }
      }
    }
    return { set, stats, audio: b.audio || {} };
  }

  // ---------- 小工具：dataURL、zip（只存储不压缩，图片本来就是 jpg） ----------
  function b64bytes(b64) {
    if (typeof atob === "function") { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  function dataUrlBytes(u) { const i = str(u).indexOf(","); return b64bytes(str(u).slice(i + 1)); }
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u) { let c = 0xFFFFFFFF; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  const enc = s => new TextEncoder().encode(s);
  function zip(files) {
    const parts = [], central = [];
    let off = 0;
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const f of files) {
      const name = enc(f.name), data = typeof f.data === "string" ? enc(f.data) : f.data, crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true); h.setUint32(14, crc, true);
      h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), name, data);
      const c = new DataView(new ArrayBuffer(46));
      // Unix 2.0 创建标记配合普通文件权限，避免 macOS unzip 按 DOS 编码转换 UTF-8 路径。
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 0x0314, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
      c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true); c.setUint32(16, crc, true);
      c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true);
      c.setUint32(38, 0o100644 << 16, true);
      c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), name);
      off += 30 + name.length + data.length;
    }
    const cenSize = central.reduce((s, u) => s + u.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, cenSize, true); e.setUint32(16, off, true);
    const all = parts.concat(central, [new Uint8Array(e.buffer)]);
    const out = new Uint8Array(all.reduce((s, u) => s + u.length, 0));
    let p = 0; for (const u of all) { out.set(u, p); p += u.length; }
    return out;
  }

  const api = { collect, groupSubjects, mergeKn, inlineShots, courseIdOf, timeUrl, agentProjectFiles, syncFiles, syncProject, hashOf, MANIFEST, ankiNotes, ankiText, makeBackup, checkBackup, mergeBackup, zip, crc32, dataUrlBytes, safeName, today, BACKUP_FORMAT };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.VAExport = api;
})(typeof self !== "undefined" ? self : globalThis);
