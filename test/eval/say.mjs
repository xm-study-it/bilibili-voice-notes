// 把一句口述直接交给真 DeepSeek 出卡（没有字幕，模拟“只有口述”的情况）。知识表存在 STORE 文件里，多次调用会累积。
// 运行：DEEPSEEK_API_KEY=sk-... node test/eval/say.mjs "口述" [课程名] [视频标题]（会花一点钱）
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const CardAgent = require(path.join(here, "../../extension/agent.js"));
require(path.join(here, "../../extension/prompt-trial.js"));
const { costOf } = globalThis.PromptTrial;
const [said, courseTitle = "计算机组成原理", videoTitle = "课程视频"] = process.argv.slice(2);
const STORE = process.env.STORE || "/tmp/say_store.json";
const data = fs.existsSync(STORE) ? JSON.parse(fs.readFileSync(STORE, "utf8")) : {};
const st = { async get(k) { if (k == null) return JSON.parse(JSON.stringify(data)); return k in data ? { [k]: JSON.parse(JSON.stringify(data[k])) } : {}; },
  async set(o) { Object.assign(data, JSON.parse(JSON.stringify(o))); } };
const course = { id: "say_" + courseTitle, title: courseTitle };
const vkey = "say_v_" + courseTitle;
const ann = { id: "say_" + Date.now(), course, video: { key: vkey, title: videoTitle }, start: 0, end: 5, created_at: new Date().toISOString(),
  voice: { transcript: said }, teacher: { status: "none", lines: [] } };
data["ann:" + vkey] = [...(data["ann:" + vkey] || []), ann];
// 有环境变量 DEEPSEEK_API_KEY 就用它；没有时去掉 Authorization，由网络代理注入 Key（作者的云端环境）。
const KEY = process.env.DEEPSEEK_API_KEY || "";
const fetchNoKey = KEY ? fetch : (url, opt) => { const h = { ...opt.headers }; delete h.Authorization; return fetch(url, { ...opt, headers: h }); };
const card = await CardAgent.generateCard(ann, { apiKey: KEY || "via-network-secret", fetch: fetchNoKey, storage: st, prompts: {} });
const list = data["ann:" + vkey]; list[list.length - 1] = { ...ann, card };
fs.writeFileSync(STORE, JSON.stringify(data));
const m = card._meta;
console.log(JSON.stringify({ card: Object.fromEntries(Object.entries(card).filter(([k, v]) => !k.startsWith("_") && k !== "layout" && k !== "knowledge" && (Array.isArray(v) ? v.length : v))),
  tools: (m.tools || []).map(t => t.name || t), rewrites: m.rewrites || 0, first_issues: m.first_issues, issues: (m.quality?.issues || []).map(i => i.msg), cost: costOf(m.tokens), front: m.quality?.chars }, null, 1));
