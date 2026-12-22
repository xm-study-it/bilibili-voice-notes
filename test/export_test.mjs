// node test/export_test.mjs：导出 / 备份纯函数（Agent 项目文件夹、增量同步、Anki 文本、备份合并）
import { createRequire } from "module";
import { execFileSync } from "child_process";
import fs from "fs"; import os from "os"; import path from "path";
const require = createRequire(import.meta.url);
const X = require("../extension/export.js");
let fail = 0;
const ok = (c, m) => { console.log((c ? "✅ " : "❌ ") + m); if (!c) fail++; };

const JPG = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3]).toString("base64");
const ann = (id, key, p, start, card, extra = {}) => ({ id, start, end: start + 5, course: { id: "BVcourse", title: "计算机网络/谢希仁" },
  video: { key, url: `https://www.bilibili.com/video/BVcourse?p=${p}&spm=x`, bvid: "BVcourse", p, title: `P${p} 第${p}讲` },
  voice: { transcript: `口述${id}`, audio_id: "aud_" + id }, frame: JPG, status: card ? "done" : "failed", card, ...extra });
const card = (t, extra = {}) => ({ title: t, place: `位置${t}`, answer: `答案${t}\t带tab`, key_points: ["要点1", "要点2"], teacher: "[03:20] 原话", question: `问题${t}？`, ...extra });
const all = {
  "ann:BVcourse_p2": [ann("b1", "BVcourse_p2", 2, 30, card("二"))],
  "ann:BVcourse_p1": [ann("a2", "BVcourse_p1", 1, 200, card("乙", { check: "小题", check_answer: "小题答案" })), ann("a1", "BVcourse_p1", 1, 10, card("甲"))],
  "ann:BVother": [{ id: "o1", start: 5, end: 9, video: { key: "BVother", bvid: "BVother", title: "别的视频" }, voice: { transcript: "没卡" }, status: "nokey" }],
  "kn:BVcourse": { course: { id: "BVcourse" }, items: { x: { name: "TCP" } } },
  "sub:BVcourse_p1": { lines: [{ from: 0, to: 1, text: "hi" }] },
  settings: { idleSec: 4 }, llm: { apiKey: "sk-secret", model: "deepseek-flash" }, other: 1,
};

// collect
const cs = X.collect(all);
ok(cs.length === 2, "按课程分两组：" + cs.map(c => c.title).join("、"));
const net = cs.find(c => c.id === "BVcourse");
ok(net.videos.map(v => v.p).join() === "1,2" && net.videos[0].items.map(a => a.id).join() === "a1,a2", "视频按 P、标注按时间排序");
ok(X.collect(all, "BVother").length === 1, "只导一门课");

// Agent 项目文件夹
all["kn:BVcourse"] = { course: { id: "BVcourse" }, items: {
  "concept:tcp": { kind: "concept", name: "三次握手", status: "已理解", evidence: "要让双方都确认序号", content: "建立连接", created_at: "2026-12-18T01:00:00Z", updated_at: "2026-12-18T01:00:00Z",
    sources: [{ p: 1, time: "00:10", ann: "a1" }], history: [{ from: "未学习", to: "已理解", evidence: "要让双方都确认序号", at: "2026-12-18T01:00:00Z", p: 1, time: "00:10" }] },
  "misconception:x": { kind: "misconception", name: "两次握手", content: "以为两次就够", evidence: "两次就行", error_type: "概念没有理解", remedy: "旧请求会建立连接", created_at: "2026-12-18T02:00:00Z", sources: [{ p: 2, time: "00:30" }] },
  "question:q": { kind: "question", name: "为什么三次", content: "?", sources: [] },
} };
all["sub:BVcourse_p1"] = { lines: [{ from: 0, to: 1, text: "大家好" }, { from: 75, to: 78, text: "三次握手" }] };
const P = X.agentProjectFiles(all, {});
const byPath = Object.fromEntries(P.files.map(f => [f.path, f]));
const names = Object.keys(byPath);
const C = "计算机网络 谢希仁";
const V1 = `${C}/视频/P01 P1 第1讲`;
ok(names.includes(`${C}/README.md`) && names.includes(`${C}/AGENTS.md`) && byPath[`${C}/CLAUDE.md`].data === "@AGENTS.md\n", "课程根目录有 README、AGENTS.md，CLAUDE.md 引用 AGENTS.md");
ok(byPath[`${C}/学习进度.md`].seed && byPath[`${C}/错题与薄弱点.md`].seed, "学习进度、错题本只建一次");
ok(names.includes(`${V1}/笔记.md`) && names.includes(`${V1}/字幕.md`) && names.includes(`${V1}/卡片.json`) && names.includes(`${V1}/img/a1.jpg`), "每个视频一个文件夹：笔记、字幕、卡片、截图：" + V1);
ok(!names.some(n => n.includes("P02") && n.endsWith("字幕.md")), "没有整份字幕的视频不生成字幕.md");
const note1 = byPath[`${V1}/笔记.md`].data;
ok(note1.includes("![00:10](img/a1.jpg)") && note1.includes("t=200") && !note1.includes("spm=") && note1.includes("> 我说：口述a1") && note1.includes("<summary>看答案</summary>"), "笔记：截图相对路径、跳转链接、口述、折叠答案");
ok(note1.indexOf("甲") < note1.indexOf("乙"), "按时间排序");
ok(note1.includes("**在知识体系里：** 位置甲"), "卡片的 place（在知识体系里的位置）进笔记");
ok(byPath[`${V1}/字幕.md`].data.includes("[01:15] 三次握手"), "字幕带时间");
const cj = JSON.parse(byPath[`${V1}/卡片.json`].data);
ok(cj.length === 2 && cj[0].screenshot === "img/a1.jpg" && !JSON.stringify(cj).includes("base64"), "卡片.json 不带截图数据");
const prog = byPath[`${C}/学习进度.md`].data;
ok(/\| K01 \| 三次握手 \| 已理解 \|.*要让双方都确认序号.*\| 做 1–2 道题确认会做 \|/.test(prog), "学习进度照计组格式：ID|知识点|状态|最近证据|下一步");
const mis = byPath[`${C}/错题与薄弱点.md`].data;
ok(mis.includes("| 概念没有理解 |") && mis.includes("错误类型只使用以下分类") && mis.includes("前置知识缺失"), "错题本照计组格式");
const quiz = byPath[`${C}/插件知识表/自测题.md`].data, qa = byPath[`${C}/插件知识表/自测题答案.md`].data;
ok(quiz.includes("小题") && !quiz.includes("小题答案") && qa.includes("小题答案"), "自测题题面和答案分两份");
const agents = byPath[`${C}/AGENTS.md`].data;
ok(agents.includes("一个视频一个会话") && agents.includes("讲过不等于掌握") && agents.includes("答错先给提示"), "AGENTS.md 有会话方式和学习方法");
ok(byPath[`${C}/README.md`].data.includes("](<视频/P01 P1 第1讲/笔记.md>)"), "README 视频表链接到各视频笔记");
ok(names.some(n => n.startsWith("别的视频/视频/")), "没有 course 的视频自成一门课");

// 增量同步（内存文件系统）
const mem = new Map();
const fsm = { read: async p => mem.has(p) ? mem.get(p) : null, write: async (p, d) => { mem.set(p, typeof d === "string" ? new TextEncoder().encode(d) : d); }, reads: 0 };
const rd = fsm.read; fsm.read = async p => { fsm.reads++; return rd(p); };
const r1 = await X.syncProject(fsm, all);
ok(r1.written.length === r1.total && r1.conflicts.length === 0 && mem.has(X.MANIFEST), `第一次全部写入：${r1.written.length}/${r1.total}`);
fsm.reads = 0;
const r2 = await X.syncProject(fsm, all);
ok(r2.written.length === 0 && r2.unchanged === r2.total && fsm.reads === 1, `再导出一次什么都不写，也不读文件（只读清单）：写 ${r2.written.length}，读 ${fsm.reads}`);
// 改了一张卡、我改了 a1 的笔记、Agent 改了学习进度
all["ann:BVcourse_p2"][0].card.answer = "新答案";
const t = p => new TextDecoder().decode(mem.get(p));
mem.set(`${V1}/笔记.md`, new TextEncoder().encode(t(`${V1}/笔记.md`) + "\n我自己加的一行\n"));
all["ann:BVcourse_p1"][0].card.answer = "p1 也改了";
mem.set(`${C}/学习进度.md`, new TextEncoder().encode("Agent 维护的进度"));
const r3 = await X.syncProject(fsm, all);
const V2 = `${C}/视频/P02 P2 第2讲`;
ok(r3.written.includes(`${V2}/笔记.md`) && t(`${V2}/笔记.md`).includes("新答案"), "只改了的视频：笔记更新");
ok(r3.conflicts.includes(`${V1}/笔记.md`) && t(`${V1}/笔记.md`).includes("我自己加的一行") && t(`${V1}/笔记.new.md`).includes("p1 也改了"), "我改过的笔记不覆盖，新版本写到 笔记.new.md");
ok(t(`${C}/学习进度.md`) === "Agent 维护的进度" && !mem.has(`${C}/学习进度.new.md`), "学习进度归会话维护，插件不再写");
ok(!r3.written.some(p => p.endsWith(".jpg")), "截图没变就不重写");
const sizeBefore = mem.size;
const r4 = await X.syncProject(fsm, all);
ok(r4.conflicts.length === 1 && r4.written.length === 0 && mem.size === sizeBefore, "冲突一直保留（不覆盖、不删除），不多出文件");

// 学科归并：两个 UP 主的计网进同一个文件夹，知识表合并
{
  const A = { ...all };
  A["ann:BVwd_p1"] = [{ id: "w1", start: 40, end: 45, course: { id: "BVwd", title: "王道计网", uploader: "王道" }, video: { key: "BVwd_p1", bvid: "BVwd", p: 1, title: "1.1 概述", url: "https://www.bilibili.com/video/BVwd?p=1" },
    voice: { transcript: "王道这条" }, status: "done", card: { title: "王道卡", answer: "答", check: "王道题", check_answer: "王道答" } }];
  A["kn:BVwd"] = { items: { "concept:tcp": { kind: "concept", name: "三次握手", status: "会做题", evidence: "王道里做对了", created_at: "2026-12-10T00:00:00Z", sources: [{ p: 1, time: "00:40" }] } } };
  const G = X.agentProjectFiles(A, { subjectMap: { BVcourse: "计算机网络", BVwd: "计算机网络" } });
  const gp = G.files.map(f => f.path);
  ok(G.subjects.length === 2 && G.subjects.find(s => s.title === "计算机网络").courses.length === 2, "两门课归到一个学科");
  ok(gp.some(p => p.startsWith("计算机网络/视频/王道 · 王道计网/P01 1.1 概述/笔记.md")) && gp.some(p => p.startsWith("计算机网络/视频/计算机网络 谢希仁/P01")), "学科里按“UP 主 · 课程”分一层：" + gp.filter(p => p.endsWith("笔记.md")).join(" | "));
  const kn = G.files.find(f => f.path === "计算机网络/插件知识表/知识点.md").data;
  ok(/三次握手 \| 会做题/.test(kn) && kn.includes("P1 00:10") && kn.includes("P1 00:40"), "同名知识点合并：取最高状态，出处合并");
  const qz = G.files.find(f => f.path === "计算机网络/插件知识表/自测题.md").data;
  ok(/C\d-P1-01/.test(qz) && qz.includes("王道 · 王道计网"), "多门课时自测题 ID 带课程编号");
  ok(G.files.find(f => f.path.endsWith("王道计网/P01 1.1 概述/笔记.md")).data.includes("UP 主：王道"), "视频笔记写明 UP 主和学科");
  // 已经导出过的视频沿用原来的文件夹
  const m0 = { subjects: {}, videos: {} };
  X.agentProjectFiles(A, { subjectMap: { BVcourse: "计算机网络" }, manifest: m0 });
  const before = m0.videos["BVcourse_p1"];
  X.agentProjectFiles(A, { subjectMap: { BVcourse: "计算机网络", BVwd: "计算机网络" }, manifest: m0 });
  ok(m0.videos["BVcourse_p1"] === before, "后来并入别的课，原来的视频文件夹不变：" + before);
}

// zip：用系统 unzip 校验
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vaexp-"));
const archive = Buffer.from(X.zip(P.files.map(f => ({ name: f.path, data: f.data }))));
const central = archive.readUInt32LE(archive.length - 6); // 无注释的 EOCD 中的中央目录偏移
ok((archive.readUInt16LE(6) & 0x800) && (archive.readUInt16LE(central + 8) & 0x800), "本地文件头和中央目录均标记 UTF-8");
ok(archive[central + 5] === 3 && (archive.readUInt16LE(central + 40) & 0o100400) === 0o100400, "Unix 创建标记与可读文件权限，兼容 Mac unzip");
fs.writeFileSync(path.join(tmp, "a.zip"), archive);
const list = execFileSync("unzip", ["-t", path.join(tmp, "a.zip")], { encoding: "utf8" });
ok(/No errors detected/.test(list), "zip 校验通过（CRC 正确）");
execFileSync("unzip", ["-q", "-o", path.join(tmp, "a.zip"), "-d", path.join(tmp, "x")]);
ok(fs.readFileSync(path.join(tmp, "x", C, "视频", "P01 P1 第1讲", "img", "a1.jpg")).equals(Buffer.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3])), "截图字节原样、中文路径正常");

// Anki
const r = X.ankiText(all);
const lines = r.text.trim().split("\n");
ok(lines[0] === "#separator:tab" && lines.includes("#html:true") && lines.includes("#guid column:5"), "Anki 文件头");
const rows = lines.filter(l => !l.startsWith("#")).map(l => l.split("\t"));
ok(rows.every(c => c.length === 5), "每行 5 列（字段里的 tab、换行已去掉）");
ok(r.count === 4 && r.skipped === 1, `3 张卡 + 1 道自测 = 4，没卡的跳过 1：${r.count}/${r.skipped}`);
const a1 = rows.find(c => c[4] === "va-a1");
ok(a1[0].includes("问题甲？") && !a1[0].includes("答案甲"), "正面是问题，不泄露答案");
ok(a1[1].includes("在知识体系里：位置甲"), "Anki 背面带 place");
ok(a1[1].includes("答案甲") && a1[1].includes("<li>要点1</li>") && a1[1].includes("<img src=\"data:image/jpeg"), "背面是答案、要点、截图");
ok(a1[2] === "口述标注::计算机网络 谢希仁" && a1[3].startsWith("口述标注 "), "牌组按课程，带标签");
const chk = rows.find(c => c[4] === "va-a2-check");
ok(chk && chk[0].includes("小题") && chk[1].includes("小题答案") && !chk[0].includes("小题答案"), "自测题单独一张卡");
ok(!X.ankiText(all, { images: false }).text.includes("<img"), "可以不带截图");

// 备份 / 恢复
const b = X.makeBackup(all, { aud_a1: "data:audio/webm;base64,AAAA" });
ok(b.format === X.BACKUP_FORMAT && b.counts.annotations === 4 && !JSON.stringify(b).includes("sk-secret") && b.storage.llm.model === "deepseek-flash", "备份带全部标注，不带 API Key");
ok(!("other" in b.storage) && b.storage["kn:BVcourse"] && b.storage["sub:BVcourse_p1"], "只备份插件自己的键");
const empty = X.mergeBackup(JSON.parse(JSON.stringify(b)), {});
ok(empty.stats.annotations === 4 && Object.keys(empty.set).length === Object.keys(b.storage).length, "空浏览器：全部恢复");
ok(empty.set["ann:BVother"][0].status === "nokey", "nokey 原样保留（填 Key 后会自动补）");
const cur = { "ann:BVcourse_p1": [{ ...all["ann:BVcourse_p1"][1], card: { title: "本机改过" } }], settings: { idleSec: 6 } };
const m = X.mergeBackup(b, cur);
ok(m.stats.annotations === 3 && m.stats.kept === 1, "同 id 的不覆盖本机");
ok(m.set["ann:BVcourse_p1"].length === 2 && m.set["ann:BVcourse_p1"].find(a => a.id === "a1").card.title === "本机改过", "本机那条保留本机版本，备份多的补进来");
ok(!("settings" in m.set), "本机设置不被备份覆盖");
const q = X.mergeBackup({ ...b, storage: { "ann:z": [{ id: "z1", status: "processing", start: 1 }] } }, {});
ok(q.set["ann:z"][0].status === "failed", "恢复时生成到一半的标成失败，不会自动开跑");
const old = X.checkBackup(all["ann:BVcourse_p1"]);
ok(old.storage["ann:BVcourse_p1"].length === 2, "认得旧版“导出 JSON”（一个视频的数组）");
let threw = false; try { X.checkBackup({ foo: 1 }); } catch (e) { threw = true; }
ok(threw, "别的 JSON 拒绝");

console.log(fail ? `\n${fail} 项失败` : "\n全部通过");
process.exit(fail ? 1 : 0);
