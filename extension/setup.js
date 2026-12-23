document.getElementById("go").onclick = async () => {
  const msg = document.getElementById("msg");
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach(t => t.stop());
    msg.textContent = "✅ 已授权。回到B站视频页，点「开始说话」。";
  } catch (e) {
    msg.textContent = "❌ 没拿到麦克风（" + e.name + "）。可返回视频直接打字，也可以在地址栏的网站设置里允许麦克风。";
  }
};

document.getElementById("back").onclick = () => window.close();
