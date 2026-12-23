import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const src = fs.readFileSync(new URL("../extension/usage-analytics.js", import.meta.url), "utf8");
let cfg = { enabled: false, endpoint: "https://example.test", installation: "test-id" };
const requests = [];
const context = { chrome: { storage: { local: { get: async () => ({ usageAnalytics: cfg }) } },
  runtime: { getManifest: () => ({ version: "0.1.1" }) } },
  AbortSignal, fetch: async (url, opts) => requests.push([url, JSON.parse(opts.body)]) };
vm.createContext(context);
vm.runInContext(src, context);
await context.UsageAnalytics.send("rec_save");
assert.equal(requests.length, 0);
cfg.enabled = true;
await context.UsageAnalytics.send("unknown");
assert.equal(requests.length, 0);
await context.UsageAnalytics.send("rec_save");
assert.deepEqual(requests[0], ["https://example.test/events", { installation: "test-id", event: "rec_save", version: "0.1.1" }]);
console.log("统计同意与字段测试通过");
