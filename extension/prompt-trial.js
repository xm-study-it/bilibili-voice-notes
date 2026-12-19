// 提示词试跑：用你自己的 Key，拿几条固定样例分别跑上一版（v1）和现在（v3）的提示词，并排看卡片和花费。
// 样例和知识表都放在内存里，不写进你的标注和知识表。设置页“提示词试跑”一节调用。
(function (root) {
  "use strict";
  // DeepSeek Flash 白天高峰价（元 / 百万 token）：输入未命中 2、命中缓存 0.04、输出 8；夜间空闲减半
  const PRICE = { miss: 2, hit: 0.04, out: 8 };

  const L = (from, text) => ({ from, to: from + 4, text });
  const SAMPLES = [
    {
      name: "计组 · 问为什么",
      ann: {
        id: "trial_jz", course: { id: "trial_jz", title: "计算机组成原理" }, video: { key: "trial_jz_v", title: "4.8 Cache 基本原理", p: 12 },
        start: 195, end: 203, voice: { transcript: "为什么要有 Cache 啊，CPU 直接读内存不行吗" },
        teacher: { status: "ok", range: [165, 213], lines: [
          L(168, "我们前面讲了主存，主存用的是 DRAM"), L(172, "DRAM 便宜容量大，但是速度比较慢"), L(176, "CPU 的速度这些年提高得非常快"),
          L(180, "两者的差距现在已经到了上百倍"), L(184, "如果 CPU 每次都去主存里取数据"), L(188, "它大部分时间都在等"),
          L(192, "所以要在 CPU 和主存之间加一个 Cache"), L(196, "Cache 用 SRAM 做，小，但是很快"), L(200, "它能起作用靠的是程序访问的局部性"),
          L(204, "下面我们看 Cache 怎么和主存对应起来"), L(208, "也就是地址映射")] },
      },
      kn: { "concept:局部性原理": { kind: "concept", name: "局部性原理", content: "刚访问过的数据和它附近的数据，很快还会被访问", status: "已理解", topic: "第4章 存储系统", next: ["Cache"], sources: [] },
        "concept:dram": { kind: "concept", name: "DRAM", content: "主存用的存储芯片，便宜容量大但慢", status: "已接触", topic: "第4章 存储系统", sources: [] } },
    },
    {
      name: "编译原理 · 说出自己的理解（有错）",
      ann: {
        id: "trial_by", course: { id: "trial_by", title: "编译原理" }, video: { key: "trial_by_v", title: "3.4 LL(1) 文法", p: 9 },
        start: 402, end: 412, voice: { transcript: "我理解 LL(1) 就是只要 FIRST 集不相交就行，FOLLOW 集不用管" },
        teacher: { status: "ok", range: [372, 422], lines: [
          L(374, "判断一个文法是不是 LL(1)"), L(378, "对每个非终结符的两个候选式"), L(382, "它们的 FIRST 集要两两不相交"),
          L(386, "还有一个条件大家容易漏"), L(390, "如果某个候选式能推出空串"), L(394, "那另一个候选式的 FIRST 集"),
          L(398, "要和这个非终结符的 FOLLOW 集不相交"), L(402, "两个条件合起来就是 SELECT 集不相交"), L(406, "满足了，预测分析的时候每一步只看一个符号就能选对产生式"),
          L(410, "下面我们用这个条件来判断例 3.9")] },
      },
      kn: { "concept:first集": { kind: "concept", name: "FIRST 集", content: "一个符号串能推出的串的第一个终结符的集合", status: "已理解", topic: "第3章 语法分析 · 自顶向下", next: ["LL(1) 文法"], sources: [] },
        "concept:follow集": { kind: "concept", name: "FOLLOW 集", content: "句型里紧跟在某个非终结符后面的终结符集合", status: "已接触", topic: "第3章 语法分析 · 自顶向下", sources: [] } },
    },
    {
      name: "概率论 · 随口一问",
      ann: {
        id: "trial_gl", course: { id: "trial_gl", title: "概率论与数理统计" }, video: { key: "trial_gl_v", title: "1.3 条件概率", p: 3 },
        start: 255, end: 260, voice: { transcript: "竖线读作什么来着" },
        teacher: { status: "ok", range: [225, 270], lines: [
          L(228, "条件概率记作 P(A|B)"), L(232, "表示在 B 已经发生的条件下 A 发生的概率"), L(236, "定义是 P(AB) 除以 P(B)"),
          L(240, "这里要求 P(B) 大于零"), L(256, "P A 竖线 B，读作 B 条件下 A 的概率"), L(262, "下面看一个抽球的例子")] },
      },
      kn: {},
    },
  ];

  function memStorage(init) {
    const data = JSON.parse(JSON.stringify(init));
    return {
      async get(k) {
        if (k == null) return JSON.parse(JSON.stringify(data));
        if (Array.isArray(k)) { const o = {}; for (const x of k) if (x in data) o[x] = JSON.parse(JSON.stringify(data[x])); return o; }
        return k in data ? { [k]: JSON.parse(JSON.stringify(data[k])) } : {};
      },
      async set(o) { Object.assign(data, JSON.parse(JSON.stringify(o))); },
    };
  }

  function costOf(t) {
    const miss = Math.max(0, (t.prompt || 0) - (t.cache_hit || 0));
    return (miss * PRICE.miss + (t.cache_hit || 0) * PRICE.hit + (t.completion || 0) * PRICE.out) / 1e6;
  }

  // onStep(text) 报进度；返回 [{name, v1: {card, error}, v3: {...}}]
  async function run(settings, onStep) {
    const out = [];
    const prompts = (await root.chrome.storage.local.get("prompts")).prompts || null;
    for (const s of SAMPLES) {
      const row = { name: s.name, said: s.ann.voice.transcript };
      for (const v of ["v1", "v3"]) {
        onStep && onStep(`${s.name} · ${v === "v1" ? "上一版" : "现在"}…`);
        const st = memStorage({ ["ann:" + s.ann.video.key]: [s.ann], ["kn:" + s.ann.course.id]: { course: s.ann.course, items: s.kn } });
        try {
          const card = await root.CardAgent.generateCard(s.ann, { ...settings, storage: st, promptVersion: v, prompts });
          row[v] = { card, cost: costOf(card._meta.tokens) };
        } catch (e) { row[v] = { error: e.message || String(e) }; }
      }
      out.push(row);
    }
    return out;
  }

  const FIELD_NAME = { title: "", why: "为什么", answer: "", place: "在知识体系里", teacher: "老师原话", key_points: "要点",
    question: "你想问", detail: "展开", analogy: "打个比方", terms: "术语", example: "例题", pitfalls: "容易错", check: "自测", check_answer: "答案" };
  function fieldText(c, f) {
    const v = c[f];
    if (Array.isArray(v)) return v.map(x => typeof x === "object" ? `${x.term || x.id}：${x.explain || x.why || ""}` : x).filter(Boolean).join("；");
    return String(v || "").trim();
  }
  function cardMarkdown(c) {
    const lay = c.layout || { front: ["title", "answer", "teacher", "key_points"], fold: [] };
    const line = f => { const t = fieldText(c, f); return t && f !== "title" ? `- ${FIELD_NAME[f] ? `**${FIELD_NAME[f]}**：` : ""}${t}` : ""; };
    const front = lay.front.map(line).filter(Boolean);
    const fold = (lay.fold || []).map(line).filter(Boolean);
    const m = c._meta || {};
    return `**${c.title}**\n\n正面（${m.quality ? m.quality.chars : "?"} 字）：\n${front.join("\n")}\n\n展开（${fold.length ? fold.length + " 项" : "空"}）：\n${fold.join("\n") || "（无）"}\n\n` +
      `_${m.rounds} 轮，工具 ${(m.tools || []).map(t => t.name).join("、")}；token 输入 ${m.tokens.prompt}（缓存 ${m.tokens.cache_hit}）/ 输出 ${m.tokens.completion}${m.rewrites ? "；被退回改过 1 次" : ""}_`;
  }
  function report(rows) {
    const total = { v1: 0, v3: 0 };
    const parts = rows.map(r => {
      const side = v => r[v] ? (r[v].error ? `出错：${r[v].error}` : (total[v] += r[v].cost, cardMarkdown(r[v].card) + `，约 ${r[v].cost.toFixed(4)} 元`)) : "";
      return `## ${r.name}\n\n口述：“${r.said}”\n\n### 上一版（v1）\n\n${side("v1")}\n\n### 现在（v3，一对一老师）\n\n${side("v3")}\n`;
    });
    return `# 提示词试跑：新旧对比\n\n${new Date().toLocaleString()}，${rows.length} 条样例。按 DeepSeek Flash 白天价估算：上一版共约 ${total.v1.toFixed(3)} 元，现在共约 ${total.v3.toFixed(3)} 元（夜间减半）。\n\n` + parts.join("\n");
  }

  root.PromptTrial = { SAMPLES, run, report, costOf };
})(typeof self !== "undefined" ? self : globalThis);
