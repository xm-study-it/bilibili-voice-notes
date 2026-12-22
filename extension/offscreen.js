// 实时转文字：Chrome 自带的语音识别。放在扩展自己的页面里跑，
// 用的是扩展已经拿到的麦克风权限（嵌在B站页面里的 iframe 会被当成B站去要权限，拿不到）。
const SPEECH_ERR = { network: "连不上语音识别服务（Chrome 要连 Google 的服务器）", "not-allowed": "没有麦克风权限",
  "service-not-allowed": "这个页面不让用语音识别", "no-speech": "没听到说话", "audio-capture": "麦克风被占用或没找到" };
function report(owner, msg) {
  chrome.runtime.sendMessage({ ...owner, ...msg, target: "background" }).catch(() => {});
}
function startSpeech(owner) {
  const tell = msg => report(owner, { ...msg, type: "speech-live" });
  const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
  let finalText = "", error = null, active = true, sr = null;
  if (!SR) { error = "这个浏览器不支持实时转文字"; tell({ final: "", interim: "", error }); }
  else {
    sr = new SR();
    sr.lang = "zh-CN"; sr.continuous = true; sr.interimResults = true;
    sr.onresult = e => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
      }
      error = null;
      tell({ final: finalText, interim });
    };
    sr.onerror = e => {
      if (e.error === "aborted" || e.error === "no-speech") return;
      error = SPEECH_ERR[e.error] || e.error;
      active = false;
      tell({ final: finalText, interim: "", error });
    };
    sr.onend = () => { if (active) { try { sr.start(); } catch (_) {} } }; // 停顿久了会自己停，口述没结束就重开
    try { sr.start(); } catch (e) {
      active = false; error = String(e);
      tell({ final: finalText, interim: "", error });
    }
  }
  function abort() {
    active = false;
    if (!sr) return;
    sr.onresult = sr.onerror = sr.onend = null;
    try { sr.abort(); } catch (_) {}
  }
  return {
    abort,
    stop: () => new Promise(resolve => {
      active = false;
      let timer;
      const finish = () => { clearTimeout(timer); resolve({ text: finalText.trim(), error }); };
      if (!sr) return finish();
      sr.onend = finish;
      timer = setTimeout(() => { abort(); finish(); }, 1500); // 等最后一句识别完
      try { sr.stop(); } catch (_) { abort(); finish(); }
    }),
  };
}

// 录麦克风。权限要先在 setup.html 里授予一次（offscreen 页自己弹不出授权框）。
// 页面正常在 180 秒收尾。即使页面被冻结、后台重启或消息丢失，录音页也会独立关麦。
const RECORD_LIMIT_MS = 190000;
let rec = null;

function releaseStream(stream) {
  stream?.getTracks().forEach(t => t.stop());
}

function discard(r, error, notify = false) {
  if (rec !== r) return;
  rec = null;
  clearTimeout(r.timer);
  r.speech?.abort();
  if (r.recorder) {
    r.recorder.ondataavailable = r.recorder.onerror = r.recorder.onstop = null;
    try { r.recorder.stop(); } catch (_) {}
  }
  releaseStream(r.stream);
  r.chunks.length = 0;
  r.cancelled({ error });
  if (notify) report(r.owner, { type: "rec-aborted", error });
}

function start({ id, tabId, documentId, speech = true }) {
  if (rec) return { error: "recording-busy" };
  // 在等待权限之前占位。取消只解除本次请求，迟到的媒体流由 openMic 关闭。
  const r = { owner: { id, tabId, documentId }, chunks: [] };
  rec = r;
  const cancelled = new Promise(resolve => { r.cancelled = resolve; });
  r.timer = setTimeout(() => discard(r, "recording-timeout", true), RECORD_LIMIT_MS);
  return Promise.race([openMic(r, speech), cancelled]);
}

async function openMic(r, speech) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (rec !== r) {
      releaseStream(stream);
      return { error: "cancelled" };
    }
    r.stream = stream;
    const recorder = r.recorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
    recorder.ondataavailable = e => { if (e.data.size) r.chunks.push(e.data); };
    recorder.onerror = () => discard(r, "recorder-error", true);
    recorder.onstop = () => discard(r, "recording-ended", true);
    recorder.start(1000);
    r.startedAt = Date.now();
    if (speech) r.speech = startSpeech(r.owner);
    return { ok: true, id: r.owner.id };
  } catch (e) {
    const error = e.name || String(e);
    discard(r, error);
    return { error };
  }
}

function stop(r) {
  const { id } = r.owner;
  if (!r.recorder) {
    discard(r, "cancelled");
    return { error: "not-recording" };
  }
  if (r.stopping) return { error: "not-recording" };
  r.stopping = true;
  const seconds = Math.round((Date.now() - r.startedAt) / 100) / 10;
  const speech = r.speech?.stop() ?? { text: "", error: null };
  clearTimeout(r.timer);
  r.timer = setTimeout(() => discard(r, "stop-timeout", true), 5000);
  // 即刻释放设备，录音机异步发出最后一块数据；只有显式保存才写入数据库。
  return new Promise(resolve => {
    r.cancelled = resolve;
    r.recorder.onstop = async () => {
      const { text, error } = await speech;
      if (rec !== r) return;
      clearTimeout(r.timer);
      rec = null;
      try {
        const blob = new Blob(r.chunks, { type: "audio/webm" });
        if (!blob.size) return resolve({ error: "empty-recording", seconds });
        await audioDB.put(id, blob);
        resolve({ ok: true, id, seconds, bytes: blob.size, transcript: text, speechError: error });
      } catch (e) {
        resolve({ error: String(e), seconds });
      }
    };
    try { r.recorder.stop(); } catch (e) { return discard(r, String(e)); }
    releaseStream(r.stream);
    r.stream = null;
  });
}

async function handleMessage(msg) {
  if (msg.type === "delete") {
    await audioDB.del(msg.id);
    return { ok: true };
  }
  if (msg.tabId == null) return { error: "invalid-session" };
  if (msg.type === "release-tab" || msg.type === "probe-tab") {
    const r = rec;
    if (r?.owner.tabId !== msg.tabId) return { ok: true };
    if (msg.type === "probe-tab") {
      const reply = await chrome.runtime.sendMessage({ ...r.owner, target: "background", type: "rec-probe" });
      if (reply?.alive) return { ok: true };
    }
    discard(r, "navigation", true);
    return { ok: true };
  }
  if (!msg.id) return { error: "invalid-session" };
  if (msg.type === "start") return start(msg);
  const owner = rec?.owner;
  if (!owner || owner.tabId !== msg.tabId || owner.documentId !== msg.documentId || owner.id !== msg.id) {
    return { error: "not-recording" };
  }
  if (msg.type === "stop") return stop(rec);
  if (msg.type === "cancel") {
    discard(rec, "cancelled");
    return { ok: true, id: msg.id };
  }
  return { error: "unknown" };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== "offscreen" || sender.tab) return;
  handleMessage(msg).then(sendResponse, e => sendResponse({ error: String(e) }));
  return true;
});
