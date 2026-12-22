import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const data = {}, deleted = [];
let fail = true, writes = 0;
const ctx = vm.createContext({
  chrome: { storage: { local: {
    async get(key) { return { [key]: structuredClone(data[key]) }; },
    async set(values) {
      writes++;
      if (fail) throw new Error("写入失败");
      Object.assign(data, structuredClone(values));
    }
  } } },
  toOffscreen: async msg => { assert.equal(msg.type, "delete"); deleted.push(msg.id); }
});
const part = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
vm.runInContext(part("const annLocks", "async function keysWith") +
  part("function takeShot(", "async function splitShots") +
  part("async function addAnn(", "async function deleteAnn("), ctx);
const save = (id, audio = id) => ctx.addAnn("v", {
  id, frame: "jpg", frames: ["f"], voice: { audio_id: audio }
});
await assert.rejects(save("failed"), /写入失败/);
assert.deepEqual(deleted, ["failed"]);
assert.deepEqual(data, {});
fail = false;
await Promise.all([save("ok"), save("ok")]);
assert.equal(writes, 2);
assert.equal(data["ann:v"].length, 1);
assert.equal(data["ann:v"][0].frames, 1);
assert.equal(data["shot:ok"], "jpg");
assert.deepEqual(data["frames:ok"], ["f"]);
fail = true;
await assert.rejects(save("other", "ok"), /写入失败/);
assert.deepEqual(deleted, ["failed"]);
console.log("标注写入失败回滚、重复保存去重和已有音频保护通过");
