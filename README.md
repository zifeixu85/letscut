# Letscut

[中文](#中文) · [English](#english)

## 中文

Letscut 是一个本地优先、用对话来剪视频的桌面剪辑台：你和 AI 搭档说要怎么剪，它的每一步都落在你看得见、改得了、能撤销的时间线上。AI 用的是你电脑上自己登录的 Codex 或 Claude Code。

AI 生图、生视频、云端配音和音乐生成服务仍在测试，需要连接云端平台，暂不对公众开放，请先使用本机剪辑功能。

![Letscut 时间线](docs/images/letscut-editor.png)

![Letscut 首页](docs/images/letscut-home.png)

**下载**：在 [Releases](../../releases) 下载 `.dmg`（Apple 芯片的 Mac，macOS 13.3 或更新）。这是预览版，没有经过 Apple 公证，第一次打开要多走一步：
1. 打开 `.dmg`，把 Letscut 拖进「应用程序」。
2. 打开它，macOS 会提示无法验证开发者，点「完成」。
3. 打开「系统设置 › 隐私与安全性」，在页面下方找到 Letscut，点「仍要打开」，输入电脑密码确认。以后可以直接打开。
4. 打开后选 AI 搭档：电脑上已经登录的 Codex 或 Claude Code。

**这里有**：
- 剪辑台本体：对话剪辑、文稿剪辑、口播精修、字幕、配乐和音效、配音中心、分镜、画布、导出；
- 给 Codex、Claude Code 用的 MCP 工具和插件。

**这里没有**：
- 面向具体场景的工作台；
- 云端账号和积分。

**支持的系统**：
- 现在：Apple 芯片的 macOS 13.3 或更新。
- 正在做：Windows x64。
- Intel Mac 这一版不做。

**怎么跑、怎么提改动**：见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 每笔提交都要带 `Signed-off-by`（DCO）：`git commit -s`。
- 改动请 fork 后提 PR，一个 PR 只做一件事。
- 安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要开公开 issue。

**许可证**：[Apache-2.0](LICENSE)。名字和图标不随许可证授权，见 [NOTICE](NOTICE)。

## English

Letscut is a local-first desktop video editor you drive by talking: you tell an AI partner how to cut, and every step it takes lands on a timeline you can see, change and undo. The AI is the Codex or Claude Code you are signed in to on your own computer.

AI image and video generation, cloud voice-over, and music generation require a connection to the cloud platform and are still in testing and unavailable to the public, so please use the local editing features for now.

**Download**: get the `.dmg` from [Releases](../../releases) (Apple silicon, macOS 13.3 or later). This is a preview build and is not notarized by Apple, so the first start takes one more step:
1. Open the `.dmg` and drag Letscut into Applications.
2. Open it. macOS says it cannot verify the developer: click Done.
3. Open System Settings › Privacy & Security, find Letscut near the bottom, click Open Anyway and confirm with your password. After that it opens normally.
4. Pick your AI partner: the Codex or Claude Code you are already signed in to on this Mac.

**What is here**:
- The editor itself: chat editing, transcript editing, speech clean-up, captions, music and sound effects, voices, storyboard, canvas, export.
- MCP tools and plugins for Codex and Claude Code.

**What is not here**:
- Workbenches made for particular kinds of video.
- Cloud accounts and credits.

**Systems**:
- Now: macOS 13.3 or later on Apple silicon.
- In progress: Windows x64.
- Intel Macs: not in this version.

**Run it, send a change**: see [CONTRIBUTING.md](CONTRIBUTING.md).
- Every commit carries a `Signed-off-by` line (DCO): `git commit -s`.
- Fork and open a pull request, one change per pull request.
- Report security problems privately as [SECURITY.md](SECURITY.md) says, not in a public issue.

**License**: [Apache-2.0](LICENSE). The name and logo are not licensed with it, see [NOTICE](NOTICE).
