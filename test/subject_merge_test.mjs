import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const CourseClassifier = require("../extension/course-classifier.js");
const src = fs.readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const start = src.indexOf("async function mergeSubject("), end = src.indexOf("async function routeCourse(", start);
const data = { "ann:BV1_p1": [{ id: "a", course: { id: "BV1", title: "计算机网络-通俗易懂讲解每个知识要点" }, video: { bvid: "BV1" } }],
  "ann:BV2_p1": [{ id: "b", course: { id: "BV2", title: "计算机网络" }, video: { bvid: "BV2" } }],
  "ann:BV3_p1": [{ id: "c", course: { id: "BV3", title: "统计学" }, video: { bvid: "BV3" } }] };
const saved = {};
const ctx = { CourseClassifier, getPrefixed: async () => data,
  updateAnn: async (key, id, fn) => fn(data["ann:" + key].find(a => a.id === id)),
  chrome: { storage: { local: { set: async obj => Object.assign(saved, obj) } } } };
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + "\nthis.merge = mergeSubject;", ctx);
assert.equal((await ctx.merge(["BV1", "BV2"], "计算机网络")).count, 2);
assert.equal(data["ann:BV1_p1"][0].course.id, "subject_计算机网络");
assert.equal(data["ann:BV2_p1"][0].course.id, "subject_计算机网络");
assert.equal(data["ann:BV3_p1"][0].course.id, "BV3");
assert.ok(saved["course-manual:BV1"]);
console.log("同学科合并范围测试通过");
