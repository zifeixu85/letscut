/**
 * Style libraries offered when the user has not said what they want: visual packaging styles (motion graphics,
 * title cards), music styles with synthesis recipes, and sound-effect recipes. Shared by the agent prompt,
 * the tool descriptions and the style pickers in the editor.
 */

export interface VisualStyle { id: string; name: string; hint: string; cues: string; music: string[] }
export interface MusicStyle { id: string; name: string; hint: string; bpm: string; recipe: string }
export interface SfxType { id: string; name: string; use: string; recipe: string }

export const VISUAL_STYLES: VisualStyle[] = [
  { id: "keynote", name: "极简发布会", hint: "黑或白底、大留白、超大标题", cues: "单一强调色（如 #0071E3），超大字号，逐词淡入去模糊，缓推，ease-out-expo", music: ["piano", "corporate"] },
  { id: "dark-tech", name: "暗黑科技", hint: "深色底、紫蓝光晕、细线面板", cues: "#0A0A0A 底，紫蓝渐变光晕，细描边面板，等宽数字，扫光与视差", music: ["tech"] },
  { id: "cyberpunk", name: "赛博朋克霓虹", hint: "品红青色、错位闪烁", cues: "深紫底，#FF2A6D 与 #05D9E8，RGB 错位，扫描线，发光文字", music: ["synthwave", "trap"] },
  { id: "swiss", name: "瑞士国际主义", hint: "白底黑红、严格网格", cues: "白底，黑与 #E30613，粗黑体左对齐，超大数字，硬切与遮罩揭示", music: ["news"] },
  { id: "editorial", name: "杂志编辑风", hint: "米白底、衬线标题、细分隔线", cues: "#F4EFE6 底，衬线标题配黑体正文，画线、文字遮罩上移、慢摇", music: ["piano"] },
  { id: "brutal", name: "新粗野主义", hint: "饱和平涂、粗黑边、硬投影", cues: "黄粉蓝平涂，3–4px 黑边，6px 硬投影，盖章式落下、过冲、抖动", music: ["cute", "funk"] },
  { id: "glass", name: "玻璃拟态", hint: "磨砂面板、柔和漂浮", cues: "彩色渐变底，blur 20px 磨砂面板，20% 白边，漂浮与柔和缩放", music: ["tech", "ambient"] },
  { id: "isometric", name: "3D 等距", hint: "等距方块、粉彩配色", cues: "30° 等距网格，粉彩配柔和阴影，方块逐块搭起、沿路径流动", music: ["corporate", "cute"] },
  { id: "data", name: "数据新闻", hint: "灰白为主、一个高亮色", cues: "灰白底，大部分灰色只用一个橙色高亮，等宽数字，柱子生长、折线绘出、数字滚动", music: ["news"] },
  { id: "whiteboard", name: "手绘白板", hint: "白底黑笔、手写描线", cues: "白底黑笔加两三支荧光笔色，手写字体，stroke-dashoffset 描线，轻微抖线", music: ["cute"] },
  { id: "flat", name: "扁平插画", hint: "明亮平涂、圆角、弹跳", cues: "明亮平涂、圆角造型、无渐变，弹入与挤压拉伸", music: ["cute", "corporate"] },
  { id: "film", name: "复古胶片", hint: "暖调颗粒、漏光暗角", cues: "褪色暖调，颗粒、暗角、漏光；VHS 版加色差、跟踪线和时间码字体", music: ["lofi", "synthwave"] },
  { id: "variety", name: "综艺花字", hint: "高饱和多层描边、贴纸", cues: "黄红蓝高饱和，多层描边字，贴纸表情，0→1.2→1 弹出、震屏、冲焦", music: ["cute", "trap"] },
  { id: "guochao", name: "国潮", hint: "中国红金、书法印章祥云", cues: "#C8102E 红、#D4AF37 金、墨黑，书法或宋体，卷轴展开、盖印、云纹飘移", music: ["guofeng"] },
  { id: "ink", name: "新中式水墨", hint: "宣纸、墨晕、朱红印章", cues: "#F3EFE6 宣纸底，墨分五色，一枚朱红印章，墨晕扩散与笔触揭示", music: ["guofeng", "ambient"] },
  { id: "japan", name: "日系清新", hint: "低饱和浅色、细圆体、留白", cues: "低饱和白、浅蓝、浅粉，细圆体，大留白，缓慢淡入与漂移", music: ["piano", "lofi"] },
  { id: "terminal", name: "终端代码", hint: "黑底绿字、打字机光标", cues: "黑底，#33FF66 或琥珀色等宽字，光标闪烁、逐字打出、扫描线", music: ["chiptune", "tech"] },
  { id: "blueprint", name: "蓝图工程", hint: "蓝底白线、尺寸标注", cues: "#0B3D91 蓝底，白色细线网格与尺寸标注，画线与标注依次弹出", music: ["news"] },
  { id: "pixel", name: "像素 8-bit", hint: "像素字、限定调色板", cues: "限定调色板，像素字体，整数坐标，steps() 顿挫动作", music: ["chiptune"] },
  { id: "papercut", name: "剪纸层叠", hint: "纸张纹理、层间视差", cues: "纸张纹理，多层错位阴影，层间视差与纸片翻折", music: ["cute", "guofeng"] },
];

export const MUSIC_STYLES: MusicStyle[] = [
  { id: "lofi", name: "Lo-fi 松弛", hint: "慵懒电钢、黑胶底噪", bpm: "70–85", recipe: "Dm7–G7–Cmaj7–Am7，FMSynth 电钢，swing 0.15，MembraneSynth 底鼓+粉噪军鼓，低通 3kHz 与轻 BitCrusher" },
  { id: "tech", name: "轻快科技电子", hint: "明亮琶音、四拍律动", bpm: "110–124", recipe: "C–G–Am–F，锯齿波 MonoSynth 短拨音十六分琶音，四拍底鼓、反拍 hi-hat、二四拍拍手，附点八分 PingPongDelay" },
  { id: "piano", name: "温暖钢琴治愈", hint: "分解和弦、柔和铺底", bpm: "60–78", recipe: "F–C–G–Am，三角波/FM PolySynth 钢琴（快起音、1.5s 衰减），八分分解和弦，正弦 pad，混响 4s，不加鼓" },
  { id: "corporate", name: "企业宣传 upbeat", hint: "积极向上、扫弦钟琴", bpm: "115–128", recipe: "I–vi–IV–V，PluckSynth 扫弦，FM 钟琴旋律，轻四拍底鼓加拍手，第 8 小节 riser 进副歌" },
  { id: "epic", name: "史诗预告", hint: "低音铺底、太鼓与重击", bpm: "80–100", recipe: "i–VI–III–VII 半拍感，FatOscillator 锯齿 pad，长衰减低音 MembraneSynth 太鼓叠噪声，失谐锯齿 braam，最后一击前留空" },
  { id: "suspense", name: "悬疑紧张", hint: "低频持续音、心跳滴答", bpm: "60–90", recipe: "小调半音，正弦+锯齿持续低音慢扫滤波，十六分单音脉冲，高频噪声滴答，MembraneSynth 心跳，偶尔小二度刺音" },
  { id: "synthwave", name: "复古合成器", hint: "八十年代霓虹感", bpm: "85–110", recipe: "Am–F–C–G，FatSawtooth pad，八分八度跳贝斯，门限混响军鼓，Chorus+PingPongDelay" },
  { id: "cute", name: "可爱俏皮", hint: "马林巴、尤克里里感", bpm: "100–125", recipe: "I–vi–ii–V（C 或 F 大调），正弦/轻 FM 马林巴（1ms 起音、0.3s 衰减），PluckSynth 扫弦，断奏方波贝斯，响指" },
  { id: "news", name: "新闻资讯", hint: "紧凑脉冲、定音鼓", bpm: "100–120", recipe: "小调/挂留和弦，十六分滤波方波根音，每小节首拍铜管冲击（锯齿+滤波包络），MembraneSynth 定音鼓，密 hi-hat" },
  { id: "guofeng", name: "国风五声", hint: "古筝笛子、五声音阶", bpm: "70–96", recipe: "宫调 C D E G A（不用 F、B），PluckSynth 古筝五声刮奏，正弦/三角波笛子加 5Hz 颤音，MembraneSynth 大鼓与高音木鱼，大厅混响" },
  { id: "trap", name: "卡点 Trap", hint: "重 808、密集 hi-hat", bpm: "130–150", recipe: "小调半拍感，长衰减 MembraneSynth 808 加失真与音高下滑，十六分 hi-hat 夹三十二分滚奏，第 3 拍军鼓/拍手，泵感" },
  { id: "ambient", name: "氛围铺底", hint: "缓慢 pad、稀疏钟音", bpm: "50–70", recipe: "Lydian/sus2，AMSynth pad（起音 3s、释放 6s），慢 AutoFilter，长延迟与混响，音阶内稀疏钟音" },
  { id: "funk", name: "律动 Vlog", hint: "放克贝斯、轻摇摆", bpm: "96–112", recipe: "Em7–A7 循环，MonoSynth 拨弦贝斯，方波短音 clav，十六分 swing" },
  { id: "house", name: "时尚 House", hint: "四拍底鼓、泵感切音", bpm: "120–126", recipe: "小七和弦切音，四拍底鼓，反拍开镲，增益自动化做侧链泵感" },
  { id: "chiptune", name: "8-bit 芯片", hint: "方波旋律、游戏感", bpm: "120–160", recipe: "可调脉宽方波旋律，三角波贝斯，噪声鼓，快速琶音代替和弦，不加效果" },
];

export const SFX_TYPES: SfxType[] = [
  { id: "whoosh", name: "嗖（转场）", use: "镜头或画面切换", recipe: "白/粉噪声过带通 Q1–2，中心 300→3kHz 再回落，0.2–0.5s，左到右声像" },
  { id: "reverse", name: "反向吸入", use: "切镜前的蓄力", recipe: "噪声 0.5–1s 指数渐强，在切点戛然而止" },
  { id: "pop", name: "Pop 弹出", use: "元素、贴纸出现", recipe: "正弦 600→200Hz 60ms 内下滑，0.1s 衰减；反向上滑是气泡声" },
  { id: "click", name: "点击", use: "按钮、UI 操作", recipe: "2–4kHz 带通噪声 10–30ms，叠 1.5kHz 短正弦" },
  { id: "typing", name: "打字", use: "文字逐字出现", recipe: "高通噪声短脉冲，间隔 50–120ms 随机，音量音高随机" },
  { id: "ding", name: "叮（提示）", use: "重点、要点出现", recipe: "FMSynth 钟声 harmonicity≈3.5，modIndex 从 10 衰减，载波 1–2kHz，衰减 1.2s" },
  { id: "success", name: "成功", use: "完成、打勾", recipe: "C6–E6–G6 三角波依次上行，间隔 80ms，少量混响" },
  { id: "error", name: "错误", use: "否定、踩坑", recipe: "150–200Hz 方波双脉冲，音高向下，低通" },
  { id: "counter", name: "数字滚动", use: "数据、计数", recipe: "每跳一位 3kHz 5ms tick，逐渐加快，停下接叮" },
  { id: "impact", name: "冲击", use: "标题砸下、重点", recipe: "MembraneSynth 50Hz + 低通噪声爆破，叠 45Hz 正弦长尾 1.5s" },
  { id: "riser", name: "上升 Riser", use: "高潮前蓄力", recipe: "噪声高通 200→8kHz 持续 2–4s，叠锯齿上滑与加快颤音" },
  { id: "downlifter", name: "下落", use: "冲击之后收尾", recipe: "音高下降、低通逐渐收拢的噪声与锯齿" },
  { id: "sparkle", name: "闪光", use: "亮点、魔法感", recipe: "2–5kHz 五声音级随机 FM 钟音每 30ms 一个，加延迟" },
  { id: "glitch", name: "故障", use: "科技、错误画面", recipe: "BitCrusher 加采样保持随机音高方波，断续重复 100–300ms" },
  { id: "tapestop", name: "磁带停", use: "急停、反转", recipe: "振荡器频率 0.6s 内指数下滑到 20Hz" },
  { id: "heartbeat", name: "心跳", use: "紧张、悬念", recipe: "MembraneSynth 50Hz 双击间隔 0.15s，每 0.8s 一次，低通" },
  { id: "boing", name: "Boing 滑哨", use: "综艺、搞笑", recipe: "正弦大幅滑音，加 15Hz 衰减颤音" },
  { id: "shutter", name: "快门", use: "定格、截图", recipe: "两个 3kHz 带通噪声短击，间隔 30ms" },
  { id: "page", name: "翻页", use: "章节切换", recipe: "带通噪声配 20–40Hz 随机调幅，150–300ms" },
];

export const musicStyleById = (id: string) => MUSIC_STYLES.find((m) => m.id === id);
export const visualStyleById = (id: string) => VISUAL_STYLES.find((v) => v.id === id);
