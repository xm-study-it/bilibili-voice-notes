# 端到端测试

假B站页面 + 假 DeepSeek + CDP 模拟豆包组字，加载 `../extension` 跑真插件。

准备：
- `pip install playwright`；能加载未打包扩展的 Chrome（Chrome for Testing 或 Chromium，路径用环境变量 CHROME 指定，默认 /usr/bin/google-chrome）
- 测试视频（不进仓库）：放到 e2e/assets/v.webm，或设环境变量 VIDEO_FILE。用 ffmpeg 生成一个：`ffmpeg -f lavfi -i testsrc2=size=640x360:rate=15:duration=400 -f lavfi -i sine=duration=400 -c:v libvpx -b:v 100k -c:a libvorbis e2e/assets/v.webm`

跑法（在 /tmp 之类的别处目录里跑）：
`EXT=<仓库>/extension OUT=/tmp/r.jsonl DS_PORT=8811 python3 <仓库>/e2e/run.py <轮数> [场景名…]`，再 `python3 e2e/stats.py /tmp/r.jsonl`。
s_three_minutes 要 3 分钟，单独跑。多个进程并行时 DS_PORT 要不同。
