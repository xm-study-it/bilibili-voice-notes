// 首次使用引导：三步检查（转文字方式、口述操作、DeepSeek Key），通过就打勾，结果存在 storage 的 onboarding 里。
const $ = id => document.getElementById(id);
const HAN = /[\u3400-\u9fff]/;
const LLM_DEFAULTS = { mode: "direct", baseUrl: "https://api.deepseek.com", model: "deepseek-flash", apiKey: "" };
let state = {};

$("go-bili").onclick = () => { location.href = "https://www.bilibili.com/"; };
$("close-page").onclick = async () => {
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id != null) await chrome.tabs.remove(tab.id);
  else window.close();
};

async function mark(step, ok = true) {
  state[step] = ok;
  $("s-" + step).classList.toggle("ok", ok);
  const cur = (await chrome.storage.local.get("onboarding")).onboarding || {};
  const next = { ...cur, [step]: ok };
  if (next.ime && next.alt && next.key && !next.doneAt) next.doneAt = Date.now();
  await chrome.storage.local.set({ onboarding: next });
  $("done").classList.toggle("on", !!(next.ime && next.alt && next.key));
}

async function chooseSpeechMode(mode) {
  const cur = (await chrome.storage.local.get("settings")).settings || {};
  await chrome.storage.local.set({ settings: { ...cur, stt: mode } });
}
// ---------- 1. 输入法上屏，或选择 Chrome 识别 ----------
$("useChrome").onclick = async () => {
  await chooseSpeechMode("chrome");
  $("imeSt").textContent = "✅ 已选择 Chrome 识别。请在视频页首次使用时允许麦克风，并确认能出字。";
  await mark("ime");
};
$("useTyping").onclick = async () => {
  await chooseSpeechMode("type");
  $("imeSt").textContent = "✅ 已选择打字标注。按口述键即可打开输入框。";
  await mark("ime");
};
let pasted = false;
$("imeBox").addEventListener("paste", () => { pasted = true; });
$("imeBox").addEventListener("input", e => {
  const v = $("imeBox").value;
  if (e.inputType === "insertFromPaste" || pasted) { pasted = false; $("imeSt").textContent = "粘贴的不算，请用语音输入说一句。"; return; }
  if (e.isComposing) { $("imeSt").textContent = "正在出字…"; return; }
  if (HAN.test(v)) { $("imeSt").textContent = "✅ 收到了：" + v.slice(-20); chooseSpeechMode("ime"); mark("ime"); }
  else if (v.trim()) $("imeSt").textContent = "收到的不是汉字，请用语音输入说一句。";
});
$("imeBox").addEventListener("compositionend", e => {
  if (HAN.test(e.data || "")) { $("imeSt").textContent = "✅ 收到了：" + e.data.slice(-20); chooseSpeechMode("ime"); mark("ime"); }
});

$("useClick").onclick = async () => {
  $("altSt").textContent = "✅ 使用视频页状态栏点击操作。";
  await mark("alt");
};

// ---------- 2. 口述键：Mac 右 Option，Windows 右 Alt（AltGr 也是 AltRight），或 Windows 豆包可选的左 Ctrl+Win ----------
const K = self.VAKey;
document.addEventListener("keydown", e => {
  const tk = K.triggerKey;
  const hit = tk === "ctrlWin"
    ? (e.code === "MetaLeft" && e.ctrlKey) || (e.code === "ControlLeft" && e.metaKey)
    : e.code === "AltRight";
  if (hit) { $("altSt").textContent = "✅ 收到" + K.current + "。"; mark("alt"); }
  else if (tk !== "ctrlWin" && e.code === "AltLeft" && !state.alt) $("altSt").textContent = "这是左边的 " + (K.IS_MAC ? "Option" : "Alt") + "，按右边那个。";
}, true);
if (!K.IS_MAC) {
  $("winHelp").hidden = false;
  K.ready.then(() => { $("trigger").value = K.triggerKey; });
  $("trigger").onchange = async () => {
    const cur = (await chrome.storage.local.get("settings")).settings || {};
    await chrome.storage.local.set({ settings: { ...cur, triggerKey: $("trigger").value } });
    if (!state.alt) $("altSt").textContent = "等你按" + K.label($("trigger").value) + "…";
  };
}

// ---------- 3. DeepSeek Key：用不花钱的接口验证（DeepSeek 查余额，其它家列模型） ----------
async function validateKey(key, baseUrl) {
  const base = (baseUrl || LLM_DEFAULTS.baseUrl).replace(/\/$/, "");
  const headers = { Authorization: "Bearer " + key, Accept: "application/json" };
  let r = await fetch(base + "/user/balance", { headers });
  if (r.status === 404) r = await fetch(base + "/models", { headers });
  if (r.status === 401 || r.status === 403) return { ok: false, detail: "Key 不对（接口返回 " + r.status + "），检查是不是复制全了。" };
  if (!r.ok) return { ok: false, detail: "接口返回 " + r.status + "，稍后再试。" };
  const j = await r.json().catch(() => ({}));
  if (j.is_available === false) return { ok: true, warn: true, detail: "Key 是对的，已保存；但账户余额不足，去 DeepSeek 充值后再点一次验证。" };
  const bal = (j.balance_infos || [])[0];
  return { ok: true, detail: "Key 可用" + (bal ? "，余额 " + bal.total_balance + " " + bal.currency : "") + "。已保存。" };
}

$("check").onclick = async () => {
  const key = $("key").value.trim();
  if (!/^sk-\S{6,}$/.test(key)) { $("keySt").textContent = "❌ 看起来不像 DeepSeek 的 Key（sk- 开头）。"; return; }
  $("keySt").textContent = "⏳ 正在验证…";
  $("check").disabled = true;
  try {
    const llm = { ...LLM_DEFAULTS, ...((await chrome.storage.local.get("llm")).llm || {}) };
    const r = await validateKey(key, llm.mode === "direct" ? llm.baseUrl : LLM_DEFAULTS.baseUrl);
    if (r.ok) {
      const cur = { ...LLM_DEFAULTS, ...((await chrome.storage.local.get("llm")).llm || {}) };
      await chrome.storage.local.set({ llm: { ...cur, apiKey: key } });
      $("key").value = "";
      $("key").placeholder = "已保存：sk-…" + key.slice(-4);
      if (!r.warn) await mark("key");
    }
    $("keySt").textContent = (r.ok ? (r.warn ? "⚠️ " : "✅ ") : "❌ ") + r.detail;
  } catch (e) {
    $("keySt").textContent = "❌ 连不上接口（" + (e.message || e) + "），检查网络后再试。";
  } finally { $("check").disabled = false; }
};

// ---------- 打开时恢复之前的结果 ----------
(async () => {
  const r = await chrome.storage.local.get(["onboarding", "llm"]);
  const ob = r.onboarding || {};
  for (const s of ["ime", "alt", "key"]) if (ob[s]) { state[s] = true; $("s-" + s).classList.add("ok"); }
  if (ob.ime) $("imeSt").textContent = "✅ 之前通过了。";
  if (ob.alt) $("altSt").textContent = "✅ 之前通过了。";
  const k = r.llm && r.llm.apiKey;
  if (k) { $("key").placeholder = "已保存：sk-…" + k.slice(-4) + "（重新填会覆盖）"; if (ob.key) $("keySt").textContent = "✅ 之前验证过。"; }
  $("done").classList.toggle("on", !!(ob.ime && ob.alt && ob.key));
})();
