import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const testDir = join(root, "test");
const files = readdirSync(testDir)
  .filter(f => f.endsWith(".mjs"))
  .sort();

let passed = 0;
let failed = 0;

for (const file of files) {
  const fullPath = join(testDir, file);
  const res = spawnSync(process.execPath, [fullPath], {
    cwd: root,
    stdio: "pipe",
    encoding: "utf8",
  });
  if (res.status === 0) {
    passed++;
    console.log(`PASS test/${file}`);
  } else {
    failed++;
    console.error(`FAIL test/${file}`);
    if (res.stdout) console.error(res.stdout.trim());
    if (res.stderr) console.error(res.stderr.trim());
  }
}

console.log(`\n共 ${files.length} 个测试：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exit(1);
