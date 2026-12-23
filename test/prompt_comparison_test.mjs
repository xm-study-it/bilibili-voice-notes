import assert from "node:assert/strict";
import fs from "node:fs";
import Agent from "../extension/agent.js";
import Prompts from "../extension/prompts.js";
import "../extension/prompt-trial.js";
const doc = fs.readFileSync(new URL("../docs/提示词教学对比.md", import.meta.url), "utf8");
const cards = doc.split("\n").filter(s => /^\| (整理前|当前) \|/.test(s)).map(line => {
  const [, , title, why, answer, place] = line.split("|").map(s => s.trim());
  return { title, why, answer, place, links: [] };
});
assert.equal(cards.length, 6);
for (const c of cards) {
  const q = Agent.checkCard(c);
  assert.ok(q.ok && q.chars <= 160, JSON.stringify(q));
}
const prompts = Prompts.buildPrompts(6);
assert.equal(prompts.SYSTEMS.previous.length, 1811);
assert.notEqual(prompts.PREVIOUS_VERIFY, prompts.VERIFY_SYSTEM);
const calls = [];
const rows = await globalThis.PromptTrial.run({ apiKey: "fixture", fetch: async (_, opt) => {
  const b = JSON.parse(opt.body);
  const i = calls.length;
  calls.push(b.messages[0].content);
  const message = i % 2 ? { content: '{"why_facts_ok":true,"why_is_motive":true,"answer_ok":true}' } :
    { tool_calls: [{ id: "submit", type: "function", function: { name: "submit_card", arguments: JSON.stringify(cards[i / 2]) } }] };
  return { ok: true, json: async () => ({ choices: [{ message }] }) };
} });
assert.deepEqual(calls, Array(3).fill([prompts.SYSTEMS.previous, prompts.PREVIOUS_VERIFY, prompts.SYSTEMS.v3, prompts.VERIFY_SYSTEM]).flat());
assert.doesNotMatch(globalThis.PromptTrial.report(rows), /出错/);
