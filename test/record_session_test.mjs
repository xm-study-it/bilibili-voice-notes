import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// 用可控的权限请求和计时器覆盖浏览器回归测试不容易稳定复现的竞态。
let dispatch, mic, recorder, speech, probe;
const timers = new Map(), writes = [], reports = [];
function makeStream() {
  const track = { stopped: false, stop() { this.stopped = true; } };
  return { track, getTracks: () => [track] };
}
class MediaRecorder {
  constructor() { recorder = this; }
  start() { this.running = true; }
  stop() { this.running = false; }
}
class SpeechRecognition {
  constructor() { speech = this; }
  start() { this.listening = true; }
  stop() { this.listening = false; this.onend?.(); }
  abort() { this.aborted = true; this.listening = false; }
}
const env = {
  Blob, MediaRecorder, self: { SpeechRecognition },
  navigator: { mediaDevices: { getUserMedia: () => mic } },
  setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
  clearTimeout(fn) { timers.delete(fn); },
  audioDB: { put: async (id, blob) => writes.push([id, blob.size]) },
  chrome: { runtime: {
    onMessage: { addListener(fn) { dispatch = fn; } },
    sendMessage: async msg => { reports.push(msg); if (msg.type === "rec-probe") return probe; },
  } },
};
vm.runInNewContext(fs.readFileSync(new URL("../extension/offscreen.js", import.meta.url), "utf8"), env);
const a = { tabId: 1, documentId: "doc1", id: "a" }, b = { tabId: 2, documentId: "doc2", id: "b" };
function call(type, owner = a) {
  return new Promise(resolve => {
    assert.equal(dispatch({ target: "offscreen", type, ...owner }, {}, resolve), true);
  });
}
function fireTimer() {
  assert.equal(timers.size, 1);
  const [fn, delay] = [...timers][0];
  assert.ok(delay > 0 && delay <= 200000);
  timers.delete(fn);
  fn();
}

// 取消仍等待授权的请求，再开始下一段；迟到的媒体流必须关闭，不能接管新会话。
let allow;
mic = new Promise(resolve => { allow = resolve; });
const pending = call("start");
assert.equal((await call("start", b)).error, "recording-busy");
assert.ok((await call("cancel")).ok);
assert.equal((await pending).error, "cancelled");
const old = makeStream();
mic = makeStream();
assert.equal((await call("start", b)).id, b.id);
allow(old);
await new Promise(resolve => setImmediate(resolve));
assert.ok(old.track.stopped);
assert.ok(!mic.track.stopped && speech.listening);
for (const other of [{ ...b, id: "wrong" }, { ...b, documentId: "stale" }, { ...b, tabId: 3 }]) {
  assert.equal((await call("stop", other)).error, "not-recording");
  assert.equal((await call("cancel", other)).error, "not-recording");
}
assert.ok(recorder.running && !mic.track.stopped);

// 导航探测的响应可能晚于下一次录音，不能按标签页 ID 误关新会话。
let reply;
probe = new Promise(resolve => { reply = resolve; });
const checking = call("probe-tab", b);
assert.ok((await call("cancel", b)).ok);
assert.ok(mic.track.stopped && speech.aborted && !recorder.running);
mic = makeStream();
const next = { ...b, id: "next" };
assert.ok((await call("start", next)).ok);
reply({ alive: false });
await checking;
assert.ok(recorder.running && !mic.track.stopped);
fireTimer();
assert.ok(mic.track.stopped && speech.aborted && !recorder.running);
assert.equal(reports.at(-1).type, "rec-aborted");
assert.equal(reports.at(-1).id, next.id);
assert.equal(reports.at(-1).error, "recording-timeout");

// stop 不回调、设备中断、授权拒绝都应释放资源，且不能写入取消的录音。
mic = makeStream();
await call("start");
const stopping = call("stop");
assert.ok(mic.track.stopped);
fireTimer();
assert.equal((await stopping).error, "stop-timeout");
mic = makeStream();
await call("start");
recorder.onerror();
assert.ok(mic.track.stopped && speech.aborted);
mic = Promise.reject({ name: "NotAllowedError" });
assert.equal((await call("start")).error, "NotAllowedError");
mic = makeStream();
await call("start");
const empty = call("stop");
await recorder.onstop();
assert.equal((await empty).error, "empty-recording");
assert.deepEqual(writes, []);

mic = makeStream();
await call("start");
const result = Object.assign([{ transcript: "正确文字" }], { isFinal: true });
speech.onresult({ resultIndex: 0, results: [result] });
assert.equal(reports.at(-1).documentId, a.documentId);
const saved = call("stop");
recorder.ondataavailable({ data: new Blob(["audio"]) });
await recorder.onstop();
assert.equal((await saved).transcript, "正确文字");
assert.deepEqual(writes, [["a", 5]]);
assert.equal(timers.size, 0);
console.log("录音归属、延迟授权、导航竞态、超时、设备异常和音频写入测试通过");
