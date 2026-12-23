(() => {
  const el = id => document.getElementById("usage-" + id);
  const message = text => { el("msg").textContent = text; };
  function endpoint(value) {
    const u = new URL(value.trim());
    if (u.username || u.password || u.search || u.hash || u.pathname !== "/" ||
        !(u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)))) {
      throw new Error("请填写 HTTPS 根地址，或本机测试地址。");
    }
    return u.origin;
  }
  chrome.storage.local.get("usageAnalytics").then(r => {
    const c = r.usageAnalytics || {};
    el("endpoint").value = c.endpoint || USAGE_DEFAULT_ENDPOINT;
    el("consent").checked = !!c.enabled;
  });
  el("save").onclick = async () => {
    try {
      const enabled = el("consent").checked;
      const address = el("endpoint").value.trim();
      const origin = address ? endpoint(address) : "";
      if (enabled && !origin) throw new Error("请先填写统计服务地址。");
      if (enabled) {
        const ok = await chrome.permissions.request({ origins: [origin + "/*"] });
        if (!ok) throw new Error("没有获得统计服务访问权限。");
      }
      const old = (await chrome.storage.local.get("usageAnalytics")).usageAnalytics || {};
      if (old.installation && old.endpoint && origin && old.endpoint !== origin) {
        throw new Error("请先在原地址删除已上传统计，再更换服务地址。");
      }
      await chrome.storage.local.set({ usageAnalytics: { enabled, endpoint: origin || old.endpoint || "",
        installation: old.installation || (enabled ? crypto.randomUUID() : "") } });
      message(enabled ? "已开启使用统计。" : "已关闭上传。");
    } catch (e) { message(e.message || String(e)); }
  };
  el("delete").onclick = async () => {
    if (!confirm("删除该安装实例已上传的统计，并关闭上传？")) return;
    try {
      const old = (await chrome.storage.local.get("usageAnalytics")).usageAnalytics || {};
      if (!old.installation || !old.endpoint) { message("没有已上传的统计编号。"); return; }
      await chrome.storage.local.set({ usageAnalytics: { ...old, enabled: false } });
      el("consent").checked = false;
      const r = await fetch(old.endpoint + "/events", { method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ installation: old.installation }), signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error("服务返回 " + r.status);
      await chrome.storage.local.set({ usageAnalytics: { enabled: false, endpoint: old.endpoint, installation: "" } });
      message("已删除上传的统计，并关闭上传。");
    } catch (e) { message("删除未完成，上传已关闭。请稍后重试。" + (e.message || "")); }
  };
})();
