import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
const start = source.indexOf("  let panelPause = null;");
const end = source.indexOf("  let showCardId = null;", start);
assert.ok(start >= 0 && end > start);

function setup(paused = false) {
  const v = new EventTarget();
  v.paused = paused;
  v.ended = false;
  v.plays = 0;
  v.pause = () => { v.paused = true; };
  v.play = () => {
    v.plays++;
    v.paused = false;
    v.dispatchEvent(new Event("play"));
    return Promise.resolve();
  };
  const context = { v, key: "first", recording: null, video() { return this.v; },
    currentKey() { return { key: this.key }; } };
  // 函数从全局调用，视频和当前分 P 可在测试中替换。
  context.video = () => context.v;
  context.currentKey = () => ({ key: context.key });
  vm.createContext(context);
  vm.runInContext(source.slice(start, end) + "\nthis.pausePanel = pauseForPanel; this.closePanel = releasePanelPause;", context);
  return context;
}
{
  const c = setup();
  c.pausePanel();
  assert.equal(c.v.paused, true);
  c.pausePanel();
  c.closePanel(true);
  assert.equal(c.v.plays, 1);
}
{
  const c = setup(true);
  c.pausePanel();
  c.closePanel(true);
  assert.equal(c.v.plays, 0);
}
{
  const c = setup();
  c.pausePanel();
  c.v.play();
  c.v.pause();
  c.closePanel(true);
  assert.equal(c.v.plays, 1);
}
{
  const c = setup();
  c.pausePanel();
  c.key = "second";
  c.closePanel(true);
  assert.equal(c.v.plays, 0);
}
{
  const c = setup();
  c.pausePanel();
  c.recording = {};
  c.closePanel(true);
  assert.equal(c.v.plays, 0);
}
console.log("侧栏播放联动：5 项通过");
