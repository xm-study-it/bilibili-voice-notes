import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import vm from "node:vm";

// 把完整的内容脚本接到模拟 DOM，按真实消息和点击顺序触发异步保存。
const source = fs.readFileSync(new URL("../extension/keyname.js", import.meta.url), "utf8") + "\n" + fs.readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
const flush = () => new Promise(resolve => setImmediate(resolve));
const original = "https://www.bilibili.com/video/BVOne?p=1";
function element() {
  const children = new Map();
  const el = Object.assign(new EventTarget(), {
    style: { removeProperty() {} }, classList: { remove() {} }, dataset: {},
    focus() {}, blur() {}, remove() { el.parentNode = null; },
    querySelector(key) {
      if (!children.has(key)) children.set(key, element());
      return children.get(key);
    },
    buttons: [],
    appendChild(child) {
      child.parentNode = el;
      children.set("#" + child.id, child);
      if (child.type === "button") el.buttons.push(child);
    },
    getContext: () => ({ drawImage() {} }), toDataURL: () => "data:image/jpeg;base64,AA==",
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 340, height: 400 }),
  });
  return el;
}
async function setup(overrides = {}, stt = "chrome") {
  const v = Object.assign(element(), {
    paused: false, currentTime: 12, playbackRate: 1, volume: 1,
    pause() { v.paused = true; }, play() { v.paused = false; return Promise.resolve(); },
  });
  const body = element();
  const document = Object.assign(element(), {
    title: "测试", body, documentElement: element(), createElement: element,
    hasFocus: () => true, querySelector: s => s === "video" ? v : null,
  });
  const messages = [], intervals = [], location = { href: original }, window = new EventTarget();
  let now = Date.now();
  class Clock extends Date { static now() { return now; } }
  let receive;
  const runtime = {
    id: "test", getURL: name => "chrome-extension://test/" + name,
    onMessage: { addListener(fn) { receive = fn; } },
    async sendMessage(msg) {
      messages.push(msg);
      if (msg.target === "drafts") return "draft:test:";
      if (overrides[msg.type]) return overrides[msg.type](msg);
      return { ok: true, id: msg.id, seconds: 3 };
    },
  };
  const storage = { local: { get: async () => ({ settings: { stt } }), set: async () => {}, remove: async () => {} },
    onChanged: { addListener() {} } };
  vm.runInNewContext(source, {
    document, window, location, chrome: { runtime, storage }, crypto: { randomUUID }, URL, Date: Clock,
    navigator: { platform: "Mac" }, innerWidth: 1024, innerHeight: 768,
    sessionStorage: { getItem() {}, removeItem() {}, setItem() {} },
    fetch: async () => ({ json: async () => ({}) }), console: { warn() {} },
    addEventListener() {}, setTimeout() {}, clearTimeout() {}, clearInterval() {},
    setInterval(fn, ms) { intervals.push({ fn, ms }); },
  });
  await flush();
  const tick = ms => intervals.filter(x => x.ms === ms).forEach(x => x.fn());
  tick(300);
  await flush();
  const mini = body.querySelector("#va-mini");
  assert.equal(mini.parentNode, body, "非输入法模式也必须有可见的提示面板");
  const status = mini.querySelector("#va-mini-s");
  const select = type => messages.filter(m => m.type === type);
  return {
    v, window, location, receive, tick, select, mini, body,
    click() { now += 600; status.dispatchEvent(new Event("click")); },
    status: () => status.textContent, saved: () => select("stat").filter(m => m.ev.e === "rec_save").length,
  };
}

{
  let confirm;
  const c = await setup({ "ann-add": () => new Promise(resolve => { confirm = resolve; }) });
  c.click(); await flush();
  const id = c.select("rec-start")[0].id;
  c.location.href = original.replace("p=1", "p=2");
  c.v.currentTime = 80;
  c.v.playbackRate = 2;
  c.tick(1000); await flush();
  assert.equal(c.select("rec-stop")[0].id, id);
  assert.equal(c.v.playbackRate, 2);
  const { ann } = c.select("ann-add")[0];
  assert.equal(ann.video.url, original);
  assert.equal(ann.video.key, "BVOne_p1");
  assert.equal(ann.end, 12);
  assert.equal(ann.voice.audio_id, id);
  assert.match(c.status(), /保存/);
  assert.doesNotMatch(c.status(), /已标注/);
  assert.equal(c.saved(), 0);
  assert.equal(c.select("submit").length, 0);
  confirm({ ok: true }); await flush();
  assert.match(c.status(), /已标注/);
  assert.equal(c.saved(), 1);
  assert.equal(c.select("submit")[0].id, id);
}
{
  const c = await setup({ "ann-add": () => ({ error: "空间不足" }) });
  c.click(); await flush();
  c.receive({ type: "command", cmd: "toggle-panel" });
  c.click(); await flush();
  assert.equal(c.mini.style.display, "");
  assert.match(c.status(), /保存失败.*空间不足/);
  assert.equal(c.saved(), 0);
  assert.equal(c.select("submit").length, 0);
  assert.equal(c.v.paused, false);
}
{
  let start;
  const c = await setup({ "rec-start": m => new Promise(resolve => { start = () => resolve({ ok: true, id: m.id }); }) });
  c.click();
  c.window.dispatchEvent(new Event("pagehide"));
  const id = c.select("rec-start")[0].id;
  assert.equal(c.select("rec-cancel")[0].id, id);
  start(); await flush();
  assert.ok(c.select("rec-cancel").every(m => m.id === id));
  assert.equal(c.select("rec-stop").length, 0);
  assert.equal(c.select("ann-add").length, 0);
}
{
  const c = await setup();
  c.click(); await flush();
  const id = c.select("rec-start")[0].id;
  c.receive({ type: "rec-aborted", id: "other" });
  assert.equal(c.v.paused, true);
  c.receive({ type: "speech-live", id, interim: "保留这句话" });
  c.receive({ type: "rec-aborted", id }); await flush();
  assert.equal(c.v.paused, false);
  assert.equal(c.select("ann-add")[0].ann.voice.transcript, "保留这句话");
  assert.equal(c.select("ann-add")[0].ann.voice.audio_id, null);
  assert.match(c.status(), /未保存录音/);
}
{
  const c = await setup({ "rec-start": () => ({ error: "recording-busy" }) });
  c.click(); await flush();
  assert.equal(c.select("rec-cancel")[0].id, c.select("rec-start")[0].id);
  assert.equal(c.v.paused, false);
  assert.match(c.status(), /已有录音/);
}
{
  const c = await setup({ "rec-stop": () => ({ ok: true, id: "other", transcript: "他人的录音" }) });
  c.click(); await flush();
  c.click(); await flush();
  assert.equal(c.select("ann-add").length, 0);
  assert.match(c.status(), /保存失败/);
}
{
  const c = await setup({ "ann-add": () => { throw new Error("后台断开"); } }, "type");
  c.click();
  const box = c.body.querySelector("#va-typing");
  box.querySelector("textarea").value = "打字草稿";
  box.querySelector(".save").onclick(); await flush();
  assert.match(c.status(), /保存失败.*后台断开/);
  assert.equal(c.body.querySelector("#va-typing").querySelector("textarea").value, "打字草稿");
  assert.equal(c.select("rec-stop").length + c.select("rec-cancel").length, 0);
}
{
  let fail;
  const c = await setup({ "ann-add": () => new Promise(resolve => { fail = () => resolve({ error: "写入失败" }); }) });
  c.click(); await flush();
  c.click(); await flush();
  c.click(); await flush();
  const [first, second] = c.select("rec-start");
  assert.notEqual(first.id, second.id);
  fail(); await flush();
  assert.match(c.status(), /口述中/);
  assert.match(c.mini.querySelector("#va-mini-c").textContent, /保存失败/);
  assert.equal(c.v.paused, true);
  assert.equal(c.select("rec-cancel").length, 0);
  c.window.dispatchEvent(new Event("pagehide"));
  assert.equal(c.select("rec-cancel")[0].id, second.id);
}
for (const ok of [true, false]) {
  let confirm;
  const c = await setup({ "ann-add": () => new Promise(resolve => { confirm = resolve; }) });
  c.click(); await flush();
  c.receive({ type: "command", cmd: "toggle-panel" });
  const panel = c.body.querySelector("#va-panel");
  panel.contentWindow = {};
  const next = "https://www.bilibili.com/video/BVNext";
  c.window.dispatchEvent(Object.assign(new Event("message"), {
    origin: new URL("chrome-extension://test/").origin, source: panel.contentWindow,
    data: { type: "open-video", url: next, key: "BVNext_p1", t: 15 },
  }));
  await flush();
  assert.equal(c.location.href, original);
  confirm({ ok }); await flush();
  assert.equal(c.location.href, ok ? next + "?t=12" : original);
}
{
  const c = await setup({ "rec-stop": m => ({ ok: true, id: m.id, transcript: "迟到的识别结果" }) });
  c.mini.querySelector("#va-mini-say").dispatchEvent(new Event("click"));
  await flush();
  const id = c.select("rec-start")[0].id;
  const box = c.body.querySelector("#va-typing");
  const input = box.querySelector("textarea");
  c.receive({ type: "speech-live", id, interim: "第一句" });
  assert.equal(input.value, "第一句");
  input.value = "我修改过的文字";
  input.dispatchEvent(new Event("input"));
  c.receive({ type: "speech-live", id, final: "新的识别结果" });
  assert.equal(input.value, "我修改过的文字");
  box.querySelector(".save").onclick();
  await flush();
  const { voice } = c.select("ann-add")[0].ann;
  assert.equal(voice.transcript, "我修改过的文字");
  assert.equal(voice.audio_id, id);
}
{
  const c = await setup({ "rec-start": () => ({ error: "NotAllowedError" }) });
  c.mini.querySelector("#va-mini-say").dispatchEvent(new Event("click"));
  await flush();
  const box = c.body.querySelector("#va-typing");
  const input = box.querySelector("textarea");
  input.value = "没有权限也能写";
  input.dispatchEvent(new Event("input"));
  box.querySelector(".save").onclick();
  await flush();
  const { voice, start } = c.select("ann-add")[0].ann;
  assert.equal(voice.audio_id, null);
  assert.equal(voice.transcript, "没有权限也能写");
  assert.equal(start, 12);
  assert.equal(c.v.paused, false);
}
{
  const c = await setup();
  c.v.currentTime = 300;
  const button = c.mini.querySelector(".va-quick").buttons.find(b => b.textContent === "记重点");
  button.onclick(new Event("click"));
  c.v.currentTime = 304;
  c.location.href = original.replace("p=1", "p=2");
  await flush();
  const { ann } = c.select("ann-add")[0];
  assert.equal(ann.start, 300);
  assert.equal(ann.end, 300);
  assert.equal(ann.video.url, original);
  assert.equal(ann.voice.transcript, "这里是重点，请帮我总结一下。");
  assert.equal(c.select("rec-start").length, 0);
  assert.equal(c.select("submit")[0].id, ann.id);
  assert.equal(c.v.paused, false);
}
{
  const c = await setup({ "ann-add": () => ({ error: "空间不足" }) });
  c.mini.querySelector(".va-quick").buttons[0].onclick(new Event("click"));
  await flush();
  assert.match(c.status(), /标记失败.*空间不足/);
  assert.equal(c.select("submit").length, 0);
}
console.log("标注保存、快捷标记、切分 P、会话隔离、手动编辑与异常恢复：14 项通过");
