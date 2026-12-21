// 课程知识表：用真 agent.js 的 record_knowledge 写知识表，再用 course.js 生成视图，检查等级、出处、进度。
// 跑法：node test/course_view_test.mjs
import { createRequire } from "module";
import assert from "assert/strict";
const require = createRequire(import.meta.url);
const CardAgent = require("../extension/agent.js");
const CourseView = require("../extension/course.js");

const store = {};
const st = { async get(k) { return k == null ? { ...store } : { [k]: store[k] }; }, async set(o) { Object.assign(store, JSON.parse(JSON.stringify(o))); } };
const course = { id: "season_42", title: "计算机网络" };
assert.equal(CourseView.coursePageUrl({ ...course, mid: 123 }, null).url, "https://space.bilibili.com/123/lists/42?type=season");
assert.equal(CourseView.coursePageUrl(course, { bvid: "BV123" }).url, "https://www.bilibili.com/video/BV123");
assert.equal(CourseView.coursePageUrl(course, null), null);
const mk = (id, p, start, card) => ({ id, course, start, video: { key: `BV1_p${p}`, url: `https://www.bilibili.com/video/BV1?p=${p}`, bvid: "BV1", p, title: `网络 / P${p}` }, card });
const a1 = mk("a1", 1, 100, { title: "三次握手为什么三次" });
const a2 = mk("a2", 2, 50, { title: "滑动窗口" });
const a3 = mk("a3", 1, 300, null);
store["ann:BV1_p1"] = [a1, a3];
store["ann:BV1_p2"] = [a2];
const courseId = CardAgent.courseIdOf(a1);
assert.equal(courseId, "season_42");
const rec = (ann, items) => CardAgent._internal.toolRecordKnowledge({ st, ann, courseId, recorded: [] }, { items });

await rec(a1, [{ kind: "concept", name: "三次握手", content: "建立连接", status: "已理解", evidence: "因为要确认双方序号" },
  { kind: "question", name: "为什么不是两次", content: "两次够不够", answered: true }]);
await rec(a2, [{ kind: "concept", name: "滑动窗口", content: "流量控制", status: "会做题", evidence: "" },
  { kind: "concept", name: "三次握手", status: "已接触" },              // 只升不降：仍是 已理解
  { kind: "misconception", name: "窗口单位", content: "以为按报文段数", error_type: "概念没有理解", remedy: "按字节" }]);
await rec(a3, [{ kind: "concept", name: "SYN 洪泛", content: "攻击" }, { kind: "question", name: "ISN 怎么选", content: "?" },
  { kind: "formula", name: "RTT 估计", content: "EstimatedRTT = ..." }]);
// 一条出处的标注被删了
store["ann:BV1_p1"] = [a1];

const v = CourseView.buildCourseView(store["kn:" + courseId], [...store["ann:BV1_p1"], ...store["ann:BV1_p2"]]);
assert.equal(v.title, "计算机网络");
assert.equal(v.total, 3);
assert.deepEqual(v.counts, { 未学习: 0, 已接触: 2, 已理解: 1, 会做题: 0, 能迁移: 0 }, "滑动窗口没证据只能 已接触");
assert.equal(v.understood, 1); assert.equal(v.pct, 33);
assert.deepEqual(v.groups.map(g => g.level), ["已接触", "已理解"]);
const hs = v.groups.find(g => g.level === "已理解").items[0];
assert.equal(hs.name, "三次握手");
assert.equal(hs.evidence, "因为要确认双方序号");
assert.deepEqual(hs.sources.map(s => [s.p, s.time, s.cardTitle]), [[1, "01:40", "三次握手为什么三次"], [2, "00:50", "滑动窗口"]]);
const syn = v.groups.find(g => g.level === "已接触").items.find(i => i.name === "SYN 洪泛");
assert.equal(syn.sources[0].missing, true, "删掉的标注要标出来");
assert.equal(v.questions.length, 2); assert.equal(v.questions.filter(q => !q.answered).length, 1);
assert.equal(v.misconceptions[0].error_type, "概念没有理解");
assert.equal(v.formulas.length, 1);
// 已接触组里按课程顺序：P1 的在 P2 前
assert.deepEqual(v.groups[0].items.map(i => i.name), ["SYN 洪泛", "滑动窗口"]);

const html = CourseView.viewHTML(v);
assert.match(html, /1\/3<\/b> 个知识点已理解及以上（33%）/);
assert.match(html, /data-ann="a2"/);
assert.match(html, /class="src gone"/);
assert.match(html, /1 个待解决/);
// 转义
const x = CourseView.viewHTML(CourseView.buildCourseView({ course: {}, items: { "concept:x": { kind: "concept", name: "<img onerror=1>", status: "已接触", sources: [] } } }, []));
assert.ok(!x.includes("<img"), "名字要转义");
// 空表
assert.match(CourseView.viewHTML(CourseView.buildCourseView(null, [])), /还没有知识表/);
console.log("course_view_test: 全部通过");
