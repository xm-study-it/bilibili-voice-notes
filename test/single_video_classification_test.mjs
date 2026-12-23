import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { collect } = require("../extension/export.js");
const src = fs.readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
const start = src.indexOf("  async function loadMeta()");
const end = src.indexOf("  // ---------- B站字幕", start);
const context = { meta: null, currentKey: () => ({ key: "BV123_p1", bvid: "BV123", p: 1 }),
  document: { title: "测试" }, video: () => null, console,
  getJSON: async () => ({ data: context.data }) };
vm.createContext(context);
vm.runInContext(src.slice(start, end) + "\nthis.run = loadMeta; this.reset = () => { meta = null; };", context);
context.data = { title: "独立视频", pages: [{ page: 1, cid: 12, duration: 60 }], owner: { name: "UP" } };
const single = await context.run();
assert.equal(single.course.id, "BV123");
assert.equal(single.course.source, "bilibili-video");
const groups = collect({ "ann:BV123_p1": [{ course: single.course, video: { bvid: "BV123" } }] });
assert.equal(groups.length, 1);
assert.equal(groups[0].title, "独立视频");
context.reset();
context.data.ugc_season = { id: 42, title: "课程合集" };
const season = await context.run();
assert.equal(season.course.id, "season_42");
console.log("单视频及合集归类测试通过");
