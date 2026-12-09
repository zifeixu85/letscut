# 界面规范（2026-11-13 起）

一件事只有一种做法。新写界面前先看三样东西：

1. **样板页**：起前端后打开 `/ui/gallery/`（例如 `http://localhost:5441/ui/gallery/`，加 `?theme=light` 固定纸面）。所有共享控件的默认、悬停、焦点、按下、禁用、选中并排，亮暗两套。
2. **token**：`src/web/styles/tokens.css`。颜色、字号、圆角、时长只从这里取。
3. **共享层**：`src/web/ui/**`（新的共享控件和 hook）、`src/web/components/**`（已有的 Modal、State、TooltipLayer、MediaPreview、ContextMenu、WorkbenchShell）、`app.css` 里的基础类（`.btn`、`.seg`、`.tabs`、`.chip`、`.menu`、`.field`、`.switch`、`.spin`）。
4. **各步的样子**：工作台后面几步要有数据才看得到。`npx tsx scripts/dev-seed.mjs .aicut-dev/home-seed` 种一份切片台、混剪台、包装台都走到最后一步的样板数据（ffmpeg 现生成的测试图，识别结果、候选、方案是写好的，不调 AI、不花钱，只认 `.aicut-dev/` 和临时目录），用这个目录起开发后端，脚本最后打印每一步的地址。

这里没有的控件，先加到共享层、在样板页里摆出全部状态，再用。不在自己目录里另做一份。

界面上的叫法见 `docs/glossary.md`。

---

## 一、颜色

| 用途 | token | 规矩 |
|---|---|---|
| 主色 | `--accent`、`--accent-soft`（字和线）；`--accent-fill`、`--accent-fill-ink`（实心色块，白字） | 主按钮、选中、播放头、链接。同一屏只有一个主色。 |
| AI | `--ai`、`--ai-soft` | 只表示「AI 做的 / AI 在做」。别的东西不许用紫色。 |
| 成功 / 警告 / 危险 | `--ok`、`--warn`、`--danger`（`--danger-soft`） | 只表示状态。不拿来做装饰、不当工作台颜色。 |
| 中性 | `--bg`、`--bg-sunken`、`--surface(-2/-3)`、`--line(-strong)`、`--text(-2/-3)` | 其余一切。 |
| 轨道 | `--trk-*`、吸附线 `--snap` | 只在时间线上用。避开状态色和 AI 紫；吸附线是正文色。 |

- **深色或饱和色块上的字一律白色**，亮暗两套都要过 4.5:1（`tests/css-contrast.test.ts` 查所有成对的 `--X` / `--X-ink`）。
- **一个主色加中性色，最多一个小面积强调色**。不要整块整块地换颜色。
- 颜色混合：和中性色混用 `color-mix(in srgb, …)`；`in oklch` 和另一个有色相的颜色混会绕色相环，混出不相干的颜色。和 `transparent` 混用哪种都行。

### 主题色

工作台可以各用各的主题色，但要统一可配置：设置里给每个工作台选颜色，或者全部统一。

- **五个预设**（`src/web/ui/accent.ts`，颜色值在 `tokens.css` 最后）：橘（剪辑台）、钴蓝（包装台）、青（多语言台）、橄榄（切片台）、玫红（混剪台）。都避开 AI 紫和三个状态色的色相。
- **颜色只从一份配置来**：注册表 `src/workbenches/registry.ts` 的 `color` 是默认，设置 › 外观 › 主题色 可以「各工作台用各自的颜色」（每个还能单独换）或「全部统一」。页面上靠 `data-accent="<预设>"`：根节点由 `applyAccent` 标（剪辑台和首页的颜色），工作台外框 `WorkbenchShell` 自己标。工作台样式里不写颜色字面量、不改 `--accent` 系列。
- **两种用法两个 token**：
  - `--accent`（和 `--accent-soft`）：当字、细线、描边、播放头。亮色下就是实心色；暗色下亮一档，在深底上看得清。
  - `--accent-fill` + `--accent-fill-ink`：实心色块（主按钮、分段选中、开关打开、步骤条当前一步）。白字，亮暗都过 4.5:1。
  - `--accent-ink` 是旧的「压在 `--accent` 上的字」，暗色下是深色字。还在用它的：`visuals.css` 两处（S2 在改，空了再迁）、多语言台（S3 交付后迁）。迁完删掉。
- 悬停加深用 `color-mix(in srgb, var(--accent-fill) 88%, black)`，不要往白里混（白字会看不清）。
- 色点（设置左栏、工作台设置页标题）用 `AccentDot`。
- 现在的例外：多语言台 `localize.css` 在自己的范围里改了 `--accent`，tokens.css 末尾有一条临时规则让它的实心色跟着它自己走（S3 交付后一起迁）。

## 二、字号、圆角、间距

尺子按方向 A「机身」。新写的样式只从尺子上取值。

- 字号：`--fs-xs` 11、`--fs-sm` 12、`--fs-md` 13、`--fs-lg` 15、`--fs-xl` 20、`--fs-hero`。不写 px / rem；相对父级可以用 `em`。
- 字重三档：`--fw-regular` 400（正文）、`--fw-medium` 560（按钮、标签、小标题）、`--fw-bold` 700（标题）。logo 和首页大标题例外。
- 圆角四档：`--r-sm` 4（小标记、片段、分段里的按钮）、`--r-md` 6（按钮、输入框、菜单项）、`--r-lg` 10（卡片、面板、菜单）、`--r-xl` 14（弹窗、首页输入框）；胶囊 `999px`、圆 `50%`、`0` 不限。细条（进度条、轨道）用胶囊。
- 控件高四档：`--h-xs` 22（小标签）、`--h-sm` 26（小按钮、图标按钮）、`--h-md` 30（按钮、输入框、菜单项）、`--h-lg` 38（大按钮、步骤条）。
- 层次靠底色，不靠线：机身 `--bg-sunken` < 底 `--bg` < 面板 `--surface` < 浮起 `--surface-2` < 按下 `--surface-3`。线（`--line`）只留在面板里面。
- 阴影三档：`--hl`（面板、按钮顶上一条高光）、`--shadow-soft`（卡片）、`--shadow-pop`（菜单、弹窗这类浮起的一层）。
- 悬停亮一层、按下再亮一层，不位移（不用 `translateY`）。
- 灰掉的按钮只有一种灰法：`.btn` 灰着是灰底灰字（`--surface-3` / `--text-3`），不靠半透明；图标按钮这类没底色的才用半透明。
- 焦点框是主色 2px，不用 `*-soft` 的半透明色（`soft-outline` 规则）。
- 时长：`--dur-fast`、`--dur`，缓动 `--ease`。动画只动 `transform`、`opacity`；有 `prefers-reduced-motion` 时停掉循环动画。
- 画进画面里的插画（`src/web/scenes/scenes.css`）不受这些限制，它们是片子的内容，不是界面。

## 三、控件清单

| 控件 | 用什么 | 什么时候用 | 别这样 |
|---|---|---|---|
| 主按钮 | `.btn.primary` | 这一步最主要的一个动作 | 一屏两个主按钮；自己写一套 `wb-xx-btn` |
| 次按钮 | `.btn`、`.btn.ghost`、`.btn.sm/.lg` | 其余动作；取消、收起用 ghost | 按钮上写「确定」——写它做什么 |
| 危险 | `.btn.danger` | 删除、丢掉东西 | 拿红色表示「重要」 |
| 交给 AI | `.btn.ai` | 点了是 AI 去做 | 普通按钮用紫色 |
| 图标按钮 | `.icon-btn` | 工具栏 | 没有 `aria-label`（悬停提示从它来） |
| 选一 | `.seg`（`role="radiogroup"` + `role="radio"`；外框 30，`.sm` 26） | 2–4 个互斥选项：看法、主题、尺寸、筛选 | 用页签做选一；分段写成 `role="tab"` |
| 页签 | `.tabs` + `role="tab"` | 切换一块区域的内容（如 AI 音频「配乐 / 音效 / 配音」） | 自己画下划线；把页签画成分段 |
| 标签 | `.chip`（`.on` / `.ai` / `.ok` / `.warn`） | 可点的筛选、状态 | 新造 chip 类 |
| 菜单 | 下拉 `.menu`、右键和 ⋯ `ContextMenu`（`.ctx-menu`）+ `useLayer(…, { outside: true })` | 右键、⋯、下拉 | 自己处理 Esc 和点外面；图标涂主色（只有勾上的那项用主色）。两种菜单同一个样子：底 `--pop`，项高 30，名字 560 |
| 输入 | `.field`、`.switch` | 输入、开关 | 原生 `<select>` 的系统样式 |
| 对话框 | `Modal`（components） | 要用户填东西、看大块内容 | 自己写遮罩 |
| 确认 | `askConfirm()`（`src/web/ui/ConfirmDialog.tsx`） | 删除、覆盖、花钱前 | 浏览器原生 `confirm()` / `alert()` |
| 悬停提示 | `title="名称：一句说明"` + 页面里挂一个 `TooltipLayer` | 每个能点的东西 | 每个工作台一套 TipLayer |
| 步骤条 | `StepBar`（`src/web/ui/StepBar.tsx`） | 工作台的 1 → 5 步 | 各画各的 |
| 转圈 | `Spinner` / `.spin`（`sm`、`lg`） | 等几秒的东西 | 自己的 spinner |
| 骨架 | `Skeleton` | 列表、缩略图还没到 | 空白闪一下 |
| 空、出错、AI 在做 | `State`（`tone="error"` / `"ai"` / `"drop"`；整页只有这一件事时 `size="page"`：标题、文字栏、图标大一档，图标给 26） | 一块区域没有内容时；整页的：新项目第一屏、打不开的页面、没有内容的一整步 | `*-empty` 各写一套 |
| 预览 | `MediaPreview` | 素材悬停擦洗、点播 | 自己写 video 悬停 |

### 选中态只有四种

| 种类 | 样子 | 例子 |
|---|---|---|
| 选一 | 实心主色 + 白字 | `.seg button.on` |
| 页签 | 主色 2px 下划线 + 正文色加粗 | `.tabs button.on` |
| 列表 / 卡片 | 主色描边 + 浅主色底（共享的 `.ui-pick`）；没边框的列表行是浅主色底 + 左边一条主色（`.ui-pick-row`） | 画布背景、模板卡、对话里的选项、配乐风格、改动对比的行、AI 音乐的几首 |
| 开关类图标按钮 | 浅主色底 + 主色图标 | 吸附、`.icon-btn.on` |

**带字的选中和图标开关是两类，不要拿一个去套另一个**：

- **带字的选中**（小标签、选项、卡片、列表行，只要选中的东西上有字）：**正文色字** + 浅主色底 + 主色描边（`.chip.on`、`.ui-pick`；没边框的用 1px 主色内描边或左边一条主色）。字对它下面那层底要过 **4.5:1**。不能用主色写字：主色字压浅主色底亮色只有约 3.9:1（方案一）。
- **图标开关**（按钮上只有图标，开着 / 关着）：浅主色底 + **主色图标**。图标是非文字元素，对底要过 **3:1**（WCAG 1.4.11），主色图标压浅主色底约 3.9:1，够。按钮上一旦带了字，就按上一条。

紫色描边、浅灰底「抬起一层」都不算选中，亮色下几乎看不出来。

**AI 给的东西选中也用主色**。紫色只标来源：整块左边一条紫色细线 + 右上角「AI 给的」（共享的 `.ui-ai-made`，上面留一条放角标，不压住第一行）。用户自己挑的（比如配乐风格）不带这个标记。选中旁边的小标签（「正在用」）用 `.ui-pick-tag`：正文色压浅主色底——主色字压浅主色底亮色下只有 3.9:1，不够。选中的样子用涂紫色的写法会被 `ai-pick` 拦住。AI 的实心小色块（角标）用 `--ai-fill` + `--ai-fill-ink`（白字，亮暗都过 4.5:1）；`--ai` 只用来写字和画线，暗色下它太亮，压白字只有 2.6:1。状态色同理：出错提示、录制和计数角标这些实心块用 `--danger-fill` / `--ok-fill` / `--warn-fill` 和各自的 `-ink`（红、绿白字；琥珀是浅底深字，白字压不住琥珀），`--danger` / `--ok` / `--warn` 只写字画线。

## 四、弹层、请求、花钱

- **弹层栈**（`src/web/ui/layers.ts`）：`useLayer(open, onClose, ref, { modal, outside })`。Esc 只关最上面一层，这个键不再往下传；模态的一层开着时空格、S、Delete 不会落到时间线上，打开时焦点放进去、Tab 只在里面转、关掉后焦点回到打开它的按钮；`outside: true` 的一层点外面就关。没登记的旧弹层照旧，迁一处登记一处。
- **请求**（`src/web/ui/http.ts`）：`http(method, path, body)` 或 `httpClient("/api/wb/<id>")`。统一请求头、出错一律 `HttpError`（`message` 给人看、`code` 给程序分）、窗口门禁用同一句话、409 带服务端数据（`e.data`）、服务端没有这条路由时说「请更新」。工作台的错误类可以继承它。
- **花钱**（`src/web/ui/pay.ts`）：`useCanPay()` 判断这一页能不能点花钱的按钮；不能时只显示 `WINDOW_HINT`（「请到 Letscut 窗口里确认」），按钮不出现或禁用。全应用就这一句。

### 后台任务 `useJobs`（服务端是 `src/server/base/tasks`）

- `useJobs(topic, { kinds, onSettled })`（`src/web/ui/useJobs.ts`）：一个主题（项目 id，或工作台自己的 `clips:<sid>`）的任务。连上和每次重连后 GET 一次全量，之后靠推送，按 `rev` 留新的。返回 `list`、`active`、`latest(kind, ref?)`、`byRef(ref)`、`busy(kind?)`、`cancel(id)`、`retry(id)`。只关心一张卡的用 `useTask(topic, kind, ref?)`。
- 做完要重取页面数据的放 `onSettled`；做到一半就会写页面数据的，用 `useChanged(topic, reload)`（`src/web/ui/live.ts`，服务端发 `changed` 后生效）。**不再自己轮询**。
- 显示一律用 `TaskLine`（一行：名字、状态、进度条或转圈、停止 / 重试）；步骤条给每一步传 `task`。说法见 `docs/glossary.md` 第七节，在 `src/web/ui/tasks.ts` 的 `taskLook` 里，只有这一份。
- 失败和「上次没做完」的提示由 `useJobs` 全应用弹一次，页面不要自己弹。
- 连接：`src/web/ui/live.ts` 一条连接多个主题（服务端 `src/server/base/live.ts`）。编辑器的 `lib/store.ts` 也走它。「另一个窗口开着」只按 `setPresence` 算，只有编辑页调它；工作台页订项目主题看任务不算窗口。

## 五、类名

样式类是全局的。每个样式文件只定义带自己前缀的类，在自己的容器里使用共享类（`.wb-clips-card .btn`），不给共享类单独写规则。

| 目录 | 前缀 |
|---|---|
| `src/workbenches/<id>/` | `wb-<id>-`（根是 `.wb-<id>`） |
| `src/web/canvas/` | `cnv-` |
| `src/web/storyboard/` | `sbv-` |
| `src/web/generate/` | `gen-` |
| `src/web/voices/` | `vh-` |
| `src/web/skills/` | `sk-` |
| `src/web/transitions/` | `tx-` |
| `src/web/progressbar/` | `pb-` |
| `src/web/start/` | `hs-` |
| `src/web/timeline/` | `tl-` |
| `src/web/scenes/` | `sc-`、`sp-` |
| `src/web/styles/visuals.css` | `vz-`、`pv-`、`tp-` |
| 其余 | 见 `tests/css-lint.ts` 的 `PREFIXES` |
| 共享（不要前缀） | `app.css`、`components.css`、`src/web/ui/**` |

`@keyframes` 名字也是全局的，带上同样的前缀。新目录加样式文件时，在 `PREFIXES` 里登记一行，否则测试不过。

## 六、自动检查（棘轮）

`pnpm check` 里跑这些测试，不加依赖：

| 测试 | 查什么 |
|---|---|
| `tests/css-lint.test.ts` | 字号、字重、圆角、控件高（`control-height`）、颜色用 token；焦点框不用 `*-soft`（`soft-outline`）；`outline: none` 同一条规则里给出看得见的焦点；`@keyframes` 不重名；选中的样子不涂 AI 紫（`ai-pick`）；各自的样式不改共享控件选中时的字色和底色（`shared-pick`，如 `.wb-x .seg button.on { color }` 会把实心主色上的白字盖掉）；实心饱和底上的字（`fill-ink`：`--*-fill` 上用配对的 `-ink` 或白色；`--accent`、`--ai`、状态色是写字画线用的，不当实心底——暗色下它们太亮，白字压不住；白字也不压别的颜色变量）；各自的样式不改共享小标签 `.chip` 的字色（`chip-ink`） |
| `tests/css-names.test.ts` | 类名带前缀；不给共享类单独写规则（首页 `.grain` 颗粒变重就是这么来的）；同一个类不在两个目录各定义一份；字幕 `.cv` 只有 app.css 能写 |
| `tests/css-contrast.test.ts` | 实心色块上的字是白字、过 4.5:1（含五个预设）；选中的浅主色底上正文过 4.5:1、主色描边过 3:1（五个预设、亮暗） |
| `tests/ui-accent.test.ts` | 每个工作台的默认色是预设、tokens.css 给每个预设写了亮暗两套、设置怎么决定颜色 |
| `tests/ui-shared.test.ts` | 不新增原生 `confirm()` / `alert()`；工作台和功能目录不再导出 `Modal`、`Spinner`、`Empty`、`TipLayer`、`StepBar` 这类名字 |
| `tests/ui-layers.test.ts` | 弹层栈、统一请求、步骤条的行为 |
| `tests/ui-scale-e2e.test.ts`（重型组，要本机 Chrome） | 真浏览器打开首页、编辑页、设置窗口，数圆角、控件高、字号、字重各用了几种，不比 `tests/ui-scale-baseline.json` 多；收完一页后 `UI_SCALE_WRITE=1 npx vitest run --project heavy tests/ui-scale-e2e.test.ts` 降基线（只降不升）。量法和 `scripts/ui-scale-count.mjs` 是同一个函数（`scripts/ui-scale-measure.mjs`） |
| `tests/ui-panels-e2e.test.ts`（重型组，要本机 Chrome） | 编辑页三种看法、对话展开 / 折叠 / 占满左侧、左栏和属性栏开关、窄窗浮起的属性栏：每块板四个圆角都在（量样式，也看截图里角上是不是机身色），左右上下相邻的板之间有缝（不少于 4px），内容比板高的能滚、不漏出板外；板里打开的菜单（AI / 模型、重新识别、尺寸版本）整块看得见，不被板或窗口切掉，含桌面版最小窗口 1100×680。新加的外层包装成了网格项、新开的列没留缝、板又开始切内容，这里会报。板的规则在 `app.css` 的「editor shell」：网格里除了拖拽条和 `.panel-gap`（折叠条后面那道不能拖的缝）都是板；板不切内容，圆角是盖在上面的四个机身色角（`::after`），所以板里的弹层可以伸出板外；自己滚动的右栏照旧靠滚动容器裁圆角。弹层贴窗口边时换方向用 CSS 锚点定位（`position-anchor` + `position-try-fallbacks`，见 `.am-menu`） |

**棘轮**：开工时已有的违规按「文件 → 处数」记在 `tests/css-baseline.json`、`tests/ui-baseline.json`。测试只在某个文件的数**变多**时失败，所以新代码不会再长出新的不一致，旧代码可以慢慢迁。

- 失败时信息里有文件、规则、现在几处、基线几处，以及最近几处的原文。改法看本文件对应的一节。
- 迁移掉几处后调低基线（只降不升，归零的文件会去掉）：

```bash
node tests/css-lint.ts --write
node tests/ui-lint.ts --write
```

- 看某条规则现在有哪些：`node tests/css-lint.ts color`（规则名：`font-size`、`font-weight`、`control-height`、`soft-outline`、`radius`、`color`、`outline-none`、`keyframes-dup`、`prefix`、`global-override`、`class-dup`、`ai-pick`、`shared-pick`、`fill-ink`、`chip-ink`）；`node tests/ui-lint.ts`。
- 白名单（不查颜色、字号、字重、圆角）：`tokens.css`（token 的来源）、`scenes.css`（画进画面的插画）。要加先在这里写理由。

### 基线（开工时，2026-11-13）

| 规则 | 处数 |
|---|---|
| 字号写死 | 304 |
| 圆角写死 | 409 |
| 颜色字面量 | 367 |
| `outline: none` 没给替代 | 5 |
| `@keyframes` 重名 | 5 |
| 类名没带前缀（每个类每个文件算一次） | 478 |
| 给共享类单独写规则 | 52 |
| 同一个类在两个目录定义 | 40 |
| 原生 `confirm()` | 10 |
| 第二份共享控件 | 10 |

审视里的 350 / 508 / 400 是粗数（含插画文件、token 文件和 `0`、胶囊圆角），这里不算这些。

## 七、迁移

顺序：剪辑台自己的界面 → 包装台 → 切片台 → 混剪台 → 画布和分镜 → 多语言台最后（S3 交付完之前不动）。

- 一次一个界面一笔提交，迁完调低基线。
- 只换控件和样式，不改功能和文案。发现功能问题单独记下来，另提一笔。
- 别人正在改的文件先不动。
- 每迁完一个界面，亮暗两套各截一张对比，确认没变丑、没少东西。
