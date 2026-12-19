// 卡片精简检查的测试：废话、超长、重复、泄题，以及 Agent 交卡后自动退回改一次。
// 运行：node test/card_check_test.mjs
import { createRequire } from "module";
import assert from "assert/strict";
import { fileURLToPath } from "url";
import path from "path";
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const CardAgent = require(path.join(here, "../extension/agent.js"));
// 这个文件测上一版（v1）卡片格式；v2（一对一老师）见 teacher_test.mjs
const checkCard = (c, o) => CardAgent.checkCard(c, { version: "v1", ...(o || {}) });

let pass = 0;
const ok = name => { pass++; console.log("✓", name); };
const kinds = q => q.issues.filter(x => x.hard).map(x => x.kind);

// 一张合格的卡片：正面 30 秒读完，展开层各管各的
const good = {
  title: "中断要配检查点",
  answer: "interrupt 负责停，checkpointer 负责存；没配 checkpointer，中断后就回不来。",
  teacher: "[05:23] 这里调用 interrupt 让图停下来",
  key_points: ["恢复时要用同一个 thread_id"],
  question: "interrupt 和 checkpoint 什么关系？",
  detail: "图停下时状态已存进 checkpointer，人确认后用 Command(resume=值) 把回答传回，图从同一个节点继续。",
  why: "Agent 等人确认时不能一直占着程序，得先把进度存起来。",
  analogy: "interrupt 是暂停键，checkpointer 是存档。",
  terms: [{ term: "checkpointer", explain: "保存每一步状态的组件" }],
  example: "",
  pitfalls: ["编译图时忘了传 checkpointer 会报错"],
  links: [],
  check: "编译图时没传 checkpointer，调用 interrupt 会怎样？",
  check_answer: "报错。中断要先存状态，没有 checkpointer 就没地方存。",
};

// ---------- 1. 合格卡片通过 ----------
{
  const q = checkCard(good);
  assert.equal(q.ok, true, JSON.stringify(q.issues));
  assert.ok(q.chars <= 200);
  ok("合格卡片通过，正面 " + q.chars + " 字，展开 " + q.fold_chars + " 字");
}

// ---------- 2. 客套话、复述问题、结尾套话 ----------
{
  const q = checkCard({ ...good,
    answer: "你问的是 interrupt 和 checkpoint 的关系。这是一个很好的问题！interrupt 负责停。希望对你有帮助。" });
  const msgs = q.issues.map(x => x.msg).join("\n");
  assert.equal(q.ok, false);
  assert.match(msgs, /开头复述问题/);
  assert.match(msgs, /客套话：“这是一个很好/);
  assert.match(msgs, /客套话：“希望对你有帮助/);
  ok("客套话、开头复述、结尾套话都算硬伤");
}

// ---------- 3. 空话一处只提醒，两处以上算硬伤 ----------
{
  const one = checkCard({ ...good, why: "值得注意的是，Agent 等人确认时得先把进度存起来。" });
  assert.equal(one.ok, true);
  assert.ok(one.issues.some(x => x.kind === "废话" && !x.hard));
  const two = checkCard({ ...good, why: "值得注意的是，Agent 等人确认时得先把进度存起来。", detail: "让我们来看老师的演示，这一步非常重要。" });
  assert.equal(two.ok, false);
  assert.ok(two.issues.some(x => x.field === "全卡" && /共 3 处/.test(x.msg)));
  ok("空话、讲课腔、空洞强调：一处提醒，累计两处以上退回");
}

// ---------- 4. 超长和句子太多 ----------
{
  const long = "interrupt 负责让图停下来，checkpointer 负责把状态存下来。".repeat(9);
  const q = checkCard({ ...good, answer: long });
  assert.ok(kinds(q).includes("超长"));
  const slight = checkCard({ ...good, title: "中断一定要配检查点才行" }); // 11 字，没超（正面也没超）
  assert.equal(slight.ok, true);
  const over = checkCard({ ...good, title: "中断一定要先配置好检查点" }); // 12 字以上一点：只提醒
  assert.ok(over.issues.every(x => !x.hard || x.field !== "title"));
  const many = checkCard({ ...good, answer: "第一句话说明。第二句话说明。第三句话说明。第四句话说明。" });
  assert.ok(many.issues.some(x => x.kind === "句子太多" && x.hard));
  ok("字段超上限 30% 或多出 2 句以上退回，略超只提醒");
}

// ---------- 5. 不同字段重复同一句话 ----------
{
  const q = checkCard({ ...good, key_points: ["没配 checkpointer，中断后就回不来"] });
  assert.ok(q.issues.some(x => x.kind === "重复" && x.hard), JSON.stringify(q.issues));
  ok("要点照抄 answer 的原句算重复");
}

// ---------- 6. 泄题、多余术语、条数 ----------
{
  const leak = checkCard({ ...good, check: "编译图时没传 checkpointer 会怎样？（报错。中断要先存状态）" });
  assert.ok(kinds(leak).includes("泄题"));
  const term = checkCard({ ...good, terms: [...good.terms, { term: "StateGraph", explain: "图的类" }] });
  assert.ok(term.issues.some(x => x.kind === "多余术语" && !x.hard));
  const pts = checkCard({ ...good, pitfalls: ["一一一一", "二二二二", "三三三三", "四四四四"] });
  assert.ok(pts.issues.some(x => x.field === "pitfalls" && x.hard));
  const kp = checkCard({ ...good, key_points: ["恢复时要用同一个 thread_id", "回答靠 Command 传回", "编译时传 checkpointer"] });
  assert.ok(kp.issues.some(x => x.field === "key_points" && x.hard));
  ok("题面带答案退回；没用到的术语只提醒；易错点超过 3 条、正面要点超过 2 条退回");
}

// ---------- 7. Agent 交卡后自动退回，改一次 ----------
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
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: msg }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }) };
  };
  return { fetch, calls };
}
const wordy = { ...good, answer: "这是一个很好的问题！" + good.answer.slice(0, 30) + "希望对你有帮助。" };
const ann = { id: "a1", course: { id: "c1" }, video: { key: "v1", title: "28. 中断" }, start: 323, end: 330,
  voice: { transcript: "这里的中断和 checkpoint 是什么关系？没太懂" }, teacher: { lines: [{ from: 300, to: 330, text: "这里调用 interrupt 让图停下来" }] } };
{
  const ds = fake([[["submit_card", wordy]], [["submit_card", good]]]);
  const card = await CardAgent.generateCard(ann, { promptVersion: "v1", apiKey: "k", storage: memStorage(), fetch: ds.fetch });
  assert.equal(ds.calls.length, 2);
  const back = ds.calls[1].messages.at(-1);
  assert.equal(back.role, "tool");
  assert.match(back.content, /没通过精简检查/);
  assert.match(back.content, /客套话/);
  assert.equal(card.answer, good.answer);
  assert.equal(card._meta.rewrites, 1);
  assert.equal(card._meta.quality.ok, true);
  ok("有废话的卡片被退回一次，改好后收下");
}
{
  // 改了还是不合格：不无限循环，收下并在 _meta.quality 里记着问题
  const ds = fake([[["submit_card", wordy]], [["submit_card", wordy]]]);
  const card = await CardAgent.generateCard({ ...ann, id: "a2" }, { promptVersion: "v1", apiKey: "k", storage: memStorage(), fetch: ds.fetch });
  assert.equal(ds.calls.length, 2);
  assert.equal(card._meta.quality.ok, false);
  assert.ok(card._meta.quality.issues.some(x => /客套话/.test(x.msg)));
  ok("只退回一次，第二次仍不合格也收下，问题记在 _meta.quality");
}
{
  const ds = fake([[["submit_card", wordy]]]);
  const card = await CardAgent.generateCard({ ...ann, id: "a3" }, { promptVersion: "v1", apiKey: "k", storage: memStorage(), fetch: ds.fetch, qualityCheck: false });
  assert.equal(ds.calls.length, 1);
  assert.equal(card._meta.quality.ok, false);
  ok("qualityCheck:false 时不退回，只记录");
}
{
  // 提示词里写了不写废话和字数上限
  const ds = fake([[["submit_card", good]]]);
  await CardAgent.generateCard({ ...ann, id: "a4" }, { promptVersion: "v1", apiKey: "k", storage: memStorage(), fetch: ds.fetch });
  const sys = ds.calls[0].messages[0].content;
  assert.match(sys, /不写废话/);
  const submit = ds.calls[0].tools.find(t => t.function.name === "submit_card").function.parameters.properties;
  assert.match(submit.answer.description, /80 字以内/);
  assert.match(submit.key_points.description, /只写 1 条/);
  ok("提示词和 submit_card 参数说明里写了不写废话和字数上限");
}

// ---------- 正面 30 秒 ----------
{
  const casual = { title: "条件概率", answer: "对，条件概率就是把样本空间缩小到 B 里再算比例。", teacher: "[03:20] 条件概率 P(A|B) 等于 P(AB) 除以 P(B)", key_points: ["分母是已知发生的那个事件"], links: [] };
  const q = checkCard(casual, { lines: [{ from: 200, to: 204, text: "条件概率 P(A|B) 等于 P(AB) 除以 P(B)" }] });
  assert.equal(q.ok, true, JSON.stringify(q.issues));
  assert.equal(q.issues.length, 0, JSON.stringify(q.issues));
  ok("随口一问只填正面也合格，展开字段可以全空");
  const fake = checkCard(casual, { lines: [{ from: 200, to: 204, text: "今天我们讲全概率公式和贝叶斯" }] });
  assert.ok(fake.issues.some(x => x.kind === "不是原话" && !x.hard));
  ok("teacher 对不上字幕时提醒“不是原话”");
  const big = checkCard({ ...good, answer: "甲".repeat(95), teacher: "乙".repeat(70), key_points: ["丙".repeat(35)] });
  assert.ok(big.chars > 200 && big.chars < 260);
  assert.ok(big.issues.some(x => x.field === "正面" && !x.hard), JSON.stringify(big.issues));
  const huge = checkCard({ ...good, answer: "甲".repeat(150), teacher: "乙".repeat(78), key_points: ["丙".repeat(38)] });
  assert.ok(huge.issues.some(x => x.field === "正面" && x.hard));
  ok("正面超过 200 字提醒，超过 260 字退回");
}
{
  const ds = fake([[["submit_card", good]]]);
  const card = await CardAgent.generateCard({ ...ann, id: "a5" }, { promptVersion: "v1", apiKey: "k", storage: memStorage(), fetch: ds.fetch });
  assert.deepEqual(card.layout.front, ["title", "answer", "teacher", "key_points"]);
  assert.ok(card.layout.fold.includes("detail"));
  assert.equal(card.detail, good.detail);
  const req = ds.calls[0].tools.find(t => t.function.name === "submit_card").function.parameters.required;
  assert.deepEqual(req, ["title", "answer", "teacher", "key_points", "links"]);
  ok("卡片带 layout（正面/展开）和 detail；只有正面字段必填");
}

console.log(`\n全部通过：${pass} 项`);
