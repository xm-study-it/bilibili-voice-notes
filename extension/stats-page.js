// 统计页：读 stats:log，按时间范围汇总显示。
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pct = (a, b) => b ? ` <span class="sub">(${Math.round(a / b * 100)}%)</span>` : "";
const dur = ms => ms == null ? "—" : ms < 3600e3 ? `${Math.max(1, Math.round(ms / 60e3))} 分钟` : ms < 86400e3 ? `${Math.round(ms / 3600e3)} 小时` : `${Math.round(ms / 86400e3)} 天`;
const when = t => new Date(t).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const NAMES = { rec_start: "开始口述", rec_cancel: "误开取消", rec_save: "保存标注", card_done: "出卡", card_fail: "出卡失败",
  card_view: "侧栏看到卡片", card_detail: "点看详情", card_expand: "展开卡片", card_answer: "看自测答案",
  card_delete: "删除", note_edit: "改口述文字", card_retry: "重新生成" };

let range = "7d";
function since() {
  if (range === "all") return 0;
  if (range === "today") { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
  return Date.now() - 7 * 86400e3;
}

async function render() {
  const events = await Stats.read();
  const s = Stats.summarize(events, since());
  const recent = events.filter(x => x.t >= since());
  if (!recent.length) {
    $("out").innerHTML = `<p class="empty">这段时间还没有记录。看视频时用${self.VAKey.current}口述几次，再回来看。</p>`;
    return;
  }
  const row = (label, val, note = "") => `<tr><td>${label}</td><td class="n">${val}</td><td class="sub">${note}</td></tr>`;
  $("out").innerHTML = `
    <h3>口述</h3>
    <table id="sum" class="kv">
      ${row("开始口述", s.starts)}
      ${row("误开", s.mistakes + pct(s.mistakes, s.starts), `没出字自动取消 ${s.cancels} 次，存了但没有文字 ${s.emptySaves} 次`)}
      ${row("保存的标注", s.saves)}
      ${row("改过口述文字", s.edits, "条（在侧栏里改了豆包的字）")}
    </table>
    <h3>卡片</h3>
    <table class="kv">
      ${row("生成出来", s.cardsDone)}
      ${row("出卡失败", s.failedCards, s.cardFails ? `共失败 ${s.cardFails} 次（含没填 Key、断网），点重新生成 ${s.retries} 次` : "")}
      ${row("看过", s.viewed + pct(s.viewed, s.cardsDone), "在侧栏里停留看过的张数")}
      ${row("点开过", s.opened + pct(s.opened, s.cardsDone), "点“看详情”、展开或看答案")}
      ${row("回看", s.revisited + pct(s.revisited, s.cardsDone), "生成 10 分钟以后又看过的张数")}
      ${row("删除", s.deleted + pct(s.deleted, s.cardsDone), s.deletedNotes > s.deleted ? `另删了 ${s.deletedNotes - s.deleted} 条没出卡的标注` : "")}
    </table>
    <h3>每个视频</h3>
    <table>
      <tr><th>视频</th><th class="n">口述</th><th class="n">误开</th><th class="n">出卡</th><th class="n">失败</th><th class="n">回看</th><th class="n">删除</th><th class="n">最后</th></tr>
      ${s.videos.map(v => `<tr><td>${esc(v.title || v.k)}</td><td class="n">${v.starts}</td><td class="n">${v.mistakes}</td><td class="n">${v.cards}</td>
        <td class="n">${v.fails}</td><td class="n">${v.revisit}</td><td class="n">${v.deleted}</td><td class="n sub">${when(v.last)}</td></tr>`).join("")}
    </table>
    ${s.deletedList.length ? `<h3>删掉的卡片</h3><table>
      <tr><th>卡片</th><th>你说的</th><th class="n">留了多久</th></tr>
      ${s.deletedList.map(d => `<tr><td>${esc(d.card_title || "（无标题）")}<div class="sub">${esc(d.title)}</div></td><td class="sub">${esc(d.said)}</td><td class="n">${dur(d.age)}</td></tr>`).join("")}
    </table>` : ""}
    <details><summary>最近 100 条记录</summary><table>
      ${recent.slice(-100).reverse().map(x => `<tr><td class="sub">${when(x.t)}</td><td>${esc(NAMES[x.e] || x.e)}</td><td class="sub">${esc([x.why, x.status, x.card_title, x.chars != null ? x.chars + " 字" : "", x.age != null && x.e === "card_view" ? "生成后 " + dur(x.age) : ""].filter(Boolean).join(" · "))}</td></tr>`).join("")}
    </table></details>`;
}

document.querySelectorAll("[data-r]").forEach(b => b.onclick = () => {
  range = b.dataset.r;
  document.querySelectorAll("[data-r]").forEach(x => x.classList.toggle("on", x === b));
  render();
});
$("export").onclick = async () => {
  const blob = new Blob([JSON.stringify(await Stats.read(), null, 1)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `口述标注-使用统计-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
};
let armedClear = 0;
$("clear").onclick = async () => { // 不弹确认框：点两次才清
  if (Date.now() - armedClear > 3000) { armedClear = Date.now(); $("clear").textContent = "再点一次确认清空"; setTimeout(() => $("clear").textContent = "清空统计", 3000); return; }
  await chrome.runtime.sendMessage({ target: "background", type: "stats-clear" }); armedClear = 0; $("clear").textContent = "清空统计"; render();
};
chrome.storage.onChanged.addListener(ch => { if (ch[Stats.KEY]) render(); });
render();
