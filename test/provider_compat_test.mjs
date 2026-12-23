import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const CardAgent = require(path.join(here, "../extension/agent.js"));
const CourseClassifier = require(path.join(here, "../extension/course-classifier.js"));

function memStorage() {
  const m = Object.create(null);
  return {
    async get(k) {
      if (k == null) return { ...m };
      if (Array.isArray(k)) return Object.fromEntries(k.map(x => [x, m[x]]));
      return { [k]: m[k] };
    },
    async set(obj) { Object.assign(m, obj); },
  };
}

const sampleAnn = {
  id: "ann_google_1",
  start: 60,
  end: 65,
  video: { key: "BV1TEST", title: "测试：计算机网络 TCP", url: "https://www.bilibili.com/video/BV1TEST" },
  course: { id: "c_net", title: "计算机网络" },
  voice: { transcript: "为什么 TCP 要三次握手？" },
  teacher: { range: [50, 75], lines: [{ from: 55, to: 65, text: "三次握手是为了确认双方的发送和接收能力都正常" }] },
};

function makeFakeFetch(captured) {
  let step = 0;
  return async (url, init) => {
    const body = JSON.parse(init.body);
    captured.push({ url, body });
    step++;
    if (step === 1) {
      return {
        ok: true,
        async json() {
          return {
            choices: [{
              message: {
                role: "assistant",
                content: "",
                tool_calls: [{
                  id: "tc_1",
                  type: "function",
                  function: {
                    name: "submit_card",
                    arguments: JSON.stringify({
                      title: "TCP 三次握手",
                      why: "双方都要确认彼此能发也能收，防止旧请求误建连接。",
                      answer: "两次握手只能让客户端确认服务端收到，第三次让服务端确认客户端也收到。",
                      place: "属于传输层 · TCP；前面靠可靠传输，后面用来学四次挥手。",
                    }),
                  },
                }],
              },
            }],
            usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
          };
        },
      };
    }
    return {
      ok: true,
      async json() {
        return {
          choices: [{
            message: {
              role: "assistant",
              content: JSON.stringify({ why_facts_ok: true, why_is_motive: true, answer_ok: true, why: "", answer: "", note: "ok" }),
            },
          }],
          usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
        };
      },
    };
  };
}

// 1. Google Gemini OpenAI 兼容接口：绝不发送 DeepSeek 专属 thinking 字段
{
  const captured = [];
  const card = await CardAgent.generateCard(sampleAnn, {
    apiKey: "AIza-fake-key",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash",
    storage: memStorage(),
    fetch: makeFakeFetch(captured),
  });
  assert.equal(card.title, "TCP 三次握手");
  assert.equal(captured.length, 2, "主循环 + 核对共 2 次请求");
  for (const req of captured) {
    assert.equal(req.url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    assert.equal(req.body.model, "gemini-2.5-flash");
    assert.equal("thinking" in req.body, false, "Google 接口不应携带 DeepSeek 的 thinking 字段");
  }
}

// 2. DeepSeek 接口：保留 thinking 字段（保持原有行为）
{
  const captured = [];
  await CardAgent.generateCard(sampleAnn, {
    apiKey: "sk-fake-key",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    storage: memStorage(),
    fetch: makeFakeFetch(captured),
  });
  assert.equal(captured.length, 2);
  assert.deepEqual(captured[0].body.thinking, { type: "disabled" });
  assert.deepEqual(captured[1].body.thinking, { type: "enabled" });
}

// 3. CourseClassifier 使用 Google Gemini 也不带 thinking 字段
{
  let seen = null;
  await CourseClassifier.classify(sampleAnn, {}, {
    apiKey: "AIza-fake-key",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash",
    fetch: async (url, init) => {
      seen = { url, body: JSON.parse(init.body) };
      return {
        ok: true,
        async json() {
          return {
            choices: [{
              message: {
                tool_calls: [{
                  function: {
                    name: "classify_course",
                    arguments: JSON.stringify({ action: "subject", subject: "计算机网络" }),
                  },
                }],
              },
            }],
          };
        },
      };
    },
  });
  assert.equal(seen.url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  assert.equal("thinking" in seen.body, false, "CourseClassifier 调 Google 时不应带 thinking 字段");
}

console.log("provider_compat_test passed");
