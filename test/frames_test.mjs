// get_frames：Agent 按时间取口述前后的画面。运行：node test/frames_test.mjs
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
    const step = typeof script === "function" ? script(n, body) : script[n]; n++;
    const msg = { role: "assistant", content: "画面上写着 P(A|B)=P(AB)/P(B)", tool_calls: step.map((t, i) => ({ id: `c${n}_${i}`, type: "function", function: { name: t[0], arguments: JSON.stringify(t[1]) } })) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: msg }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }) };
  };
  return { fetch, calls };
}
const img = t => `data:image/jpeg;base64,FRAME${t}`;
const FRAMES = [170, 173, 180, 186, 192, 199, 204].map(t => ({ t, data: img(t) }));
const ann = { id: "a1", course: { id: "c1" }, video: { key: "v1", title: "条件概率" }, start: 196, end: 204, frames: FRAMES.length,
  voice: { transcript: "这里的竖线是什么意思" }, teacher: { lines: [{ from: 190, to: 200, text: "看这个式子，P 竖线 B" }] } };
const card = { title: "条件竖线", answer: "竖线读作“在……条件下”，P(A|B) 是 B 发生时 A 的概率。", teacher: "[03:10] 看这个式子，P 竖线 B", key_points: ["竖线右边是已知发生的事件"], links: [] };
const imagesIn = m => Array.isArray(m.content) ? m.content.filter(c => c.type === "image_url").map(c => c.image_url.url) : [];

// 1. 有帧：工具出现、题目列出时间点；按时间点取最近的帧；图片只在下一轮出现
{
  const st = memStorage({ "frames:a1": FRAMES });
  const ds = fake([
    [["get_frames", { times: ["03:12", "02:51"] }]],
    [["submit_card", card]],
  ]);
  const c = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds.fetch });
  const r1 = ds.calls[0];
  assert.ok(r1.tools.some(t => t.function.name === "get_frames"));
  assert.match(r1.messages[1].content, /存了口述前后 7 张画面.*02:50.*03:24/);
  const r2 = ds.calls[1].messages;
  const tool = r2.find(m => m.role === "tool");
  assert.match(tool.content, /已取到 2 张画面（03:12、02:50）/);
  assert.equal(typeof tool.content, "string");                         // tool 消息只放文字
  const last = r2[r2.length - 1];
  assert.equal(last.role, "user");
  assert.deepEqual(imagesIn(last), [img(192), img(170)]);
  assert.deepEqual(c._meta.frames, { available: 7, budget: 4, sent: ["03:12", "02:50"] });
  assert.equal(c._meta.images_total, 2);
  ok("按时间点取最近的帧，图片放在工具结果后的 user 消息里，_meta 记录张数");
}

// 2. 图片只看一轮：下一轮换成文字说明；额度用完不再给；不重复给同一帧
{
  const st = memStorage({ "frames:a1": FRAMES });
  const ds = fake([
    [["get_frames", { from: "02:50", to: "03:30" }]],
    [["get_frames", { times: ["03:19"] }]],
    [["submit_card", card]],
  ]);
  const c = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds.fetch });
  const r2 = ds.calls[1].messages;
  assert.equal(imagesIn(r2[r2.length - 1]).length, 4);                 // 时间段：均匀挑，挑满 4 张额度
  const r3 = ds.calls[2].messages;
  assert.equal(r3.flatMap(imagesIn).length, 0);                       // 第 3 轮没有任何图片
  assert.ok(r3.some(m => m.role === "user" && /上一轮看过 02:50、03:00、03:12、03:24 的画面/.test(m.content)));
  assert.match(r3.filter(m => m.role === "tool").pop().content, /额度（4 张）已经用完/);
  assert.equal(c._meta.frames.sent.length, 4);
  ok("时间段均匀取帧；图只看一轮；每张卡片最多 4 张");
}

// 3. 没有帧 / 关了看图：不出现 get_frames 工具
{
  const ds = fake([[["submit_card", card]]]);
  const c = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: memStorage({}), fetch: ds.fetch });
  assert.ok(!ds.calls[0].tools.some(t => t.function.name === "get_frames"));
  assert.match(ds.calls[0].messages[1].content, /只有按键那一刻的截图/);
  assert.equal(c._meta.frames.available, 0);
  const ds2 = fake([[["submit_card", card]]]);
  await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: memStorage({ "frames:a1": FRAMES }), fetch: ds2.fetch, vision: false });
  assert.ok(!ds2.calls[0].tools.some(t => t.function.name === "get_frames"));
  const ds3 = fake([[["submit_card", card]]]);
  await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: memStorage({ "frames:a1": FRAMES }), fetch: ds3.fetch, maxFrames: 0 });
  assert.ok(!ds3.calls[0].tools.some(t => t.function.name === "get_frames"));
  ok("没有帧、vision:false、maxFrames:0 时不给 get_frames 工具");
}

// 4. 坏数据、离太远的时间点
{
  const st = memStorage({ "frames:a1": [{ t: 180, data: "not-an-image" }, { t: "x", data: img(1) }, { t: 190, data: img(190) }] });
  const ds = fake([[["get_frames", { times: ["10:00"] }]], [["submit_card", card]]]);
  const c = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: st, fetch: ds.fetch });
  assert.match(ds.calls[0].messages[1].content, /存了口述前后 1 张画面/);
  assert.match(ds.calls[1].messages.find(m => m.role === "tool").content, /没有对应的画面.*03:10/);
  assert.equal(c._meta.images_total, 0);
  ok("过滤坏帧；离最近的帧超过 15 秒就说没有");
}

// 5. 接口不收图：把这条画面消息换成文字、不再给图，卡片照样出
{
  let n = 0;
  const calls = [];
  const fetch = async (url, opt) => {
    const body = JSON.parse(opt.body); calls.push(body); n++;
    if (n === 1) return { ok: true, status: 200, json: async () => ({ choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "x", type: "function", function: { name: "get_frames", arguments: '{"times":["03:12"]}' } }] } }], usage: {} }) };
    if (body.messages.some(m => imagesIn(m).length)) return { ok: false, status: 400, text: async () => "image input not supported" };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "y", type: "function", function: { name: "submit_card", arguments: JSON.stringify(card) } }] } }], usage: {} }) };
  };
  const c = await CardAgent.generateCard(ann, { qualityCheck: false, apiKey: "k", storage: memStorage({ "frames:a1": FRAMES }), fetch });
  assert.equal(c.title, card.title);
  assert.ok(calls.filter(c => c.tools).at(-1).messages.some(m => /画面图片发送失败/.test(m.content)));
  ok("接口不收图时退回文字，卡片照样生成");
}

console.log(`\n全部通过：${pass} 项`);
