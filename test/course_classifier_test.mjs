import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const C = require("../extension/course-classifier.js");
const all = { "ann:BVold_p1": [{ course: { id: "season_42", title: "王道计算机网络", uploader: "王道", source: "bilibili-season" },
  video: { bvid: "BVold", title: "网络 第1讲" } }] };
const ann = { course: { id: "BVnew", title: "网络第2讲", source: "bilibili-video" },
  video: { bvid: "BVnew", title: "王道计算机网络第2讲", uploader: "王道" } };
const list = C.candidates(all, ann);
assert.equal(list[0].id, "season_42");
const response = (args) => ({ choices: [{ message: { tool_calls: [{ function: { name: "classify_course", arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280, prompt_cache_hit_tokens: 300 } });
const settings = { apiKey: "test", fetch: async (url, opts) => {
  const body = JSON.parse(opts.body);
  assert.equal(body.tool_choice.function.name, "classify_course");
  assert.equal(body.tools[0].function.name, "classify_course");
  return { ok: true, json: async () => response({ action: "join", course_id: "season_42", subject: "计算机网络", reason: "系列标题一致" }) };
} };
const join = await C.classify(ann, all, settings);
assert.equal(join.course.id, "season_42");
assert.equal(join.tokens.total, 1280);
const own = C.parseDecision(response({ action: "subject", subject: "计网", reason: "独立讲解" }), list, ann.course);
assert.equal(own.course.id, "subject_计算机网络");
assert.equal(own.course.title, "计算机网络");
assert.equal(own.course.source, "subject");
assert.throws(() => C.parseDecision(response({ action: "join", course_id: "unknown" }), list, ann.course));
console.log("课程归类：加入、独立、无效编号及用量统计通过");
