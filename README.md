# 口述标注

一款面向 B 站视频课的浏览器插件。边听课边说出疑问，插件记录当时的时间、截图和字幕，后台整理学习卡片，尽量保持学习思路连续。

## 演示

[![点击观看口述标注演示视频](docs/demo/演示视频封面.jpg)](docs/demo/口述标注演示.mp4)

[观看演示视频（约 63 秒）](docs/demo/口述标注演示.mp4)。视频为早期演示画面，当前界面以插件为准。

### 口述待命

在视频页右上角看到待命面板后，按口述键说出想法。

<img src="docs/demo/口述待命.png" alt="视频页口述待命面板" width="362">

### 查看学习卡片

点击「看详情」查看口述和卡片，展开后可查看解释、比喻和自测。

<img src="docs/demo/学习卡片侧栏.png" alt="侧栏中的口述和学习卡片" width="541">

### 首次使用

选择输入方式、检查口述键，按需填写 DeepSeek API Key。

<img src="docs/图/02-首次使用引导-mac.png" alt="首次使用检查页" width="700">


## 功能

- **口述标注**　使用语音输入法、Chrome 语音识别或手动打字记录想法。
- **连续听课**　口述和打字时自动暂停，结束后恢复原来的播放状态。
- **学习卡片**　结合口述、截图和可用字幕生成卡片，展开查看讲解和自测题。
- **宽屏双栏**　点击 B 站宽屏后，在左侧看视频、右侧查看详情，可拖动调整宽度。
- **课程知识表**　汇总知识点、疑问和学习状态，点击时间定位视频。
- **导出与备份**　导出学习项目、Anki 卡片或完整备份，供课后继续学习。

## 快速开始

支持 Chrome、Edge。当前通过手动加载安装。Mac 已由作者日常使用，Windows 适配仍需真机验证。

1. 下载[仓库 ZIP](https://github.com/xm-study-it/bilibili-voice-notes/archive/refs/heads/main.zip)，解压到固定文件夹。
2. 打开浏览器扩展管理页，开启开发者模式，选择「加载已解压的扩展程序」，选中解压后的 `extension` 文件夹。
3. 默认使用 Chrome 语音识别，无需安装豆包。也可选语音输入法或打字。
4. 如需 AI 卡片，在首次使用页填写自己的 DeepSeek API Key。未填写时也能记录标注。
5. 在浏览器里登录 B 站，打开视频课，点击右上角「点此口述」或按口述键试一条。Mac 默认右 Option，Windows 默认右 Alt。

图文步骤见[安装说明](docs/安装说明.md)，快捷键和导出方法见[使用说明](docs/使用说明.md)。

### 用豆包工作协助安装

在豆包工作模式中选择本地电脑，将 [SKILL.md 安装说明](doubao-setup/SKILL.md) 交给它，并输入「请按这份说明协助我安装和配置口述标注」。需要点击、授权或填写密钥时由用户自行完成。

## 数据与费用

标注、截图、录音和知识表保存在浏览器本地。生成卡片时，口述、相关字幕和截图会发送到你配置的模型接口。使用 B 站字幕需要浏览器登录状态，且视频需提供可用字幕。

API 调用可能产生费用，取决于所选模型、用量和服务商价格。请查看 [DeepSeek 官方价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)。备份不包含 API Key。

## 已知限制

- 支持 B 站视频、列表和番剧播放页；番剧页不读取字幕。
- Chrome 语音识别需要浏览器支持，可能使用在线服务。
- 宽屏双栏需要足够的窗口宽度。
- 插件还未上架浏览器扩展商店。

## 开发

插件使用原生 JavaScript，无需构建。修改 `extension/` 后，在扩展管理页刷新插件即可。

```bash
# Node.js 18+，运行单元测试
for test_file in test/*_test.mjs; do node "$test_file" || break; done
```

端到端测试需要额外准备浏览器、Playwright 和测试视频，见[测试说明](e2e/README.md)。卡片生成流程见[卡片 Agent 说明](docs/卡片Agent说明.md)。

欢迎通过 [Issues](https://github.com/xm-study-it/bilibili-voice-notes/issues) 反馈问题，或阅读[贡献指南](CONTRIBUTING.md)提交改进。

## 许可证

[MIT](LICENSE)
