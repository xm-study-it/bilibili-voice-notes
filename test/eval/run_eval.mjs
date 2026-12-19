// 用真 DeepSeek 跑一组固定样例，比较提示词版本。会花一点钱（6 个样例一轮约 0.1 元）。
// 运行：DEEPSEEK_API_KEY=sk-... node test/eval/run_eval.mjs v1,v3 out.json
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const CardAgent = require(path.join(here, "../../extension/agent.js"));
require(path.join(here, "../../extension/prompt-trial.js"));
const { SAMPLES: BASE, costOf } = globalThis.PromptTrial;
const versions = (process.argv[2] || "v2").split(",");
const outFile = process.argv[3] || "eval.json";
const only = process.argv[4] ? process.argv[4].split(",") : null;

const L = (from, text) => ({ from, to: from + 4, text });
const MORE = [
  { name: "计组 · 说错（补码符号位）", ann: { id: "e_bm", course: { id: "trial_jz", title: "计算机组成原理" }, video: { key: "e_bm_v", title: "2.5 补码", p: 6 },
      start: 300, end: 309, voice: { transcript: "负数求补码就是每一位都取反再加一，符号位也一起取反" },
      teacher: { status: "ok", range: [270, 320], lines: [L(272, "负数的补码怎么求"), L(276, "先写出它的原码"), L(280, "符号位保持 1 不变"), L(284, "数值位按位取反"),
        L(288, "最后在末位加一"), L(292, "比如负 18，原码 1001 0010"), L(296, "反码 1110 1101"), L(300, "补码 1110 1110"), L(306, "注意符号位在取反的时候是不动的")] } },
    kn: { "concept:原码与反码": { kind: "concept", name: "原码与反码", content: "原码：符号位加绝对值；反码：负数数值位取反", status: "会做题", topic: "第2章 数据的表示", next: ["补码"], sources: [] } } },
  { name: "编译原理 · 问为什么（LR 比 LL 强）", ann: { id: "e_lr", course: { id: "trial_by", title: "编译原理" }, video: { key: "e_lr_v", title: "3.5 LR 分析概述", p: 11 },
      start: 120, end: 128, voice: { transcript: "为什么说 LR 分析比 LL 能处理的文法更多" },
      teacher: { status: "ok", range: [90, 140], lines: [L(92, "LL 分析要在看到产生式右部之前就决定用哪个产生式"), L(98, "也就是只看一个输入符号就要预测"),
        L(104, "LR 是自底向上的"), L(108, "它可以把右部整个读完，在栈里看到完整的句柄再归约"), L(116, "知道的信息更多，所以能分析的文法更多"), L(124, "比如左递归文法 LL 处理不了，LR 可以")] } },
    kn: { "concept:ll(1)文法": { kind: "concept", name: "LL(1) 文法", content: "每个非终结符的候选式 SELECT 集两两不相交", status: "已接触", topic: "第3章 语法分析 · 自顶向下", next: ["预测分析表"], sources: [] },
      "concept:左递归": { kind: "concept", name: "左递归", content: "A 能推出以 A 开头的串，自顶向下会死循环", status: "已理解", topic: "第3章 语法分析 · 自顶向下", sources: [] } } },
  { name: "计组 · 随口记一下（MIPS）", ann: { id: "e_mips", course: { id: "trial_jz", title: "计算机组成原理" }, video: { key: "e_mips_v", title: "1.5 性能指标", p: 3 },
      start: 500, end: 504, voice: { transcript: "MIPS 是每秒百万条指令，记一下" },
      teacher: { status: "ok", range: [470, 514], lines: [L(472, "MIPS 是每秒执行多少百万条指令"), L(478, "等于主频除以 CPI 再除以十的六次方"), L(486, "但 MIPS 高不一定程序跑得快"), L(492, "因为不同机器指令集不一样")] } },
    kn: { "concept:cpi": { kind: "concept", name: "CPI", content: "平均每条指令要几个时钟周期", status: "已接触", topic: "第1章 计算机系统概论 · 性能", next: ["MIPS"], sources: [] } } },
  { name: "编译原理 · 区分（无字幕、空知识表）", ann: { id: "e_ff", course: { id: "trial_by2", title: "编译原理" }, video: { key: "e_ff_v", title: "课程视频" },
      start: 0, end: 5, voice: { transcript: "first集跟follow集怎么区分" }, teacher: { status: "none", lines: [] } }, kn: {} },
  { name: "计网 · 问为什么（无字幕、空知识表）", ann: { id: "e_tcp", course: { id: "trial_jw", title: "计算机网络" }, video: { key: "e_tcp_v", title: "课程视频" },
      start: 0, end: 5, voice: { transcript: "TCP 为什么要三次握手，两次不行吗" }, teacher: { status: "none", lines: [] } }, kn: {} },
  { name: "泛化 · 操作系统 · 死锁的四个条件为什么", ann: { id: "g0", course: { id: "gen_0", title: "操作系统" }, video: { key: "g0_v", title: "课程视频" },
      start: 0, end: 5, voice: { transcript: "死锁的四个条件为什么缺一个就不会死锁" }, teacher: { status: "none", lines: [] } }, kn: {} },
  { name: "泛化 · 数据结构 · 快排最坏是 n 方吧", ann: { id: "g1", course: { id: "gen_1", title: "数据结构" }, video: { key: "g1_v", title: "课程视频" },
      start: 0, end: 5, voice: { transcript: "快排最坏是 n 方吧，为什么平均是 n log n" }, teacher: { status: "none", lines: [] } }, kn: {} },
  { name: "泛化 · 高等数学 · 洛必达是不是只要零比", ann: { id: "g2", course: { id: "gen_2", title: "高等数学" }, video: { key: "g2_v", title: "课程视频" },
      start: 0, end: 5, voice: { transcript: "洛必达是不是只要零比零就能直接用" }, teacher: { status: "none", lines: [] } }, kn: {} },
  { name: "泛化 · 计算机网络 · 我理解 UDP 不可", ann: { id: "g3", course: { id: "gen_3", title: "计算机网络" }, video: { key: "g3_v", title: "课程视频" },
      start: 0, end: 5, voice: { transcript: "我理解 UDP 不可靠，所以现在基本没人用了" }, teacher: { status: "none", lines: [] } }, kn: {} },
  { name: "泛化 · 计算机组成原理 · 虚拟内存跟 Cach", ann: { id: "g4", course: { id: "gen_4", title: "计算机组成原理" }, video: { key: "g4_v", title: "课程视频" },
      start: 0, end: 5, voice: { transcript: "虚拟内存跟 Cache 其实是一个东西吧" }, teacher: { status: "none", lines: [] } }, kn: {} },
  { name: "泛化 · 离散数学 · 哈密顿回路就是每个点", ann: { id: "g5", course: { id: "gen_5", title: "离散数学" }, video: { key: "g5_v", title: "课程视频" },
      start: 0, end: 5, voice: { transcript: "哈密顿回路就是每个点走一次，记一下" }, teacher: { status: "none", lines: [] } }, kn: {} },
];
const SAMPLES = [...BASE, ...MORE].filter(s => only ? only.some(o => s.name.includes(o)) : !s.name.startsWith("泛化"));

function memStorage(init) {
  const data = JSON.parse(JSON.stringify(init));
  return { data, async get(k) { if (k == null) return JSON.parse(JSON.stringify(data)); return k in data ? { [k]: JSON.parse(JSON.stringify(data[k])) } : {}; },
    async set(o) { Object.assign(data, JSON.parse(JSON.stringify(o))); } };
}
// 不带 Authorization：由环境的 Network secret 加上
// 有环境变量 DEEPSEEK_API_KEY 就用它；没有时去掉 Authorization，由网络代理注入 Key（作者的云端环境）。
const KEY = process.env.DEEPSEEK_API_KEY || "";
const fetchNoKey = KEY ? fetch : (url, opt) => { const h = { ...opt.headers }; delete h.Authorization; return fetch(url, { ...opt, headers: h }); };

const results = [];
const jobs = [];
for (const s of SAMPLES) for (const v of versions) jobs.push([s, v]);
async function one([s, v]) {
  const st = memStorage({ ["ann:" + s.ann.video.key]: [s.ann], ["kn:" + s.ann.course.id]: { course: s.ann.course, items: s.kn } });
  const t0 = Date.now();
  try {
    const card = await CardAgent.generateCard(s.ann, { apiKey: KEY || "via-network-secret", fetch: fetchNoKey, storage: st, promptVersion: v, prompts: {} });
    const kn = (await st.get("kn:" + s.ann.course.id))["kn:" + s.ann.course.id];
    results.push({ sample: s.name, said: s.ann.voice.transcript, version: v, card, cost: costOf(card._meta.tokens), ms: Date.now() - t0,
      kn_concepts: Object.values(kn.items).filter(i => i.kind === "concept").map(i => ({ name: i.name, status: i.status, topic: i.topic, prereqs: i.prereqs, next: i.next })),
      kn_mis: Object.values(kn.items).filter(i => i.kind === "misconception").map(i => ({ name: i.name, error_type: i.error_type, remedy: i.remedy })) });
    console.error(`✓ ${s.name} ${v} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  } catch (e) { results.push({ sample: s.name, version: v, error: e.message }); console.error(`✗ ${s.name} ${v}: ${e.message}`); }
}
// 同时最多 4 个
const q = [...jobs];
await Promise.all(Array.from({ length: 4 }, async () => { while (q.length) await one(q.shift()); }));
fs.writeFileSync(outFile, JSON.stringify(results, null, 1));
const sum = {};
for (const r of results) if (!r.error) { const x = sum[r.version] ||= { n: 0, cost: 0, prompt: 0, completion: 0, front: 0, rewrites: 0 };
  x.n++; x.cost += r.cost; x.prompt += r.card._meta.tokens.prompt; x.completion += r.card._meta.tokens.completion; x.front += r.card._meta.quality?.chars || 0; x.rewrites += r.card._meta.rewrites || 0; }
console.error(JSON.stringify(sum));
