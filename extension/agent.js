// 学习卡片 Agent：在插件后台（service worker）里直接调 DeepSeek，不需要本机后台。
//
// 用法（background.js）：
//   importScripts("agent.js");
//   const card = await generateCard(annotation, { apiKey, baseUrl, model });
//   await CardAgent.saveTranscript(videoKey, lines);   // 读到整份字幕时存一份，Agent 查字幕用
//   const files = await CardAgent.courseNotes(courseId); // {"学习进度.md": "...", ...}，导出课程笔记
//
// Agent 是一个函数调用循环（OpenAI 兼容的 tools 接口），最多 MAX_ROUNDS 轮，工具：
//   search_transcript  按时间段或关键词查这个视频的整份字幕
//   search_course      按关键词翻同一门课的旧卡片、旧标注和知识表
//   record_knowledge   把概念、公式、疑问、易错点写进课程知识表（知识点状态按五级，只升不降）
//   submit_card        交卡片（固定字段），循环结束
//
// 卡片和知识表的写法照用户自己的学习方法（计组、编译原理的 README / 笔记整理方法.md）：
//   读者是“没听课的自己”；先讲为什么再讲是什么；大白话+比喻；术语先解释再用；例子一步不跳；
//   状态 未学习 → 已接触 → 已理解 → 会做题 → 能迁移，“讲过不等于掌握”，要有本人原话做证据；
//   说错的地方进错题本；自测题的题面和答案分开放。
//
// 存储（chrome.storage.local）：
//   ann:<videoKey>  插件的标注数组（只读）
//   sub:<videoKey>  这个视频的整份字幕 {lines:[{from,to,text}], saved_at}
//   kn:<courseId>   课程知识表 {course, items:{<kind>:<name> → item}, updated_at}

(function (root) {
  "use strict";

  const DEFAULT_BASE = "https://api.deepseek.com";
  const DEFAULT_MODEL = "deepseek-flash";
  // DeepSeek 在 2026-07-24 停用了这两个旧名字，填了也换成现在的模型
  const RETIRED = { "deepseek-chat": "deepseek-flash", "deepseek-reasoner": "deepseek-flash" };
  const MAX_ROUNDS = 6;
  const MAX_FRAMES = 4;          // 一张卡片最多用 get_frames 取几张画面（不含第一轮按键那一刻的截图）
  const FRAME_NEAR = 15;         // 按时间点取帧时，离得最近的帧超过这么多秒就算没有
  const REQUEST_TIMEOUT = 120000;
  const LEVELS = ["未学习", "已接触", "已理解", "会做题", "能迁移"];
  const MAX_FROM_ANNOTATION = "已理解"; // 只凭一句口述，最多升到这一级；会做题以上要做题证据
  // 错误类型照用户计组错题本的 5 类；旧数据里的旧名字显示时换成新名字
  const ERROR_TYPES = ["概念没有理解", "前置知识缺失", "公式使用错误", "计算或推导错误", "理解正确但表达不清晰"];
  const OLD_ERROR_TYPES = { "计算失误": "计算或推导错误", "审题错误": "概念没有理解", "其他": "概念没有理解" };
  const errType = t => ERROR_TYPES.includes(t) ? t : (OLD_ERROR_TYPES[t] || "概念没有理解");

  // ---------------- 小工具 ----------------
  const fmt = t => {
    t = Math.max(0, Math.floor(Number(t) || 0));
    const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60, p = n => String(n).padStart(2, "0");
    return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
  };
  const toSec = v => {
    if (v == null || v === "") return null;
    if (typeof v === "number") return v;
    const parts = String(v).trim().split(":").map(Number);
    if (parts.some(isNaN)) return null;
    return parts.reduce((a, b) => a * 60 + b, 0);
  };
  const safe = s => String(s == null ? "" : s).replace(/[^\w\-\u4e00-\u9fa5]/g, "_").slice(0, 80) || "unknown";
  const nowISO = () => new Date().toISOString();
  const clip = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n) + "…" : s; };
  const norm = s => String(s || "").toLowerCase().replace(/[\s，。、；：！？,.;:!?（）()“”"'《》\[\]【】]/g, "");
  const words = q => String(q || "").split(/[\s,，、;；|/]+/).map(norm).filter(Boolean);
  const hit = (text, ws) => { const t = norm(text); return ws.filter(w => t.includes(w)).length; };

  function storage(ctx) {
    if (ctx && ctx.storage) return ctx.storage;
    return root.chrome.storage.local;
  }
  async function sget(st, key) { return (await st.get(key))[key]; }

  function courseIdOf(ann) {
    const c = ann.course || {}, v = ann.video || {};
    return safe(c.id || v.bvid || v.key);
  }

  // 同一门课的知识表一次只让一张卡片写，免得两条并发互相覆盖
  const locks = {};
  function withLock(key, fn) {
    const prev = locks[key] || Promise.resolve();
    const run = prev.then(fn, fn);
    locks[key] = run.catch(() => {});
    return run;
  }

  // ---------------- 卡片精简检查（废话、超长、重复） ----------------
  // 字数上限按“手机上一屏能看完一张卡片”定；超过上限 30% 或出现客套话、复述、重复算硬伤，要求模型改一次。
  // 卡片分两层：正面 30 秒读完，其余放展开层，想细看再点开。
  // v2（默认）：像一对一老师——正面先一句 why，再回应学生那句话，再说这个点在知识体系里挂在哪。
  // v1：上一版（结论、老师原话、一个要点），留着给“提示词试跑”做新旧对比。
  const SPECS = {
    v1: {
      front: ["title", "answer", "teacher", "key_points"],
      fold: ["question", "detail", "why", "analogy", "terms", "example", "pitfalls", "check", "check_answer"],
      limits: {
        title: { chars: 12 }, answer: { chars: 80, sentences: 2 }, teacher: { chars: 60, sentences: 2 },
        question: { chars: 30, sentences: 1 }, detail: { chars: 200, sentences: 5 }, why: { chars: 60, sentences: 2 },
        analogy: { chars: 40 }, example: { chars: 250 }, check: { chars: 60 }, check_answer: { chars: 100 },
      },
      lists: { key_points: { min: 1, max: 1, chars: 30 }, pitfalls: { max: 2, chars: 30 }, terms: { max: 3, chars: 30 } },
      required: ["title", "answer"], soft_required: ["teacher"], front_chars: 200, fold_chars: 600,
    },
    v2: {
      front: ["title", "why", "answer", "place"],
      fold: ["teacher", "key_points", "question", "detail", "analogy", "terms", "example", "pitfalls", "check", "check_answer"],
      limits: {
        title: { chars: 12 }, why: { chars: 50, sentences: 1 }, answer: { chars: 70, sentences: 2 }, place: { chars: 70, sentences: 2 },
        teacher: { chars: 60, sentences: 2 }, question: { chars: 30, sentences: 1 }, detail: { chars: 200, sentences: 5 },
        analogy: { chars: 40 }, example: { chars: 250 }, check: { chars: 60 }, check_answer: { chars: 100 },
      },
      lists: { key_points: { max: 2, chars: 30 }, pitfalls: { max: 2, chars: 30 }, terms: { max: 3, chars: 30 } },
      required: ["title", "why", "answer"], soft_required: ["place", "teacher"], front_chars: 200, fold_chars: 600,
    },
  };
  SPECS.v3 = {
    ...SPECS.v2,
    limits: { ...SPECS.v2.limits, title: { chars: 16 }, why: { chars: 40, sentences: 1 }, answer: { chars: 60, sentences: 2 }, place: { chars: 60, sentences: 2 } },
    front_chars: 170, front_strict: true,
  };
  const DEFAULT_VERSION = "v3";
  const specOf = v => SPECS[v] || SPECS[DEFAULT_VERSION];
  const FRONT = SPECS.v3.front, FOLD = SPECS.v3.fold, LIMITS = SPECS.v3.limits;
  const FILLER = [
    // 客套、鼓励、结尾套话：硬伤
    { re: /(这是一个|这个)(很|非常|特别)?好的?问题|这个问题(问得)?(很|非常|特别)好|问得(很|非常|特别)?好|好问题/, msg: "客套话", hard: true },
    { re: /希望(以上|这些|这)?(内容|解释|回答)?(能)?(对你)?有(所)?帮助|如果(你)?还有(其他|任何)?(疑问|问题)|欢迎(继续)?(提问|追问)|祝你(学习)?顺利|加油(?!站|门|机)|相信你(一定)?(能|可以|会)/, msg: "客套话", hard: true },
    { re: /^(你|学生)(的问题|想问|问的|是在问|提到)|^关于你(的|提出的)(问题|疑问)/, msg: "开头复述问题", hard: true },
    // 空话、口头禅：软问题，一张卡片出现 2 处以上才算硬伤
    { re: /总的来说|总而言之|综上所述|值得注意的是|需要注意的是|众所周知|不难发现|显而易见|毋庸置疑/, msg: "空话" },
    { re: /让我们(来)?|下面(我们)?来|首先我们需要|我们可以看到|在这里我们/, msg: "讲课腔" },
    { re: /非常重要|十分关键|至关重要|极其重要|非常关键/, msg: "空洞强调" },
  ];
  const sentencesOf = s => String(s || "").split(/[。！？!?；;\n]+/).map(x => x.trim()).filter(x => x.length >= 4);
  // 只比中文部分：变量名、英文术语在不同字段里重复出现是正常的
  const bigrams = s => { const t = norm(s).replace(/[^\u4e00-\u9fa5]/g, ""), out = new Set(); for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2)); return out; };
  const similar = (a, b) => {
    const A = bigrams(a), B = bigrams(b);
    if (A.size < 4 || B.size < 4) return 0; // 中文不到 5 个字的短句不比
    let n = 0; for (const x of A) if (B.has(x)) n++;
    return n / Math.min(A.size, B.size);
  };

  function checkCard(card, opts) {
    card = card || {};
    const sp = specOf(opts && opts.version);
    const issues = [];
    const add = (field, kind, msg, hard) => issues.push({ field, kind, msg, hard: !!hard });
    const str = x => (x == null ? "" : String(x));
    const listOf = x => (Array.isArray(x) ? x : (x ? [x] : []));
    for (const f of sp.required) if (!str(card[f]).trim()) add(f, "缺字段", `${f} 是空的`, true);
    for (const f of sp.soft_required) if (!str(card[f]).trim()) add(f, "缺字段", `${f} 是空的`, false);
    // 字数、句数
    for (const [f, lim] of Object.entries(sp.limits)) {
      const s = str(card[f]); if (!s) continue;
      if (s.length > lim.chars) add(f, "超长", `${f} ${s.length} 字，上限 ${lim.chars}`, s.length > lim.chars * 1.3);
      const n = sentencesOf(s).length;
      if (lim.sentences && n > lim.sentences) add(f, "句子太多", `${f} ${n} 句，上限 ${lim.sentences}`, n > lim.sentences + 1);
    }
    for (const [f, lim] of Object.entries(sp.lists)) {
      const arr = listOf(card[f]);
      if (lim.min && arr.length < lim.min) add(f, "条数", `${f} 只有 ${arr.length} 条，至少 ${lim.min}`, false);
      if (arr.length > lim.max) add(f, "条数", `${f} ${arr.length} 条，最多 ${lim.max}`, arr.length > lim.max + 1);
      arr.forEach((it, i) => {
        const s = f === "terms" ? str((it || {}).explain) : str(it);
        if (s.length > lim.chars) add(`${f}[${i}]`, "超长", `${f} 第 ${i + 1} 条 ${s.length} 字，上限 ${lim.chars}`, s.length > lim.chars * 1.3);
      });
    }
    // 废话
    const fields = ["title", "question", "why", "answer", "place", "detail", "analogy", "teacher", "example", "check"];
    const texts = fields.map(f => [f, str(card[f])])
      .concat(listOf(card.key_points).map((s, i) => [`key_points[${i}]`, str(s)]))
      .concat(listOf(card.pitfalls).map((s, i) => [`pitfalls[${i}]`, str(s)]));
    let soft = 0;
    for (const [f, s] of texts) {
      String(s).split(/[。！？!?；;\n]+/).map(x => x.trim()).filter(x => x.length >= 2).forEach((sen, idx) => {
        for (const p of FILLER) {
          if (p.re.source[0] === "^" && idx > 0) continue; // 复述只看每段的第一句
          const m = sen.match(p.re);
          if (!m) continue;
          add(f, "废话", `${p.msg}：“${m[0]}”`, p.hard);
          if (!p.hard) soft++;
        }
      });
    }
    if (soft >= 2) add("全卡", "废话", `空话、讲课腔、空洞强调共 ${soft} 处`, true);
    // 重复：不同字段里说同一句话
    const pool = [];
    for (const [f, s] of texts) if (f !== "title" && f !== "question") sentencesOf(s).forEach(x => pool.push([f, x]));
    const seen = new Set();
    const inFront = f => sp.front.includes(f.replace(/\[\d+\]$/, ""));
    for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) {
      const [fa, a] = pool[i], [fb, b] = pool[j];
      if (fa === fb) continue;
      const key = fa + "|" + fb;
      if (seen.has(key)) continue;
      if (similar(a, b) >= 0.8) { seen.add(key); add(fb, "重复", `和 ${fa} 说的基本一样：“${clip(b, 20)}”`, inFront(fa) && inFront(fb) || fa === "check" || fb === "check"); }
    }
    // 小题答案写进了题面
    const ca = norm(card.check_answer);
    if (ca.length >= 8 && norm(card.check).includes(ca.slice(0, 8))) add("check", "泄题", "题面里已经带了答案", true);
    // 解释了却没用到的术语
    const body = norm([card.why, card.answer, card.place, card.detail, card.example, card.teacher, listOf(card.key_points).join(""), listOf(card.pitfalls).join("")].join(""));
    listOf(card.terms).forEach(t => { const n = norm((t || {}).term); if (n && !body.includes(n)) add("terms", "多余术语", `“${(t || {}).term}”卡片里没用到`, false); });
    // 总字数：正面、展开层分开算
    const len = f => f === "terms" ? listOf(card.terms).reduce((a, t) => a + str((t || {}).term).length + str((t || {}).explain).length, 0)
      : Array.isArray(card[f]) ? card[f].reduce((a, x) => a + str(x).length, 0) : str(card[f]).length;
    const total = sp.front.reduce((a, f) => a + len(f), 0);
    const fold = sp.fold.filter(f => f !== "example" && f !== "check_answer").reduce((a, f) => a + len(f), 0);
    if (total > sp.front_chars) add("正面", "超长", `正面共 ${total} 字，上限 ${sp.front_chars}`, total > sp.front_chars * (sp.front_strict ? 1 : 1.3));
    if (fold > sp.fold_chars) add("展开", "超长", `展开部分共 ${fold} 字，上限 ${sp.fold_chars}`, fold > sp.fold_chars * 1.3);
    // 老师原话要真的出自字幕（有字幕时才查）
    if (opts && opts.lines && opts.lines.length && str(card.teacher).trim()) {
      const quote = str(card.teacher).replace(/^\s*\[?\d{1,2}:\d{2}(:\d{2})?\]?\s*/, "").replace(/^老师[：:]\s*/, "");
      const sub = opts.lines.map(l => l.text).join("");
      const nq = norm(quote).replace(/[^\u4e00-\u9fa5a-z0-9]/g, "");
      const A = bigrams(quote), B = bigrams(sub);
      let n = 0; for (const x of A) if (B.has(x)) n++;
      const found = norm(sub).includes(nq.slice(0, 10)) || (A.size >= 4 && n / A.size >= 0.6);
      if (!found) add("teacher", "不是原话", "teacher 应该摘老师字幕里的原话，现在对不上字幕", false);
    }
    const hard = issues.filter(x => x.hard).length;
    return { ok: hard === 0, hard, soft: issues.length - hard, chars: total, fold_chars: fold, issues };
  }

  function qualityFeedback(q) {
    return "卡片没通过精简检查，只改下面这些地方，其余内容保持不变，然后重新调用 submit_card：\n" +
      q.issues.filter(x => x.hard || x.kind === "超长" || x.kind === "句子太多").map(x => `- ${x.field}：${x.msg}${x.hard ? "" : "（顺手改短）"}`).join("\n") +
      "\n删掉客套话和空话，不要在不同字段重复同一句话，每个字段只写它该写的内容。";
  }

  // ---------------- 数据读取 ----------------
  async function allAnnotations(st) {
    const all = await st.get(null);
    const out = [];
    for (const [k, v] of Object.entries(all)) {
      if (k.startsWith("ann:") && Array.isArray(v)) for (const a of v) if (a && a.id) out.push(a);
    }
    return out;
  }
  async function courseAnnotations(st, courseId) {
    return (await allAnnotations(st)).filter(a => courseIdOf(a) === courseId);
  }
  // 口述前后的画面：插件存在 frames:<标注 id> = [{t: 视频秒数, data: dataURL}]
  async function framesOf(st, ann) {
    const list = await sget(st, "frames:" + ann.id);
    if (!Array.isArray(list)) return [];
    return list.filter(f => f && typeof f.data === "string" && /^data:image\/(jpeg|png|webp|gif);base64,/.test(f.data) && isFinite(Number(f.t)))
      .map(f => ({ t: Number(f.t), data: f.data })).sort((a, b) => a.t - b.t);
  }

  async function transcriptOf(st, ann) {
    const key = (ann.video || {}).key;
    const saved = key && await sget(st, "sub:" + key);
    if (saved && Array.isArray(saved.lines) && saved.lines.length) return { full: true, lines: saved.lines };
    return { full: false, lines: ((ann.teacher || {}).lines) || [] };
  }
  async function loadKnowledge(st, courseId, ann) {
    const kn = await sget(st, "kn:" + courseId);
    if (kn && kn.items) return kn;
    const c = (ann && ann.course) || {}, v = (ann && ann.video) || {};
    return { course: { id: courseId, title: c.title || v.title || courseId }, items: {}, updated_at: null };
  }

  // ---------------- 工具 ----------------
  const TOOLS = [
    {
      type: "function", function: {
        name: "search_transcript",
        description: "查这个视频的整份字幕（老师讲的话，B站字幕可能有识别错字）。可以按时间段查，也可以按关键词查，或两者一起。标注附近的 40 秒字幕已经在题目里了，需要更早的铺垫、后面的展开或别处的定义时再查。",
        parameters: {
          type: "object",
          properties: {
            keyword: { type: "string", description: "关键词，多个用空格隔开，命中任一个即可" },
            from: { type: "string", description: "开始时间，如 12:30 或秒数" },
            to: { type: "string", description: "结束时间，如 15:00 或秒数" },
          },
        },
      },
    },
    {
      type: "function", function: {
        name: "search_course",
        description: "按关键词翻同一门课里以前的卡片、学生以前的口述标注，以及课程知识表里的概念、公式、疑问、易错点。用来判断学生以前问过什么、哪里错过、和哪张旧卡片有联系。",
        parameters: {
          type: "object",
          properties: { keyword: { type: "string", description: "关键词，多个用空格隔开" } },
          required: ["keyword"],
        },
      },
    },
    {
      type: "function", function: {
        name: "record_knowledge",
        description: "把这次涉及的内容记进课程知识表。kind：concept 概念/知识点（可带 status 和 evidence）、formula 公式、question 学生的疑问、misconception 学生说错或理解偏了的地方。同名条目会合并更新。",
        parameters: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  kind: { type: "string", enum: ["concept", "formula", "question", "misconception"] },
                  name: { type: "string", description: "条目名，短，如“条件概率”“全概率公式”“分母为什么是 P(B)”" },
                  content: { type: "string", description: "一两句说明：概念的大白话解释 / 公式本身和每个符号的意思 / 疑问的完整问法 / 说错的具体表现" },
                  status: { type: "string", enum: LEVELS, description: "仅 concept：学生对这个知识点的掌握程度。提问只算 已接触；学生用自己的话说对了才算 已理解；会做题、能迁移不要给" },
                  evidence: { type: "string", description: "concept 升级、misconception 时必填：学生口述里的原话" },
                  answered: { type: "boolean", description: "仅 question：这张卡片是否已经解答了这个疑问" },
                  error_type: { type: "string", enum: ERROR_TYPES, description: "仅 misconception。概念没有理解：原理本身没懂；前置知识缺失：卡在前面该会的东西上；公式使用错误：公式记错或用反；计算或推导错误：思路对、步骤算错；理解正确但表达不清晰：意思对、说法不准" },
                  remedy: { type: "string", description: "仅 misconception：一句话补救，学生下次照着记就不会错" },
                  topic: { type: "string", description: "仅 concept：属于哪一章或哪条主线，如“第4章 存储系统 · Cache”" },
                  prereqs: { type: "array", items: { type: "string" }, description: "仅 concept：学它之前要会的知识点名（1-3 个），尽量用知识表里已有的名字" },
                  next: { type: "array", items: { type: "string" }, description: "仅 concept：学会它以后接着要用到它的知识点名（1-3 个）" },
                },
                required: ["kind", "name", "content"],
              },
            },
          },
          required: ["items"],
        },
      },
    },
    {
      type: "function", function: {
        name: "get_frames",
        description: "取口述前后某些时刻的视频画面（PPT、板书、代码）。用在：字幕里有听着奇怪、像是识别错的词；老师说“看这里”“这个图”“这一行”；口述持续了较长时间、中间可能翻了页。可取的时间点见题目。每张卡片总共最多 " + MAX_FRAMES + " 张，挑最需要的。图只在下一轮能看到，看到有用的内容要先抄进回复正文。",
        parameters: {
          type: "object",
          properties: {
            times: { type: "array", items: { type: "string" }, description: "要看的时间点，如 [\"03:20\", \"03:45\"]，取每个时间点最近的一帧" },
            from: { type: "string", description: "或者给一个时间段的开始，如 03:00" },
            to: { type: "string", description: "时间段的结束，如 03:40；时间段里的帧会均匀挑几张" },
          },
        },
      },
    },
  ];
  const SUBMIT = {
    v1: {
      type: "function", function: {
        name: "submit_card",
        description: "交出这张学习卡片，交完就结束。卡片分两层：【正面】30 秒读完，只有标题、一句结论、老师原话、一个要点；【展开】是想细看时才点开的内容，不需要的字段留空。",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "【正面】12 字以内的标题" },
            answer: { type: "string", description: "【正面】一句结论，80 字以内，最多 2 句，大白话。是疑问就直接给答案；是他自己的理解就说对不对、错在哪；是随口记录就帮他说成一句完整的话" },
            teacher: { type: "string", description: "【正面】老师原话：从字幕里摘最关键的一句，60 字以内，开头带时间，如“[03:20] 条件概率就是在 B 发生的前提下……”。字幕有明显错字可以改正" },
            key_points: { type: "array", items: { type: "string" }, description: "【正面】只写 1 条要点，30 字以内，是答案之外最该记住的一点，不照抄 answer" },
            question: { type: "string", description: "【展开】学生这句话想问/想说的是什么，30 字以内" },
            detail: { type: "string", description: "【展开】展开讲：answer 一句话说不清时补充原因和推理，200 字以内；一句话就够就给空字符串" },
            why: { type: "string", description: "【展开】这个知识点为什么存在、要解决什么麻烦，60 字以内；随口一问可以留空" },
            analogy: { type: "string", description: "【展开】生活比喻，40 字以内；没有贴切的就给空字符串，不要硬凑" },
            terms: { type: "array", description: "【展开】真的用到、而且学生可能不懂的术语，最多 3 个，每个解释 30 字以内；没有就空数组", items: { type: "object", properties: { term: { type: "string" }, explain: { type: "string" } }, required: ["term", "explain"] } },
            example: { type: "string", description: "【展开】需要计算或推导时给一个例子，步骤编号、中间数都写，250 字以内；纯概念就空字符串" },
            pitfalls: { type: "array", items: { type: "string" }, description: "【展开】易错提醒 0-2 条，每条 30 字以内；没有就空数组" },
            links: { type: "array", description: "和同一门课旧卡片的联系，只写真的相关的，id 必须是 search_course 查到的卡片 id；没有就空数组", items: { type: "object", properties: { id: { type: "string" }, why: { type: "string" } }, required: ["id", "why"] } },
            check: { type: "string", description: "【展开】一道检验自己是否懂了的小题，只写题面，60 字以内；随口一问可以留空" },
            check_answer: { type: "string", description: "【展开】小题的答案和简短思路，100 字以内" },
          },
          required: ["title", "answer", "teacher", "key_points", "links"],
        },
      },
    },
    v2: {
      type: "function", function: {
        name: "submit_card",
        description: "交出这张学习卡片，交完就结束。卡片像一对一老师当面答疑：【正面】30 秒读完——一句 why、一句回应、它在知识体系里挂在哪；【展开】是想细看时才点开的内容，不需要的字段留空。",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "【正面】12 字以内的标题，写知识点名，不写成问句" },
            why: { type: "string", description: "【正面】一句话说清为什么：这个东西为什么存在/为什么是这样，抓住要解决的那个麻烦。50 字以内。如：“CPU 比内存快上百倍，每次都等内存就白白空转，所以中间放一块小而快的 Cache。”" },
            answer: { type: "string", description: "【正面】直接回应学生那句话，70 字以内，最多 2 句。是疑问就给答案；是他的理解就说对不对、错在哪；学生问的正好就是 why 时，这里给结论或一个具体例子，不重复 why" },
            place: { type: "string", description: "【正面】这个点在知识体系里的位置，70 字以内，固定写法：“属于〈章节/主线〉；前面靠〈前置知识〉，后面用来〈后续知识〉。”前置、后续优先用课程知识表里已有的知识点名，学生已经掌握的标“（你已理解）”" },
            teacher: { type: "string", description: "【展开】老师原话：从字幕里摘最关键的一句，60 字以内，开头带时间，如“[03:20] ……”。字幕有明显错字可以改正" },
            key_points: { type: "array", items: { type: "string" }, description: "【展开】最多 2 条要记住的点，每条 30 字以内，不照抄正面" },
            question: { type: "string", description: "【展开】学生这句话想问/想说的是什么，30 字以内" },
            detail: { type: "string", description: "【展开】一句话说不清时补充推理，200 字以内；不需要就给空字符串" },
            analogy: { type: "string", description: "【展开】生活比喻，40 字以内；没有贴切的就给空字符串，不要硬凑" },
            terms: { type: "array", description: "【展开】正面用到、学生可能不懂的术语，最多 3 个，每个解释 30 字以内；没有就空数组", items: { type: "object", properties: { term: { type: "string" }, explain: { type: "string" } }, required: ["term", "explain"] } },
            example: { type: "string", description: "【展开】需要计算或推导时给一个例子，步骤编号、中间数都写，250 字以内；纯概念就空字符串" },
            pitfalls: { type: "array", items: { type: "string" }, description: "【展开】易错提醒 0-2 条，每条 30 字以内；没有就空数组" },
            links: { type: "array", description: "和同一门课旧卡片的联系，只写真的相关的，id 必须是 search_course 查到的卡片 id；没有就空数组", items: { type: "object", properties: { id: { type: "string" }, why: { type: "string" } }, required: ["id", "why"] } },
            check: { type: "string", description: "【展开】一道检验自己是否懂了的小题，只写题面，60 字以内；随口一问可以留空" },
            check_answer: { type: "string", description: "【展开】小题的答案和简短思路，100 字以内" },
          },
          required: ["title", "why", "answer", "place", "links"],
        },
      },
    },
  };
  SUBMIT.v3 = JSON.parse(JSON.stringify(SUBMIT.v2));
  Object.assign(SUBMIT.v3.function.parameters.properties, {
    title: { type: "string", description: "【正面】知识点名，16 字以内，不写成问句" },
    why: { type: "string", description: "【正面】一句话、40 字以内：这东西要解决什么麻烦 / 凭什么是这样。说根本原因，不复述答案。学生说错时，写正确规则背后的原因。" },
    answer: { type: "string", description: "【正面】60 字以内，直接回应学生那句话，第一句就给结论：疑问给答案；他说对了以“对。”开头再补一句关键；说错了以“不对，”开头点出错在哪。不重复 why 里的话" },
    place: { type: "string", description: "【正面】60 字以内，固定写法：“属于〈章/主线〉；前面靠〈知识点名〉，后面用来〈知识点名〉。”只写名字不解释。名字优先用课程知识表里已有的；掌握状态只能照抄知识表的 status，写成“（你已理解）”“（你已接触）”，表里没有的不标" },
  });
  const toolsFor = (version, withFrames) => TOOLS.filter(t => withFrames || t.function.name !== "get_frames").concat(SUBMIT[version] || SUBMIT[DEFAULT_VERSION]);

  function linesText(lines, mark) {
    return lines.map(l => `${mark && mark(l) ? "▶" : ""}[${fmt(l.from)}] ${l.text}`).join("\n");
  }

  async function toolSearchTranscript(env, args) {
    const { lines, full } = env.transcript;
    if (!lines.length) return "这个视频没有字幕（或插件没读到），只能根据学生口述和常识回答。";
    const from = toSec(args.from), to = toSec(args.to), ws = words(args.keyword);
    let picked = lines.map((l, i) => ({ l, i })).filter(({ l }) =>
      (from == null || l.to >= from) && (to == null || l.from <= to));
    if (ws.length) {
      const idx = new Set();
      picked.forEach(({ l, i }) => { if (hit(l.text, ws)) for (let j = i - 1; j <= i + 1; j++) idx.add(j); });
      picked = [...idx].filter(j => j >= 0 && j < lines.length).sort((a, b) => a - b).map(i => ({ l: lines[i], i }));
    }
    const head = full ? "" : "（只有标注前后的字幕片段，整份字幕插件还没给）\n";
    if (!picked.length) return head + "没找到匹配的字幕。" + (ws.length ? "换个说法或同义词再试，或者按时间段查。" : "");
    const MAX = 60;
    const more = picked.length > MAX ? `\n……还有 ${picked.length - MAX} 句没列出，缩小时间段或换更具体的关键词` : "";
    return head + linesText(picked.slice(0, MAX).map(x => x.l), l => ws.length && hit(l.text, ws)) + more;
  }

  function cardSummary(a) {
    const v = a.video || {}, c = a.card || {};
    const said = (a.voice || {}).transcript || "";
    return `[${a.id}] ${v.p ? "P" + v.p + " " : ""}${clip(v.title, 30)} ${fmt(a.start)}` +
      `\n  学生说：${clip(said, 80) || "（无）"}` +
      (c.title ? `\n  卡片《${c.title}》：${clip(c.answer, 140)}` : "\n  （还没有卡片）");
  }

  async function toolSearchCourse(env, args) {
    const ws = words(args.keyword);
    if (!ws.length) return "请给关键词。";
    const anns = (await courseAnnotations(env.st, env.courseId)).filter(a => a.id !== env.ann.id);
    const scored = anns.map(a => {
      const c = a.card || {};
      const text = [c.title, c.question, c.answer, (c.key_points || []).join(" "), c.teacher, (a.voice || {}).transcript,
        ((a.teacher || {}).lines || []).map(l => l.text).join(" ")].join(" ");
      return { a, s: hit(text, ws) * 2 + hit([c.title, (a.voice || {}).transcript].join(" "), ws) };
    }).filter(x => x.s > 0).sort((x, y) => y.s - x.s).slice(0, 8);
    scored.forEach(x => env.seenIds.add(x.a.id));
    const kn = await loadKnowledge(env.st, env.courseId, env.ann);
    const kitems = Object.values(kn.items).map(it => ({ it, s: hit([it.name, it.content].join(" "), ws) }))
      .filter(x => x.s > 0).sort((x, y) => y.s - x.s).slice(0, 10);
    const out = [];
    out.push(scored.length ? "【旧卡片和标注】\n" + scored.map(x => cardSummary(x.a)).join("\n") : "【旧卡片和标注】没找到。");
    out.push(kitems.length ? "【课程知识表】\n" + kitems.map(({ it }) => knLine(it)).join("\n") : "【课程知识表】没找到。");
    return out.join("\n\n");
  }

  function knLine(it) {
    const tag = { concept: "概念", formula: "公式", question: "疑问", misconception: "易错" }[it.kind] || it.kind;
    const extra = it.kind === "concept" ? `（${it.status || "已接触"}）`
      : it.kind === "question" ? `（${it.answered ? "已解答" : "待解决"}）`
        : it.kind === "misconception" ? `（${errType(it.error_type)}，${it.result || "待复查"}）` : "";
    const rel = it.kind === "concept" ? [it.topic ? `属于 ${it.topic}` : "", (it.prereqs || []).length ? `前置 ${it.prereqs.join("、")}` : "", (it.next || []).length ? `后续 ${it.next.join("、")}` : ""].filter(Boolean).join("；") : "";
    return `- [${tag}] ${it.name}${extra}：${clip(it.content, 100)}${rel ? `【${rel}】` : ""}`;
  }

  function capLevel(want, current, evidence) {
    let lv = LEVELS.indexOf(want);
    if (lv < 0) lv = 1;
    lv = Math.min(lv, LEVELS.indexOf(MAX_FROM_ANNOTATION));
    if (!String(evidence || "").trim()) lv = Math.min(lv, 1);   // 没有原话证据：最多“已接触”
    const cur = Math.max(0, LEVELS.indexOf(current || "未学习"));
    return LEVELS[Math.max(lv, cur)];                              // 只升不降
  }

  async function toolRecordKnowledge(env, args) {
    const items = Array.isArray(args.items) ? args.items : [];
    if (!items.length) return "items 是空的。";
    return withLock("kn:" + env.courseId, async () => {
      const kn = await loadKnowledge(env.st, env.courseId, env.ann);
      const src = { ann: env.ann.id, video: (env.ann.video || {}).title, p: (env.ann.video || {}).p, time: fmt(env.ann.start), at: nowISO() };
      const done = [];
      for (const raw of items) {
        const kind = ["concept", "formula", "question", "misconception"].includes(raw.kind) ? raw.kind : "concept";
        const name = String(raw.name || "").trim().slice(0, 60);
        if (!name) continue;
        const id = kind + ":" + norm(name);
        const it = kn.items[id] || { kind, name, created_at: src.at, sources: [] };
        it.content = String(raw.content || it.content || "").slice(0, 600);
        it.updated_at = src.at;
        if (!it.sources.some(s => s.ann === src.ann)) it.sources.push(src);
        it.sources = it.sources.slice(-10);
        let note = "";
        if (kind === "concept") {
          const uniq = (a, b) => [...new Set([...(a || []), ...(Array.isArray(b) ? b : [])].map(x => String(x).trim().slice(0, 40)).filter(x => x && norm(x) !== norm(name)))].slice(-6);
          if (raw.topic) it.topic = String(raw.topic).slice(0, 60);
          it.prereqs = uniq(it.prereqs, raw.prereqs);
          it.next = uniq(it.next, raw.next);
          const before = it.status || "未学习";
          it.status = capLevel(raw.status || "已接触", before, raw.evidence);
          if (it.status !== before) {
            it.history = (it.history || []).concat({ from: before, to: it.status, evidence: clip(raw.evidence, 200), ...src }).slice(-10);
            it.evidence = clip(raw.evidence, 200) || it.evidence || "";
          }
          note = before === it.status ? `（仍是 ${it.status}）` : `（${before} → ${it.status}）`;
          if (raw.status && raw.status !== it.status && LEVELS.indexOf(raw.status) > LEVELS.indexOf(it.status)) {
            note += `；想给 ${raw.status} 但只凭口述最多 ${MAX_FROM_ANNOTATION}，且要有原话证据`;
          }
        } else if (kind === "question") {
          it.answered = !!raw.answered || !!it.answered;
          if (raw.answered) it.answered_by = env.ann.id;
          note = it.answered ? "（已解答）" : "（待解决）";
        } else if (kind === "misconception") {
          it.error_type = ERROR_TYPES.includes(raw.error_type) ? raw.error_type : errType(it.error_type || raw.error_type);
          it.evidence = clip(raw.evidence, 200) || it.evidence || "";
          it.remedy = String(raw.remedy || it.remedy || "").slice(0, 300);
          it.review = it.review || "下次视频讲到相关内容时复查；这一章学完再复查一次";
          it.result = "待复查";
          it.count = (it.count || 0) + 1;
          note = it.count > 1 ? `（第 ${it.count} 次出现）` : "";
        }
        kn.items[id] = it;
        env.recorded.push({ kind, name, status: it.status || null, note });
        done.push(`${name}${note}`);
      }
      kn.updated_at = nowISO();
      await env.st.set({ ["kn:" + env.courseId]: kn });
      return "已记入知识表：" + done.join("；");
    });
  }

  function toolGetFrames(env, args) {
    const all = env.frames;
    if (!all.length) return { text: "这条标注没有存前后画面，只有按键那一刻的截图（第一轮已经给过）。" };
    const left = env.frameBudget - env.framesSent.length;
    if (left <= 0) return { text: `这张卡片的画面额度（${env.frameBudget} 张）已经用完，请根据已看到的内容和字幕完成。` };
    const sentT = new Set(env.framesSent.map(f => f.t));
    let picked = [];
    const times = (Array.isArray(args.times) ? args.times : (args.times ? [args.times] : [])).map(toSec).filter(t => t != null);
    for (const t of times) {
      let best = null;
      for (const f of all) if (!best || Math.abs(f.t - t) < Math.abs(best.t - t)) best = f;
      if (best && Math.abs(best.t - t) <= FRAME_NEAR) picked.push(best);
    }
    const from = toSec(args.from), to = toSec(args.to);
    if (from != null || to != null) {
      const inRange = all.filter(f => (from == null || f.t >= from) && (to == null || f.t <= to));
      const k = Math.min(inRange.length, left);
      for (let i = 0; i < k; i++) picked.push(inRange[Math.round(i * (inRange.length - 1) / Math.max(1, k - 1))]);
    }
    picked = picked.filter((f, i, a) => a.indexOf(f) === i && !sentT.has(f.t)).slice(0, left);
    const avail = all.map(f => fmt(f.t)).join("、");
    if (!picked.length) return { text: `没有对应的画面（已经发过的不再重复）。可取的时间点：${avail}` };
    env.framesSent.push(...picked);
    return {
      text: `已取到 ${picked.length} 张画面（${picked.map(f => fmt(f.t)).join("、")}），附在下一条消息里。还能再取 ${left - picked.length} 张。`,
      images: picked,
    };
  }

  // ---------------- DeepSeek ----------------
  async function chat(ctx, body, signal) {
    const base = (ctx.baseUrl || DEFAULT_BASE).replace(/\/+$/, "");
    const url = /\/chat\/completions$/.test(base) ? base : base + "/chat/completions";
    const doFetch = ctx.fetch || root.fetch.bind(root);
    for (let attempt = 0; ; attempt++) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT);
      const onAbort = () => ac.abort();
      if (signal) signal.addEventListener("abort", onAbort);
      let r;
      try {
        r = await doFetch(url, {
          method: "POST", signal: ac.signal,
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + ctx.apiKey },
          body: JSON.stringify(body),
        });
      } catch (e) {
        if (signal && signal.aborted) throw new Error("已取消");
        if (attempt < 1) continue;
        throw new Error(ac.signal.aborted ? "DeepSeek 超过 2 分钟没回应，稍后点重试" : "连不上 DeepSeek（" + (e.message || e) + "），检查网络或 Base URL");
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
      }
      if (r.ok) return r.json();
      const text = (await r.text().catch(() => "")).slice(0, 300);
      if ((r.status === 429 || r.status >= 500) && attempt < 2) { await new Promise(s => setTimeout(s, 3000 * (attempt + 1))); continue; }
      if (r.status === 401) throw new Error("DeepSeek API Key 不对：在插件设置里检查 Key");
      if (r.status === 402) throw new Error("DeepSeek 账户余额不足");
      if (r.status === 429) throw new Error("DeepSeek 限流了，过一会儿点重试");
      if (r.status === 400 && /model/i.test(text)) throw new Error(`模型名“${body.model}”不可用，在设置里改成 ${DEFAULT_MODEL}（${text}）`);
      throw new Error(`DeepSeek ${r.status}：${text}`);
    }
  }

  // ---------------- 提示词 ----------------
  const SYSTEM_V1 = `你是帮大学生整理视频课笔记的助教 Agent。学生看视频课时不暂停，按键口述了一句想法或疑问；你在后台把它整理成一张学习卡片，并维护这门课的知识表。

写卡片的规矩（学生自己的学习方法）：
1. 卡片分两层。【正面】30 秒读完：一句结论（answer）、老师原话（teacher，从字幕摘最关键的一句）、一个要点（key_points 只写 1 条），合计 200 字以内。【展开】想细看才点开：detail、why、analogy、terms、example、pitfalls、check。
2. 分量跟着学生那句话走：随口一问、一句感想，只填正面，展开字段留空；真不懂、说错了、要算的，才写展开层。一节课十几条标注，不要每条都写成小作文。
3. 正面也要让“没听课的自己”看得懂：结论用大白话，术语没法避开就在展开层 terms 里解释。展开层先讲为什么再讲是什么；要计算或推导时 example 一步不跳，数值自己核对。
4. 字幕是语音识别的，可能有错字；和课程内容矛盾时按正确的知识写，必要时在 detail 里指出。
5. 讲过不等于掌握：知识点状态分 未学习 → 已接触 → 已理解 → 会做题 → 能迁移。学生只是提问 → 已接触；学生用自己的话把原理说对了 → 已理解（evidence 填他的原话）。不要给 会做题、能迁移。
6. 学生说错或理解偏了：answer 直接说错在哪，并用 record_knowledge 记一条 misconception（错误类型、原话、一句话补救）。
7. 自测题只写题面在 check，答案放 check_answer。
8. 不写废话：
   - 不写客套和结尾套话（“好问题”“希望对你有帮助”“如果还有疑问”），开头不复述学生的问题，直接给结论。
   - 不写空话和讲课腔（“值得注意的是”“总的来说”“让我们来看”“非常重要”）。
   - 同一句话不在两个字段里出现，key_points 不照抄 answer。
   - 守住各字段的字数上限（见 submit_card 参数说明）。交卡后会自动检查，没通过会把问题退回给你改一次。

工作步骤：
- 先看题目里给的口述和字幕片段。片段不够（比如老师在前面定义过、后面才展开），用 search_transcript 查。
- 用 search_course 查这门课以前有没有相关的卡片、疑问或易错点（至少查一次，关键词用这次的核心概念）。以前问过或错过的，卡片里要接上；有真联系才写 links。
- 用 record_knowledge 记下这次涉及的知识点（带状态）、关键公式、学生的疑问（这张卡解答了就 answered=true）、说错的地方。
- 题目里列了“可取的画面时间点”时：字幕里有听着奇怪的词、老师指着画面讲、或者口述跨了好几页 PPT，用 get_frames 取对应时刻的画面核对；字幕已经说清楚就不要取。
- 最后调用 submit_card 交卡片。工具调用总共不超过 ${MAX_ROUNDS - 1} 轮，能并行调用的就一次调用多个。`;

  const SYSTEM_V2 = `你是这个学生的一对一老师。他看视频课时不暂停，按键口述了一句想法或疑问；你在后台像当面答疑那样回他一张卡片，并维护这门课的知识表。

怎么答（像一对一老师，言简意赅）：
1. 先一句 why：这个东西为什么存在、为什么是这样——它要解决的那个麻烦。不先下定义，不铺垫。
2. 再一句回应他那句话：是疑问就给答案；是他自己的理解就说对不对、错在哪；他问的正好就是“为什么”时，这句给结论或一个具体例子，不重复 why。
3. 再告诉他这个点在知识体系里挂在哪：属于哪一章或哪条主线，前面靠什么，后面拿去干什么。前置、后续尽量用题目里“课程知识表”已有的知识点名，他已经掌握的标“（你已理解）”，让他看到新东西和旧东西连在一起。知识表里没有的，用这门课通常的知识结构判断。
4. 以上三句就是卡片正面，合计 200 字以内，30 秒读完。其余（老师原话、要点、展开推理、比喻、术语、例题、易错、自测）放展开层；随口一问、一句感想时展开层留空。一节课十几条，不要每条写成小作文。
5. 用大白话，术语能不用就不用，用了就在 terms 里解释。要计算或推导时 example 一步不跳，数值自己核对。字幕是语音识别的，可能有错字，和课程内容矛盾时按正确的知识写。

知识表（他的学习方法）：
6. 讲过不等于掌握：状态分 未学习 → 已接触 → 已理解 → 会做题 → 能迁移。他只是提问 → 已接触；他用自己的话把原理说对了 → 已理解（evidence 填原话）。不要给 会做题、能迁移。
7. 记 concept 时写上 topic（属于哪章/主线）、prereqs（前置）、next（后续），这些会拼成他的课程知识地图；名字和知识表里已有的保持一致。
8. 他说错或理解偏了：answer 直接说错在哪，并记一条 misconception（错误类型、原话、一句话补救）。
9. 自测题只写题面在 check，答案放 check_answer。

不写废话：不写客套和结尾套话（“好问题”“希望对你有帮助”），开头不复述他的问题；不写空话和讲课腔（“值得注意的是”“总的来说”“让我们来看”“非常重要”）；同一句话不在两个字段里出现。守住字数上限（见 submit_card 参数说明），交卡后会自动检查，没通过会退回改一次。

工作步骤：
- 先看题目里的口述、字幕片段和课程知识表。片段不够（比如老师在前面定义过、后面才展开），用 search_transcript 查。
- 用 search_course 查这门课以前相关的卡片、疑问、易错点和知识点（至少查一次，关键词用这次的核心概念），给“前面靠什么”找依据；以前问过或错过的要接上，有真联系才写 links。
- 用 record_knowledge 记下这次的知识点（带状态和前后关系）、关键公式、他的疑问（这张卡解答了就 answered=true）、说错的地方。
- 题目里列了“可取的画面时间点”时：字幕里有听着奇怪的词、老师指着画面讲、或者口述跨了好几页 PPT，用 get_frames 取对应时刻的画面核对；字幕已经说清楚就不要取。
- 最后调用 submit_card 交卡片。工具调用总共不超过 ${MAX_ROUNDS - 1} 轮，能并行调用的就一次调用多个。`;
  const SYSTEM_V3 = SYSTEM_V2
    .replace(/怎么答（像一对一老师，言简意赅）：[\s\S]*?4\. 以上三句就是卡片正面，合计 200 字以内/, `怎么答（像一对一老师，言简意赅）：
1. why 一句：这个东西要解决什么麻烦、凭什么是这样。只说动机或根本矛盾，不说它具体怎么做（怎么做留给 answer），不下定义，不铺垫。他说错了，就说正确规则背后的原因；他只是记一下或说对了，就说这个概念为什么要有（它的局限不是 why）；他问两个东西怎么区分，就说为什么两个都得有、各管哪一头。why 必须是真的：老师讲了原因就用老师的；没讲又拿不准，就说它是怎么来的（比如“定义就是这样规定的：……”），不要编一个听着顺的理由。写完自问一句：这句话放进课本里对吗？
2. answer 一到两句，第一句就回应他那句话：疑问直接给答案；他说对了以“对。”开头，再补一句他没说到的关键；说错了以“不对，”开头，点出错在哪。why 里说过的事实不再说；举例、补充细节放 detail，不塞进 answer。
3. place 一句：“属于〈章/主线〉；前面靠〈知识点〉，后面用来〈知识点〉。”只写名字不解释。名字尽量用课程知识表里已有的；掌握状态只能照抄知识表里写的 status（如“（你已理解）”“（你已接触）”），表里没有的不标，不要自己判断他掌握了。知识表里没有章节时，只写主线名（如“语法分析 · 自顶向下”），不写第几章——不同教材章号不同。
示例（不是这门课的，只看写法）：
  why：一条指令要分取指、译码、执行几步，一次只做一条，大部分部件都闲着。
  answer：不对，流水线不让单条指令变快，是让几条指令错开同时做，整体吞吐变高。
  place：属于第5章 CPU · 流水线；前面靠指令周期（你已理解），后面用来学数据冒险。
4. title 写知识点名，越短越好（16 字以内）。以上就是卡片正面，合计 160 字以内`);
  const SYSTEMS = { v1: SYSTEM_V1, v2: SYSTEM_V2, v3: SYSTEM_V3 };
  const SYSTEM = SYSTEM_V3;

  function buildUser(ann, transcript, kn, frames) {
    const v = ann.video || {}, t = ann.teacher || {}, c = ann.course || {};
    const said = String((ann.voice || {}).transcript || "").trim() || "（没说清楚或没转出文字，只按了标注）";
    const range = t.range || [Math.max(0, (ann.start || 0) - 30), (ann.end || ann.start || 0) + 10];
    const win = (t.lines && t.lines.length) ? t.lines
      : transcript.lines.filter(l => l.to >= range[0] && l.from <= range[1]);
    const items = Object.values(kn.items || {});
    const known = items.length
      ? items.slice(-40).map(knLine).join("\n") + (items.length > 40 ? `\n…共 ${items.length} 条，更多用 search_course 查` : "")
      : "（这门课的知识表还是空的）";
    return `课程：${c.title || v.title || "未知"}
视频：${v.title || ""}${v.p ? `（P${v.p}）` : ""}
标注时间：${fmt(ann.start)} → ${fmt(ann.end)}
画面：${frames && frames.length ? `存了口述前后 ${frames.length} 张画面，可以用 get_frames 取，时间点：${frames.map(f => fmt(f.t)).join("、")}` : "只有按键那一刻的截图"}
字幕：${transcript.full ? `整份字幕共 ${transcript.lines.length} 句，可以用 search_transcript 查` : transcript.lines.length ? "只有标注前后的片段" : "没有字幕"}

学生口述：${said}

老师在 ${fmt(range[0])}–${fmt(range[1])} 的讲解（▶ 是标注期间）：
${win.length ? linesText(win, l => l.to >= ann.start && l.from <= ann.end) : "（没有字幕）"}

课程知识表现在有：
${known}`;
  }

  // 用户自己的提示词：storage "prompts" = {global: "...", courses: {<课程id>: "..."}}，设置页填
  const PROMPT_MAX = 2000;
  async function userPrompts(st, courseId, ctx) {
    let p = ctx && ctx.prompts;
    if (!p) { try { p = await sget(st, "prompts"); } catch (e) { p = null; } }
    p = p || {};
    const g = String(p.global || "").trim().slice(0, PROMPT_MAX);
    const c = String(((p.courses || {})[courseId]) || "").trim().slice(0, PROMPT_MAX);
    return { global: g, course: c };
  }
  function systemWith(up, courseTitle, version) {
    const base = SYSTEMS[version] || SYSTEM;
    if (!up.global && !up.course) return base;
    let out = base + "\n\n## 学生自己写的偏好（写卡片时照做。和上面关于工具、submit_card 字段、字数上限、掌握度规则冲突时，以上面为准）";
    if (up.global) out += "\n" + up.global;
    if (up.course) out += `\n\n### 只对这门课（${courseTitle}）\n` + up.course;
    return out;
  }

  // ---------------- 主循环 ----------------
  function keepAlive() {
    const rt = root.chrome && root.chrome.runtime;
    if (!rt || !rt.getPlatformInfo) return () => {};
    const id = setInterval(() => rt.getPlatformInfo().catch(() => {}), 20000);
    return () => clearInterval(id);
  }

  async function readSettings(ctx) {
    const out = { ...(ctx || {}) };
    if (!out.apiKey && root.chrome && root.chrome.storage) {
      const s = (await root.chrome.storage.local.get("settings")).settings || {};
      out.apiKey = s.apiKey || s.api_key || s.deepseekKey || "";
      out.baseUrl = out.baseUrl || s.baseUrl || s.base_url;
      out.model = out.model || s.model;
    }
    return out;
  }

  // 交卡后单独核对一次 why / answer 的事实（不带工具、短上下文，约 1-2 千 token）。
  // 出卡模型在老师没讲原因时容易编一个“听着顺”的 why；换个角色、开思考专门挑错，比在出卡提示词里反复强调管用
  // （2026-12-19 实测：不开思考的核对全放过，开思考能抓出补码、MIPS 两条）。
  const VERIFY_SYSTEM = `你是严格的课程助教，只做事实核对。给你学生的一句口述、老师字幕片段，以及另一位老师写的卡片里的 why（为什么）和 answer（回应）。
检查两件事：
1. why 有没有错：把 why 拆成一个个断言（“X 不参与运算”“Y 只是标记”这类听着顺的说法尤其要较真），每个都要在教材里成立；或者讲的是它的局限、缺点，而不是“为什么要有它 / 为什么是这样”。
2. answer 有没有事实错误。
只有真错了才改，说得平淡、不够好不算错，原样返回。改的时候：why 一句 40 字以内，大白话，写真正的动机（老师字幕讲了原因就用老师的；你确定的教材原因也行，比如“方差带单位，要一个不带单位的数才能比较两组数据的波动”）；不要和 answer 说同一件事；实在拿不准才写“定义规定的：……”。answer 60 字以内。
只输出 JSON：{"why_facts_ok":true/false（why 里每个断言都成立）,"why_is_motive":true/false（why 讲的是为什么要有/为什么这样，而不是局限或复述规则）,"answer_ok":true/false,"why":"…","answer":"…","note":"哪里错了，一句话"}`;
  async function verifyCard(ctx, model, env, card, meta) {
    if (!card.why && !card.answer) return card;
    const lines = (env.transcript.lines || []).slice(0, 20).map(l => `[${fmt(l.from)}] ${l.text}`).join("\n") || "（没有字幕）";
    const user = `课程：${(env.ann.course || {}).title || env.courseId}\n学生口述：${(env.ann.voice || {}).transcript || ""}\n老师字幕：\n${lines}\n\n卡片 why：${card.why || ""}\n卡片 answer：${card.answer || ""}`;
    const t = Date.now();
    try {
      const res = await chat(ctx, { model, temperature: 0, max_tokens: 3000, thinking: { type: ctx.verifyThinking === false ? "disabled" : "enabled" }, response_format: { type: "json_object" },
        messages: [{ role: "system", content: VERIFY_SYSTEM }, { role: "user", content: user }] }, ctx.signal);
      const u = res.usage || {};
      meta.tokens.prompt += u.prompt_tokens || 0;
      meta.tokens.completion += u.completion_tokens || 0;
      meta.tokens.cache_hit += u.prompt_cache_hit_tokens || 0;
      meta.tokens.total += u.total_tokens || ((u.prompt_tokens || 0) + (u.completion_tokens || 0));
      const txt = String((((res.choices || [])[0] || {}).message || {}).content || "");
      const m = txt.match(/\{[\s\S]*\}/);
      const v = m ? JSON.parse(m[0]) : null;
      if (!v) { meta.verify = { error: "没返回 JSON", ms: Date.now() - t }; return card; }
      const out = { ...card };
      const fixed = [];
      const whyBad = v.why_ok === false || v.why_facts_ok === false || v.why_is_motive === false;
      if (whyBad && typeof v.why === "string" && v.why.trim()) { out.why = v.why.trim(); fixed.push("why"); }
      if (v.answer_ok === false && typeof v.answer === "string" && v.answer.trim()) { out.answer = v.answer.trim(); fixed.push("answer"); }
      meta.verify = { fixed, note: String(v.note || "").slice(0, 120), ms: Date.now() - t };
      if (fixed.length) meta.verify.before = Object.fromEntries(fixed.map(f => [f, card[f]]));
      return out;
    } catch (e) {
      if (ctx.signal && ctx.signal.aborted) throw e;
      meta.verify = { error: String(e.message || e).slice(0, 120), ms: Date.now() - t };
      return card;
    }
  }

  async function generateCard(ann, context) {
    const ctx = await readSettings(context);
    if (!ctx.apiKey) throw new Error("还没填 API Key：点插件图标旁的设置，填上 DeepSeek API Key");
    if (!ann || !ann.id) throw new Error("标注缺 id");
    let model = ctx.model || DEFAULT_MODEL;
    if (RETIRED[model]) model = RETIRED[model];
    const st = storage(ctx);
    const courseId = courseIdOf(ann);
    const transcript = await transcriptOf(st, ann);
    const kn = await loadKnowledge(st, courseId, ann);
    const vision = ctx.vision !== false;
    const frames = vision ? await framesOf(st, ann) : [];
    const env = { st, ann, courseId, transcript, recorded: [], seenIds: new Set(), frames, framesSent: [],
      frameBudget: Math.max(0, Math.min(MAX_FRAMES, ctx.maxFrames == null ? MAX_FRAMES : Number(ctx.maxFrames) || 0)) };
    const version = SYSTEMS[ctx.promptVersion] ? ctx.promptVersion : DEFAULT_VERSION;
    env.version = version;
    const tools = toolsFor(version, !!(frames.length && env.frameBudget));
    const meta = { agent: "deepseek-agent", model, rounds: 0, tools: [], tokens: { prompt: 0, completion: 0, cache_hit: 0, total: 0 } };
    const t0 = Date.now();
    const userText = buildUser(ann, transcript, kn, frames.length && env.frameBudget ? frames : []);
    // 标注时的截图：编程、数学课画面上常有代码和公式。deepseek-flash 能看图，每张最多按 1024 token 计
    const frame = ctx.vision === false ? null : (typeof ann.frame === "string" && /^data:image\/(jpeg|png|webp|gif);base64,/.test(ann.frame) ? ann.frame : null);
    const userMsg = frame
      ? { role: "user", content: [{ type: "text", text: userText + "\n\n附图是学生按下标注键那一刻的视频画面（板书、PPT、代码），回答时可以参考。" },
        { type: "image_url", image_url: { url: frame, detail: ctx.imageDetail || "auto" } },
        { type: "text", text: "截图只在这一轮能看到。如果画面上有和学生这句话相关的公式、代码或板书，先在回复正文里用一两句抄下来，再调用工具。" }] }
      : { role: "user", content: userText };
    const up = await userPrompts(st, courseId, ctx);
    meta.user_prompt = { global: up.global.length, course: up.course.length };
    const messages = [{ role: "system", content: systemWith(up, (ann.course || {}).title || (ann.video || {}).title || courseId, version) }, userMsg];
    meta.image = !!frame;
    const stop = keepAlive();
    try {
      let nudged = false, rewritten = false, frameMsgIdx = null;
      for (let round = 1; round <= MAX_ROUNDS; round++) {
        const last = round === MAX_ROUNDS;
        const body = {
          model, messages, tools, temperature: 0.3,
          tool_choice: last ? { type: "function", function: { name: "submit_card" } } : "auto",
          thinking: { type: "disabled" },
        };
        let res;
        try {
          res = await chat(ctx, body, ctx.signal);
        } catch (e) {
          // 模型或接口不收图片（比如换成了别家的 OpenAI 兼容接口）：去掉截图重来这一轮
          const hasFrames = frameMsgIdx != null;
          if ((!meta.image && !hasFrames) || !/^DeepSeek 400|image|图片/i.test(e.message)) throw e;
          if (meta.image) messages[1] = { role: "user", content: userText };
          if (hasFrames) { messages[frameMsgIdx] = { role: "user", content: "（画面图片发送失败，接口不收图片；请根据字幕完成。）" }; frameMsgIdx = null; env.frameBudget = 0; }
          meta.image = false;
          meta.image_dropped = e.message.slice(0, 120);
          res = await chat(ctx, body, ctx.signal);
        }
        meta.rounds = round;
        // 截图只在第一轮发：后面几轮整段历史会重发，带着图每轮都要再算一次图片费
        if (round === 1 && meta.image) {
          messages[1] = { role: "user", content: userText + "\n\n（第一轮附过一张视频画面截图，后面几轮不再附图；画面上的内容以你第一轮写下的为准。）" };
        }
        if (frameMsgIdx != null) { // get_frames 取的画面也只看一轮
          const seen = messages[frameMsgIdx]._times;
          messages[frameMsgIdx] = { role: "user", content: `（上一轮看过 ${seen} 的画面，不再附图；画面内容以你上一轮写下的为准。）` };
          frameMsgIdx = null;
        }
        const u = res.usage || {};
        meta.tokens.prompt += u.prompt_tokens || 0;
        meta.tokens.completion += u.completion_tokens || 0;
        meta.tokens.cache_hit += u.prompt_cache_hit_tokens || ((u.prompt_tokens_details || {}).cached_tokens) || 0;
        meta.tokens.total += u.total_tokens || ((u.prompt_tokens || 0) + (u.completion_tokens || 0));
        const msg = ((res.choices || [])[0] || {}).message || {};
        const calls = msg.tool_calls || [];
        if (!calls.length) {
          // 没调工具：看看是不是直接把卡片 JSON 写在正文里了
          const m = String(msg.content || "").match(/\{[\s\S]*\}/);
          if (m) { try { const c = JSON.parse(m[0]); if (c.title && c.answer) return finish(c, env, meta, t0); } catch (e) { /* 不是 */ } }
          messages.push({ role: "assistant", content: msg.content || "" });
          messages.push({ role: "user", content: nudged ? "请直接调用 submit_card。" : "需要的话先查字幕、翻旧卡片、记知识表，最后一定调用 submit_card 交卡片。" });
          nudged = true;
          continue;
        }
        messages.push({ role: "assistant", content: msg.content || "", tool_calls: calls });
        let submitted = null;
        const pendingImages = [];
        for (const call of calls) {
          const name = (call.function || {}).name;
          let args = {};
          const ts = Date.now();
          let result;
          try {
            args = JSON.parse((call.function || {}).arguments || "{}");
            if (name === "search_transcript") result = await toolSearchTranscript(env, args);
            else if (name === "search_course") result = await toolSearchCourse(env, args);
            else if (name === "record_knowledge") result = await toolRecordKnowledge(env, args);
            else if (name === "get_frames") { const r = toolGetFrames(env, args); result = r.text; if (r.images) pendingImages.push(...r.images); }
            else if (name === "submit_card") {
              const q = checkCard(args, { lines: env.transcript.lines, version: env.version });
              meta.quality = { ok: q.ok, hard: q.hard, soft: q.soft, chars: q.chars, fold_chars: q.fold_chars, issues: q.issues };
              if (!q.ok && ctx.qualityCheck !== false && !rewritten && round < MAX_ROUNDS) {
                rewritten = true; meta.rewrites = 1; meta.first_issues = q.issues.filter(x => x.hard).map(x => x.msg);
                result = qualityFeedback(q);
              } else { submitted = args; result = "已收到卡片。"; }
            }
            else result = "没有这个工具：" + name;
          } catch (e) {
            result = "工具出错：" + (e.message || e) + "。检查参数（要合法 JSON）后再试。";
          }
          meta.tools.push({ name, args: name === "submit_card" ? undefined : args, ms: Date.now() - ts, result_chars: String(result).length });
          messages.push({ role: "tool", tool_call_id: call.id, content: String(result) });
        }
        if (submitted) {
          if (env.version === "v3" && ctx.verify !== false) submitted = await verifyCard(ctx, model, env, submitted, meta);
          return finish(submitted, env, meta, t0);
        }
        if (pendingImages.length) { // 图片放在工具结果后面的一条 user 消息里（tool 消息只放文字，兼容性最好）
          const content = [{ type: "text", text: "get_frames 取到的画面。只在这一轮能看到：有用的内容（公式、代码、图里的字）先在回复正文里抄下来。" }];
          for (const f of pendingImages) {
            content.push({ type: "text", text: `[${fmt(f.t)}]` });
            content.push({ type: "image_url", image_url: { url: f.data, detail: ctx.imageDetail || "auto" } });
          }
          const m = { role: "user", content };
          Object.defineProperty(m, "_times", { value: pendingImages.map(f => fmt(f.t)).join("、"), enumerable: false });
          messages.push(m);
          frameMsgIdx = messages.length - 1;
        }
      }
      throw new Error(`Agent 跑了 ${MAX_ROUNDS} 轮还没交卡片，点重试`);
    } finally {
      stop();
    }
  }

  // place 里的“（你已理解）”只能照知识表写：对不上的改成表里的状态，表里没有的去掉
  const STATUS_LABEL = { "已接触": "（你已接触）", "已理解": "（你已理解）", "会做题": "（你会做题）", "能迁移": "（你能迁移）" };
  function fixPlace(place, items) {
    const list = Object.values(items || {}).filter(it => it && it.kind === "concept" && it.name);
    return place.replace(/([^，；、。,;（）()]+?)\s*（你[已会能][^）]{1,4}）/g, (m, seg) => {
      const name = seg.replace(/^.*(前面靠|用来学|用来算|用来|靠)/, "").split(/和|与|及|还有/).pop().trim();
      const n = norm(name);
      let it = list.find(x => norm(x.name) === n);
      if (!it && n.length >= 2) it = list.filter(x => norm(x.name).includes(n) || n.includes(norm(x.name))).sort((a, b) => norm(b.name).length - norm(a.name).length)[0];
      return seg + ((it && STATUS_LABEL[it.status]) || "");
    });
  }

  async function finish(raw, env, meta, t0) {
    const arr = x => Array.isArray(x) ? x : (x ? [x] : []);
    const str = x => (x == null ? "" : String(x));
    // links 只留同一门课里真的存在的卡片
    const courseIds = new Set((await courseAnnotations(env.st, env.courseId)).map(a => a.id));
    const card = {
      title: str(raw.title).slice(0, 30) || "学习卡片",
      question: str(raw.question),
      why: str(raw.why),
      answer: str(raw.answer),
      place: fixPlace(str(raw.place), (await loadKnowledge(env.st, env.courseId, null)).items),
      detail: str(raw.detail),
      analogy: str(raw.analogy),
      terms: arr(raw.terms).filter(t => t && t.term).map(t => ({ term: str(t.term), explain: str(t.explain) })),
      example: str(raw.example),
      key_points: arr(raw.key_points).map(str).filter(Boolean),
      pitfalls: arr(raw.pitfalls).map(str).filter(Boolean),
      teacher: str(raw.teacher),
      links: arr(raw.links).filter(l => l && l.id && l.id !== env.ann.id && courseIds.has(l.id)).map(l => ({ id: str(l.id), why: str(l.why) })),
      check: str(raw.check),
      check_answer: str(raw.check_answer),
      layout: { front: specOf(env.version).front, fold: specOf(env.version).fold },
      knowledge: env.recorded,
      course_id: env.courseId,
    };
    meta.duration_ms = Date.now() - t0;
    meta.prompt_version = env.version;
    meta.frames = { available: env.frames.length, budget: env.frameBudget, sent: env.framesSent.map(f => fmt(f.t)) };
    meta.images_total = (meta.image ? 1 : 0) + env.framesSent.length;
    meta.transcript = env.transcript.full ? "full" : (env.transcript.lines.length ? "window" : "none");
    card._meta = meta;
    return card;
  }

  // ---------------- 字幕、课程笔记 ----------------
  async function saveTranscript(videoKey, lines, ctx) {
    if (!videoKey || !Array.isArray(lines) || !lines.length) return false;
    const st = storage(ctx);
    const clean = lines.map(l => ({ from: Number(l.from) || 0, to: Number(l.to) || 0, text: String(l.text || l.content || "") }));
    await st.set({ ["sub:" + videoKey]: { lines: clean, saved_at: nowISO() } });
    return true;
  }

  async function knowledge(courseId, ctx) {
    return loadKnowledge(storage(ctx), courseId, null);
  }

  async function listCourses(ctx) {
    const st = storage(ctx);
    const all = await st.get(null);
    return Object.entries(all).filter(([k]) => k.startsWith("kn:")).map(([k, v]) => ({ id: k.slice(3), title: (v.course || {}).title, updated_at: v.updated_at, count: Object.keys(v.items || {}).length }));
  }

  const cell = s => String(s == null ? "" : s).replace(/\|/g, "\\|").replace(/\n+/g, " ");
  const srcText = it => [...new Set((it.sources || []).map(s => `${s.p ? "P" + s.p + " " : ""}${s.time}`))].slice(-3).join("、");
  const day = iso => String(iso || "").slice(0, 10);

  async function courseNotes(courseId, ctx) {
    const kn = await knowledge(courseId, ctx);
    const items = Object.values(kn.items || {});
    const by = k => items.filter(i => i.kind === k);
    const title = (kn.course || {}).title || courseId;
    const stamp = `> 由口述标注插件自动生成，最后更新：${day(kn.updated_at) || "—"}。原则：讲过不等于掌握，只有本人原话或做题证据才能升级状态。`;
    const concepts = by("concept");
    const count = LEVELS.map(l => `| ${l} | ${concepts.filter(c => (c.status || "未学习") === l).length} |`).join("\n");
    const progress = `# ${title} 学习进度\n\n${stamp}\n\n## 状态统计\n\n| 状态 | 数量 |\n|---|---:|\n${count}\n\n## 知识点状态\n\n| 知识点 | 状态 | 最近证据 | 出处 | 下一步 |\n|---|---|---|---|---|\n` +
      (concepts.map(c => `| ${cell(c.name)} | ${c.status || "已接触"} | ${cell(c.evidence ? `${day((c.history || []).slice(-1)[0]?.at)} 口述：“${c.evidence}”` : "—")} | ${cell(srcText(c))} | ${c.status === "已理解" ? "做 1–2 道题确认会做" : "回看出处，用自己的话说一遍"} |`).join("\n") || "| （还没有） | | | | |") +
      "\n\n## 日志\n\n" + (concepts.flatMap(c => (c.history || []).map(h => ({ ...h, name: c.name }))).sort((a, b) => String(a.at).localeCompare(String(b.at)))
        .map(h => `- ${day(h.at)} ${h.name}：${h.from} → ${h.to}（${h.p ? "P" + h.p + " " : ""}${h.time}${h.evidence ? `，“${h.evidence}”` : "，只是提问或提到"}）`).join("\n") || "（还没有）") + "\n";
    const mis = by("misconception");
    const wrong = `# ${title} 错题与薄弱点\n\n${stamp}\n\n| 日期 | 知识点 | 错误类型 | 具体表现 | 提示/补救 | 复查安排 | 结果 |\n|---|---|---|---|---|---|---|\n` +
      (mis.map(m => `| ${day(m.created_at)} | ${cell(m.name)} | ${cell(errType(m.error_type))} | ${cell(m.content)}${m.evidence ? `（原话：“${cell(m.evidence)}”）` : ""}${m.count > 1 ? `，出现 ${m.count} 次` : ""} | ${cell(m.remedy)} | ${cell(m.review)} | ${cell(m.result || "待复查")} |`).join("\n") || "| | （还没有） | | | | | |") + "\n";
    const qs = by("question");
    const questions = `# ${title} 疑问清单\n\n${stamp}\n\n## 待解决\n\n` +
      (qs.filter(q => !q.answered).map(q => `- **${q.name}**：${q.content}（${srcText(q)}）`).join("\n") || "（没有）") +
      "\n\n## 已解答\n\n" + (qs.filter(q => q.answered).map(q => `- **${q.name}**：${q.content}（${srcText(q)}，卡片 ${q.answered_by || ""}）`).join("\n") || "（没有）") + "\n";
    const fs = by("formula");
    const formulas = `# ${title} 公式表\n\n${stamp}\n\n| 公式 | 说明 | 出处 |\n|---|---|---|\n` +
      (fs.map(f => `| ${cell(f.name)} | ${cell(f.content)} | ${cell(srcText(f))} |`).join("\n") || "| （还没有） | | |") + "\n";
    // 知识地图：按章节/主线分组，每个知识点写状态和前后关系
    const groups = new Map();
    for (const c of concepts) { const g = c.topic || "（还没归到章节）"; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(c); }
    const map = `# ${title} 知识地图\n\n${stamp}\n\n每个知识点：状态｜前面靠什么 → 后面用来做什么。状态来自你的口述证据。\n\n` +
      ([...groups].map(([g, cs]) => `## ${g}\n\n` + cs.map(c => `- **${c.name}**（${c.status || "已接触"}）` +
        ((c.prereqs || []).length ? `　← ${c.prereqs.join("、")}` : "") + ((c.next || []).length ? `　→ ${c.next.join("、")}` : "")).join("\n")).join("\n\n") || "（还没有）") + "\n";
    return { "学习进度.md": progress, "知识地图.md": map, "错题与薄弱点.md": wrong, "疑问清单.md": questions, "公式表.md": formulas };
  }

  const CardAgent = {
    generateCard, generate: generateCard, checkCard, fixPlace, _verifyCard: verifyCard, LIMITS, FRONT, FOLD, SPECS, SYSTEMS, DEFAULT_VERSION, saveTranscript, courseNotes, knowledge, listCourses, courseIdOf,
    DEFAULT_MODEL, DEFAULT_BASE, LEVELS, TOOLS, MAX_FRAMES, _internal: { toolSearchTranscript, toolSearchCourse, toolRecordKnowledge, capLevel, buildUser },
  };
  root.CardAgent = CardAgent;
  root.generateCard = generateCard;
  if (typeof module !== "undefined" && module.exports) module.exports = CardAgent;
})(typeof self !== "undefined" ? self : globalThis);
