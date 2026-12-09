# 界面术语表（中文 / English）

一件事一个名字。界面文案、提示、文档、AI 的回答都用这里的叫法；第一个开源版带英文界面，英文列就是词汇表。

- 「现状」是 2026-11-13 在开发版里看到的；「建议」是还没定的（标 **待定**）。本文件不改界面文案。
- 英文尽量用剪辑软件里通行的叫法（Premiere、CapCut、DaVinci 的用户一看就懂）。

## 一、要定的撞名

| # | 现在 | 问题 | 建议 | English |
|---|---|---|---|---|
| 1 | 「画布」 | 编辑页的第三种看法叫画布。画幅菜单：首页已经叫「尺寸 自动」；编辑页顶栏的「9:16」芯片，悬停提示还写「画布 9:16」，菜单里「跟随素材…画布就是什么比例」（`src/web/components/CanvasMenu.tsx`） | **待定**：看法保留「画布」；画幅一律叫「尺寸」，编辑页那几句提示跟着改 | Canvas（view）/ Size |
| 2 | 「一镜到底」「自由探索」 | 首页做法下拉里叫「一镜到底」，进了编辑页对话栏叫「自由探索」，是同一种做法 | **已定**：两处都叫「一镜到底」，对面是「逐步确认」。发给 AI 的消息开头还是［自由探索］，见 `src/server/agent-prompt.ts` 的 `flowPrefix` | Step by step / All at once |
| 3 | 「包装」 | 既是工作台（包装台），又是编辑页左栏 ⋯ 里的一个面板（图表、卡片、素材画面） | **待定**：面板改叫「图文」或「画面元素」，「包装」只留给工作台 | Packaging（workbench）/ Graphics（panel） |
| 4 | 「配乐」 | 本机合成和在线生成（花积分）都叫配乐 | 都叫「配乐」，在来源上区分：「本机 · 免费」「在线 · 花积分」 | Music · On this Mac / Online |
| 5 | 「剪映草稿」 | 开源版界面和文档不点名 | 对外写「其他剪辑软件的工程文件」；内部代码和商业版照旧 | Project file for other editors |
| 6 | 「设置 › 分镜台」 | 分镜台已并进剪辑台，设置里还有它的一页 | 并进「剪辑台」那一页（导航的事归入口重排主线，这里只记） | — |

## 二、应用和工作台

| 中文 | English | 说明 |
|---|---|---|
| Letscut | Letscut | 应用名 |
| 剪辑台 | Editor | 时间线精修的那个工作台 |
| 工作台 | Workbench | 特定场景的工作台，可装卸的模块（不叫「快捷做法」） |
| 包装台 | Packaging | 给口播加画中画、图表、标题 |
| 多语言台 | Localize | 一条视频变多种语言 |
| 切片台 | Clips | 长视频按主题切短片 |
| 混剪台 | Remix | 一批素材批量出片 |
| 测试版 | Beta | 工作台卡片上的角标 |
| 在剪辑台打开 | Open in Editor | 工作台的结果送进剪辑台接着改 |
| 回到原工作台 | Back to <workbench> | 反方向 |

## 三、编辑页

| 中文 | English | 说明 |
|---|---|---|
| 看法 | View | 时间线 / 分镜 / 画布三选一 |
| 时间线 | Timeline | |
| 分镜 | Storyboard | 一镜一张图一句话 |
| 画布 | Canvas | 一直出东西，挑好的放进分镜和时间线 |
| 尺寸 | Size | 9:16、16:9、1:1…；不叫画幅、画布 |
| 场景风格 | Scene style | 口播、带货、Vlog… |
| 逐步确认 | Step by step | 先问清、给方向、出小样再批量 |
| 文稿 | Script | 左栏页签：按文字剪 |
| 素材 | Media | 左栏页签 |
| 音频 | Audio | 左栏页签 |
| 字幕 | Captions | 左栏页签，也是轨道名 |
| 转场 | Transitions | |
| 进度条 | Progress bar | 画面上的章节进度条 |
| 主画面 | Main video | 轨道 |
| 叠加 | Overlay | 轨道 |
| 文字 | Text | 轨道 |
| 人声 | Voice | 轨道 |
| 音乐 | Music | 轨道 |
| 音效 | Sound effects | 轨道 |
| 播放头 | Playhead | |
| 吸附 | Snapping | |
| 分割 | Split | |
| 停用 | Disable | 片段留在时间线上但不出声、不出画 |
| 锁定 | Lock | 轨道 |
| 属性 | Inspector | 右边那一栏 |
| 画布背景 | Background | 画面没盖住的地方（黑、白、自选、模糊） |
| 命令 | Command menu | ⌘K |
| 撤销 / 重做 | Undo / Redo | |
| 资产 | Assets | 跨项目的我的素材 |

## 四、AI 与生成

| 中文 | English | 说明 |
|---|---|---|
| AI 剪辑（对话栏） | AI chat | 编辑页左边 |
| AI 搭档 | AI partner | 设置：用 Codex 还是 Claude Code |
| 生成 | Generate | AI 生图、生视频 |
| 生成卡 | Generation card | 花钱前要点确认的那张卡 |
| 生成坞 | Generation dock | 右下角，排队和确认 |
| 换一版 | Reroll | 同一个提示词再来一版 |
| 版本条 | Versions | 一个结果的历次版本 |
| 小样 / 样片 | Preview / Sample | 批量之前先出的几秒或几条 |
| 批量生成 | Batch | |
| 积分 | Credits | 平台计费单位 |
| 花费上限 | Spending limit | |
| 请到 Letscut 窗口里确认 | Confirm in the Letscut window | 花钱只在窗口里点（文案以 `src/web/ui/pay.ts` 为准） |
| 体检 | Check | 导出前的自动检查 |
| 改动卡 | Change review | AI 一轮改了哪些地方 |
| 项目备忘 | Project notes | AI 记下的偏好（之后并进「AI 记住的」） |
| 错题本 | Mistake log | 用户同意后记下的「别再这样」 |
| 品牌事实 | Brand facts | logo、品牌色、名字的写法 |

## 五、声音

| 中文 | English | 说明 |
|---|---|---|
| 配音 | Voiceover | 动作和结果都叫这个 |
| 配音中心 | Voices | 现在在「设置 › 配音」 |
| 声音库 | Voice library | |
| 我的录音 | My recordings | |
| 复刻声音 | Clone a voice | |
| 读音表 | Pronunciations | 一份，项目级 |
| 试听 | Preview | |
| 配乐 | Music | 见撞名第 4 条 |
| 音效 | Sound effects | |

## 六、设置与外观

| 中文 | English | 说明 |
|---|---|---|
| 设置 | Settings | ⌘, |
| 通用 / 工作台 | General / Workbenches | 设置左栏的两组 |
| 外观 | Appearance | |
| 主题 | Theme | 暗房 / 纸面 / 跟随系统 |
| 暗房 | Dark | 英文不直译 |
| 纸面 | Light | 英文不直译 |
| 跟随系统 | System | |
| 主题色 | Accent color | 待定的新设置：各工作台各自的颜色 / 全部统一 |
| 导出与剪映 | Export | 见撞名第 5 条 |
| 云端生成 | Cloud generation | |
| 本机能力 | On this Mac | |
| Skills 与插件 | Skills & plugins | |
| 清理空间 | Storage | |
| 快捷键 | Shortcuts | |

## 七、后台任务的状态

所有工作台、坞站、步骤条一个说法（底座的任务运行器 `src/server/base/tasks`；前端组件 `TaskLine`）。

| 状态 | 中文 | English | 说明 |
|---|---|---|---|
| 排队 | 排队中 · 第 N 个 | Queued · #N | |
| 在做 | 正在做（有具体的就写具体的：正在识别） | Working | 有百分比就跟在后面 |
| 正在停 | 正在停止 | Stopping | |
| 做好了 | 做好了 | Done | 多数地方不显示，直接出结果 |
| 出错 | 没做成：原因 | Didn't work: … | 花钱的加「· 没扣费」或「· 已扣 N 积分」；按钮「重试 / Retry」 |
| 停了 | 已停止 | Stopped | 用户自己停的；按钮「重新开始 / Start over」 |
| 中断了 | **上次没做完** | **Didn't finish last time** | 应用关了、崩了，做到一半；按钮「重试 / Retry」。统一用这一句（切片台 d815076 已经这么写；底座方案 interrupt 一条是「上次没做完，可以重试」）。替换现在的「已中断，可重试」（多语言台）、「上次运行中断，可重试」、「被打断」（照片说话） |
| 停止（按钮） | 停止 | Stop | 排队中和在做的都叫「停止」，不叫「取消」 |
