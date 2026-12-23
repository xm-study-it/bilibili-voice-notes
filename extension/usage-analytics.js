// 只发送用户明确同意后的预定义事件，不发送原始统计日志。
(function (root) {
  const allowed = new Set(["rec_start", "rec_save", "rec_cancel", "card_done", "card_fail", "card_view", "card_detail"]);
  async function send(event) {
    if (!allowed.has(event)) return;
    try {
      const cfg = (await chrome.storage.local.get("usageAnalytics")).usageAnalytics;
      if (!cfg?.enabled || !cfg.endpoint || !cfg.installation) return;
      await fetch(cfg.endpoint + "/events", {
        method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ installation: cfg.installation, event, version: chrome.runtime.getManifest().version })
      });
    } catch (_) { /* 统计失败不影响使用 */ }
  }
  root.UsageAnalytics = { send };
})(globalThis);
