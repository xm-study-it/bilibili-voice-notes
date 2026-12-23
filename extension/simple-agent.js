// 简单版卡片生成：单次调用模型（OpenAI 兼容接口，默认 DeepSeek）。
// 和完整 Agent（agent.js 里的 CardAgent）接口一样：await SimpleAgent.generate(ann, { apiKey, model, baseUrl, signal })。
// 有 agent.js 时后台优先用 CardAgent，这个只是兜底。
(() => {
  const fmt = t => {
    t = Math.max(0, Math.floor(t || 0));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const p = n => String(n).padStart(2, "0");
    return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
  };

  // 同一门课里已经生成好的卡片（最多 20 张）
  async function courseContext(ann) {
    const courseId = ann.course?.id;
    if (!courseId) return [];
    const all = await chrome.storage.local.get(null);
    const out = [];
    for (const [k, items] of Object.entries(all)) {
      if (!k.startsWith("ann:")) continue;
      for (const a of items) {
        if (a.id === ann.id || a.course?.id !== courseId || !a.card) continue;
        out.push({ id: a.id, p: a.video?.p, time: fmt(a.start), title: a.card.title, summary: (a.card.answer || "").slice(0, 120), at: a.created_at });
      }
    }
    out.sort((x, y) => (x.p || 0) - (y.p || 0) || String(x.at).localeCompare(String(y.at)));
    return out.slice(-20);
  }

  function buildPrompt(ann, previous) {
    const t = ann.teacher || {};
    const range = t.range || [0, 0];
    const lines = (t.lines || []).map(l => `[${fmt(l.from)}] ${l.text}`).join("\n") || "（没有字幕）";
    const said = (ann.voice?.transcript || "").trim() || "（没转出文字，只按了标注）";
    const prev = previous.map(p => `- [${p.id}] P${p.p} ${p.time}《${p.title}》：${p.summary}`).join("\n") || "（这是这门课的第一张卡片）";
    return `你是一个帮学生整理视频课笔记的助教。学生看视频时没有暂停，而是按键口述了一句想法或疑问。
请围绕学生这句话，结合老师这段讲解，生成一张学习卡片。

课程视频：${ann.video?.title}（${ann.video?.url}）
标注时间：${fmt(ann.start)} → ${fmt(ann.end)}
学生口述：${said}

老师在 ${fmt(range[0])}–${fmt(range[1])} 的讲解（B站字幕，可能有识别错字）：
${lines}

同一门课前面已有的卡片：
${prev}

要求：
- 重点回应学生那句话：是疑问就解答，是自己的理解就确认或纠正，是随口记录就帮他整理清楚。
- 讲解要短、准，用大白话；公式用纯文本写（如 P(A|B) = P(AB)/P(B)）。
- 只有真的相关时才写和前面卡片的联系，没有就给空数组。
- 只输出一个 JSON 对象，格式：
{"title": "10 字以内的标题", "teacher": "老师这段讲了什么，2-3 句", "question": "学生这句话想问/想说什么，1 句",
 "answer": "针对学生这句话的解释或整理，3-6 句", "key_points": ["要点"], "links": [{"id": "前面卡片的 id", "why": "联系"}],
 "check": "一道检验是否懂了的小问题", "check_answer": "这道题的答案"}`;
  }

  async function generate(ann, { apiKey, model, baseUrl, signal } = {}) {
    if (!apiKey) throw new Error("还没填 API Key：点侧栏右上角的 ⚙ 去设置");
    const t0 = Date.now();
    const previous = await courseContext(ann);
    let res;
    try {
      const base = (baseUrl || "https://api.deepseek.com").replace(/\/+$/, "");
      const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
      const payload = {
        model: model || "deepseek-flash",
        messages: [{ role: "user", content: buildPrompt(ann, previous) }],
        response_format: { type: "json_object" },
        temperature: 0.3,
      };
      if (/deepseek\.com/i.test(base)) payload.thinking = { type: "disabled" };
      res = await fetch(url, {
        method: "POST", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      throw new Error("连不上模型接口：" + (e.message || e));
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      if (res.status === 401) throw new Error("API Key 不对，去 ⚙ 设置里检查一下");
      if (res.status === 402) throw new Error("API 账户余额不足");
      if (res.status === 429) throw new Error("请求太频繁，稍后点重试");
      throw new Error(`模型接口报错 ${res.status}：${body.slice(0, 200)}`);
    }
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content || "";
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("模型没有返回卡片内容：" + text.slice(0, 100));
    const card = JSON.parse(m[0]);
    card._meta = { model: data.model || model, rounds: 1, tools: [], tokens: data.usage || null, duration_ms: Date.now() - t0, agent: "simple" };
    return card;
  }

  self.SimpleAgent = { generate };
})();
