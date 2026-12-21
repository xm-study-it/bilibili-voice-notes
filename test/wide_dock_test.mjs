import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
const start = src.indexOf("  function dockWidth(");
const end = src.indexOf("  function notifyPlayerResize(", start);
assert.ok(start >= 0 && end > start);
const ctx = { LIM: { panel: { maxW: 1000 } }, clamp: (v, a, b) => Math.max(a, Math.min(b, v)) };
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + "\nthis.width = dockWidth;", ctx);
assert.equal(ctx.width(null, 1400), 360);
assert.equal(ctx.width(10, 1400), 320);
assert.equal(ctx.width(2000, 1400), 984);
assert.equal(ctx.width(2000, 800), 384);
console.log("宽屏分栏尺寸：4 项通过");

const autoStart = src.indexOf("  function checkWideAuto(");
const autoEnd = src.indexOf("  // 只恢复由侧栏暂停", autoStart);
const auto = { wasWideDock: false, autoWidePanel: false, panel: null, wide: false, calls: [],
  wideDockAvailable: () => auto.wide,
  togglePanel(show, options) {
    auto.calls.push([show, !!options?.auto]);
    auto.panel = { style: { display: show ? "" : "none" } };
  } };
vm.createContext(auto);
vm.runInContext(src.slice(autoStart, autoEnd) + "\nthis.check = checkWideAuto;", auto);
auto.wide = true; auto.check(); auto.check();
assert.deepEqual(auto.calls, [[true, true]]);
auto.wide = false; auto.check();
assert.deepEqual(auto.calls, [[true, true], [false, false]]);
auto.panel = { style: { display: "" } }; // 手动打开的详情退出宽屏后保留
auto.wide = true; auto.check(); auto.wide = false; auto.check();
assert.equal(auto.calls.length, 2);
console.log("宽屏自动开合：通过");
