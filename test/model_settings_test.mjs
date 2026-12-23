import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import X from "../extension/export.js";
const src = fs.readFileSync(new URL("../extension/options.js", import.meta.url), "utf8");
const fields = {};
const getElementById = id => fields[id] ||= { addEventListener(k, fn) { this[k] = fn; } };
const store = { llm: { apiKey: "old" } };
const origins = [];
const ctx = vm.createContext({ URL, document: { getElementById }, chrome: {
  storage: { local: { get: async () => store, set: async data => Object.assign(store, data) } },
  permissions: { request: async r => { origins.push(...r.origins); return true; } },
} });
vm.runInContext(src.slice(0, src.indexOf("const requested")), ctx);
await new Promise(resolve => setImmediate(resolve));
const { apiKey, baseUrl } = fields;
fields["preset-deepseek"].onclick();
assert.equal(apiKey.value, "old");
fields["preset-gemini"].onclick();
assert.equal(apiKey.value, "");
assert.equal(store.llm.apiKey, "old");
apiKey.value = "gemini";
baseUrl.value += "/v1";
baseUrl.input();
assert.equal(apiKey.value, "gemini");
baseUrl.value = "https://api.deepseek.com.example.org";
assert.equal(await ctx.save(), null);
assert.equal(apiKey.value, "");
apiKey.value = "other";
await ctx.save();
assert.deepEqual(origins, ["https://api.deepseek.com.example.org/*"]);
baseUrl.value += ":9000";
baseUrl.input();
assert.equal(apiKey.value, "");
baseUrl.value = "wrong";
assert.equal(await ctx.save(), null);
const backup = X.makeBackup({ llm: { baseUrl: "https://example.org" } });
backup.storage.llm.apiKey = "injected";
assert.equal(X.mergeBackup(backup, {}).set.llm.apiKey, undefined);
assert.equal(X.mergeBackup(backup, { llm: { apiKey: "old" } }).set.llm, undefined);

const bg = fs.readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
store.llm = { mode: "local", apiKey: "stale", baseUrl: "https://example.org" };
const bgCtx = vm.createContext({ chrome: ctx.chrome, DEFAULTS: { apiKey: "" },
  getAnn: async () => ({}), updateAnn: async (_, id, patch) => { assert.equal(patch.status, "nokey"); } });
for (const name of ["llmSettings", "submit", "classifySubjects", "testLLM"]) {
  const a = bg.indexOf("async function " + name + "(");
  vm.runInContext(bg.slice(a, bg.indexOf("\n}", a) + 2), bgCtx);
}
assert.equal((await bgCtx.llmSettings()).apiKey, "");
assert.equal((await bgCtx.submit("video", "note", true)).status, "nokey");
assert.equal(await bgCtx.classifySubjects([{}], []), null);
assert.equal((await bgCtx.testLLM()).ok, false);
assert.equal(store.llm.apiKey, "stale");
baseUrl.closest = () => ({});
const legacy = vm.createContext({ URL, document: { getElementById }, chrome: ctx.chrome });
vm.runInContext(src.slice(0, src.indexOf("const requested")), legacy);
await new Promise(resolve => setImmediate(resolve));
assert.equal(apiKey.value, "");
apiKey.value = "renewed";
assert.equal(await legacy.save(), null);
getElementById("enable-direct").checked = true;
await legacy.save();
assert.equal((await bgCtx.llmSettings()).apiKey, "renewed");

const oldSettings = { apiKey: "one", api_key: "two", deepseekKey: "three", idleSec: 4 };
const exported = X.makeBackup({ settings: oldSettings });
assert.deepEqual(exported.storage.settings, { idleSec: 4 });
exported.storage.settings = oldSettings;
assert.deepEqual(X.mergeBackup(exported, {}).set.settings, { idleSec: 4 });
