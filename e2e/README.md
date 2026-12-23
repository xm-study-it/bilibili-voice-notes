# 浏览器回归

从仓库根目录运行。测试加载真实扩展，使用临时浏览器配置、模拟 B 站、测试视频、模拟麦克风和本机模型替身。无需真实 API Key。不会验证真实语音识别准确率或服务商输出质量。

## 准备

需要 Python 3、Playwright、支持加载扩展的 Chrome for Testing 或 Chromium，以及 ffmpeg。CHROME 可指向已有浏览器可执行文件。也可在独立 Python 环境中准备浏览器。

```sh
python3 -m pip install playwright
python3 -m playwright install chromium
export CHROME="$(python3 -c 'from playwright.sync_api import sync_playwright
with sync_playwright() as p: print(p.chromium.executable_path)')"
mkdir -p e2e/assets
ffmpeg -n -f lavfi -i testsrc2=size=320x180:rate=5:duration=400 -c:v libvpx -deadline realtime -b:v 100k e2e/assets/v.webm
```

## 推荐回归集

```sh
npm run test:browser
```

11 个场景覆盖首次使用、输入法直接上屏、快捷标记、录音保存与取消、打字暂停恢复、两轮出卡、截图跳转、增量导出、备份恢复、截图迁移、连续截帧、密钥隔离、导出归类关闭和旧本机模式保护。一个场景可检查多项行为。结果追加到 results.jsonl。任何失败、未知场景或无效轮数都会返回非零退出码。

单独重跑可使用以下命令。

```sh
OUT=/tmp/regression.jsonl DS_PORT=18811 python3 e2e/run.py 1 s_model_isolation s_local_migration s_voice_and_type
python3 e2e/stats.py /tmp/regression.jsonl
```

VIDEO_FILE 可指定其他视频，EXT 可指定其他扩展目录。并行运行时请使用不同的 DS_PORT 和 OUT。省略场景名会运行历史全集，其中部分旧版流程仍待逐项迁移，不作为本次验证范围。三分钟用例需显式指定 s_three_minutes。
