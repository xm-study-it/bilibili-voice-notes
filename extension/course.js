// 课程知识表：侧栏的第二个标签页。只读 agent.js 写的 kn:<courseId> 和各视频的 ann:<videoKey>，不改任何数据。
// buildCourseView 是纯函数（node 里也能测），renderCourse 负责画到侧栏。
(function (root) {
  "use strict";
  const LEVELS = ["未学习", "已接触", "已理解", "会做题", "能迁移"];
  const fmt = t => { t = Math.max(0, Math.floor(Number(t) || 0)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
    const p = n => String(n).padStart(2, "0"); return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`; };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const toSec = v => { const ps = String(v || "").split(":").map(Number); return ps.some(isNaN) ? 0 : ps.reduce((a, b) => a * 60 + b, 0); };
  function coursePageUrl(course, video) {
    const sid = /^season_(\d+)$/.exec(String(course?.id || ""))?.[1];
    const mid = /^\d+$/.test(String(course?.mid || "")) ? String(course.mid) : null;
    if (sid && mid) return { url: `https://space.bilibili.com/${mid}/lists/${sid}?type=season`, label: "打开课程合集 ↗" };
    const bv = /^BV\w+$/.test(video?.bvid || "") ? video.bvid : null;
    if (bv) return { url: `https://www.bilibili.com/video/${bv}`, label: "打开课程视频 ↗" };
    return null;
  }

  // 一条出处 → 能点的东西：对应的视频、时间、卡片标题。标注删了就只剩文字
  function resolveSource(src, annById) {
    const a = annById[src.ann];
    if (!a) return { ann: src.ann, missing: true, p: src.p || null, time: src.time || "", videoTitle: src.video || "", start: toSec(src.time) };
    const v = a.video || {};
    return { ann: a.id, missing: false, videoKey: v.key || null, url: v.url || null, p: v.p || src.p || null,
      videoTitle: v.title || src.video || "", start: Number(a.start) || 0, time: fmt(a.start),
      cardTitle: (a.card && a.card.title) || null };
  }
  const srcOrder = s => [Number(s.p) || 0, Number(s.start) || 0];
  const cmp = (x, y) => { for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; return 0; };

  // kn：agent.js 的知识表；anns：所有视频的标注（数组）
  function buildCourseView(kn, anns) {
    kn = kn || {};
    const annById = {};
    for (const a of anns || []) if (a && a.id) annById[a.id] = a;
    const items = Object.entries(kn.items || {}).map(([id, it]) => {
      const sources = (it.sources || []).map(s => resolveSource(s, annById));
      sources.sort((x, y) => cmp(srcOrder(x), srcOrder(y)));
      return { id, kind: it.kind || "concept", name: it.name || id, content: it.content || "", status: it.status || null,
        evidence: it.evidence || "", answered: !!it.answered, error_type: it.error_type || "", remedy: it.remedy || "",
        result: it.result || "", count: it.count || 0, sources };
    });
    const firstAt = it => it.sources.length ? srcOrder(it.sources[0]) : [1e9, 1e9];
    items.sort((a, b) => cmp(firstAt(a), firstAt(b)) || a.name.localeCompare(b.name));
    const concepts = items.filter(i => i.kind === "concept");
    for (const c of concepts) if (!LEVELS.includes(c.status)) c.status = "已接触"; // agent.js 对没写状态的也按 已接触 算
    const counts = Object.fromEntries(LEVELS.map(l => [l, concepts.filter(c => c.status === l).length]));
    const understood = concepts.filter(c => LEVELS.indexOf(c.status) >= 2).length;
    const videos = new Set();
    items.forEach(i => i.sources.forEach(s => videos.add(s.videoKey || "P" + (s.p || "?"))));
    return {
      id: (kn.course || {}).id || null, title: (kn.course || {}).title || "", updated_at: kn.updated_at || null,
      total: concepts.length, understood, pct: concepts.length ? Math.round(understood * 100 / concepts.length) : 0,
      counts, videos: videos.size,
      groups: LEVELS.map(l => ({ level: l, items: concepts.filter(c => c.status === l) })).filter(g => g.items.length),
      questions: items.filter(i => i.kind === "question"),
      misconceptions: items.filter(i => i.kind === "misconception"),
      formulas: items.filter(i => i.kind === "formula"),
    };
  }

  // ---------------- 画到侧栏 ----------------
  function srcHTML(s) {
    const where = `${s.p ? "P" + s.p + " " : ""}${s.time}`;
    if (s.missing) return `<span class="src gone" title="这条标注已删除">${esc(where)}</span>`;
    return `<span class="src" data-ann="${esc(s.ann)}" title="${esc(s.videoTitle)}">${esc(where)}${s.cardTitle ? " " + esc(s.cardTitle) : ""}</span>`;
  }
  function itemHTML(it) {
    const extra = it.kind === "concept" ? (it.evidence ? `<div class="kev">我说过：“${esc(it.evidence)}”</div>` : "")
      : it.kind === "misconception" ? `<div class="kev">${esc(it.error_type)}${it.count > 1 ? ` · 出现 ${it.count} 次` : ""}${it.remedy ? `：${esc(it.remedy)}` : ""}</div>` : "";
    const tag = it.kind === "question" ? `<span class="lv ${it.answered ? "lv2" : "lv1"}">${it.answered ? "已解答" : "待解决"}</span>`
      : it.kind === "concept" ? `<span class="lv lv${LEVELS.indexOf(it.status)}">${esc(it.status)}</span>` : "";
    return `<div class="kn" data-id="${esc(it.id)}"><div class="kn-h"><span class="kn-n">${esc(it.name)}</span>${tag}</div>` +
      (it.content ? `<div class="kn-c">${esc(it.content)}</div>` : "") + extra +
      (it.sources.length ? `<div class="kn-s">${it.sources.map(srcHTML).join("")}</div>` : "") + `</div>`;
  }
  function viewHTML(v) {
    if (!v.total && !v.questions.length && !v.misconceptions.length && !v.formulas.length) {
      return `<div class="empty">这门课还没有知识表。<br>口述生成卡片后，AI 会把涉及的知识点记到这里，并按 未学习 → 已接触 → 已理解 → 会做题 → 能迁移 标出你学到哪了。</div>`;
    }
    const bar = LEVELS.map((l, i) => v.counts[l] ? `<i class="lv${i}" style="flex:${v.counts[l]}" title="${l} ${v.counts[l]}"></i>` : "").join("");
    const legend = LEVELS.map((l, i) => v.counts[l] ? `<span><i class="dot lv${i}"></i>${l} ${v.counts[l]}</span>` : "").join("");
    const sec = (k, name, list, open) => list.length ? `<details class="ksec" data-k="${k}"${open ? " open" : ""}><summary>${name}（${list.length}）</summary>${list.map(itemHTML).join("")}</details>` : "";
    const openQ = v.questions.filter(q => !q.answered);
    return `<div class="kprog"><div class="kprog-t"><b>${v.understood}/${v.total}</b> 个知识点已理解及以上（${v.pct}%）<span class="kprog-v">来自 ${v.videos} 个视频</span></div>
      <div class="kbar">${bar}</div><div class="klegend">${legend}</div></div>` +
      v.groups.map(g => sec(g.level, g.level, g.items, true)).join("") +
      sec("question", `疑问${openQ.length ? ` · ${openQ.length} 个待解决` : ""}`, v.questions, openQ.length > 0) +
      sec("misconception", "易错点", v.misconceptions, true) + sec("formula", "公式", v.formulas, false);
  }

  const api = { buildCourseView, viewHTML, coursePageUrl, LEVELS };
  root.CourseView = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof self !== "undefined" ? self : globalThis);
