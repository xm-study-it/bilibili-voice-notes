// 我的提示词 + 错题类型。运行：node test/prompts_test.mjs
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
const ann = { id: "a1", course: { id: "season_1", title: "计算机组成原理" }, video: { key: "v1", title: "Cache" }, start: 10, end: 20, voice: { transcript: "直接映射是什么" } };
const card = { title: "直接映射", answer: "每个主存块只能放进固定的一行。", teacher: "", key_points: ["行号 = 块号 mod 行数"], links: [] };

{
  const ds = fake([[["submit_card", card]]]);
  const c = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: memStorage({}), fetch: ds.fetch });
  assert.doesNotMatch(ds.calls[0].messages[0].content, /学生自己写的偏好/);
  assert.deepEqual(c._meta.user_prompt, { global: 0, course: 0 });
  ok("没填提示词：系统提示词不变");
}
{
  const st = memStorage({ prompts: { global: "比喻多用打游戏。", courses: { season_1: "这门课按课件第几页标出处。", other: "别的课" } } });
  const ds = fake([[["submit_card", card]]]);
  const c = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds.fetch });
  const sys = ds.calls[0].messages[0].content;
  assert.match(sys, /## 学生自己写的偏好（[^）]*以上面为准）\n比喻多用打游戏。\n\n### 只对这门课（计算机组成原理）\n这门课按课件第几页标出处。$/);
  assert.doesNotMatch(sys, /别的课/);
  assert.ok(sys.indexOf("写卡片的规矩") < sys.indexOf("学生自己写的偏好"));   // 内置规则在前
  assert.deepEqual(c._meta.user_prompt, { global: 8, course: 13 });
  ok("全局 + 本课提示词加在内置规则后面，别的课的不带");
}
{
  const ds = fake([[["submit_card", card]]]);
  await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: memStorage({ prompts: { global: "x".repeat(5000) } }), fetch: ds.fetch });
  assert.ok(ds.calls[0].messages[0].content.length < 6000);
  ok("提示词超过 2000 字截断");
}
{
  assert.deepEqual(CardAgent.TOOLS.find(t => t.function.name === "record_knowledge").function.parameters.properties.items.items.properties.error_type.enum,
    ["概念没有理解", "前置知识缺失", "公式使用错误", "计算或推导错误", "理解正确但表达不清晰"]);
  const st = memStorage({ "kn:season_1": { course: { id: "season_1", title: "计组" }, items: {
    "misconception:旧": { kind: "misconception", name: "旧", content: "x", error_type: "计算失误", created_at: "2026-12-18T00:00:00Z", sources: [] } } } });
  const ds = fake([[["record_knowledge", { items: [{ kind: "misconception", name: "新", content: "y", error_type: "审题错误" }] }]], [["submit_card", card]]]);
  await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds.fetch });
  const items = st.data["kn:season_1"].items;
  assert.equal(Object.values(items).find(i => i.name === "新").error_type, "概念没有理解");
  const notes = await CardAgent.courseNotes("season_1", { storage: st });
  assert.match(notes["错题与薄弱点.md"], /\| 旧 \| 计算或推导错误 \|/);
  ok("错题类型用计组错题本的 5 类；旧名字显示时换成新的");
}
console.log(`\n全部通过：${pass} 项`);
