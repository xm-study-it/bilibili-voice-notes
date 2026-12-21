import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
const start = src.indexOf("  function fitPanelRect(");
const end = src.indexOf("  const elOf =", start);
assert.ok(start >= 0 && end > start);
const c = { LIM: { panel: { minW: 320, maxW: 1000, minH: 300, maxH: 5000 } },
  clamp: (v, a, b) => Math.max(a, Math.min(b, v)) };
vm.createContext(c);
vm.runInContext(src.slice(start, end) + "\nthis.fit = fitPanelRect;", c);
const small = c.fit({ w: -20, h: 10, r: 0, t: 0 }, 1200, 800);
assert.equal(small.w, 320);
assert.equal(small.h, 300);
const large = c.fit({ w: 3000, h: 3000, r: 1000, t: 1000 }, 1200, 800);
assert.equal(large.w, 1000);
assert.equal(large.h, 792);
assert.ok(large.r + large.w <= 1200 && large.t + large.h <= 800);
const narrow = c.fit({ w: 320, h: 300, r: 0, t: 0 }, 250, 200);
assert.ok(narrow.w <= 250 && narrow.h <= 200);
console.log("详情窗口尺寸限制：3 项通过");

const resizeStart = src.indexOf("  function resizePanelRect(");
const resizeEnd = src.indexOf("  function syncPanelHandles(", resizeStart);
vm.runInContext(src.slice(resizeStart, resizeEnd) + "\nthis.resize = resizePanelRect;", c);
const base = { r: 100, t: 100, w: 400, h: 500 };
for (const dir of ["n", "s", "e", "w", "nw", "ne", "sw", "se"]) {
  const r = c.resize(base, dir, 30, 40, 1200, 800);
  assert.equal(r.w, base.w + (dir.includes("w") ? -30 : dir.includes("e") ? 30 : 0));
  assert.equal(r.h, base.h + (dir.includes("n") ? -40 : dir.includes("s") ? 40 : 0));
}
assert.equal(c.resize(base, "nw", 1000, 1000, 1200, 800).w, 320);
assert.equal(c.resize(base, "nw", 1000, 1000, 1200, 800).h, 300);
console.log("八方向拉伸：通过");
