# aicut-recorder

录屏工作台的原生录制器，只用 macOS 系统框架（ScreenCaptureKit、AVFoundation、VideoToolbox、CoreGraphics、IOKit），不下载任何东西。用法写在 `main.swift` 开头。

编译（打包时由 `scripts/prepare-resources.mjs` 做，补丁见 `docs/requests/recording.md`）：

```bash
xcrun swiftc -O -parse-as-library -target arm64-apple-macos14.0 native/aicut-recorder/*.swift -o bin/aicut-recorder
```

## 录出来的东西

一个文件夹，每条单独一个文件，都按同一个时钟：

| 文件 | 内容 |
|---|---|
| `screen.mov` | 屏幕或窗口，H.264，真鼠标藏掉；每 2 秒写一段，录到一半崩了也留得住 |
| `camera.mov` | 摄像头（选了才有） |
| `mic.m4a` | 麦克风（选了才有） |
| `events.jsonl` | 光标位置（约每秒 60 次，变了才记）、光标样式、点击、滚动、窗口移动；时间从第一帧屏幕算起 |
| `cursors/` | 每种光标样式一张图，`cursors.jsonl` 记热点和大小 |
| `meta.json` | 帧率、尺寸、录的区域、每条从时钟的哪一刻开始、有没有点击、怎么结束的；`screenFrames` 按 ScreenCaptureKit 的状态数屏幕帧（complete、idle…，从第一张完整帧算起）：文件里的缺口是画面没动（idle）还是根本没来帧，看它分得清 |

暂停的那段从每一条里都去掉，文件是连着的。

## 规矩

- 不写明录哪块屏（`--display`）或哪个窗口（`--window`）就不开录：开发时有过一次没写参数、整块屏被录下来的事。
- 只查权限不弹窗（`permissions`、`sources`）；要弹系统的权限询问只走 `request`，只在有人在界面上点了才调。
- 收到 SIGTERM / SIGINT 当作停止，把文件写完。
- 每段都有时长上限：`--max-seconds`（墙上时间，从开录算），不写是 4 小时，最多 24 小时；到了自己停下存好，`meta.json` 的 `ended` 是 `limit`。应用开录时带 4 小时，自测带几十秒。
- 停下的原因先到先得（stop、cancel、stdin 断了、录制源没了、退出信号、到上限），其余的不再等，进程马上退出。

## 自测

`selftest/` 开一个每帧换颜色的小窗口，只录这一个窗口 10 秒、60 帧：

```bash
node native/aicut-recorder/selftest/drive.mjs node_modules/electron/dist/Electron.app/Contents/MacOS/Electron <录制器> native/aicut-recorder/selftest/window.cjs
```

11-25 在 MacBook Pro（120 赫兹屏）上：10.26 秒录到 593 帧，约每秒 58 帧，时间戳没有超过 1.5 帧的空隙。要先给跑它的程序开「录屏」权限。
