// 课程归类：每个视频首次生成卡片前调用一次 classify_course。
(function (root) {
  "use strict";
  const TOOL = { type: "function", function: {
    name: "classify_course",
    description: "判断视频是否属于已有合集课程，独立视频按学科归类。",
    parameters: { type: "object", properties: {
      action: { type: "string", enum: ["join", "subject"] },
      course_id: { type: "string", description: "join 时填写候选课程的原始 id，subject 时为空字符串" },
      subject: { type: "string", description: "通用学科名" },
      reason: { type: "string", description: "简短说明依据" }
    }, required: ["action", "course_id", "subject", "reason"] }
  } };
  const clip = (v, n) => String(v || "").slice(0, n);
  function subjectName(value) {
    const s = clip(value, 30).trim().replace(/\s+/g, " ");
    const aliases = { "计网": "计算机网络", "计算机网络原理": "计算机网络", "网络原理": "计算机网络",
      "计组": "计算机组成原理", "计算机组成": "计算机组成原理", "OS": "操作系统" };
    return aliases[s] || s;
  }
  function subjectFromTitle(title) {
    title = String(title || "");
    const names = ["计算机网络", "计算机组成原理", "操作系统", "编译原理", "数据结构", "统计学", "高等数学", "线性代数", "概率论"];
    const found = names.filter(n => title.includes(n));
    if (found.length !== 1) return null;
    const subject = found[0];
    return { id: "subject_" + subject, title: subject, subject, source: "subject" };
  }
  function obviousSubject(ann) {
    const source = ann.video?.course_source || ann.course?.source;
    if (["bilibili-season", "bilibili-multipart"].includes(source) || String(ann.course?.id || "").startsWith("season_")) return null;
    return subjectFromTitle(ann.video?.title || ann.course?.title);
  }
  function candidates(all, current) {
    const map = new Map();
    for (const [key, items] of Object.entries(all)) {
      if (!key.startsWith("ann:") || !Array.isArray(items)) continue;
      for (const a of items) {
        const c = a.course, v = a.video || {};
        const id = c?.id || v.bvid || key.slice(4);
        if (!id || id === current.video?.bvid) continue;
        if (!map.has(id)) map.set(id, { id, title: clip(c?.title || v.title || id, 100),
          uploader: clip(c?.uploader || v.uploader, 40), subject: clip(c?.subject, 30),
          source: c?.source || "", tname: clip(c?.tname, 40), examples: [] });
        const row = map.get(id);
        if (v.title && row.examples.length < 3 && !row.examples.includes(v.title)) row.examples.push(clip(v.title, 80));
      }
    }
    const v = current.video || {};
    const words = (s) => String(s || "").toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fa5]{2,}/g) || [];
    const text = [v.title, v.description, v.uploader].join(" ").toLowerCase();
    const score = c => words(c.title + " " + c.uploader + " " + c.subject).reduce((n, w) =>
      n + (text.includes(w) ? 1 : 0), 0);
    return [...map.values()].sort((a, b) => score(b) - score(a)).slice(0, 40);
  }
  function parseDecision(data, list, fallback) {
    const call = data.choices?.[0]?.message?.tool_calls?.find(c => c.function?.name === "classify_course");
    if (!call) throw new Error("归类工具未返回结果");
    const d = JSON.parse(call.function.arguments);
    const match = list.find(c => c.id === d.course_id);
    if (d.action !== "subject" && !(d.action === "join" && match &&
      (match.source === "bilibili-season" || match.source === "bilibili-multipart" || match.id.startsWith("season_")))) throw new Error("归类课程编号无效");
    const subject = subjectName(d.subject);
    if (d.action === "subject" && !subject) throw new Error("缺少学科名称");
    const u = data.usage || {};
    return { action: d.action, course: d.action === "join" ? {
      id: match.id, title: match.title, uploader: match.uploader, source: match.source,
      tname: match.tname, subject: match.subject || clip(d.subject, 30)
    } : { id: "subject_" + subject.replace(/[^\w\u4e00-\u9fa5-]/g, "_"), title: subject, subject, source: "subject" },
      reason: clip(d.reason, 160), tokens: { prompt: u.prompt_tokens || 0,
        completion: u.completion_tokens || 0, cache_hit: u.prompt_cache_hit_tokens || u.prompt_tokens_details?.cached_tokens || 0,
        total: u.total_tokens || 0 } };
  }
  async function classify(ann, all, settings, signal) {
    const list = candidates(all, ann);
    const v = ann.video || {};
    const input = { video: { title: clip(v.title, 120), description: clip(v.description, 800),
      uploader: clip(v.uploader || ann.course?.uploader, 50), part: clip(v.part, 80),
      category: clip(ann.course?.tname, 40), bvid: v.bvid,
      subtitle_excerpt: clip((ann.teacher?.lines || []).map(l => l.text).join(" "), 600) },
      candidates: list };
    const sys = "你负责大学视频归类。调用 classify_course。已有明确证据属于同一合集课程时选 join，候选须为 bilibili-season、bilibili-multipart 或 season_ 编号的合集。其余独立视频选 subject，使用通用学科名，例如计算机网络、操作系统、统计学。优先复用候选中的已有学科名，避免同义名称。不同老师的独立视频可归到同一学科。不要凭知识点相同就判为同一合集。";
    const base = (settings.baseUrl || "https://api.deepseek.com").replace(/\/+$/, "");
    const url = base.endsWith("/chat/completions") ? base : base + "/chat/completions";
    const timeout = AbortSignal.timeout(30000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const payload = {
      model: settings.model || "deepseek-flash", temperature: 0, max_tokens: 300,
      tools: [TOOL],
      tool_choice: { type: "function", function: { name: "classify_course" } },
      messages: [{ role: "system", content: sys }, { role: "user", content: JSON.stringify(input) }],
    };
    if (/deepseek\.com/i.test(base)) payload.thinking = { type: "disabled" };
    const r = await (settings.fetch || root.fetch.bind(root))(url, { method: "POST", signal: requestSignal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + settings.apiKey },
      body: JSON.stringify(payload) });
    if (!r.ok) throw new Error("归类接口返回 " + r.status);
    return parseDecision(await r.json(), list, ann.course || { id: v.bvid || v.key, title: v.title });
  }
  const api = { candidates, parseDecision, classify, obviousSubject, subjectFromTitle };
  root.CourseClassifier = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
