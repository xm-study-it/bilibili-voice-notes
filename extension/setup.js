document.getElementById("go").onclick = async () => {
  const msg = document.getElementById("msg");
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach(t => t.stop());
    msg.textContent = "✅ 已授权。回到B站视频页，点击口述状态栏开始。";
  } catch (e) {
    msg.textContent = "❌ 没拿到麦克风（" + e.name + "）。可以在地址栏左边的图标里把麦克风改成允许，再点一次。";
  }
};
