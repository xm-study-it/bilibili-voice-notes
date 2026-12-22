// 只按浏览器提供的标签页和文档 ID 接续更新前的口述，不信任网页提供的标识。
(() => {
  const store = chrome.storage.local;
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.target !== "drafts" || sender.tab?.id == null || !sender.documentId) return;
    reply("draft:" + sender.tab.id + ":" + sender.documentId + ":");
  });
  async function clean(prefix) {
    const keys = await keysWith(prefix);
    if (keys.length) await store.remove(keys);
  }
  // 浏览器重启后无法接续原文档。更新扩展不会触发 onStartup。
  chrome.runtime.onStartup.addListener(() => clean("draft:").catch(console.warn));
  chrome.tabs.onRemoved.addListener(id => clean("draft:" + id + ":").catch(console.warn));
})();
