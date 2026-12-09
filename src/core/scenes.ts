import type { Project } from "./model.ts";

/**
 * Scene styles: a style is a scene (an explainer, an app promo, an anime look…). Each decides how to shoot,
 * how to edit, which caption template / visual style / music fits, and where to look for inspiration. They are
 * our own adaptations, expressed in things the editor can execute (caption templates, motion-graphic styles,
 * music recipes, sound effects). Shared by the picker UI, the agent prompt and the scene tools.
 */

export type SceneGroup = "口播知识" | "推广带货" | "访谈人物" | "生活记录" | "风格影像" | "资讯数据" | "节日热点";
export type SceneAspect = "9:16" | "16:9" | "1:1" | "4:3" | "any";
/** which code-drawn mini scene the preview shows */
export type SceneArt =
  | "talk" | "board" | "screen" | "phone" | "stage" | "product" | "story" | "shop" | "duo" | "wave" | "portrait"
  | "polaroid" | "map" | "plate" | "manga" | "city" | "vhs" | "seal" | "inkwash" | "pixel" | "ticker" | "chart" | "specs"
  | "lantern" | "mosaic" | "quote";

export interface Scene {
  id: string;
  name: string;
  group: SceneGroup;
  /** one line under the name */
  pitch: string;
  /** when to use it */
  when: string;
  aspect: SceneAspect;
  /** suggested length */
  length: string;
  shoot: { camera: string; light: string; script: string };
  edit: { pace: string; cuts: string; packaging: string };
  /** caption template id (core/captions.ts) */
  caption: string;
  /** visual style id (core/styles.ts VISUAL_STYLES) */
  visual: string;
  /** music style id (core/styles.ts MUSIC_STYLES) */
  music: string;
  /** sound-effect ids (core/styles.ts SFX_TYPES) */
  sfx: string[];
  /** packaging elements worth making for this scene */
  elements: string[];
  /** search words and places to look for references */
  inspiration: string[];
  art: SceneArt;
  palette: { bg: string; bg2: string; ink: string; accent: string; accent2: string };
  /** text used by the live preview */
  sample: { title: string; line: string; keywords: string[] };
  /** what the AI asks first, one question at a time: "问题｜推荐选项/选项/选项" */
  ask: string[];
}

export const SCENE_GROUPS: Array<{ id: SceneGroup; hint: string; color: string }> = [
  { id: "口播知识", hint: "一个人对镜头讲清楚", color: "oklch(76% 0.15 75)" },
  { id: "推广带货", hint: "让人想用、想买", color: "oklch(70% 0.17 30)" },
  { id: "访谈人物", hint: "人和故事", color: "oklch(72% 0.12 200)" },
  { id: "生活记录", hint: "日常、旅行、吃", color: "oklch(74% 0.14 145)" },
  { id: "风格影像", hint: "一眼能认出的画风", color: "oklch(70% 0.17 320)" },
  { id: "资讯数据", hint: "信息密、讲证据", color: "oklch(70% 0.13 250)" },
  { id: "节日热点", hint: "祝福与盘点", color: "oklch(68% 0.19 20)" },
];

export const SCENES: Scene[] = [
  // ── 口播知识 ──
  {
    id: "knowledge", name: "干货快讲", group: "口播知识", pitch: "一个人讲清一个知识点，重点自动亮起来",
    when: "科普、经验分享、方法论、读书笔记这类信息密度高的口播", aspect: "9:16", length: "45–90 秒",
    shoot: { camera: "胸口以上正面中景，镜头略高于眼睛，人在画面中线偏上，头顶留一拳", light: "窗边侧前光加一盏补光，背景比人暗一档，避免顶光打出黑眼圈", script: "3 秒钩子（结论或反常识）→ 三个要点，每点一句话 + 一个例子 → 一句收尾行动" },
    edit: { pace: "停顿收到 0.25 秒、口癖全删；每 5–8 秒推近一次（110%）防止画面疲劳", cuts: "硬切为主，换要点时一声「嗖」配编号卡", packaging: "开头大标题、要点编号卡、关键数字放大、结尾关注引导" },
    caption: "marker", visual: "editorial", music: "piano", sfx: ["ding", "whoosh", "pop"],
    elements: ["开头钩子标题", "要点编号卡", "数字放大卡", "结尾引导"],
    inspiration: ["知识区口播 开头钩子", "3 个方法 竖屏", "小红书干货封面", "B站 知识区 分镜"],
    art: "talk", palette: { bg: "#F3EEE4", bg2: "#E4DACA", ink: "#1E1A16", accent: "#F2B705", accent2: "#D9480F" },
    sample: { title: "3 个方法", line: "记住这 3 个方法就够了", keywords: ["3 个方法"] },
    ask: ["开头用哪种钩子｜先说结论/反常识提问/讲一个痛点场景", "要点要不要做编号卡｜要，每点一张/只在开头列目录/不要卡片"],
  },
  {
    id: "opinion", name: "观点短评", group: "口播知识", pitch: "一句一个落点，字大、节奏快、立场鲜明",
    when: "热点评论、行业观点、反驳常见说法，需要说服力的短口播", aspect: "9:16", length: "30–60 秒",
    shoot: { camera: "近景偏特写，正对镜头，可以略低机位显得更坚定", light: "单侧硬一点的光，明暗对比强；深色纯背景", script: "先抛立场 → 两条理由，各配一个具体事实 → 用反问或一句金句收" },
    edit: { pace: "每句之间不留气口，金句前留 0.3 秒空白再砸下去", cuts: "跳切；金句处轻微冲焦（放大 108% 一帧）", packaging: "黑底大字金句卡、关键词红色划线、结尾立场卡" },
    caption: "wordpop", visual: "swiss", music: "news", sfx: ["impact", "whoosh"],
    elements: ["金句全屏卡", "立场标签", "反问收尾卡"],
    inspiration: ["观点类口播 金句", "瑞士风 字体海报", "黑底大字 短视频"],
    art: "quote", palette: { bg: "#111111", bg2: "#262626", ink: "#FFFFFF", accent: "#E30613", accent2: "#FFFFFF" },
    sample: { title: "我不同意", line: "真正的问题不是努力，而是方向", keywords: ["方向"] },
    ask: ["你的立场要多鲜明｜鲜明直给/温和理性/先扬后抑", "金句要不要做全屏卡｜每个金句都做/只做最后一句/不做"],
  },
  {
    id: "whiteboard", name: "白板讲透", group: "口播知识", pitch: "边讲边画，把原理和流程一步步画出来",
    when: "讲原理、流程、框架、因果关系，观众需要「看懂」而不只是「听到」", aspect: "16:9", length: "1–3 分钟",
    shoot: { camera: "人可以只出声音；出镜就放在画面右下三分之一的小窗", light: "白板区域均匀无反光，避免手影", script: "先给结论图 → 拆成 3–5 个方框依次讲 → 最后回到整张图" },
    edit: { pace: "跟着讲到哪画到哪，一个概念 3–6 秒", cuts: "不切画面，靠描线和箭头生长推进", packaging: "手绘方框与箭头、荧光笔圈重点、步骤编号" },
    caption: "note", visual: "whiteboard", music: "cute", sfx: ["pop", "typing", "ding"],
    elements: ["手绘流程图", "荧光笔圈画", "步骤编号", "小窗口播"],
    inspiration: ["手绘白板动画 讲解", "sketchnote 视觉笔记", "流程图 手绘风"],
    art: "board", palette: { bg: "#FBFBF7", bg2: "#EDEDE6", ink: "#1D1D1F", accent: "#FFD43B", accent2: "#339AF0" },
    sample: { title: "原理图", line: "一张图看懂整个流程", keywords: ["一张图"] },
    ask: ["人要不要出镜｜右下角小窗/只用声音/开头结尾出镜", "图要画几步｜3 步/5 步/按内容来"],
  },
  {
    id: "screencast", name: "录屏教程", group: "口播知识", pitch: "软件操作一步一步看清楚，局部自动放大",
    when: "软件教学、App 使用说明、编程实操、后台配置演示", aspect: "16:9", length: "1–5 分钟",
    shoot: { camera: "录屏 1080p 以上，鼠标放大 1.5 倍，关掉通知；人像小窗可选", light: "屏幕亮度适中，深浅主题统一", script: "先展示最终效果 → 按步骤操作，每步一句「点哪里、为什么」→ 常见坑提醒" },
    edit: { pace: "等待加载的地方 2 倍速或直接剪掉，每步之间留 0.5 秒", cuts: "操作处推近放大，回到全屏时用平滑缩放", packaging: "步骤号徽标、点击高亮圈、快捷键提示、易错红框" },
    caption: "bar", visual: "blueprint", music: "lofi", sfx: ["click", "pop", "error"],
    elements: ["步骤徽标", "点击高亮", "快捷键提示", "易错提醒"],
    inspiration: ["软件教程 录屏 放大", "screencast zoom", "快捷键 提示 动画"],
    art: "screen", palette: { bg: "#0B3D91", bg2: "#0A2A66", ink: "#FFFFFF", accent: "#5CE1E6", accent2: "#FFD166" },
    sample: { title: "第 1 步", line: "先点右上角的设置按钮", keywords: ["设置"] },
    ask: ["操作处要不要自动放大｜要，每步都放大/只在小按钮处放大/不放大", "要不要步骤号｜要/不要"],
  },
  // ── 推广带货 ──
  {
    id: "app-promo", name: "App 上新", group: "推广带货", pitch: "界面在手机里一屏屏亮起，30 秒讲清一个产品",
    when: "App / 小程序 / SaaS 功能介绍、上线预告、应用商店视频", aspect: "any", length: "20–45 秒",
    shoot: { camera: "录真实界面（竖屏手机录屏或桌面高清录屏），再配 2–3 个手持使用的实拍镜头", light: "实拍用柔光，手和屏幕都要亮", script: "痛点一句 → 3 个功能各 5 秒（界面 + 一句好处）→ 下载/体验引导" },
    edit: { pace: "跟着节拍切，每个功能一个节奏段", cuts: "界面滑入、缩放转场；功能之间用「嗖」", packaging: "手机样机、功能标注线、界面高亮框、结尾下载卡" },
    caption: "pill", visual: "glass", music: "tech", sfx: ["click", "whoosh", "pop", "success"],
    elements: ["手机样机", "功能标注", "高亮框", "下载引导卡"],
    inspiration: ["App store preview video", "产品功能 动效 演示", "UI 动效 样机"],
    art: "phone", palette: { bg: "#6D5DFC", bg2: "#22C1C3", ink: "#FFFFFF", accent: "#FFFFFF", accent2: "#FFE066" },
    sample: { title: "一键整理", line: "一键整理，所有文件自动归类", keywords: ["一键整理"] },
    ask: ["主打几个功能｜3 个/1 个讲透/5 个快闪", "结尾放什么｜下载二维码/官网地址/只放 Logo"],
  },
  {
    id: "launch", name: "新品发布", group: "推广带货", pitch: "发布会式的大字与留白，一个卖点一屏",
    when: "新品发布、版本更新、硬件或品牌的正式亮相", aspect: "16:9", length: "45–90 秒",
    shoot: { camera: "产品放在纯色台面，慢推、环绕、微距细节各一组", light: "暗场 + 轮廓光勾边，或白底大面积柔光", script: "一个问题 → 揭晓产品 → 三个卖点各一句 → 价格/上市时间" },
    edit: { pace: "慢起快收，卖点之间留白 1 秒", cuts: "淡入淡出、遮罩揭示", packaging: "超大标题逐词淡入、参数大数字、黑场转场" },
    caption: "quiet", visual: "keynote", music: "epic", sfx: ["impact", "riser", "ding"],
    elements: ["揭晓标题", "卖点大字卡", "参数大数字", "上市信息卡"],
    inspiration: ["发布会 视频 极简", "keynote 风格 动效", "产品片 黑场 轮廓光"],
    art: "stage", palette: { bg: "#050505", bg2: "#1C1C1E", ink: "#F5F5F7", accent: "#2997FF", accent2: "#F5F5F7" },
    sample: { title: "全新登场", line: "更轻，更快，续航翻倍", keywords: ["翻倍"] },
    ask: ["基调选哪种｜暗场高级/白底清爽/彩色年轻", "卖点要几个｜3 个/1 个/5 个"],
  },
  {
    id: "seeding", name: "种草带货", group: "推广带货", pitch: "真人试用 + 价格冲击，看完就想下单",
    when: "小红书 / 抖音好物推荐、开箱、直播间切片", aspect: "9:16", length: "20–40 秒",
    shoot: { camera: "手持跟拍，产品贴近镜头；试用过程拍特写", light: "明亮暖白光，颜色要正", script: "3 秒前后对比或痛点 → 试用展示 → 价格和福利 → 下单引导" },
    edit: { pace: "快，每 1.5–2 秒一个镜头，卡音乐重拍", cuts: "跳切、放大冲击、贴纸弹出", packaging: "价格爆炸贴、优惠倒计时、好评截图卡、下单箭头" },
    caption: "variety", visual: "brutal", music: "funk", sfx: ["pop", "ding", "counter", "boing"],
    elements: ["价格贴纸", "前后对比", "好评卡", "下单引导"],
    inspiration: ["好物推荐 开头", "小红书 种草 视频", "直播切片 价格 贴纸"],
    art: "product", palette: { bg: "#FFE5EC", bg2: "#FFD6A5", ink: "#1A1A1A", accent: "#FF3D68", accent2: "#FFD000" },
    sample: { title: "¥39.9", line: "用了一周，真的离不开", keywords: ["离不开"] },
    ask: ["主打什么卖点｜效果对比/价格划算/颜值好看", "要不要价格贴纸｜要，带原价划线/只写现价/不放价格"],
  },
  {
    id: "brand-story", name: "品牌故事", group: "推广带货", pitch: "慢下来讲一件事的来历，质感优先",
    when: "创始人故事、手艺与工艺、一杯咖啡/一件衣服的诞生", aspect: "16:9", length: "1–3 分钟",
    shoot: { camera: "固定机位 + 慢推慢摇，大量手部和材料特写，留空镜", light: "自然光为主，侧逆光拍出质感", script: "一个画面开场（不说话）→ 人讲为什么开始 → 过程 → 一句价值观收尾" },
    edit: { pace: "慢，一个镜头 3–6 秒，音乐带情绪", cuts: "叠化、匹配剪辑（形状/动作相接）", packaging: "衬线标题、章节小字、片尾品牌签名" },
    caption: "cinema", visual: "editorial", music: "piano", sfx: ["page"],
    elements: ["衬线片名", "章节小标", "人名条", "品牌签名"],
    inspiration: ["品牌纪录短片", "工艺 特写 镜头", "杂志风 片头 衬线"],
    art: "story", palette: { bg: "#2B2118", bg2: "#5A4632", ink: "#F4EFE6", accent: "#D9A066", accent2: "#F4EFE6" },
    sample: { title: "一杯的诞生", line: "我们只做一件事：把豆子烘好", keywords: ["烘好"] },
    ask: ["谁来讲｜创始人出镜/旁白配画面/字幕讲故事", "整体色调｜暖调胶片/干净自然/低饱和高级"],
  },
  {
    id: "shop-visit", name: "探店打卡", group: "推广带货", pitch: "第一视角进门，招牌、价格、评分一气呵成",
    when: "餐厅、咖啡馆、民宿、展览等实体店的打卡推荐", aspect: "9:16", length: "30–60 秒",
    shoot: { camera: "第一视角推门进店，菜品 45° 和俯拍各一组，人物入镜吃第一口", light: "靠窗座位，菜品补一点侧光", script: "店名和位置 → 环境 → 2–3 道招牌 + 价格 → 评分和建议" },
    edit: { pace: "轻快，菜品镜头 1–2 秒", cuts: "快门定格、滑动转场", packaging: "店名地址卡、价格标签、评分星级、人均卡" },
    caption: "cute", visual: "flat", music: "funk", sfx: ["shutter", "pop", "ding"],
    elements: ["店名地址卡", "价格标签", "评分卡", "人均卡"],
    inspiration: ["探店 vlog 开头", "美食 俯拍 构图", "打卡 评分 贴纸"],
    art: "shop", palette: { bg: "#FFF4E0", bg2: "#FFD8A8", ink: "#3D2C1E", accent: "#FF6B35", accent2: "#2EC4B6" },
    sample: { title: "人均 68", line: "这家的招牌必点，排队也值", keywords: ["必点"] },
    ask: ["要不要打分｜要，最后给总评/每道菜都打分/不打分", "店名地址放哪｜开头/结尾/全程角标"],
  },
  // ── 访谈人物 ──
  {
    id: "interview", name: "访谈对谈", group: "访谈人物", pitch: "双机位对谈，人名条与金句卡托住节奏",
    when: "嘉宾访谈、圆桌、客户证言、老板对谈", aspect: "16:9", length: "3–15 分钟",
    shoot: { camera: "主持与嘉宾各一个近景 + 一个双人全景，视线不越轴", light: "两人各一盏主光，背景有层次（书架、灯）", script: "开场介绍嘉宾 → 3–5 个问题由浅入深 → 最后一问留金句" },
    edit: { pace: "删掉无效寒暄和长停顿，问答之间不超过 0.5 秒", cuts: "说话人切近景，反应镜头穿插，长段落用全景缓冲", packaging: "人名职位条、问题卡、金句全屏卡、章节标题" },
    caption: "bar", visual: "editorial", music: "ambient", sfx: ["page"],
    elements: ["人名条", "问题卡", "金句卡", "章节标题"],
    inspiration: ["访谈节目 人名条", "播客 视频 机位", "对谈 金句 卡片"],
    art: "duo", palette: { bg: "#1F2A33", bg2: "#2F4050", ink: "#F1F5F9", accent: "#F4B942", accent2: "#7DD3FC" },
    sample: { title: "对谈", line: "那一年我们几乎要放弃了", keywords: ["放弃"] },
    ask: ["要不要每个问题做标题卡｜要/只做章节/不要", "人名条什么样｜简洁白条/带职位与公司/不放"],
  },
  {
    id: "podcast", name: "播客切片", group: "访谈人物", pitch: "从长对话里切出金句，大字幕配声波",
    when: "播客、直播、长访谈的金句切片和预告", aspect: "9:16", length: "30–90 秒",
    shoot: { camera: "上下分屏放两位说话人，或单人近景；没有画面就用封面 + 声波", light: "两路画面亮度色温统一", script: "直接从金句或冲突开始，不要铺垫；结尾留一句引向完整节目" },
    edit: { pace: "只留一个完整观点，首句 2 秒内进入", cuts: "说话人切换、关键句放大", packaging: "节目名角标、声波条、说话人名牌、完整版引导" },
    caption: "karaoke", visual: "dark-tech", music: "lofi", sfx: ["ding"],
    elements: ["节目角标", "声波条", "说话人名牌", "完整版引导"],
    inspiration: ["podcast clips captions", "播客切片 竖屏 分屏", "声波 动画"],
    art: "wave", palette: { bg: "#0F0F14", bg2: "#2A1B3D", ink: "#FFFFFF", accent: "#A78BFA", accent2: "#F472B6" },
    sample: { title: "EP.12", line: "最贵的成本，其实是犹豫", keywords: ["犹豫"] },
    ask: ["画面怎么排｜上下分屏两人/单人近景/封面加声波", "字幕要多大｜特大逐字/正常/小字"],
  },
  {
    id: "portrait", name: "人物纪实", group: "访谈人物", pitch: "一个人的一段经历，旁白与空镜慢慢展开",
    when: "人物小传、创业者故事、员工风采、毕业纪念", aspect: "16:9", length: "2–6 分钟",
    shoot: { camera: "跟拍工作与生活场景，正式采访用侧面 45° 不看镜头", light: "自然光、实景光，保留环境氛围", script: "一个日常瞬间开场 → 他/她的选择与困难 → 转折 → 现在的样子" },
    edit: { pace: "情绪段落放慢，信息段落紧凑；音乐起伏跟着故事走", cuts: "叠化、声音先行（下一个镜头的声音提前进来）", packaging: "细衬线人名、时间地点小字、黑场字幕" },
    caption: "cinema", visual: "film", music: "ambient", sfx: ["page"],
    elements: ["片名", "时间地点", "人名", "黑场字幕"],
    inspiration: ["人物纪录片 开场", "documentary interview 45 度", "胶片色调 纪实"],
    art: "portrait", palette: { bg: "#1B1A17", bg2: "#3B342B", ink: "#EDE6D8", accent: "#E0B872", accent2: "#9C8A6E" },
    sample: { title: "她的第十年", line: "后来我才明白，慢一点也没关系", keywords: ["慢一点"] },
    ask: ["怎么讲｜本人讲述/旁白讲述/字幕讲述", "色调｜胶片暖调/清冷/黑白"],
  },
  // ── 生活记录 ──
  {
    id: "vlog", name: "日常 Vlog", group: "生活记录", pitch: "生活碎片 + 随口说，轻快卡点有温度",
    when: "日常记录、工作日、周末、学习打卡", aspect: "9:16", length: "1–3 分钟",
    shoot: { camera: "手持自拍 + 固定机位延时 + 第一视角细节，多拍空镜", light: "顺光拍人，逆光拍氛围", script: "今天要做什么 → 几个片段（每段一句感受）→ 今天的一句话总结" },
    edit: { pace: "跟音乐鼓点切，片段 1–3 秒", cuts: "跳切、匹配转场、速度变化", packaging: "日期时间戳、手写感小字、地点贴纸" },
    caption: "spotlight", visual: "japan", music: "funk", sfx: ["pop", "shutter"],
    elements: ["日期戳", "手写小字", "地点贴纸", "片尾一句话"],
    inspiration: ["日系 vlog 调色", "一日 vlog 开头", "vlog 转场 卡点"],
    art: "polaroid", palette: { bg: "#EAF4F4", bg2: "#CCE3DE", ink: "#2D3A3A", accent: "#F28482", accent2: "#84A59D" },
    sample: { title: "10.25 周六", line: "今天终于把阳台收拾好了", keywords: ["阳台"] },
    ask: ["整体感觉｜清新治愈/热闹有趣/安静慢节奏", "要不要日期地点贴纸｜要/只要日期/不要"],
  },
  {
    id: "travel", name: "旅行大片", group: "生活记录", pitch: "航拍、延时、地名大字，踩点转场",
    when: "旅行记录、城市宣传、户外活动、目的地种草", aspect: "16:9", length: "45–120 秒",
    shoot: { camera: "航拍/高处远景开场，人物背影入画，运动镜头（推、跟、环绕）多拍", light: "日出日落的金色时段，夜景拍长曝光", script: "可以不说话；要说就开头一句目的地，结尾一句感受" },
    edit: { pace: "音乐高潮处密集快切，前奏用大远景", cuts: "遮挡转场、甩镜转场、速度渐变", packaging: "地名大字、路线动画、经纬度小字" },
    caption: "cinema", visual: "film", music: "house", sfx: ["whoosh", "riser"],
    elements: ["地名标题", "路线动画", "经纬度小字", "片尾日期"],
    inspiration: ["旅行大片 转场", "travel film title", "航拍 开场 地名"],
    art: "map", palette: { bg: "#0E3B43", bg2: "#F2A65A", ink: "#FFFFFF", accent: "#F2A65A", accent2: "#FFFFFF" },
    sample: { title: "大理", line: "风从洱海吹过来的那一刻", keywords: ["洱海"] },
    ask: ["要不要地名大字｜每个地点都出/只出开头/不出", "节奏｜踩点快切/舒缓长镜头/前慢后快"],
  },
  {
    id: "food", name: "美食手作", group: "生活记录", pitch: "俯拍步骤 + 声音特写，看着就饿",
    when: "菜谱教程、烘焙、饮品制作、手作过程", aspect: "9:16", length: "30–90 秒",
    shoot: { camera: "俯拍台面为主，关键步骤 45° 特写，成品慢推", light: "大面积柔光从侧后方来，拍出油光和热气", script: "先给成品 → 食材清单 → 步骤（每步一句要点）→ 成品再出现" },
    edit: { pace: "每步 2–4 秒，等待过程加速", cuts: "动作接动作、俯拍与特写交替", packaging: "食材清单卡、步骤号、用量标注、火候提醒" },
    caption: "note", visual: "flat", music: "cute", sfx: ["pop", "ding", "sparkle"],
    elements: ["食材清单", "步骤号", "用量标注", "成品定格"],
    inspiration: ["美食 俯拍 菜谱", "ASMR 做饭 声音", "食谱卡片 设计"],
    art: "plate", palette: { bg: "#FFF8EC", bg2: "#FFE1B3", ink: "#4A2C1D", accent: "#E85D04", accent2: "#6A994E" },
    sample: { title: "第 2 步", line: "黄油放 20 克，小火慢慢化开", keywords: ["20 克"] },
    ask: ["要不要食材清单卡｜开头列清单/每步标用量/都要", "声音｜保留现场声音/配乐为主/两者都要"],
  },
  // ── 风格影像 ──
  {
    id: "anime", name: "热血番剧", group: "风格影像", pitch: "速度线、分镜框、拟声大字，像动画开场",
    when: "游戏、运动、挑战、年轻品牌，想要燃和夸张的时候", aspect: "any", length: "15–60 秒",
    shoot: { camera: "多拍动作的起势和定格，低角度仰拍，正反打表情", light: "高反差，颜色饱和", script: "角色登场 → 冲突 → 爆发（拟声字）→ 定格亮相" },
    edit: { pace: "极快，爆点前 0.5 秒放慢再猛地加速", cuts: "白闪、震屏、定格 + 集中线", packaging: "分镜框、集中线、拟声大字、角色名片" },
    caption: "comic", visual: "brutal", music: "epic", sfx: ["impact", "whoosh", "riser"],
    elements: ["集中线", "分镜框", "拟声字", "角色名片"],
    inspiration: ["动画 OP 分镜", "漫画 集中线 速度线", "拟声字 设计"],
    art: "manga", palette: { bg: "#FFFFFF", bg2: "#FFE600", ink: "#111111", accent: "#FF2E2E", accent2: "#111111" },
    sample: { title: "嘭！", line: "这一次，我绝对不会输", keywords: ["绝对"] },
    ask: ["燃到什么程度｜热血爆裂/轻松搞笑/酷帅冷静", "要不要拟声大字｜要，关键动作都加/只在高潮/不要"],
  },
  {
    id: "cyber", name: "霓虹夜行", group: "风格影像", pitch: "品红青色的城市夜，故障闪烁与发光字",
    when: "科技、电竞、夜景、潮牌、音乐人宣传", aspect: "any", length: "15–60 秒",
    shoot: { camera: "夜景街头、霓虹招牌、雨后反光地面，手持慢动作", light: "利用环境霓虹光，人脸侧打一道彩色光", script: "少说话，用短句标语推进" },
    edit: { pace: "合成器节拍上切，穿插 2–3 帧故障", cuts: "RGB 错位、扫描线转场", packaging: "发光标题、HUD 框线、故障字" },
    caption: "neon", visual: "cyberpunk", music: "synthwave", sfx: ["glitch", "whoosh"],
    elements: ["发光标题", "HUD 框线", "故障转场"],
    inspiration: ["cyberpunk 调色 夜景", "neon sign 字体", "glitch 转场"],
    art: "city", palette: { bg: "#14082B", bg2: "#2D0B4E", ink: "#EFFFFE", accent: "#FF2A6D", accent2: "#05D9E8" },
    sample: { title: "NIGHT RUN", line: "城市醒着的时候，我们出发", keywords: ["出发"] },
    ask: ["故障效果多少｜点到为止/重度故障/不要", "主色｜品红青/紫蓝/绿黑"],
  },
  {
    id: "retro", name: "录像带回忆", group: "风格影像", pitch: "VHS 时间码、颗粒和漏光，像翻出一盘旧带子",
    when: "怀旧、回忆向、周年、复古品牌、家庭录像整理", aspect: "4:3", length: "30–120 秒",
    shoot: { camera: "手持晃动一点更真，变焦推拉，构图别太完美", light: "暖色灯、夕阳；可以过曝一点", script: "像在讲以前的事：「那年夏天……」，旁白慢" },
    edit: { pace: "随性，镜头长短不一", cuts: "倒带、跳帧、磁带停转场", packaging: "PLAY 角标、日期时间码、跟踪线" },
    caption: "typewriter", visual: "film", music: "synthwave", sfx: ["tapestop", "shutter"],
    elements: ["PLAY 角标", "时间码", "跟踪线", "日期戳"],
    inspiration: ["VHS 效果 视频", "家庭录像 复古", "camcorder 时间码"],
    art: "vhs", palette: { bg: "#3B2C35", bg2: "#C06C84", ink: "#F8E9D9", accent: "#F67280", accent2: "#F8B195" },
    sample: { title: "PLAY ▶", line: "那年夏天，我们都还很小", keywords: ["那年夏天"] },
    ask: ["复古到什么程度｜轻复古只调色/全套 VHS 效果/胶片颗粒", "要不要日期时间码｜要/不要"],
  },
  {
    id: "guochao", name: "国潮新韵", group: "风格影像", pitch: "红金配色、书法与印章，传统元素做新",
    when: "国货品牌、非遗、传统节日、文创产品", aspect: "any", length: "30–90 秒",
    shoot: { camera: "对称构图，器物居中，慢推；人物着装可以有一处传统元素", light: "暖光，背景深红或墨黑", script: "一句诗或古语开场 → 讲新做法 → 品牌落版" },
    edit: { pace: "庄重中带鼓点，卡大鼓切", cuts: "卷轴展开、盖印、云纹划过", packaging: "书法标题、朱红印章、祥云纹、竖排小字" },
    caption: "editorial", visual: "guochao", music: "guofeng", sfx: ["impact", "page"],
    elements: ["书法标题", "印章落版", "云纹转场", "竖排文字"],
    inspiration: ["国潮 海报 设计", "书法 标题 动效", "非遗 短片"],
    art: "seal", palette: { bg: "#7A0C14", bg2: "#C8102E", ink: "#F7E7C1", accent: "#D4AF37", accent2: "#F7E7C1" },
    sample: { title: "新韵", line: "老手艺，也可以很年轻", keywords: ["很年轻"] },
    ask: ["偏哪种｜喜庆国潮/沉稳东方/年轻潮玩", "要不要书法标题｜要/用宋体/不要"],
  },
  {
    id: "ink", name: "水墨留白", group: "风格影像", pitch: "宣纸底、墨晕扩散，一枚朱印收尾",
    when: "茶、书法、诗词、文化讲解、东方美学品牌", aspect: "16:9", length: "45–120 秒",
    shoot: { camera: "大留白构图，人物或器物放在三分点，多拍静物和自然空镜", light: "柔和侧光，低饱和", script: "慢、少；每句话后面留白" },
    edit: { pace: "很慢，一个镜头 4–8 秒", cuts: "墨晕转场、淡入淡出", packaging: "竖排诗句、墨点、朱红印章" },
    caption: "cinema", visual: "ink", music: "guofeng", sfx: ["page"],
    elements: ["竖排诗句", "墨晕转场", "朱印落款"],
    inspiration: ["水墨 动画 转场", "东方美学 短片", "宣纸 质感"],
    art: "inkwash", palette: { bg: "#F3EFE6", bg2: "#D9D3C7", ink: "#1C1C1C", accent: "#B22222", accent2: "#5C5C5C" },
    sample: { title: "山 · 水", line: "一杯茶的时间，慢下来", keywords: ["慢下来"] },
    ask: ["有没有诗句或古文｜有，我来提供/AI 帮我选/不用", "节奏｜很慢/中速"],
  },
  {
    id: "pixel", name: "像素关卡", group: "风格影像", pitch: "8-bit 关卡、血条和得分弹出，像在打游戏",
    when: "游戏内容、挑战任务、学习打卡、轻松搞笑的过程记录", aspect: "any", length: "15–60 秒",
    shoot: { camera: "把过程拆成「关卡」，每关一个固定机位", light: "明亮即可", script: "第 1 关 → 第 2 关 → Boss 关 → 通关" },
    edit: { pace: "每关一段，过关时停顿一下", cuts: "像素溶解、硬切", packaging: "关卡标题、血条/进度条、得分弹出、通关字" },
    caption: "wordpop", visual: "pixel", music: "chiptune", sfx: ["pop", "success", "counter", "error"],
    elements: ["关卡标题", "进度条", "得分弹出", "通关画面"],
    inspiration: ["8-bit 像素 UI", "游戏化 vlog", "pixel art 字体"],
    art: "pixel", palette: { bg: "#1D2B53", bg2: "#7E2553", ink: "#FFF1E8", accent: "#FFEC27", accent2: "#00E436" },
    sample: { title: "LEVEL 2", line: "第二关：早起跑完五公里", keywords: ["五公里"] },
    ask: ["拆成几关｜3 关/5 关/按内容来", "要不要得分和血条｜都要/只要关卡标题/不要"],
  },
  // ── 资讯数据 ──
  {
    id: "news", name: "快讯播报", group: "资讯数据", pitch: "新闻条、时间地点、要点逐条，信息一眼读完",
    when: "行业快讯、公司动态、政策解读、一周要闻", aspect: "9:16", length: "30–60 秒",
    shoot: { camera: "主播近景正对镜头，或纯图文；背景可以是城市/办公室虚化", light: "均匀明亮的正面光", script: "一句导语（谁/什么时候/发生了什么）→ 三个要点 → 影响是什么" },
    edit: { pace: "紧凑，不留空白", cuts: "擦入、推拉、画面分屏", packaging: "红色标签条、滚动字幕条、要点列表、时间地点角标" },
    caption: "news", visual: "swiss", music: "news", sfx: ["whoosh", "ding", "click"],
    elements: ["新闻标签条", "滚动字幕", "要点列表", "时间地点"],
    inspiration: ["新闻包装 片头", "breaking news lower third", "资讯类 竖屏 版式"],
    art: "ticker", palette: { bg: "#0A1F44", bg2: "#123B7A", ink: "#FFFFFF", accent: "#E60012", accent2: "#FFFFFF" },
    sample: { title: "快讯", line: "今天上午，新规正式发布", keywords: ["正式发布"] },
    ask: ["有没有主播出镜｜有/纯图文/开头出镜", "要不要滚动字幕条｜要/不要"],
  },
  {
    id: "data-story", name: "数据讲故事", group: "资讯数据", pitch: "一个数字讲一个故事，图表跟着话生长",
    when: "行业报告、增长复盘、调研结论、财报解读", aspect: "16:9", length: "1–3 分钟",
    shoot: { camera: "口播出镜可选；重点是图表，准备好原始数据", light: "均匀", script: "一个惊人的数字开场 → 拆原因（每个原因一张图）→ 结论与建议" },
    edit: { pace: "跟着讲到的数字出图，一个图 4–8 秒", cuts: "图表之间用推移，数字滚动后接「叮」", packaging: "大数字滚动、柱状/折线生长、对比卡、来源角注" },
    caption: "bar", visual: "data", music: "ambient", sfx: ["counter", "ding", "whoosh"],
    elements: ["大数字", "柱状图", "折线图", "来源角注"],
    inspiration: ["数据新闻 动态图表", "data storytelling motion", "信息图 配色 单色高亮"],
    art: "chart", palette: { bg: "#F4F4F2", bg2: "#E2E2DE", ink: "#222222", accent: "#FF6B00", accent2: "#9A9A96" },
    sample: { title: "+312%", line: "三年里，用户涨了 312%", keywords: ["312%"] },
    ask: ["图表风格｜灰底单色高亮/深色科技/彩色活泼", "数字要不要滚动动画｜要/不要"],
  },
  {
    id: "tech-review", name: "科技测评", group: "资讯数据", pitch: "开箱、参数卡、跑分对比，结论先行",
    when: "数码开箱、软硬件测评、横向对比、选购建议", aspect: "16:9", length: "2–8 分钟",
    shoot: { camera: "桌面俯拍开箱 + 产品环绕 + 人物出镜讲结论；屏幕内容录屏", light: "深色背景 + 轮廓光，产品反光要控制", script: "一句话结论 → 外观 → 体验 → 跑分/对比 → 买不买建议" },
    edit: { pace: "信息段紧凑，结论段放慢", cuts: "产品环绕转场、分屏对比", packaging: "参数卡、对比表、优缺点清单、评分" },
    caption: "wordbox", visual: "dark-tech", music: "tech", sfx: ["click", "whoosh", "counter", "success"],
    elements: ["参数卡", "对比表", "优缺点", "评分"],
    inspiration: ["数码测评 参数 动效", "tech review b-roll", "开箱 俯拍"],
    art: "specs", palette: { bg: "#0A0A0A", bg2: "#1F1B3A", ink: "#F5F5F7", accent: "#7C5CFF", accent2: "#3DDCFF" },
    sample: { title: "续航 18h", line: "结论先说：值得买，但别买顶配", keywords: ["值得买"] },
    ask: ["结论放哪｜开头先说/最后揭晓/开头结尾都说", "要不要对比表｜要/不要"],
  },
  // ── 节日热点 ──
  {
    id: "festival", name: "节日祝福", group: "节日热点", pitch: "剪纸层叠、灯笼摇曳，祝福语逐字出现",
    when: "春节、中秋、元宵、生日、开业等祝福视频", aspect: "any", length: "15–40 秒",
    shoot: { camera: "人物正面送祝福，或家人合影；可以只用照片", light: "暖色、明亮、喜庆", script: "问候 → 一句具体的感谢或回忆 → 祝福语" },
    edit: { pace: "跟鼓点，祝福语处放慢", cuts: "剪纸翻页、亮片闪光", packaging: "剪纸边框、灯笼、福字印章、祝福语大字" },
    caption: "burst", visual: "papercut", music: "guofeng", sfx: ["sparkle", "pop", "impact"],
    elements: ["剪纸边框", "灯笼", "祝福大字", "落款"],
    inspiration: ["春节 祝福 视频 剪纸", "中秋 海报 动效", "节日 开场 灯笼"],
    art: "lantern", palette: { bg: "#B3001B", bg2: "#E5383B", ink: "#FFF3D6", accent: "#FFC300", accent2: "#FFF3D6" },
    sample: { title: "新年快乐", line: "愿你新的一年，万事顺意", keywords: ["万事顺意"] },
    ask: ["什么节日｜春节/中秋/生日/开业", "谁送祝福｜本人出镜/照片配字/团队合集"],
  },
  {
    id: "recap", name: "年度盘点", group: "节日热点", pitch: "一年的高光、数字和照片墙，最后一句感谢",
    when: "年终总结、周年回顾、项目复盘、毕业季", aspect: "16:9", length: "1–3 分钟",
    shoot: { camera: "收集全年的照片和视频，补拍一段现在的口播或空镜", light: "统一调色让旧素材连起来", script: "开场一句「这一年」→ 按月或按主题回顾 → 几个关键数字 → 感谢与展望" },
    edit: { pace: "前段快速蒙太奇，数字段卡点，结尾放慢", cuts: "照片墙飞入、翻牌、缩放转场", packaging: "年份大数字、月份章节、数据卡、照片墙" },
    caption: "spotlight", visual: "isometric", music: "corporate", sfx: ["whoosh", "counter", "success"],
    elements: ["年份标题", "月份章节", "数据卡", "照片墙"],
    inspiration: ["年终总结 视频 照片墙", "year in review motion", "周年 回顾 数据"],
    art: "mosaic", palette: { bg: "#1A1B4B", bg2: "#3A3DAA", ink: "#FFFFFF", accent: "#FFB703", accent2: "#8ECAE6" },
    sample: { title: "2026", line: "这一年，我们一起完成了 48 件事", keywords: ["48 件事"] },
    ask: ["按什么顺序回顾｜按月份/按主题/按人物", "要不要数据卡｜要/不要"],
  },
];

export const sceneById = (id: string | null | undefined): Scene | undefined => (id ? SCENES.find((s) => s.id === id) : undefined);

export const ASPECT_LABEL: Record<SceneAspect, string> = { "9:16": "竖屏优先", "16:9": "横屏优先", "1:1": "方形", any: "横竖都行", "4:3": "4:3 怀旧" };

/** "问题｜推荐/选项/选项" → question with options, the first is the recommended one. */
export function sceneQuestions(s: Scene): Array<{ question: string; options: string[] }> {
  return s.ask.map((line) => {
    const [question, rest = ""] = line.split("｜");
    return { question: question!, options: rest.split("/").filter(Boolean) };
  });
}

/** Everything the agent needs to work in a scene, as plain Chinese text. */
export function sceneBrief(s: Scene, names: { caption?: string; visual?: string; music?: string; sfx?: string[] } = {}): string {
  return [
    `场景风格「${s.name}」（id ${s.id}，${s.group}）：${s.pitch}。适合${s.when}；画幅${ASPECT_LABEL[s.aspect]}，建议时长 ${s.length}。`,
    `怎么拍：机位 ${s.shoot.camera}；光线 ${s.shoot.light}；台词结构 ${s.shoot.script}。`,
    `怎么剪：节奏 ${s.edit.pace}；转场 ${s.edit.cuts}；包装 ${s.edit.packaging}。`,
    `默认配方：字幕模板 ${s.caption}${names.caption ? `（${names.caption}）` : ""}；画面风格 ${s.visual}${names.visual ? `（${names.visual}）` : ""}；配乐 ${s.music}${names.music ? `（${names.music}）` : ""}；音效 ${s.sfx.join("、")}${names.sfx?.length ? `（${names.sfx.join("、")}）` : ""}。`,
    `包装元素：${s.elements.join("、")}。灵感关键词：${s.inspiration.join("、")}。`,
    `先问用户（一次一个，推荐项放第一）：${sceneQuestions(s).map((q) => `${q.question}？${q.options.join(" / ")}`).join("；")}。`,
  ].join("\n");
}

/** One line per scene for the agent prompt. */
export const sceneCatalog = (): string => SCENES.map((s) => `${s.id}=${s.name}（${s.pitch}）`).join("；");

const SIGNALS: Array<[string, RegExp]> = [
  ["seeding", /下单|链接|优惠|到手|价格|好物|种草|性价比|包邮|折扣/],
  ["app-promo", /App|APP|小程序|功能|下载|界面|一键|上线|版本/],
  ["screencast", /点击|打开|设置|步骤|教程|菜单|按钮|快捷键|输入/],
  ["data-story", /数据|增长|同比|环比|百分|%|报告|调研|占比/],
  ["tech-review", /测评|参数|跑分|续航|芯片|屏幕|开箱|对比/],
  ["news", /快讯|发布会|宣布|消息|今天上午|据报道|政策|新规/],
  ["festival", /春节|新年|中秋|元宵|生日快乐|祝福|开业/],
  ["brand-story", /品牌|创始|手艺|工艺|初心|匠心/],
  ["shop-visit", /探店|好吃|人均|招牌|排队|这家店/],
  ["travel", /旅行|旅游|出发|风景|航拍|城市|古镇/],
  ["food", /食材|做法|克|小火|翻炒|烤箱|面粉|调料/],
  ["interview", /嘉宾|你觉得|请问|采访|对谈/],
  ["opinion", /我认为|我不同意|真相|本质|说白了|别再/],
  ["knowledge", /方法|技巧|原因|为什么|知识|干货|记住/],
  ["recap", /这一年|年终|回顾|总结|周年/],
];

/** Up to three scenes that fit a project, from its canvas, footage and transcript. */
export function recommendScenes(p: Project): Array<{ id: string; reason: string }> {
  const text = p.assets.filter((a) => !a.derivedFrom).flatMap((a) => a.words ?? []).map((w) => w.text).join("").slice(0, 6000);
  const speech = text.length > 20;
  const portrait = p.settings.height > p.settings.width;
  const footage = p.assets.filter((a) => a.role === "footage" && a.kind !== "audio");
  const longest = Math.max(0, ...footage.map((a) => a.duration)) / 1e6;
  const score = new Map<string, { n: number; reason: string }>();
  const add = (id: string, n: number, reason: string) => {
    const cur = score.get(id);
    if (!cur || cur.n < n) score.set(id, { n: (cur?.n ?? 0) + n, reason });
    else cur.n += n;
  };
  for (const [id, re] of SIGNALS) {
    const hits = text.match(new RegExp(re.source, "g"))?.length ?? 0;
    if (hits) add(id, Math.min(6, hits * 1.5), "文稿里提到的内容很像这个场景");
  }
  if (speech && portrait) { add("knowledge", 2, "竖屏口播"); add("opinion", 1, "竖屏口播"); }
  if (speech && !portrait && longest > 480) { add("interview", 2.5, "很长的横屏对话"); add("podcast", 1.5, "长对话适合切金句"); }
  if (speech && !portrait && longest <= 480) add("knowledge", 1, "横屏口播");
  if (!speech && footage.length) { add("vlog", 2, "画面为主、没有口播"); add("travel", 1.5, "画面为主"); add("brand-story", 1, "画面为主"); }
  if (!footage.length) { add("knowledge", 1, "最常用的口播场景"); add("app-promo", 0.8, "适合从零做宣传片"); add("vlog", 0.6, "适合记录生活"); }
  return [...score.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 3).map(([id, v]) => ({ id, reason: v.reason }));
}
