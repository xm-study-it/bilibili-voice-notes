// 使用数据统计：只记在这个浏览器的 chrome.storage.local（键 stats:log），不上传任何地方。
// 后台（background.js）用 importScripts 载入并负责写；页面和侧栏发 {target:"background", type:"stat", ev} 过来。
// 统计页（stats.html）也载入这个文件，用 summarize() 算数。
(function (root) {
  const KEY = "stats:log";
  const MAX = 20000;          // 最多留这么多条，超过丢最老的
  const REVISIT_MS = 10 * 60 * 1000; // 卡片生成 10 分钟以后又看到，才算“回看”
  let chain = Promise.resolve();

  // 追加一条事件：{t: 毫秒时间, e: 类型, k: 视频, id: 标注, ...}
  function log(e, data = {}) {
    const ev = { t: Date.now(), e, ...data };
    chain = chain.then(async () => {
      const cur = (await chrome.storage.local.get(KEY))[KEY] || [];
      cur.push(ev);
      if (cur.length > MAX) cur.splice(0, cur.length - MAX);
      await chrome.storage.local.set({ [KEY]: cur });
    }).catch(() => {});
    return chain.then(() => ({ ok: true }));
  }
  async function read() { return (await chrome.storage.local.get(KEY))[KEY] || []; }
  function clear() { chain = chain.then(() => chrome.storage.local.remove(KEY)).catch(() => {}); return chain; }

  // 把事件汇总成统计页要显示的数
  function summarize(events, since = 0) {
    const evs = events.filter(x => x.t >= since);
    const n = e => evs.filter(x => x.e === e);
    const ids = list => new Set(list.map(x => x.id));
    const saves = n("rec_save");
    const s = {
      starts: n("rec_start").length,
      cancels: n("rec_cancel").length,
      emptySaves: saves.filter(x => !x.text).length,
      saves: saves.length,
      cardsDone: ids(n("card_done")).size,
      cardFails: n("card_fail").length,
      failedCards: ids(n("card_fail")).size,
      viewed: ids(n("card_view")).size,
      opened: ids(evs.filter(x => ["card_detail", "card_expand", "card_answer"].includes(x.e))).size,
      revisited: ids(n("card_view").filter(x => x.age >= REVISIT_MS)).size,
      deleted: n("card_delete").filter(x => x.had_card).length,
      deletedNotes: n("card_delete").length,
      edits: ids(n("note_edit")).size,
      retries: n("card_retry").length,
    };
    s.mistakes = s.cancels + s.emptySaves;
    // 每个视频一行
    const byVideo = new Map();
    for (const x of evs) {
      if (!x.k) continue;
      const v = byVideo.get(x.k) || { k: x.k, title: "", starts: 0, mistakes: 0, saves: 0, cards: new Set(), fails: 0, revisit: new Set(), deleted: 0, last: 0 };
      if (x.title) v.title = x.title;
      if (x.e === "rec_start") v.starts++;
      if (x.e === "rec_cancel" || (x.e === "rec_save" && !x.text)) v.mistakes++;
      if (x.e === "rec_save") v.saves++;
      if (x.e === "card_done") v.cards.add(x.id);
      if (x.e === "card_fail") v.fails++;
      if (x.e === "card_view" && x.age >= REVISIT_MS) v.revisit.add(x.id);
      if (x.e === "card_delete" && x.had_card) v.deleted++;
      v.last = Math.max(v.last, x.t);
      byVideo.set(x.k, v);
    }
    s.videos = [...byVideo.values()].sort((a, b) => b.last - a.last)
      .map(v => ({ ...v, cards: v.cards.size, revisit: v.revisit.size }));
    s.deletedList = n("card_delete").filter(x => x.had_card).slice(-20).reverse();
    return s;
  }

  root.Stats = { KEY, REVISIT_MS, log, read, clear, summarize };
})(typeof self !== "undefined" ? self : window);
