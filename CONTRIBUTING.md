# 贡献指南

欢迎提交问题和改进建议。

## 反馈问题

在 [Issues](https://github.com/xm-study-it/bilibili-voice-notes/issues) 中说明操作系统、浏览器版本、插件版本、复现步骤和实际结果。截图请先遮挡个人信息，不要粘贴 API Key、录音或私人笔记。

## 提交改动

1. Fork 仓库，在独立分支上修改。
2. 在扩展管理页加载 `extension/`，用 B 站视频页验证相关功能。
3. 使用 Node.js 18+ 运行 `test/*_test.mjs` 中的相关测试。端到端测试准备见 [e2e/README.md](e2e/README.md)。
4. 提交 Pull Request，说明改动原因、验证方法和仍未验证的环境。

文档改动请同步检查相对链接和截图路径。Windows 尚缺真机验证，欢迎附上实际测试结果。
