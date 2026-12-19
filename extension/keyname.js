// 口述键在界面上叫什么：Mac 是右 Option，Windows/Linux 是右 Alt；Windows 豆包改成“左 Ctrl+Win”时跟着设置走。
// 页面里写 <span data-key>右 Option</span>，引入本文件后会换成当前系统的名字。
(function () {
  const IS_MAC = /Mac/.test(navigator.platform);
  const label = tk => tk === "ctrlWin" ? "左 Ctrl+Win" : IS_MAC ? "右 Option" : "右 Alt";
  const K = self.VAKey = { IS_MAC, label, triggerKey: "altRight", current: label("altRight"),
    apply(root = document) { root.querySelectorAll("[data-key]").forEach(el => { el.textContent = K.current; }); } };
  const set = s => { K.triggerKey = (s || {}).triggerKey === "ctrlWin" ? "ctrlWin" : "altRight"; K.current = label(K.triggerKey); K.apply(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => K.apply()); else K.apply();
  K.ready = chrome.storage.local.get("settings").then(r => set(r.settings)).catch(() => {});
  chrome.storage.onChanged.addListener(ch => { if (ch.settings) set(ch.settings.newValue); });
})();
