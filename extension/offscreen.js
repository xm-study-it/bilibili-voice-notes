// 实时转文字：Chrome 自带的语音识别。放在扩展自己的页面里跑，
// 用的是扩展已经拿到的麦克风权限（嵌在B站页面里的 iframe 会被当成B站去要权限，拿不到）。
const SPEECH_ERR = { network: "连不上语音识别服务（Chrome 要连 Google 的服务器）", "not-allowed": "没有麦克风权限",
  "service-not-allowed": "这个页面不让用语音识别", "no-speech": "没听到说话", "audio-capture": "麦克风被占用或没找到" };
function startSpeech(id) {
  const tell = msg => chrome.runtime.sendMessage({ target: "panel", id, ...msg }).catch(() => {});
  const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
  let finalText = "", error = null, active = true, sr = null;
  if (!SR) { error = "这个浏览器不支持实时转文字"; tell({ type: "live", final: "", interim: "", error }); }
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
      tell({ type: "live", final: finalText, interim });
    };
    sr.onerror = e => {
      if (e.error === "aborted" || e.error === "no-speech") return;
      error = SPEECH_ERR[e.error] || e.error;
      tell({ type: "live", final: finalText, interim: "", error });
    };
    sr.onend = () => { if (active) { try { sr.start(); } catch (_) {} } }; // 停顿久了会自己停，口述没结束就重开
    try { sr.start(); } catch (e) { error = String(e); }
  }
  return {
    stop: () => new Promise(resolve => {
      active = false;
      let done = false;
      const finish = () => { if (!done) { done = true; resolve({ text: finalText.trim(), error }); } };
      if (!sr) return finish();
      sr.onend = finish;
      try { sr.stop(); } catch (_) { finish(); }
      setTimeout(finish, 1500); // 等最后一句识别完
    }),
  };
}

// 录麦克风。权限要先在 setup.html 里授予一次（offscreen 页自己弹不出授权框）。
let rec = null; // { id, recorder, chunks, stream, startedAt }

async function start(id, speech = true) {
  if (rec) await stop();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      // 外放时视频声音会被麦克风收进去：打开回声消除和降噪
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (e) {
    return { error: e.name || String(e) };
  }
  const recorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
  const chunks = [];
  recorder.ondataavailable = e => e.data.size && chunks.push(e.data);
  recorder.start(1000);
  rec = { id, recorder, chunks, stream, startedAt: Date.now(), speech: speech ? startSpeech(id) : { stop: async () => ({ text: "", error: null }) } };
  return { ok: true };
}

function stop() {
  if (!rec) return Promise.resolve({ error: "not-recording" });
  const r = rec;
  rec = null;
  const textP = r.speech.stop();
  return new Promise(resolve => {
    r.recorder.onstop = async () => {
      r.stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(r.chunks, { type: "audio/webm" });
      const seconds = Math.round((Date.now() - r.startedAt) / 100) / 10;
      try {
        await audioDB.put(r.id, blob);
        const speech = await textP;
        resolve({ ok: true, id: r.id, seconds, bytes: blob.size, transcript: speech.text, speechError: speech.error });
      } catch (e) {
        resolve({ error: String(e), seconds });
      }
    };
    r.recorder.stop();
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== "offscreen") return;
  const job = msg.type === "start" ? start(msg.id, msg.speech)
    : msg.type === "stop" ? stop()
    : msg.type === "delete" ? audioDB.del(msg.id).then(() => ({ ok: true }))
    : Promise.resolve({ error: "unknown" });
  job.then(sendResponse, e => sendResponse({ error: String(e) }));
  return true;
});
