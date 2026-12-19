// 学习卡片 Agent 的自动测试：假的 DeepSeek（按剧本回工具调用）+ 内存里的 chrome.storage。
// 运行：node test/agent_test.mjs
import { createRequire } from "module";
import assert from "assert/strict";
import { fileURLToPath } from "url";
import path from "path";
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const CardAgent = require(path.join(here, "../extension/agent.js"));

function memStorage(init = {}) {
  const data = JSON.parse(JSON.stringify(init));
  return {
    data,
    async get(k) { if (k == null) return JSON.parse(JSON.stringify(data)); return k in data ? { [k]: JSON.parse(JSON.stringify(data[k])) } : {}; },
    async set(o) { Object.assign(data, JSON.parse(JSON.stringify(o))); },
  };
}
// 剧本：每轮回一组工具调用；记下每次请求体
function fakeDeepSeek(script) {
  const calls = [];
  let n = 0;
  const fetch = async (url, opt) => {
    const body = JSON.parse(opt.body);
    calls.push({ url, body, auth: opt.headers.Authorization });
    const step = typeof script === "function" ? script(n, body) : script[n];
    n++;
    if (step.status) return { ok: false, status: step.status, text: async () => step.text || "", json: async () => ({}) };
    const msg = step.content != null && !step.tools ? { role: "assistant", content: step.content }
      : { role: "assistant", content: "", tool_calls: step.tools.map((t, i) => ({ id: `call_${n}_${i}`, type: "function", function: { name: t[0], arguments: JSON.stringify(t[1]) } })) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: msg }], usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200, prompt_cache_hit_tokens: 600 } }) };
  };
  return { fetch, calls };
}

const course = { id: "season_1", title: "概率论与数理统计", source: "bilibili-season" };
const video = { key: "BV1194y1f7vr_p3", bvid: "BV1194y1f7vr", cid: 1, p: 3, title: "1.3 条件概率", url: "https://www.bilibili.com/video/BV1194y1f7vr?p=3" };
const lines = [];
for (let i = 0; i < 300; i++) lines.push({ from: i * 4, to: i * 4 + 4, text: i === 20 ? "我们先定义样本空间" : i === 50 ? "条件概率 P(A|B) 等于 P(AB) 除以 P(B)" : i === 200 ? "乘法公式就是把条件概率反过来用" : `第${i}句讲解` });
const oldCard = {
  id: "ann_old", course, video: { ...video, key: "BV1194y1f7vr_p2", p: 2, title: "1.2 古典概型" }, start: 100, end: 110,
  voice: { transcript: "古典概型为什么要求等可能" }, status: "done",
  card: { title: "古典概型等可能", question: "", answer: "古典概型要求每个基本事件等可能……样本空间", key_points: [], teacher: "", links: [], check: "" },
};
const ann = {
  id: "ann_new", course, video, start: 196, end: 204,
  voice: { transcript: "条件概率就是缩小样本空间吧，分母为什么是 P(B)" },
  teacher: { status: "ok", range: [166, 214], lines: lines.filter(l => l.to >= 166 && l.from <= 214) },
};
const otherCourse = { id: "ann_x", course: { id: "season_2" }, video: { key: "BVx" }, voice: { transcript: "样本空间" }, card: { title: "别的课", answer: "样本空间" } };

let pass = 0;
const ok = (name) => { pass++; console.log("✓", name); };

// ---------- 1. 完整的一次工具循环 ----------
{
  const st = memStorage({ "ann:BV1194y1f7vr_p2": [oldCard], "ann:BV1194y1f7vr_p3": [ann], "ann:BVx": [otherCourse] });
  await CardAgent.saveTranscript(video.key, lines, { storage: st });
  const results = {};
  const ds = fakeDeepSeek((n, body) => {
    if (n === 0) return { tools: [["search_transcript", { keyword: "样本空间", to: "05:00" }], ["search_course", { keyword: "样本空间 条件概率" }]] };
    if (n === 1) {
      const toolMsgs = body.messages.filter(m => m.role === "tool");
      results.transcript = toolMsgs[0].content; results.course = toolMsgs[1].content;
      return { tools: [["record_knowledge", { items: [
        { kind: "concept", name: "条件概率", content: "已知 B 发生后 A 发生的概率", status: "会做题", evidence: "条件概率就是缩小样本空间吧" },
        { kind: "concept", name: "样本空间", content: "所有可能结果的集合", status: "已理解" },
        { kind: "formula", name: "P(A|B) = P(AB)/P(B)", content: "P(B)>0；AB 表示 A、B 同时发生" },
        { kind: "question", name: "分母为什么是 P(B)", content: "条件概率公式里分母为什么是 P(B)", answered: true },
        { kind: "misconception", name: "条件概率分母", content: "以为分母是 P(A)", error_type: "公式使用错误", evidence: "分母是 P(A) 吧", remedy: "已知谁发生，分母就是谁" },
      ] }]] };
    }
    if (n === 2) {
      results.record = body.messages.filter(m => m.role === "tool").pop().content;
      return { tools: [["submit_card", {
        title: "条件概率分母", question: "分母为什么是 P(B)", why: "已知 B 发生了，世界缩小了", answer: "因为样本空间缩小成 B……",
        analogy: "只在戴眼镜的人里数", terms: [{ term: "P(AB)", explain: "A 和 B 同时发生的概率" }], example: "",
        key_points: ["分母是已知发生的事件"], pitfalls: ["别把 P(A|B) 和 P(B|A) 搞混"], teacher: "老师给出定义",
        links: [{ id: "ann_old", why: "都在讲样本空间" }, { id: "ann_fake", why: "编的" }, { id: "ann_x", why: "别的课" }],
        check: "P(A|B) 和 P(B|A) 一定相等吗？", check_answer: "不一定……",
      }]] };
    }
    throw new Error("不该有第 4 轮");
  });
  const card = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "sk-test", storage: st, fetch: ds.fetch });

  // 请求体
  const b0 = ds.calls[0].body;
  assert.equal(ds.calls[0].url, "https://api.deepseek.com/chat/completions");
  assert.equal(ds.calls[0].auth, "Bearer sk-test");
  assert.equal(b0.model, "deepseek-flash");
  assert.deepEqual(b0.thinking, { type: "disabled" });
  assert.deepEqual(b0.tools.map(t => t.function.name), ["search_transcript", "search_course", "record_knowledge", "submit_card"]);
  assert.match(b0.messages[1].content, /缩小样本空间/);
  assert.match(b0.messages[1].content, /▶\[03:20\]/);                  // 标注期间的字幕打了标记
  assert.match(b0.messages[1].content, /整份字幕共 300 句/);
  // 每个 tool_call 后面紧跟对应的 tool 消息
  const b1 = ds.calls[1].body.messages;
  const ai = b1.findIndex(m => m.role === "assistant");
  assert.equal(b1[ai + 1].tool_call_id, b1[ai].tool_calls[0].id);
  assert.equal(b1[ai + 2].tool_call_id, b1[ai].tool_calls[1].id);
  ok("请求格式：deepseek-flash、关思考、四个工具、tool 消息紧跟调用");

  assert.match(results.transcript, /\[01:20\] 我们先定义样本空间/);
  assert.doesNotMatch(results.transcript, /乘法公式/);               // to=05:00 限住了
  ok("查字幕：关键词 + 时间段");
  assert.match(results.course, /ann_old/);
  assert.doesNotMatch(results.course, /别的课/);                     // 别的课不出现
  assert.doesNotMatch(results.course, /\[ann_new\]/);                // 不查到自己
  ok("翻旧卡片：只在同一门课里找，不含自己");

  const kn = st.data["kn:season_1"];
  assert.equal(kn.items["concept:条件概率"].status, "已理解");       // 想给会做题，被压到已理解
  assert.equal(kn.items["concept:样本空间"].status, "已接触");       // 没有原话证据，最多已接触
  assert.equal(Object.values(kn.items).find(i => i.kind === "question").answered, true);
  assert.equal(kn.items["misconception:条件概率分母"].error_type, "公式使用错误");
  assert.match(results.record, /最多 已理解/);
  ok("知识表：五级状态封顶、要原话证据、疑问和易错点入表");

  assert.deepEqual(card.links.map(l => l.id), ["ann_old"]);          // 编的 id、别的课的 id 被去掉
  assert.equal(card.check_answer, "不一定……");
  for (const f of ["title", "question", "answer", "key_points", "teacher", "links", "check"]) assert.ok(f in card, f);
  assert.equal(card._meta.rounds, 3);
  assert.deepEqual(card._meta.tools.map(t => t.name), ["search_transcript", "search_course", "record_knowledge", "submit_card"]);
  assert.deepEqual(card._meta.tokens, { prompt: 3000, completion: 600, cache_hit: 1800, total: 3600 });
  assert.equal(card._meta.transcript, "full");
  ok("卡片：侧栏七个字段都在、只留真实 links、记了工具和 token");

  // 不降级：再来一条只是提问
  const ds2 = fakeDeepSeek([
    { tools: [["record_knowledge", { items: [{ kind: "concept", name: "条件概率", content: "x", status: "已接触" }] }]] },
    { tools: [["submit_card", { title: "t", question: "q", answer: "a", key_points: [], teacher: "", links: [], check: "c", check_answer: "d" }]] },
  ]);
  await CardAgent.generateCard({ ...ann, id: "ann_3" }, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds2.fetch });
  assert.equal(st.data["kn:season_1"].items["concept:条件概率"].status, "已理解");
  ok("知识点状态只升不降");

  const notes = await CardAgent.courseNotes("season_1", { storage: st });
  assert.deepEqual(Object.keys(notes), ["学习进度.md", "知识地图.md", "错题与薄弱点.md", "疑问清单.md", "公式表.md"]);
  assert.match(notes["学习进度.md"], /\| 条件概率 \| 已理解 \|/);
  assert.match(notes["学习进度.md"], /未学习 → 已接触|已接触 → 已理解/);
  assert.match(notes["错题与薄弱点.md"], /公式使用错误/);
  assert.match(notes["疑问清单.md"], /## 已解答\n\n- \*\*分母为什么是 P\(B\)\*\*/);
  assert.match(notes["公式表.md"], /P\(A\\\|B\) = P\(AB\)\/P\(B\)/);
  ok("课程笔记四份 md 按学习方法格式生成");
  console.log("\n——— 生成的 学习进度.md ———\n" + notes["学习进度.md"]);
}

// ---------- 2. 没有整份字幕时退回标注里的片段 ----------
{
  const st = memStorage({ "ann:BV1194y1f7vr_p3": [ann] });
  let got;
  const ds = fakeDeepSeek((n, body) => {
    if (n === 0) return { tools: [["search_transcript", { keyword: "乘法公式" }]] };
    got = body.messages.filter(m => m.role === "tool")[0].content;
    return { tools: [["submit_card", { title: "t", question: "q", answer: "a", key_points: [], teacher: "", links: [], check: "c", check_answer: "d" }]] };
  });
  const card = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds.fetch });
  assert.match(got, /只有标注前后的字幕片段/);
  assert.equal(card._meta.transcript, "window");
  ok("没整份字幕：用标注片段，并告诉模型");
}

// ---------- 3. 模型不调工具、跑满轮数时强制交卡 ----------
{
  const st = memStorage({});
  const ds = fakeDeepSeek((n, body) => {
    if (n < 5) return { content: "我想想……" };
    assert.deepEqual(body.tool_choice, { type: "function", function: { name: "submit_card" } });
    return { tools: [["submit_card", { title: "t", question: "q", answer: "a", key_points: [], teacher: "", links: [], check: "c", check_answer: "d" }]] };
  });
  const card = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds.fetch });
  assert.equal(card._meta.rounds, 6);
  ok("最后一轮强制 submit_card");

  const ds2 = fakeDeepSeek([{ content: '好的：{"title":"直接给了","answer":"内容","key_points":[]}' }]);
  const c2 = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds2.fetch });
  assert.equal(c2.title, "直接给了");
  ok("模型把卡片写在正文里也能接住");

  const ds3 = fakeDeepSeek([{ tools: [["search_course", "不是对象"]] }, { tools: [["submit_card", { title: "t", answer: "a" }]] }]);
  ds3.calls; // 参数是字符串 JSON，工具应返回错误而不是崩
  const c3 = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds3.fetch });
  assert.equal(c3.title, "t");
  ok("工具参数不对时把错误还给模型，不崩");
}

// ---------- 4. 错误和设置 ----------
{
  const st = memStorage({});
  await assert.rejects(CardAgent.generateCard(ann, { storage: st }), /还没填 API Key/);
  await assert.rejects(CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "bad", storage: st, fetch: fakeDeepSeek([{ status: 401 }]).fetch }), /API Key 不对/);
  await assert.rejects(CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: fakeDeepSeek([{ status: 402 }]).fetch }), /余额不足/);
  const ds = fakeDeepSeek([{ status: 429 }, { tools: [["submit_card", { title: "t", answer: "a" }]] }]);
  const c = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds.fetch, model: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1/" });
  assert.equal(ds.calls[1].body.model, "deepseek-flash");
  assert.equal(ds.calls[0].url, "https://api.deepseek.com/v1/chat/completions");
  assert.equal(c.title, "t");
  ok("Key 错、余额不足的中文提示；429 自动重试；deepseek-chat 换成 deepseek-flash；Base URL 拼接");
}

// ---------- 5. 两条并发写同一门课的知识表不互相覆盖 ----------
{
  const st = memStorage({});
  const mk = name => fakeDeepSeek([
    { tools: [["record_knowledge", { items: [{ kind: "formula", name, content: name }] }]] },
    { tools: [["submit_card", { title: name, answer: "a" }]] },
  ]);
  await Promise.all(["公式甲", "公式乙", "公式丙"].map((n, i) => CardAgent.generateCard({ ...ann, id: "c" + i }, { qualityCheck: false, apiKey: "k", storage: st, fetch: mk(n).fetch })));
  assert.equal(Object.keys(st.data["kn:season_1"].items).length, 3);
  ok("并发写知识表不丢");
}

// ---------- 6. 截图 ----------
{
  const st = memStorage({});
  const frame = "data:image/jpeg;base64,/9j/AAAA";
  const ds = fakeDeepSeek([{ tools: [["submit_card", { title: "t", answer: "a" }]] }]);
  const c = await CardAgent.generateCard({ ...ann, frame }, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds.fetch });
  const u = ds.calls[0].body.messages[1];
  assert.equal(u.content[1].image_url.url, frame);
  assert.match(u.content[0].text, /学生口述/);
  assert.equal(c._meta.image, true);
  const ds4 = fakeDeepSeek([{ tools: [["search_course", { keyword: "条件概率" }]] }, { tools: [["submit_card", { title: "t", answer: "a" }]] }]);
  await CardAgent.generateCard({ ...ann, frame }, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds4.fetch });
  assert.ok(Array.isArray(ds4.calls[0].body.messages[1].content));
  assert.equal(typeof ds4.calls[1].body.messages[1].content, "string");       // 第二轮不再带图
  assert.match(ds4.calls[1].body.messages[1].content, /不再附图/);
  const ds2 = fakeDeepSeek([{ status: 400, text: "image input not supported" }, { tools: [["submit_card", { title: "t", answer: "a" }]] }]);
  const c2 = await CardAgent.generateCard({ ...ann, frame }, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds2.fetch });
  assert.equal(typeof ds2.calls[1].body.messages[1].content, "string");
  assert.equal(c2._meta.image, false);
  const ds3 = fakeDeepSeek([{ tools: [["submit_card", { title: "t", answer: "a" }]] }]);
  await CardAgent.generateCard({ ...ann, frame }, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds3.fetch, vision: false });
  assert.equal(typeof ds3.calls[0].body.messages[1].content, "string");
  ok("截图随第一条消息发给模型；接口不收图就去掉重来；vision:false 可关");
}

console.log(`\n全部通过：${pass} 项`);
