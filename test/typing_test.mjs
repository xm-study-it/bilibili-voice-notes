import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
const start = src.indexOf("  function openTyping(");
const end = src.indexOf("  async function toggleRecordInner(", start);
assert.ok(start >= 0 && end > start);
function setup(paused = false) {
  const v = { paused, ended: false, currentTime: 42, playbackRate: 1, volume: 1,
    pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); } };
  const ta = { value: "", focus() {} };
  const box = { querySelector(s) { return s === "textarea" ? ta : {}; }, addEventListener() {}, remove() { this.removed = true; } };
  const c = { v, ta, box, key: "one", saved: null, typing: null, recording: null,
    location: { href: "https://www.bilibili.com/video/BVone" }, annotationId: () => "ann_test",
    video: () => v, currentKey: () => ({ key: c.key }), captureFrame: () => "frame",
    document: { createElement: () => box }, host: () => ({ appendChild() {} }),
    loadMeta: () => Promise.resolve({}), subtitles: () => Promise.resolve({}),
    finishRecord: () => { c.saved = c.recording; return Promise.resolve(); }, toast() {} };
  vm.createContext(c);
  vm.runInContext(src.slice(start, end) + "\nthis.open = openTyping; this.close = closeTyping;", c);
  return c;
}
{
  const c = setup();
  c.open();
  assert.equal(c.v.paused, true);
  c.close(true);
  assert.equal(c.box.removed, undefined); // 空白不保存
  c.ta.value = "为什么？";
  c.close(true);
  assert.equal(c.saved.typedText, "为什么？");
  assert.equal(c.v.paused, false);
}
{
  const c = setup(true);
  c.open(); c.close(false);
  assert.equal(c.v.paused, true);
  assert.equal(c.saved, null);
}
{
  const c = setup();
  c.open(); c.key = "two"; c.ta.value = "旧视频"; c.close(true);
  assert.equal(c.saved, null);
  assert.equal(c.v.paused, true);
}
console.log("打字标注联动：3 项通过");
