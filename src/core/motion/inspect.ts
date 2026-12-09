import { readingUnits } from "../caption-timing.ts";
import { readable } from "../checkup/first-frame.ts";
import { SILENT_CPS } from "../checkup/reading.ts";
import { isTall, platformZones, type Size } from "../safe-area.ts";
import { isVoiced, readSeconds } from "./voice.ts";
import { MAX_LOW_SHARE, MIN_CONTRAST } from "./legibility.ts";
import { BIG_TEXT, emptyPicture } from "./picture.ts";

/**
 * 用量出来的数据检查一镜（不靠眼看）：观众必须读懂的字停得够不够读完、有没有空转超过 3 秒的画面、字有没有被切掉 / 出画 /
 * 太小 / 压在平台按钮上 / 互相重叠。数据来自渲染器的 measure 模式（每 0.25 秒一个时刻）。
 */

export interface InspectText { text: string; rect: [number, number, number, number]; size: number; cut: boolean; caption: boolean; /** 量了的时刻才有：字的外轮廓上和背后画面对比度不够的点占多少（legibility.ts） */ lowContrast?: number }
export interface InspectFrame { t: number; texts: InspectText[]; /** 字以外画了多少东西（picture.ts）：中位数太小就是「画面只有字」 */ content?: number; change: number; moved: number; /** 和 2 秒前比，明显变了的像素占多少 */ moved2?: number; /** 和上一个新画面比，画面里有东西的地方一半以上变了 */ novel?: boolean }

/** 这一镜观众必须读懂的东西：在 from–to 秒之间，屏幕上要有这段字（或者画面上要能看出它） */
export interface MustRead {
  text: string;
  from: number;
  to: number;
  /** 这一条是靠画面（图形、动作）讲的，不要求屏幕上有这些字 */
  visual?: boolean;
}

export interface InspectFinding {
  at?: number;
  kind: "observed";
  /** 问题的类别（同一类最多修 5 次） */
  type: "dwell" | "idle" | "cut" | "offscreen" | "small" | "unsafe" | "overlap" | "missing" | "late" | "static" | "stale" | "rushed" | "contrast" | "empty";
  what: string;
  fix: string;
  /** false：页面改不了（比如字幕跟着配音走，一行本身就读不完），记成还剩的问题，不交回去改 */
  fixable?: false;
}

/** 同一个构图最多停多久（秒）：超过就是「在同一张图上叠加」（第三轮：画面要转换） */
export const MAX_STATIC = 4.5;
/** 和 2 秒前比变了的像素不到这个比例，算构图没换 */
const SAME_LAYOUT = 0.12;

/** 构图没换的几段：和 2 秒前比一直只变了一小块（加标注、数字跳动），连续超过 MAX_STATIC 秒 */
export function staticSpans(frames: InspectFrame[]): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let start: number | null = null;
  const withBack = frames.filter((f) => f.moved2 !== undefined);
  for (let i = 0; i < withBack.length; i++) {
    const f = withBack[i]!;
    const same = f.moved2! < SAME_LAYOUT;
    if (same && start === null) start = f.t - 2;
    if ((!same || i === withBack.length - 1) && start !== null) {
      const end = same ? f.t : withBack[i - 1]!.t;
      if (end - start > MAX_STATIC) out.push({ from: Math.max(0, start), to: end });
      start = null;
    }
  }
  return out;
}

/** 最大空转时间（秒）：画面没有任何变化 */
export const MAX_IDLE = 3;
/** 一帧里「几乎没变」：平均差不到 0.2%，明显变了的像素不到 0.2% */
const STILL = { mean: 0.002, moved: 0.002 };

const norm = (s: string) => s.replace(/[\s，。！？、；：,.!?;:“”"'‘’（）()]/gu, "");

/** 画面停住不动超过 MAX_IDLE 秒的几段 */
export function idleSpans(frames: InspectFrame[]): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let start: number | null = null;
  for (let i = 1; i < frames.length; i++) {
    const still = frames[i]!.change < STILL.mean && frames[i]!.moved < STILL.moved;
    if (still && start === null) start = frames[i - 1]!.t;
    if ((!still || i === frames.length - 1) && start !== null) {
      const end = still ? frames[i]!.t : frames[i - 1]!.t;
      if (end - start > MAX_IDLE) out.push({ from: start, to: end });
      start = null;
    }
  }
  return out;
}

/** 某段字在屏幕上连续出现最长的一段（秒） */
function longestVisible(frames: InspectFrame[], text: string, from: number, to: number, step: number): number {
  const want = norm(text);
  let best = 0;
  let run = 0;
  for (const f of frames) {
    if (f.t < from - 1e-6 || f.t > to + step) { run = 0; continue; }
    const seen = f.texts.some((x) => !x.caption && norm(x.text).includes(want)) || joined(f).includes(want);
    run = seen ? run + step : 0;
    best = Math.max(best, run);
  }
  return best;
}

/** 这段字第一次出现在屏幕上的时刻（from 之后） */
function firstSeen(frames: InspectFrame[], text: string, from: number): number | null {
  const want = norm(text);
  for (const f of frames) if (f.t >= from - 1e-6 && (f.texts.some((x) => !x.caption && norm(x.text).includes(want)) || joined(f).includes(want))) return f.t;
  return null;
}

/** 说到它之后多久内必须出现在画面上（秒） */
export const MAX_LATE = 0.8;

/**
 * 信息增量（短视频每一秒都要给新东西，镜头停太久、动画慢慢地还在讲同一件事就无聊；11-10 夜：读得完了，但又太慢）。
 * 新东西 = 新画面（画面里有东西的地方一半以上变了）或画面上出现一行新字（字幕不算）。两个新东西之间最多 MAX_STALE 秒。
 * 字多不是画面停住的理由：字停在原处让人读，画面在底下照样动、照样换（读得完见 readingStates）。
 * 参考片量下来（pace.ts 同一把尺子）：画面每分钟更新 49–110 次，中间隔 0.25–0.75 秒。
 */
export const MAX_STALE = 1.5;

/** 隔了 MAX_STALE 秒以上没有新东西的几段；hold 是结尾允许停住的秒数（落点留给观众感受） */
export function staleSpans(frames: InspectFrame[], o: { hold?: number } = {}): Array<{ from: number; to: number }> {
  if (!frames.some((f) => f.novel !== undefined)) return [];
  const seenText = new Set<string>();
  const news: number[] = [];
  for (const f of frames) {
    const fresh = f.texts.filter((x) => !x.caption && norm(x.text).length > 1).map((x) => norm(x.text)).filter((x) => !seenText.has(x));
    for (const x of fresh) seenText.add(x);
    if (f.novel || fresh.length) news.push(f.t);
  }
  const last = frames[frames.length - 1]!.t;
  const end = Math.max(news[news.length - 1] ?? 0, last - (o.hold ?? 0));
  const out: Array<{ from: number; to: number }> = [];
  [...news, end].reduce((a, b) => { if (b - a > MAX_STALE) out.push({ from: a, to: b }); return b; });
  return out;
}

/**
 * 读得完（字幕加画面上的字叠在一起，人还没看清就跳了，字多要停得久；11-10 夜：这样又太慢了）。
 * 读字和换画面分开算：字幕在固定的字幕带里，画面上的字停在原处，眼睛照样能读；画面在底下动、换，不用等字。
 * 读不完 = 字还没读完就没了。观众按出现的先后一段一段读（没有配音时只能默读，按每秒 4–5 个字，SILENT_CPS），
 * 前面的没读完，后面出来的字就要排队；换镜以后先花 GLANCE 秒看清新画面。字幕本身跟着配音走，每秒 4 个多字，
 * 几乎占满了读速，所以画面上另外再放一句话，后面的字就会读不完。
 */
export const GLANCE = 0.4;
export const READ_CPS = SILENT_CPS;

export interface CaptionLine { text: string; start: number; end: number }
/** 一段要读的字：from 出现、to 消失；need 是从出现到读完要多久（含排队） */
export interface ReadState { from: number; to: number; screen: number; caption: number; need: number; /** 这段字（报问题时点名用） */ text?: string }

/** 画面上的字从出现到消失（两次之间断开不到这么久算一直在：动画淡入淡出时量的那一帧可能正好看不见） */
const FLICKER = 0.5;

/**
 * 这一镜里每段要读的字：字幕每一行（显示到下一行开始，最后一行到镜头结束），画面上每一句新出现的字。
 * 和字幕说的是同一句（或其中一段）的画面字不另算；手机上读不清的小字（字高不到画面宽的 3%）不算。
 */
export function readingStates(frames: InspectFrame[], captions: CaptionLine[], seconds: number, width = 1080): ReadState[] {
  const step = frames.length > 1 ? frames[1]!.t - frames[0]!.t : 0.25;
  const spans = new Map<string, { from: number; last: number; units: number; text: string }>();
  for (const f of frames) {
    for (const x of f.texts) {
      const t = norm(x.text);
      if (x.caption || t.length < 2 || !readable(x.rect, width)) continue;
      const s = spans.get(t);
      if (!s) spans.set(t, { from: f.t, last: f.t, units: readingUnits(x.text), text: x.text.trim() });
      else if (f.t - s.last <= FLICKER + 1e-6) s.last = f.t;
    }
  }
  const items: Array<Omit<ReadState, "need">> = captions.map((c, k) => ({ from: c.start, to: k === captions.length - 1 ? Math.max(c.end, seconds) : c.end, screen: 0, caption: readingUnits(c.text), text: c.text }));
  for (const [t, s] of spans) {
    const to = Math.min(seconds, s.last + step);
    const heard = norm(captions.filter((c) => c.end > s.from - 0.5 && c.start < to).map((c) => c.text).join(""));
    if (!heard.includes(t)) items.push({ from: s.from, to, screen: s.units, caption: 0, text: s.text });
  }
  items.sort((a, b) => a.from - b.from || b.caption - a.caption);
  let busy = GLANCE;
  return items.map((x) => {
    const start = Math.max(x.from, busy);
    busy = start + (x.screen + x.caption) / READ_CPS;
    return { ...x, need: +(busy - x.from).toFixed(2) };
  });
}

/** 读不完的一段字报成问题：字幕自己就读不完的页面改不了；被画面上另外的字挤的，点名是哪几段字 */
function rushedFinding(r: ReadState, states: ReadState[], alone: ReadState[]): InspectFinding {
  const what = `${r.from.toFixed(1)} 秒出现的${r.caption ? `字幕（${Math.round(r.caption)} 个字）` : `画面字「${r.text ?? ""}」（${Math.round(r.screen)} 个字）`}到 ${r.to.toFixed(1)} 秒就没了，前后的字排着读，读完要到 ${(r.from + r.need).toFixed(1)} 秒`;
  if (!r.caption) return { at: r.from, kind: "observed", type: "rushed", what, fix: `这段字删掉，或者换成字幕正在说的关键词；要留就让它停在原处到 ${(r.from + r.need).toFixed(1)} 秒（画面照样可以动、可以换，字不跟着跳）` };
  if (alone.some((a) => Math.abs(a.from - r.from) < 0.01)) return { at: r.from, kind: "observed", type: "rushed", what: `${what}（字幕跟着配音走，这一行本身就读不完）`, fix: "页面改不了：旁白这一句要短一点，或者配音慢一点", fixable: false };
  // 挤占它的：在它之前出来、它出现时还没读完的，和它停留期间新出来的画面字
  const crowd = states.filter((x) => x.screen > 0 && x.text && x.from < r.to && x.from + x.need > r.from - 0.01).map((x) => `「${x.text}」`);
  return { at: r.from, kind: "observed", type: "rushed", what, fix: `${crowd.length ? `画面上另外的字${[...new Set(crowd)].join("")}占了读字幕的时间：删掉，或者换成字幕正在说的关键词` : "画面上和字幕不同的字删掉（只留字幕正在说的关键词，或者不放字）"}，让观众的眼睛留给字幕` };
}

/** 字还没读完就没了的几段（留 0.25 秒余量） */
export const rushedStates = (states: ReadState[]): ReadState[] => states.filter((s) => s.to - s.from + 0.25 < s.need);

/** 整条片的节奏：新东西（新画面或新的一行字）每分钟几个、中间隔多久、最长多久、超过 MAX_STALE 秒没新东西的时间占比 */
export function paceOf(frames: InspectFrame[], seconds: number, starts: number[] = []): { perMin: number; medianGap: number; longestGap: number; staleShare: number } {
  const seenText = new Set<string>();
  const news = new Set<number>(starts.map((t) => +t.toFixed(2)));
  for (const f of frames) {
    const fresh = f.texts.filter((x) => !x.caption && norm(x.text).length > 1).map((x) => norm(x.text)).filter((x) => !seenText.has(x));
    for (const x of fresh) seenText.add(x);
    if (f.novel || fresh.length) news.add(+f.t.toFixed(2));
  }
  const times = [...news].sort((a, b) => a - b);
  const gaps = times.map((t, i) => (times[i + 1] ?? seconds) - t).filter((g) => g > 0);
  const sorted = [...gaps].sort((a, b) => a - b);
  const stale = gaps.reduce((a, g) => a + Math.max(0, g - MAX_STALE), 0);
  return {
    perMin: +((times.length * 60) / Math.max(1, seconds)).toFixed(1),
    medianGap: +(sorted[Math.floor(sorted.length / 2)] ?? seconds).toFixed(2),
    longestGap: +(sorted[sorted.length - 1] ?? seconds).toFixed(2),
    staleShare: +(stale / Math.max(1, seconds)).toFixed(3),
  };
}

/** 一帧里所有非字幕的字连起来（必须读懂的字可能拆在几个元素里） */
const joined = (f: InspectFrame) => norm(f.texts.filter((x) => !x.caption).sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]).map((x) => x.text).join(""));

export function inspectShot(frames: InspectFrame[], o: { size: Size; seconds: number; mustRead?: MustRead[]; minText?: number; captionBand?: { top: number; bottom: number }; narration?: string; /** 结尾允许停住的秒数 */ hold?: number; /** 画进画面的字幕（这一镜里的秒数）：算阅读量用 */ captions?: CaptionLine[]; /** 这一镜要画出主体（讲解片）：除了字几乎什么都没画算「只有字」；通用的代码动画（标题卡等）不查 */ picture?: boolean }): InspectFinding[] {
  const findings: InspectFinding[] = [];
  const { width: W, height: H } = o.size;
  // 画面只有字：从头播下来，字以外几乎什么都没画（第 2 镜只剩一行字被当成做好）。字本身占了一成以上画面的（大字结论）不算
  const textArea = (f: InspectFrame) => f.texts.filter((x) => !x.caption).reduce((a, x) => a + Math.max(0, x.rect[2] - x.rect[0]) * Math.max(0, x.rect[3] - x.rect[1]), 0) / (W * H);
  const areas = frames.map(textArea).sort((a, b) => a - b);
  const bigText = areas.length > 0 && areas[Math.floor(areas.length / 2)]! >= BIG_TEXT;
  if (o.picture && !bigText && emptyPicture(frames.map((f) => f.content))) findings.push({ kind: "observed", type: "empty", what: "画面除了字几乎是空的：从头播下来，字以外没有画出主体", fix: "照画面说明把主体画出来（这一镜要看见的那个东西），字只是辅助；不要为了改别的问题把画面删空" });
  const step = frames.length > 1 ? frames[1]!.t - frames[0]!.t : 0.25;
  // 字号下限：短边 1080 时 36px（HyperFrames 是短边的 2.6%；手机竖屏我们更严）
  const min = o.minText ?? Math.round((Math.min(W, H) / 1080) * 36);
  // 必须读懂的字：停得够不够读完
  for (const m of o.mustRead ?? []) {
    if (m.visual) continue;
    const need = readSeconds(m.text, isVoiced(m.text, o.narration ?? ""));
    const seen = longestVisible(frames, m.text, m.from, Math.min(o.seconds, Math.max(m.to, m.from + need)), step);
    if (seen === 0) findings.push({ at: m.from, kind: "observed", type: "missing", what: `「${m.text}」应该在 ${m.from.toFixed(1)}–${m.to.toFixed(1)} 秒出现在画面上，但没有找到`, fix: "在说到它的时候把这段字放到画面上（不算字幕）" });
    else {
      const first = firstSeen(frames, m.text, Math.max(0, m.from - 0.5));
      if (first !== null && first > m.from + MAX_LATE) findings.push({ at: m.from, kind: "observed", type: "late", what: `说到它是 ${m.from.toFixed(1)} 秒，「${m.text}」${first.toFixed(1)} 秒才出现在画面上`, fix: "说到它的时候就让它出现（画面钉在这个词上）" });
    }
    if (seen > 0 && seen + step < need) findings.push({ at: m.from, kind: "observed", type: "dwell", what: `「${m.text}」只停了约 ${seen.toFixed(1)} 秒，读完要 ${need.toFixed(1)} 秒`, fix: `让它至少停 ${need.toFixed(1)} 秒再变化或离场` });
  }
  // 没有新东西（一个原因只报一次：报了这条，同一段的构图不变、空转就不再报）
  // 读得完：每段字停到观众读完（字幕 + 和字幕不是同一句的画面字，排着读）
  const states = frames.some((f) => f.novel !== undefined) ? readingStates(frames, o.captions ?? [], o.seconds, W) : [];
  const rushed = rushedStates(states);
  // 一个原因只报一次：落在读不完的画面里的「停得不够读」不再单独报
  for (let i = findings.length - 1; i >= 0; i--) {
    const at = findings[i]!.at ?? -1;
    if (findings[i]!.type === "dwell" && rushed.some((r) => at >= r.from - 0.3 && at < r.to)) findings.splice(i, 1);
  }
  // 字幕跟着配音走，页面改不了：只有字幕、没有任何画面字也读不完的那一行，记下来但不交回去改
  const alone = rushedStates(readingStates([], o.captions ?? [], o.seconds, W));
  for (const r of rushed) findings.push(rushedFinding(r, states, alone));
  const stales = staleSpans(frames, { hold: o.hold });
  const covered = (s: { from: number; to: number }) => stales.some((x) => x.from <= s.from + 0.5 && x.to >= s.to - 0.5);
  for (const s of stales) findings.push({ at: s.from, kind: "observed", type: "stale", what: `${s.from.toFixed(1)}–${s.to.toFixed(1)} 秒没有新东西（${(s.to - s.from).toFixed(1)} 秒）：画面一直在讲同一件事`, fix: `画面不等字：每 1 秒左右给一个明显的变化（主体做下一个动作、镜头推近或移到下一个地方、东西变形或换位、数字跳、新东西进来），字留在原处不跟着跳；同一个构图不要停超过 ${MAX_STALE} 秒` });
  // 构图停住、只在叠加（空转已经报的那段不再报）
  const idles = idleSpans(frames).filter((x) => !covered(x));
  for (const s of staticSpans(frames)) {
    if (covered(s)) continue;
    if (idles.some((x) => x.from <= s.from + 0.5 && x.to >= s.to - 0.5)) continue;
    findings.push({ at: s.from, kind: "observed", type: "static", what: `${s.from.toFixed(1)}–${s.to.toFixed(1)} 秒构图基本没换（${(s.to - s.from).toFixed(1)} 秒，只在同一张图上加东西）`, fix: "按拍点换构图：镜头推近 / 平移到下一个东西、钻进物件里出现下一个场景、形状变成下一个形状" });
  }
  // 空转
  for (const s of idles) findings.push({ at: s.from, kind: "observed", type: "idle", what: `${s.from.toFixed(1)}–${s.to.toFixed(1)} 秒画面完全不动（${(s.to - s.from).toFixed(1)} 秒）`, fix: "这段时间里让画面跟着旁白推进一步（新的标注、镜头推近、数据变化），不要用一直呼吸的循环动画凑" });
  // 版面：每种问题每段字只报一次
  const seen = new Set<string>();
  const once = (key: string, f: InspectFinding) => { if (!seen.has(key)) { seen.add(key); findings.push(f); } };
  const zones = isTall(o.size) ? platformZones(o.size) : [];
  for (const f of frames) {
    const texts = f.texts.filter((x) => norm(x.text).length > 0);
    for (const x of texts) {
      const [l, t, r, b] = x.rect;
      if (x.cut) once(`cut|${x.text}`, { at: f.t, kind: "observed", type: "cut", what: `「${x.text}」被外框切掉了一部分`, fix: "放大外框或缩短这段字" });
      if (l < -2 || t < -2 || r > W + 2 || b > H + 2) once(`off|${x.text}`, { at: f.t, kind: "observed", type: "offscreen", what: `「${x.text}」有一部分出了画面`, fix: "整段字放回画面里（留出安全边）" });
      if (!x.caption && x.lowContrast !== undefined && x.lowContrast > MAX_LOW_SHARE) once(`contrast|${x.text}`, { at: f.t, kind: "observed", type: "contrast", what: `「${x.text}」压在画面上看不清（字的轮廓上 ${Math.round(x.lowContrast * 100)}% 和背后对比度不到 ${MIN_CONTRAST}:1）`, fix: "字挪到干净的地方，或者给字加一块底板、一圈深色描边或投影，和背后拉开（深底配白字、浅底配深字）" });
      if (x.size < min && norm(x.text).length >= 2) once(`small|${x.text}`, { at: f.t, kind: "observed", type: "small", what: `「${x.text}」字号约 ${Math.round(x.size)}px，手机上太小（至少 ${min}px）`, fix: `字号至少 ${min}px，或者删掉这段字` });
      if (!x.caption && o.captionBand) {
        const ov = Math.max(0, Math.min(b, o.captionBand.bottom) - Math.max(t, o.captionBand.top));
        if (ov > 0.3 * (b - t)) once(`band|${x.text}`, { at: f.t, kind: "observed", type: "unsafe", what: `「${x.text}」压在字幕带上（${o.captionBand.top}–${o.captionBand.bottom}px），会和字幕叠在一起`, fix: "移到字幕带上面" });
      }
      if (!x.caption) for (const z of zones) {
        const [zl, zt, zr, zb] = z.box;
        const ov = Math.max(0, Math.min(r, zr) - Math.max(l, zl)) * Math.max(0, Math.min(b, zb) - Math.max(t, zt));
        if (ov > 0.3 * (r - l) * (b - t)) once(`zone|${z.name}|${x.text}`, { at: f.t, kind: "observed", type: "unsafe", what: `「${x.text}」压在平台的${z.name}上，会被挡住`, fix: "移到安全区里" });
      }
    }
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        const a = texts[i]!.rect, c = texts[j]!.rect;
        const ov = Math.max(0, Math.min(a[2], c[2]) - Math.max(a[0], c[0])) * Math.max(0, Math.min(a[3], c[3]) - Math.max(a[1], c[1]));
        const small = Math.min((a[2] - a[0]) * (a[3] - a[1]), (c[2] - c[0]) * (c[3] - c[1]));
        if (small > 0 && ov > 0.25 * small) once(`ov|${texts[i]!.text}|${texts[j]!.text}`, { at: f.t, kind: "observed", type: "overlap", what: `「${texts[i]!.text}」和「${texts[j]!.text}」叠在一起`, fix: "错开位置或时间" });
      }
    }
  }
  return findings;
}
