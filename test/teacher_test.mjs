// v2 卡片（一对一老师：先 why，再回应，再说在知识体系里的位置）。运行：node test/teacher_test.mjs
import { createRequire } from "module";
import assert from "assert/strict";
import { fileURLToPath } from "url";
import path from "path";
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const CardAgent = require(path.join(here, "../extension/agent.js"));
let pass = 0;
const ok = name => { pass++; console.log("✓", name); };
function memStorage(init = {}) {
  const data = JSON.parse(JSON.stringify(init));
  return { data,
    async get(k) { if (k == null) return JSON.parse(JSON.stringify(data)); return k in data ? { [k]: JSON.parse(JSON.stringify(data[k])) } : {}; },
    async set(o) { Object.assign(data, JSON.parse(JSON.stringify(o))); } };
}
function fake(script) {
  const calls = []; let n = 0;
  const fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); calls.push(body);
    const step = script[n++];
    const msg = { role: "assistant", content: "", tool_calls: step.map((t, i) => ({ id: `c${n}_${i}`, type: "function", function: { name: t[0], arguments: JSON.stringify(t[1]) } })) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: msg }], usage: {} }) };
  };
  return { fetch, calls };
}
const course = { id: "jz", title: "计算机组成原理" };
const ann = { id: "a1", course, video: { key: "v1", title: "4.8 Cache" }, start: 200, end: 210,
  voice: { transcript: "为什么要有 Cache 啊，直接读内存不行吗" },
  teacher: { lines: [{ from: 190, to: 200, text: "CPU 和主存速度差距越来越大，所以要引入 Cache" }] } };
const good = {
  title: "Cache 的作用",
  why: "CPU 比主存快上百倍，每次都等主存就白白空转，所以中间放一块小而快的 Cache。",
  answer: "能读，但慢；靠局部性，大部分访问都能在 Cache 里命中，平均访问时间接近 Cache 的速度。",
  place: "属于第4章 存储系统；前面靠局部性原理（你已理解），后面用来学映射方式和替换算法。",
  teacher: "[03:15] CPU 和主存速度差距越来越大，所以要引入 Cache",
  key_points: ["命中率越高，平均访问时间越接近 Cache"], links: [],
};

// 1. 默认 v3：系统提示词、submit_card 字段、正面布局
{
  const ds = fake([[["submit_card", good]]]);
  const kn = { course, items: { "concept:局部性原理": { kind: "concept", name: "局部性原理", status: "已理解", sources: [] } } };
  const c = await CardAgent.generateCard(ann, { apiKey: "k", storage: memStorage({ "kn:jz": kn }), fetch: ds.fetch });
  const sys = ds.calls[0].messages[0].content;
  assert.match(sys, /一对一老师/);
  assert.match(sys, /why 一句/);
  assert.match(sys, /前面靠/);
  const sub = ds.calls[0].tools.find(t => t.function.name === "submit_card").function.parameters;
  assert.deepEqual(sub.required, ["title", "why", "answer", "place", "links"]);
  assert.match(sub.properties.place.description, /前面靠/);
  assert.deepEqual(c.layout.front, ["title", "why", "answer", "place"]);
  assert.ok(c.layout.fold.includes("teacher") && c.layout.fold.includes("key_points"));
  assert.equal(c.place, good.place);
  assert.equal(c._meta.prompt_version, "v3");
  assert.equal(c._meta.quality.ok, true, JSON.stringify(c._meta.quality.issues));
  ok("默认用 v3：一对一老师提示词，正面 = 标题、why、回应、知识体系位置");
}
// 2. v1 仍可选（给新旧对比用）
{
  const ds = fake([[["submit_card", { title: "t", answer: "a", teacher: "x", key_points: ["k"], links: [] }]]]);
  const c = await CardAgent.generateCard(ann, { apiKey: "k", storage: memStorage(), fetch: ds.fetch, promptVersion: "v1" });
  assert.doesNotMatch(ds.calls[0].messages[0].content, /一对一老师/);
  assert.deepEqual(c.layout.front, ["title", "answer", "teacher", "key_points"]);
  assert.equal(c._meta.prompt_version, "v1");
  ok("promptVersion: v1 用上一版提示词和布局");
}
// 2b. place 里的掌握状态按知识表纠正
{
  const items = { a: { kind: "concept", name: "FIRST 集", status: "已理解" }, b: { kind: "concept", name: "FOLLOW 集", status: "已接触" }, c: { kind: "concept", name: "CPI", status: "已接触" } };
  assert.equal(CardAgent.fixPlace("前面靠 FIRST 集（你已理解）、FOLLOW 集（你已理解），后面用来学 SELECT 集。", items), "前面靠 FIRST 集（你已理解）、FOLLOW 集（你已接触），后面用来学 SELECT 集。");
  assert.equal(CardAgent.fixPlace("前面靠CPI（你已理解）和指令周期（你已理解）", items), "前面靠CPI（你已接触）和指令周期");
  ok("place 的“（你已理解）”只照知识表写，表里没有的去掉");
}
// 3. v2 检查：缺 why 退回，缺 place 提醒，why 太长退回，正面超长
{
  const q = CardAgent.checkCard(good);
  assert.equal(q.ok, true, JSON.stringify(q.issues));
  assert.ok(q.chars <= 200, q.chars);
  const noWhy = CardAgent.checkCard({ ...good, why: "" });
  assert.ok(noWhy.issues.some(x => x.field === "why" && x.hard));
  const noPlace = CardAgent.checkCard({ ...good, place: "" });
  assert.equal(noPlace.ok, true);
  assert.ok(noPlace.issues.some(x => x.field === "place" && !x.hard));
  const longWhy = CardAgent.checkCard({ ...good, why: "因为".repeat(40) });
  assert.ok(longWhy.issues.some(x => x.field === "why" && x.hard));
  const dup = CardAgent.checkCard({ ...good, answer: good.why });
  assert.ok(dup.issues.some(x => x.kind === "重复" && x.hard));
  ok("v2 检查：why 必填、place 缺了提醒、why 超长和 why/answer 重复退回");
}
// 4. 知识点的前后关系：记进知识表，下一张卡片的题目里看得到，导出知识地图
{
  const st = memStorage();
  const ds = fake([
    [["record_knowledge", { items: [
      { kind: "concept", name: "Cache", content: "CPU 和主存之间的小而快的存储", status: "已接触", topic: "第4章 存储系统", prereqs: ["局部性原理", "Cache"], next: ["直接映射", "替换算法"] },
      { kind: "concept", name: "局部性原理", content: "最近用过的和附近的数据很快还会用", status: "已理解", evidence: "刚用过的数据马上还会用", topic: "第4章 存储系统", next: ["Cache"] }] }]],
    [["submit_card", good]],
  ]);
  await CardAgent.generateCard(ann, { apiKey: "k", storage: st, fetch: ds.fetch });
  const it = st.data["kn:jz"].items["concept:cache"];
  assert.deepEqual(it.prereqs, ["局部性原理"]);                 // 自己不算自己的前置
  assert.deepEqual(it.next, ["直接映射", "替换算法"]);
  assert.equal(it.topic, "第4章 存储系统");
  const ds2 = fake([[["submit_card", good]]]);
  await CardAgent.generateCard({ ...ann, id: "a2" }, { apiKey: "k", storage: st, fetch: ds2.fetch });
  assert.match(ds2.calls[0].messages[1].content, /\[概念\] Cache（已接触）：.*【属于 第4章 存储系统；前置 局部性原理；后续 直接映射、替换算法】/);
  assert.match(ds2.calls[0].messages[1].content, /\[概念\] 局部性原理（已理解）/);
  const notes = await CardAgent.courseNotes("jz", { storage: st });
  assert.match(notes["知识地图.md"], /## 第4章 存储系统\n\n- \*\*Cache\*\*（已接触）　← 局部性原理　→ 直接映射、替换算法\n- \*\*局部性原理\*\*（已理解）　→ Cache/);
  ok("前置/后续/章节记进知识表，下一张卡片能看到，导出知识地图.md");
}
// 6. 交卡后核对 why：编的理由被换掉；verify:false 不核对；核对失败保留原卡
{
  const mk = (verifyReply) => {
    const calls = [];
    const fetch = async (url, opt) => {
      const body = JSON.parse(opt.body); calls.push(body);
      const msg = body.tools
        ? { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "submit_card", arguments: JSON.stringify(good) } }] }
        : { role: "assistant", content: verifyReply };
      if (verifyReply === "boom" && !body.tools) return { ok: false, status: 500, text: async () => "boom" };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: msg }], usage: { prompt_tokens: 300, completion_tokens: 50 } }) };
    };
    return { fetch, calls };
  };
  const bad = mk(JSON.stringify({ why_facts_ok: true, why_is_motive: false, answer_ok: true, why: "主存跟不上 CPU，要一层快的缓冲。", answer: "", note: "讲的是局限" }));
  const c = await CardAgent.generateCard(ann, { apiKey: "k", storage: memStorage(), fetch: bad.fetch });
  assert.equal(bad.calls.length, 2);
  assert.equal(bad.calls[1].thinking.type, "enabled");
  assert.match(bad.calls[1].messages[0].content, /只做事实核对/);
  assert.equal(c.why, "主存跟不上 CPU，要一层快的缓冲。");
  assert.equal(c.answer, good.answer);
  assert.deepEqual(c._meta.verify.fixed, ["why"]);
  assert.equal(c._meta.verify.before.why, good.why);
  assert.equal(c._meta.tokens.prompt, 600);
  const off = mk("{}");
  const c2 = await CardAgent.generateCard(ann, { apiKey: "k", storage: memStorage(), fetch: off.fetch, verify: false });
  assert.equal(off.calls.length, 1); assert.equal(c2.why, good.why);
  const fail = mk("boom");
  const c3 = await CardAgent.generateCard(ann, { apiKey: "k", storage: memStorage(), fetch: fail.fetch });
  assert.equal(c3.why, good.why); assert.ok(c3._meta.verify.error);
  ok("交卡后核对 why/answer：编的理由被换掉并留底；可关；核对失败不影响出卡");
}
console.log(`\n全部通过：${pass} 项`);
