import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
const start = source.indexOf("  function resumeAfterRecord(");
const end = source.indexOf("  // 插件在", start);
assert.ok(start >= 0 && end > start);
const v = { paused: true, ended: false, playbackRate: 1, volume: 0.8, plays: 0,
  play() { this.plays++; this.paused = false; return Promise.resolve(); } };
const c = { video: () => c.v, v, key: "a", currentKey: () => ({ key: c.key }), tick: null, clearInterval() {} };
vm.createContext(c);
vm.runInContext(source.slice(start, end) + "\nthis.restoreRecord = restore;", c);
const r = { video: v, key: "a", wasPlaying: true, rate: 1.5, volume: 0.4 };
c.restoreRecord(r);
assert.equal(v.plays, 1);
assert.equal(v.playbackRate, 1.5);
assert.equal(v.volume, 0.4);
v.paused = true;
c.restoreRecord({ ...r, wasPlaying: false });
assert.equal(v.plays, 1);
c.key = "b";
c.restoreRecord(r);
assert.equal(v.plays, 1);
c.key = "a"; c.v = { ...v };
c.restoreRecord(r);
assert.equal(c.v.plays, 1);
console.log("口述恢复播放：4 项通过");
