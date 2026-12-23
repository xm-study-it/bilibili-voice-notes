// 设置页、播放器、侧栏和后台共用物理键位。Option + 数字时 e.key 可能是特殊字符。
(() => {
  const IS_MAC = /Mac/.test(navigator.platform);
  const keys = {
    altRight: IS_MAC ? "右 Option" : "右 Alt",
    AltLeft: IS_MAC ? "左 Option" : "左 Alt",
    Backquote: "`（反引号）", Backslash: "反斜杠", F2: "F2", F4: "F4", F8: "F8", F9: "F9",
    ...Object.fromEntries("ANORUXZ".split("").map(x => ["Key" + x, x])),
    ctrlWin: "左 Ctrl+Win", off: "关闭快捷键",
  };
  const normalize = k => Object.hasOwn(keys, k) ? k : "altRight";
  const label = k => keys[normalize(k)];
  const defaults = [
    { label: "没听懂", text: "这里有点不懂，请用简单的话再讲一遍。" },
    { label: "举个例子", text: "请针对这里的内容举个具体例子。" },
    { label: "记重点", text: "这里是重点，请帮我总结一下。" },
  ];
  const phrases = settings => defaults.map((item, i) => {
    const saved = settings?.quickPhrases?.[i];
    return { label: String(saved?.label || "").trim().slice(0, 5) || item.label,
      text: String(saved?.text || "").trim().slice(0, 150) || item.text };
  });

  // 一次完整的按下和松开才算口述。数字键先触发标记，松开主键时不再开麦。
  function bind({ trigger, active, begin, cancel, speak, mark, ime }) {
    let held = false, used = false, other = false;
    const swallowed = new Set(), modifiers = new Set();
    function reset() {
      held = used = other = false;
      swallowed.clear();
      modifiers.clear();
      cancel();
    }
    function consume(e) { e.preventDefault(); e.stopImmediatePropagation(); }
    function handle(e) {
      const down = e.type === "keydown", code = e.code, tk = trigger();
      if (swallowed.has(code)) {
        if (!down) swallowed.delete(code);
        consume(e);
        return;
      }
      if (tk === "off" || e.isComposing || !active(e)) {
        if (held || modifiers.size) reset();
        return;
      }
      const pair = tk === "ctrlWin";
      const primary = pair ? ["ControlLeft", "MetaLeft"].includes(code) : code === (tk === "altRight" ? "AltRight" : tk);
      if (primary) {
        if (pair) {
          if (down) {
            modifiers.add(code);
            if (modifiers.size < 2) return;
          } else modifiers.delete(code);
        }
        const alt = code === "AltRight" || code === "AltLeft";
        if (down) {
          if (held) { if (!alt && !pair) consume(e); return; }
          if (e.repeat || e.shiftKey || (!alt && e.altKey) ||
              (!pair && (e.metaKey || (e.ctrlKey && !(code === "AltRight" && !IS_MAC))))) return;
          held = true;
          used = other = false;
          if (!alt && !pair) consume(e);
          begin();
        } else if (held) {
          held = false;
          if (!alt && !pair) consume(e);
          if (used || other) cancel(); else speak();
        }
        return;
      }
      if (!down || !held) return;
      const digit = /^(?:Digit|Numpad)([123])$/.exec(code);
      if (digit && !other && !e.shiftKey && (pair || !e.metaKey) &&
          (pair || !e.ctrlKey || (tk === "altRight" && !IS_MAC))) {
        consume(e);
        swallowed.add(code);
        if (!e.repeat && !used) {
          used = true;
          mark(Number(digit[1]) - 1);
          cancel();
        }
        return;
      }
      if (tk === "altRight" && ((code === "Space" && ime()) || (!IS_MAC && code === "ControlLeft"))) return;
      other = true;
      cancel();
    }
    window.addEventListener("keydown", handle, true);
    window.addEventListener("keyup", handle, true);
    window.addEventListener("blur", reset);
    window.addEventListener("pagehide", reset);
    return reset;
  }
  const K = globalThis.VAKey = { IS_MAC, keys, normalize, label, phrases, bind,
    triggerKey: "altRight", current: label("altRight") };
  if (typeof document === "undefined" || location.protocol !== "chrome-extension:") return;
  K.apply = (root = document) => root.querySelectorAll("[data-key]").forEach(el => { el.textContent = K.current; });
  const set = s => {
    K.triggerKey = normalize(s?.triggerKey);
    K.current = label(K.triggerKey);
    K.apply();
  };
  K.ready = chrome.storage.local.get("settings").then(r => set(r.settings)).catch(() => {});
  chrome.storage.onChanged.addListener(ch => { if (ch.settings) set(ch.settings.newValue); });
})();
