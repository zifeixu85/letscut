import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { barEnergy, barsFor, musicGrid, type MusicGrid } from "../../core/motion/music.ts";
import { placeSfx, sfxInfo, type SfxEvent, type SfxId } from "../../core/motion/sfx.ts";
import { styleFromTheme, type StyleSpec } from "../../core/motion/style.ts";
import { motionTheme } from "../../core/motion/themes.ts";
import { captionBand } from "../../core/motion/captions.ts";
import { copyCheck, copyLine, COPY_KIND } from "../../core/motion/copy.ts";
import { GLANCE, paceOf, READ_CPS, readingStates, rushedStates, type InspectFrame } from "../../core/motion/inspect.ts";
import { captionLines } from "../../core/motion/voice.ts";
import { readingUnits } from "../../core/caption-timing.ts";
import { isTall } from "../../core/safe-area.ts";
import type { ReasoningEffort } from "../../core/agent-effort.ts";
import { DATA_ROOT } from "../config.ts";
import { buildMotionPage } from "../../core/motion/page.ts";
import { encodeArgs } from "../encode.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { assemble, craftShot, reuseShot, type CraftDraft, type CraftResult, type CraftStage } from "./craft.ts";
import { writePage, type OneThing, type strictReview, type WriteBrief } from "./craft-ai.ts";
import { hookTest, proposeStyles, proposeVibeDirections, viewerScan, writeVibeScript, type HookResult, type ViewerScan, type VibeDirection, type VibeShot, type VibeStructure } from "./film-ai.ts";
import { contentArea } from "./film.ts";
import { renderShotVideo } from "./renderer.ts";
import { measureBed, mixFilm, musicGainFor, renderMusic, speechGap, soundFindings, type BedReport, type SoundFinding } from "./sound.ts";
import { localVoice, type Voiced } from "./voice.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * 第三轮的整片流程（docs/requests/storyboard-direction.md「第三轮」）：声音先行，音乐当时钟。
 * 方向（带主角和音乐数字）→ 分镜（画面上的字、旁白、节拍、强度）→ 每镜长度按小节取整（画面上的字读得完、配音放得下、
 * 每个节拍至少一小节）→ 背景音乐按整片长度和每小节强度本机合成 → 每镜按拍点写页面、量、严格复查、改 → 音效按量出来的画面事件
 * 和写页面的 AI 给的清单放上、卡在十六分音符上 → 混两版：「只有音乐 + 画面字」「音乐 + 配音」→ 量背景声和音效密度。
 */

export const VIBE_DIR = join(DATA_ROOT, "motion", "vibe");

export interface VibeOptions {
  seconds?: number;
  direction?: number;
  /** 不要用的世界或比喻（比如参考片里已有的） */
  avoid?: string;
  /** 两幕式反差 */
  structure?: VibeStructure;
  /** 旁白字幕画进画面（两版都有；没有配音的那版靠它读旁白）。默认画 */
  captions?: boolean;
  /** 用户自己的要求（他在对话里说的、或他用的别的 Skill 定的做法）：优先于这里的默认做法，开头检查也按它判断 */
  userBrief?: string;
  voice?: string;
  fps?: number;
  concurrency?: number;
  redo?: number[];
  reviewer?: false;
  usage?: { projectDir: string; label: string };
  signal?: AbortSignal;
  onLog?: (line: string) => void;
}

export interface VibeShotResult {
  index: number;
  script: VibeShot;
  start: number;
  seconds: number;
  bars: number;
  voice: Voiced;
  result: CraftResult;
  sfx: SfxEvent[];
}

export interface VibeResult {
  dir: string;
  topic: string;
  direction: VibeDirection;
  directions: VibeDirection[];
  seconds: number;
  grid: MusicGrid;
  music: string;
  /** 只有音乐 + 画面字 */
  textVersion: string;
  /** 音乐 + 配音 */
  voiceVersion: string;
  shots: VibeShotResult[];
  /** 开头 3 秒的检查 */
  hook: (HookResult & { retried?: boolean }) | null;
  /** 信息增量：新东西每分钟几个、中间隔多久 */
  pace: ReturnType<typeof paceOf>;
  /** 当观众的 AI 按秒看的结果 */
  viewer: ViewerScan | null;
  sound: { text: { bed: BedReport; findings: SoundFinding[] }; voice: { bed: BedReport; findings: SoundFinding[] }; sfxPerMinute: number; voiceOverMusic: { atZero: number; musicGain: number; final: number } };
}

interface Plan { topic: string; oneThing: { core: string; takeaway: string; example: string }; directions: VibeDirection[]; chosen: number; scripts: Record<string, VibeShot[]> }

const SIZES = { "9:16": { width: 1080, height: 1920 }, "16:9": { width: 1920, height: 1080 }, "1:1": { width: 1080, height: 1080 }, "3:4": { width: 1080, height: 1440 } } as const;
/** 配音在一镜里晚开始一点（第一个构图先站住） */
const VOICE_LEAD = 0.25;

/** 落点之后画面停一停，留给观众感受（第三轮补充：情绪） */
/** 落点那一镜结尾停住的秒数（2 秒太慢，减到 1 秒；整片最后还有一小节音乐收尾） */
export const LANDING_HOLD = 1;
export const isLanding = (s: Pick<VibeShot, "role">): boolean => /落点/.test(s.role ?? "");

/** 一句画面上的字要不要另外读：旁白（字幕）里已经有这几个字就不用 */
const extraUnits = (line: string, narration: string): number => {
  const n = (x: string) => x.replace(/[\s，。！？、；：,.!?;:“”"'‘’（）()]/gu, "");
  return n(narration).includes(n(line)) ? 0 : readingUnits(line);
};

/** 一个节拍的字要读多久：画面上另外的字 + 平摊到这一拍的旁白字幕（换画面不用等，见 readingStates） */
const beatNeed = (s: VibeShot, line: string | undefined): number => ((line ? extraUnits(line, s.narration) : 0) + readingUnits(s.narration) / Math.max(1, s.beats.length)) / READ_CPS;

/** 配音说完到换镜留多久（下一镜的配音再晚 VOICE_LEAD 开始，两句之间一共停半秒左右） */
const VOICE_TAIL = 0.25;

/**
 * 讲解片按半小节取整（换镜落在第 1 拍或第 3 拍上）。按整小节取整读得完但太慢：120 拍的音乐
 * 一小节 2 秒，配音 4.1 秒的镜头会被拉到 6 秒。分镜台的数据现在只收整数小节，所以 shotBars 默认还是整小节。
 */
export const VIBE_STEP = 0.5;

/**
 * 每镜几小节：配音放得下、字读得完，按 step 小节取整（1 是整小节，最少 2 小节；0.5 是半小节，最少 1.5 小节）。
 * 读字按没有配音的版本算（默读，每秒 4.5 个字），换镜后看清画面只算一次 GLANCE；画面在字停着的时候照样动，不为它加时间。
 * step 0.5 时可能返回 2.5：音乐每小节的强度用 barEnergy 按时间取，不要按小节数一镜一镜地铺。
 */
export function shotBars(s: VibeShot, voiceSeconds: number, grid: MusicGrid, step: 1 | 0.5 = 1): number {
  const hold = isLanding(s) ? LANDING_HOLD : 0;
  const reading = GLANCE + s.beats.reduce((a, b) => a + beatNeed(s, b.line), 0) + hold;
  const voice = voiceSeconds + VOICE_LEAD + VOICE_TAIL + hold;
  // 每个节拍至少一拍（四分音符）
  const beats = s.beats.length * grid.beat;
  return barsFor(Math.max(reading, voice, beats), grid, step === 1 ? 2 : 1.5, false, step);
}

/** 一镜的节拍落在哪几秒：按每拍要读多久分时间（字多的拍长一点），卡在拍子上（四分音符）；字跟着节拍出现，停到下一个出字的节拍 */
export function beatPlan(s: VibeShot, bars: number, grid: MusicGrid): { beats: NonNullable<WriteBrief["beats"]>; mustRead: WriteBrief["mustRead"] } {
  const seconds = bars * grid.bar;
  // 分时间的权重：每拍的画面都要被看到一眼，再加上这一拍要读的字
  const needs = s.beats.map((b) => GLANCE + beatNeed(s, b.line));
  const sum = needs.reduce((a, b) => a + b, 0) || 1;
  const slots = Math.round(seconds / grid.beat);
  const at: number[] = [];
  let acc = 0;
  for (const [k, n] of needs.entries()) {
    const want = Math.round(((acc / sum) * seconds) / grid.beat);
    const slot = k === 0 ? 0 : Math.min(slots - (needs.length - k), Math.max(want, Math.round(at[k - 1]! / grid.beat) + 1));
    at.push(+(slot * grid.beat).toFixed(3));
    acc += n;
  }
  const beats = s.beats.map((b, k) => ({ at: at[k]!, action: b.new ? `${b.action}（这一拍观众新得到的：${b.new}）` : b.action, ...(b.line ? { line: b.line } : {}) }));
  // 没挂在节拍上的字：按顺序放到还没有字的节拍上
  const free = s.lines.filter((l) => !s.beats.some((b) => b.line === l));
  for (const l of free) { const k = beats.findIndex((b) => !b.line); if (k >= 0) beats[k]!.line = l; }
  const mustRead = beats.filter((b) => b.line).map((b, k, all) => ({ text: b.line!, from: +(b.at + 0.3).toFixed(2), to: +Math.min(seconds, all[k + 1]?.at ?? seconds).toFixed(2) }));
  return { beats, mustRead };
}

/** 音效卡在十六分音符上（离得近才挪，最多挪 0.08 秒） */
export function snapToGrid(events: SfxEvent[], grid: MusicGrid): SfxEvent[] {
  const step = grid.beat / 4;
  return events.map((e) => {
    if (e.exact) return e;
    const q = Math.round(e.at / step) * step;
    return Math.abs(q - e.at) <= 0.08 ? { ...e, at: +q.toFixed(3) } : e;
  });
}

/** 画面说明前标上这一镜在情绪曲线里的位置；落点那一镜最后停住 */
function shotPicture(s: VibeShot): string {
  if (!s.role) return s.picture;
  return `【${s.role}】${s.picture}${isLanding(s) ? `（这是落点：最后一个节拍的画面停住，留 ${LANDING_HOLD} 秒给观众感受，只有很轻的呼吸感，不再出新东西）` : ""}`;
}

const sfxId = (name: string): SfxId | null => {
  const n = name.trim().toLowerCase();
  return sfxInfo(n) ? (n as SfxId) : null;
};

async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]!, i); } }));
  return out;
}

/** 一镜的写页面说明（整片和风格小样共用） */
export function vibeBrief(x: { topic: string; oneThing: OneThing; d: VibeDirection; script: VibeShot[]; i: number; bars: number; seconds: number; grid: MusicGrid; size: { width: number; height: number }; style: StyleSpec; until?: number; captions?: boolean }): WriteBrief {
  const { topic, d, script, i, size } = x;
  const s = script[i]!;
  const plan_ = beatPlan(s, x.bars, x.grid);
  const until = x.until ?? x.seconds;
  const safe = contentArea(size);
  return {
    topic, oneThing: x.oneThing, direction: { name: d.name, oneLine: d.oneLine, beats: d.beats }, style: x.style,
    index: i + 1, total: script.length, size, seconds: until, narration: s.narration, picture: shotPicture(s),
    cues: [], mustRead: plan_.mustRead.filter((m) => m.from < until - 0.5).map((m) => ({ ...m, to: Math.min(m.to, until) })),
    safe: { ...safe, bottom: isTall(size) ? safe.bottom : Math.round(size.height * 0.9) }, caption: x.captions === false ? { top: size.height, bottom: size.height } : captionBand(size),
    before: i > 0 ? script[i - 1]!.picture : undefined, after: i + 1 < script.length ? script[i + 1]!.picture : undefined, opening: i === 0,
    beats: plan_.beats.filter((b) => b.at < until), music: { bpm: d.music.bpm, bar: x.grid.bar }, protagonist: d.protagonist, ...(isLanding(s) && !x.until ? { hold: LANDING_HOLD } : {}),
    lines: x.until ? plan_.beats.filter((b) => b.at < until && b.line).map((b) => b.line!) : s.lines,
  };
}

interface Loaded { dir: string; log: (line: string) => Promise<void>; plan: Plan; d: VibeDirection; script: VibeShot[] }

/** 一个题目（加上长度、结构、用户要求）放在哪个目录 */
export function vibeDir(topic: string, o: Pick<VibeOptions, "seconds" | "structure" | "userBrief"> = {}): string {
  const key = createHash("sha1").update(`v3.1|${topic}|${o.seconds ?? 60}${o.structure ? `|${o.structure}` : ""}${o.userBrief?.trim() ? `|${o.userBrief.trim()}` : ""}`).digest("hex").slice(0, 12);
  return join(VIBE_DIR, key);
}

/** 方向和分镜（有缓存就用缓存） */
async function loadPlan(topic: string, o: VibeOptions): Promise<Loaded> {
  const dir = vibeDir(topic, o);
  await mkdir(dir, { recursive: true });
  const log = async (line: string) => { o.onLog?.(line); await appendFile(join(dir, "log.txt"), `${new Date().toISOString()} ${line}\n`); };
  const planFile = join(dir, "plan.json");
  let plan: Plan;
  if (existsSync(planFile)) plan = JSON.parse(await readFile(planFile, "utf8")) as Plan;
  else {
    await log(`出创意方向：${topic}`);
    const d = await proposeVibeDirections(topic, { avoid: o.avoid, structure: o.structure, userBrief: o.userBrief, usage: o.usage, signal: o.signal });
    plan = { topic, oneThing: d.oneThing, directions: d.directions, chosen: 0, scripts: {} };
  }
  plan.chosen = Math.min(o.direction ?? plan.chosen, plan.directions.length - 1);
  const d = plan.directions[plan.chosen]!;
  await log(`方向「${d.name}」：${d.oneLine}｜主角：${d.protagonist}｜情绪：${d.emotion ?? "（无）"}｜${d.aspect}｜音乐 ${d.music.palette} ${d.music.bpm} bpm ${d.music.root} ${d.music.scale}`);
  if (!plan.scripts[String(plan.chosen)]) {
    await log("写分镜");
    plan.scripts[String(plan.chosen)] = await writeVibeScript(topic, plan.oneThing, d, { seconds: o.seconds, structure: o.structure, userBrief: o.userBrief, usage: o.usage, signal: o.signal });
  }
  await writeAtomic(planFile, JSON.stringify(plan, null, 1));
  // 文案检查（没有悬念、没有钩子、AI 味重）：先只量、记下来，不拦
  const copy = copyCheck({ directions: plan.directions, shots: plan.scripts[String(plan.chosen)]! });
  await log(`文案：${copyLine(copy)}${copy.hits.length ? `｜${copy.hits.slice(0, 6).map((h) => `${h.where}${COPY_KIND[h.kind]}`).join("、")}` : ""}`);
  return { dir, log, plan, d, script: plan.scripts[String(plan.chosen)]! };
}

/** 读得完吗：每镜按画进去的字幕和量出来的画面字算，没有配音、只能默读的版本 */
export function readingOfShots(shots: Array<{ seconds: number; narration: string; chars: Voiced["chars"]; measure?: InspectFrame[] }>, width = 1080): { states: number; rushed: number; over: number } {
  let states = 0, rushed = 0, over = 0;
  for (const s of shots) {
    if (!s.measure?.length) continue;
    const caps = captionLines(s.narration, s.chars, 14).map((c) => ({ text: c.text, start: c.start + VOICE_LEAD, end: c.end + VOICE_LEAD }));
    const st = readingStates(s.measure, caps, s.seconds, width);
    states += st.length;
    rushed += rushedStates(st).length;
    over += st.reduce((a, x) => a + Math.max(0, x.need - (x.to - x.from)), 0);
  }
  return { states, rushed, over: +over.toFixed(1) };
}

/** 一个视频里几个时刻的截图横着排成一张（给当观众的 AI 看） */
async function framesStrip(video: string, times: number[], width: number, out: string, signal?: AbortSignal): Promise<Buffer> {
  const inputs = times.flatMap((t) => ["-ss", t.toFixed(2), "-i", video]);
  const graph = `${times.map((_, k) => `[${k}:v]trim=end_frame=1,scale=${width}:-2[f${k}]`).join(";")};${times.map((_, k) => `[f${k}]`).join("")}hstack=inputs=${times.length}[out]`;
  await run(FFMPEG, ["-y", "-v", "error", ...inputs, "-filter_complex", graph, "-map", "[out]", "-frames:v", "1", "-q:v", "3", out], { signal });
  return readFile(out);
}

/** 前 3 秒的检查：第一镜成片的 0–3 秒截图 + 这段时间里的字幕 */
async function openingTest(o: { video: string; narration: string; voice: Pick<Voiced, "chars"> | null; offset?: number; topic: string; userBrief?: string; usage?: VibeOptions["usage"]; signal?: AbortSignal }): Promise<HookResult | null> {
  try {
    const sheet = await framesStrip(o.video, [0, 0.75, 1.5, 2.25, 2.95], 360, join(o.video, "..", "hook.jpg"), o.signal);
    const n = (o.voice?.chars ?? []).filter((c) => c.start + (o.offset ?? VOICE_LEAD) < 3).length;
    return await hookTest({ topic: o.topic, sheet, captions: [...o.narration].slice(0, n).join(""), userBrief: o.userBrief, usage: o.usage, signal: o.signal });
  } catch (e) {
    if (o.signal?.aborted) throw e;
    return null;
  }
}

/** 整条片按秒给当观众的 AI 看：每秒一张截图（每行 10 张）+ 每镜的旁白和画面上的字 */
async function scanFilm(o: { video: string; seconds: number; shots: VibeShotResult[]; work: string; usage?: VibeOptions["usage"]; signal?: AbortSignal }): Promise<ViewerScan | null> {
  try {
    const perRow = 10;
    const sheet = join(o.work, "scan.jpg");
    await run(FFMPEG, ["-y", "-v", "error", "-i", o.video, "-vf", `fps=1,scale=160:-2,tile=${perRow}x${Math.ceil(o.seconds / perRow)}`, "-frames:v", "1", "-q:v", "4", sheet], { signal: o.signal });
    const captions = o.shots.map((x) => `${x.start.toFixed(1)}–${(x.start + x.seconds).toFixed(1)} 秒：${x.script.narration}${x.script.lines.length ? `（画面上的字：${x.script.lines.join(" / ")}）` : ""}`).join("\n");
    return await viewerScan({ sheets: [await readFile(sheet)], perRow, seconds: o.seconds, captions, usage: o.usage, signal: o.signal });
  } catch (e) {
    if (o.signal?.aborted) throw e;
    return null;
  }
}

export interface VibeShotJob {
  topic: string;
  oneThing: OneThing;
  /** proposeVibeDirections 给的方向（风格、音乐、主角、情绪） */
  direction: VibeDirection;
  /** writeVibeScript 给的整份分镜（前后镜的画面要拿来接） */
  script: VibeShot[];
  /** 这是第几镜（从 0 开始） */
  index: number;
  /** 这一镜几小节（shotBars 算的）；长度 = 小节数 × 一小节 */
  bars: number;
  /** 音乐的拍子（musicGrid）；不给就按方向的音乐算 */
  grid?: MusicGrid;
  /** 用这个风格（默认方向的风格） */
  style?: StyleSpec;
  size: { width: number; height: number };
  fps?: number;
  /** 这一镜的工作目录（做好的会沿用） */
  dir: string;
  /** 这一镜的配音（本机配音 localVoice 给的）：字幕按它的每个字走；没有就没有字幕 */
  voice: Pick<Voiced, "chars"> | null;
  /** 配音在这一镜里从第几秒开始（默认 VOICE_LEAD） */
  voiceOffset?: number;
  /** 旁白字幕画进画面，默认画；不画时（分镜台的项目里字幕单独一层）字幕带照样留空、读得完照样算字幕 */
  captions?: boolean;
  /** 第一版页面已经有了（只是长度变了，沿用上一版）：不让 AI 重写，只渲一遍 */
  initialHtml?: string;
  userBrief?: string;
  /** 不沿用做好的，重做 */
  redo?: boolean;
  /** 换掉写页面 / 严格复查的 AI（测试、分镜台的快档检查用）；false 是不复查 */
  writer?: typeof writePage;
  reviewer?: typeof strictReview | false;
  usage?: VibeOptions["usage"];
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  /** 最多改几轮（默认 FIX_ROUNDS）；到了照样出片，还剩的问题列在 result.known 里 */
  rounds?: number;
  /** 静态帧（renderVibeStill）写好的页面：不再写第一版，直接出小样、量、复查（和 initialHtml 不同，照常改） */
  draftHtml?: string;
  /** 每一步在做什么（第几轮 / 共几轮、写 / 出小样 / 复查 / 改 / 渲染 / 开头检查） */
  onStage?: (stage: CraftStage, message: string) => void;
  /** 第一张没有硬伤的小样（只交一次） */
  onDraft?: (d: CraftDraft) => void | Promise<void>;
  /** 写页面、改页面、复查的思考强度；不给就和以前一样 */
  effort?: ReasoningEffort;
}

/**
 * 交互时最多改几轮（安装版里曾等 26 分钟一张画面都没出来；opus 上一轮 4–5 分钟）。
 * 改两轮还没过的问题记成还剩的问题，照样出片，用户可以说「再改一轮」。
 */
export const FIX_ROUNDS = 2;

export interface VibeShotDone {
  result: CraftResult;
  /** 这一镜的长度（秒） */
  seconds: number;
  /** 这一镜的音效：时间是这一镜里的秒数，没有卡拍（合成时加上镜头起点，再用 snapToGrid 卡到整片的拍子上；页面报的 exact 不挪） */
  sfx: SfxEvent[];
  /** 第一镜才有：开头 3 秒的检查 */
  hook: (HookResult & { retried?: boolean }) | null;
  reused: boolean;
}

/**
 * 按讲解片的规矩做一镜（整片流程和分镜台共用，规矩只有这一份）：小节、拍点、风格、情绪、读得完 → 写页面、量、复查、改；
 * 第一镜再过开头 3 秒的检查；最后从页面报的事件和量出来的画面变化取音效。
 */
export async function craftVibeShot(j: VibeShotJob): Promise<VibeShotDone> {
  const i = j.index;
  const s = j.script[i]!;
  const grid = j.grid ?? musicGrid(j.direction.music, 1);
  const seconds = +(j.bars * grid.bar).toFixed(3);
  const offset = j.voiceOffset ?? VOICE_LEAD;
  // 有旁白就有字幕：画进画面，或者在项目里单独一层；两种都要把字幕带留空、把字幕算进阅读量
  const subtitles = Boolean(j.voice?.chars.length);
  const captions = j.captions !== false && subtitles;
  const brief = vibeBrief({ topic: j.topic, oneThing: j.oneThing, d: j.direction, script: j.script, i, bars: j.bars, seconds, grid, size: j.size, style: j.style ?? j.direction.style ?? styleFromTheme(motionTheme()), captions: subtitles });
  // 字幕跟配音走（配音在这一镜里晚 offset 秒开始）；两版画面一样，没有配音的那版也照这个时间读
  // 讲解片的每一镜都要画出主体：只有字算硬伤
  const base = { brief, voiceOffset: offset, chars: j.voice?.chars ?? [], fps: j.fps ?? 30, dir: j.dir, captions, subtitles, picture: true, effort: j.effort, signal: j.signal };
  const reused = j.redo ? null : await reuseShot(base);
  let said = "";
  // 沿用上一版页面时只渲一遍（不再让 AI 改）
  const keep = j.initialHtml ? { maxRounds: 0, maxPerType: 0, reviewer: false as const } : { maxRounds: j.rounds ?? FIX_ROUNDS };
  const craft = (initialHtml: string | undefined, o: { maxRounds?: number; draft?: boolean } = {}) => craftShot({
    ...base, initialHtml, writer: j.writer, reviewer: j.reviewer, usage: j.usage, ...keep, ...(o.maxRounds !== undefined ? { maxRounds: o.maxRounds } : {}),
    onProgress: (_p, m, stage) => { if (stage) j.onStage?.(stage, m); if (m !== said) { said = m; j.onLog?.(`第 ${i + 1} 镜：${m}`); } },
    ...(o.draft && j.onDraft ? { onDraft: j.onDraft } : {}),
  });
  let result = reused ?? await craft(j.initialHtml ?? j.draftHtml, { draft: true });
  let hook: VibeShotDone["hook"] = null;
  // 第一镜：前 3 秒的检查（观众只看 3 秒，知不知道讲什么、想不想看），不合格带着意见重写一次；只是改长度时不查
  if (i === 0 && !j.initialHtml) {
    const test = () => (j.onStage?.({ round: 1, of: 1, step: "hook" }, "开头 3 秒的检查"), openingTest({ video: result.video, narration: s.narration, voice: j.voice, offset, topic: j.topic, userBrief: j.userBrief, usage: j.usage, signal: j.signal }));
    hook = await test();
    if (hook && !hook.ok) {
      j.onLog?.(`开头 3 秒没过（观众以为在讲「${hook.guess}」，想看 ${hook.stay}/10）：${hook.problem}`);
      // 只重写一次，接着改一轮就出片，不整套重来
      const again = await (j.writer ?? writePage)(brief, { previous: result.html, problems: [`开头 3 秒：${hook.problem}（这一镜讲的事、用的例子照分镜不变，只改呈现）`], usage: j.usage, signal: j.signal, effort: j.effort });
      result = await craft(again.html, { maxRounds: 1 });
      const second = await test();
      hook = second ? { ...second, retried: true } : hook;
    }
    if (hook) j.onLog?.(`开头 3 秒：观众以为在讲「${hook.guess}」，想看 ${hook.stay}/10，${hook.ok ? "过了" : "还是没过"}`);
  }
  // 音效：页面自己报的（和画面同一套公式，最准）或写页面的 AI 列的 + 按量出来的画面事件补 + 每镜开头的转场
  const fromPage = (result.events ?? []).flatMap((x) => { const id = sfxId(x.sound); return id ? [{ at: x.at, id, why: x.event || "页面报的事件", exact: true }] : []; });
  const semantic: SfxEvent[] = fromPage.length ? fromPage : (result.sfx ?? []).flatMap((x) => { const id = sfxId(x.sound); return id ? [{ at: x.at, id, why: x.event }] : []; });
  const sfx = placeSfx(result.measure ?? [], [...(i > 0 ? [{ at: 0, id: "whoosh" as SfxId, why: "换镜" }] : []), ...semantic], seconds);
  j.onLog?.(`第 ${i + 1} 镜${reused ? "沿用" : "完成"}：${result.rounds.length} 轮，剩 ${result.known.length} 个问题，${sfx.length} 个音效（页面报的 ${fromPage.length} 个）${result.reproducible ? "" : "，不可复现"}`);
  return { result, seconds, sfx, hook, reused: Boolean(reused) };
}

export async function makeVibeFilm(topic: string, o: VibeOptions = {}): Promise<VibeResult> {
  const { dir, log, plan, d, script } = await loadPlan(topic, o);
  const style = d.style ?? styleFromTheme(motionTheme());
  const work = join(dir, `d${plan.chosen + 1}`);
  const size = SIZES[d.aspect as keyof typeof SIZES] ?? SIZES["9:16"];
  const grid0 = musicGrid(d.music, 1);

  // 配音（配音版用；也用来定每镜的长度，两版画面一样）
  const voices = await pool(script, 3, (s) => localVoice(s.narration, { voice: o.voice, signal: o.signal }));
  const bars = script.map((s, i) => shotBars(s, voices[i]!.seconds, grid0, VIBE_STEP));
  const seconds = bars.map((b) => +(b * grid0.bar).toFixed(3));
  const starts = seconds.map((_, i) => seconds.slice(0, i).reduce((a, b) => a + b, 0));
  const total = seconds.reduce((a, b) => a + b, 0) + grid0.bar; // 最后多一小节让音乐收尾
  const grid = musicGrid(d.music, total);
  await log(`${script.length} 镜，${bars.join("+")} 小节（一小节 ${grid.bar.toFixed(2)} 秒），共 ${total.toFixed(1)} 秒`);

  // 背景音乐：每小节的强度跟着各镜的 energy，最后一小节收尾
  const energy = barEnergy(script.map((s, i) => ({ bars: bars[i]!, energy: s.energy })));
  const music = await renderMusic(d.music, total, energy, o.signal);
  await log(`音乐 ${music}`);

  let hook: (HookResult & { retried?: boolean }) | null = null;
  const shots = await pool(script, o.concurrency ?? 3, async (s, i) => {
    const done = await craftVibeShot({
      topic, oneThing: plan.oneThing, direction: d, script, index: i, bars: bars[i]!, size, fps: o.fps, dir: join(work, `shot${i + 1}`),
      voice: voices[i]!, captions: o.captions, userBrief: o.userBrief, redo: o.redo?.includes(i + 1), reviewer: o.reviewer, usage: o.usage, signal: o.signal, onLog: (l) => void log(l),
    });
    if (i === 0) hook = done.hook;
    const sfx = done.sfx.map((e) => ({ ...e, at: +(e.at + starts[i]!).toFixed(3) }));
    return { index: i + 1, script: s, start: starts[i]!, seconds: seconds[i]!, bars: bars[i]!, voice: voices[i]!, result: done.result, sfx } satisfies VibeShotResult;
  });

  // 画面接起来（最后多出来的一小节停在最后一帧，音乐在这里收尾）
  const list = join(work, "shots.txt");
  await writeFile(list, shots.map((s) => `file '${s.result.video.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
  const video = join(work, "video.mp4");
  const enc = await encodeArgs({ width: size.width, height: size.height, fps: o.fps ?? 30, quality: "high" });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-vf", `tpad=stop_mode=clone:stop_duration=${grid0.bar.toFixed(3)}`, ...enc, "-an", video], { signal: o.signal });
  const sfx = snapToGrid(shots.flatMap((s) => s.sfx), grid).sort((a, b) => a.at - b.at);
  const textAudio = await mixFilm({ seconds: total, music, sfx, out: join(work, "audio-text.m4a"), signal: o.signal });
  // 配音版的音乐音量：先量说话时人声比音乐高多少，再调到 VOICE_OVER_MUSIC_DB
  const voiceList = shots.map((s) => ({ at: s.start + VOICE_LEAD, file: s.voice.file }));
  const gapAtZero = await speechGap({ seconds: total, music, voices: voiceList, signal: o.signal });
  const musicGain = musicGainFor(gapAtZero);
  await log(`配音版：音乐不调时说话处人声比音乐高 ${gapAtZero.toFixed(1)} dB，音乐调 ${musicGain} dB → ${(gapAtZero - musicGain).toFixed(1)} dB`);
  const voiceAudio = await mixFilm({ seconds: total, music, musicGain, sfx: sfx.map((e) => ({ ...e, gain: (e.gain ?? sfxInfo(e.id)!.gain) - 3 })), voices: voiceList, out: join(work, "audio-voice.m4a"), signal: o.signal });
  const mux = async (audio: string, out: string) => { await run(FFMPEG, ["-y", "-v", "error", "-i", video, "-i", audio, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "copy", "-shortest", "-movflags", "+faststart", out], { signal: o.signal }); return out; };
  const textVersion = await mux(textAudio, join(work, "film-音乐和画面字.mp4"));
  const voiceVersion = await mux(voiceAudio, join(work, "film-音乐加配音.mp4"));
  await rm(video, { force: true }); // 拼好的无声画面只是中间文件（每次都从各镜重新拼）
  const [bedT, bedV] = await Promise.all([measureBed(textAudio, o.signal), measureBed(voiceAudio, o.signal)]);
  const sound = { text: { bed: bedT, findings: soundFindings(bedT, sfx, total) }, voice: { bed: bedV, findings: soundFindings(bedV, sfx, total) }, sfxPerMinute: +((sfx.length * 60) / total).toFixed(1), voiceOverMusic: { atZero: +gapAtZero.toFixed(1), musicGain, final: +(gapAtZero - musicGain).toFixed(1) } };
  // 信息增量：整条片的节奏（量出来的），再让一个没看过创作过程的 AI 当观众按秒看一遍
  const pace = paceOf(shots.flatMap((x) => (x.result.measure ?? []).map((f) => ({ ...f, t: f.t + x.start }))), total, shots.map((x) => x.start));
  const viewer = await scanFilm({ video: textVersion, seconds: total, shots, work, usage: o.usage, signal: o.signal });
  const reading = readingOfShots(shots.map((x) => ({ seconds: x.seconds, narration: x.script.narration, chars: x.voice.chars, measure: x.result.measure })), size.width);
  await log(`节奏：新东西每分钟 ${pace.perMin} 个，中间隔 ${pace.medianGap} 秒，最长 ${pace.longestGap} 秒没新东西；${reading.states} 个画面里 ${reading.rushed} 个读不完${viewer ? `；观众：想看完 ${viewer.stay}/10，想划走的 ${viewer.spans.length} 段` : ""}`);
  const result: VibeResult = { dir: work, topic, direction: d, directions: plan.directions, seconds: total, grid, music, textVersion, voiceVersion, shots, sound, hook, pace, viewer };
  await writeAtomic(join(work, "film.json"), JSON.stringify({
    topic, oneThing: plan.oneThing, direction: d, directions: plan.directions, chosen: plan.chosen, seconds: total, grid, music, textVersion, voiceVersion, sound, sfx, hook, pace, viewer, reading,
    copy: copyCheck({ directions: plan.directions, shots: script }),
    shots: shots.map((s) => ({ index: s.index, start: s.start, seconds: s.seconds, bars: s.bars, role: s.script.role, lines: s.script.lines, narration: s.script.narration, picture: s.script.picture, beats: s.script.beats, energy: s.script.energy, note: s.result.note, sheet: s.result.sheet, phoneSheet: s.result.phoneSheet, rounds: s.result.rounds.map((r) => ({ round: r.round, sees: r.sees, problems: r.problems })), known: s.result.known, reproducible: s.result.reproducible, sfx: s.sfx })),
  }, null, 1));
  await log(`成片：${textVersion}｜${voiceVersion}（${total.toFixed(1)} 秒，音效每分钟 ${sound.sfxPerMinute} 个）`);
  return result;
}

export interface StylePreview { name: string; look: string; style: StyleSpec; video: string; poster: string; note: string; seconds: number }

/**
 * 同一个创意，开头几秒并排出几种风格让人挑（第三轮补充）。只花 token、要快：一次调用出风格，每种风格写一版第一镜的开头（4–6 秒，
 * 取整到小节），不量、不复查、不重试，几种同时写、同时渲，配上这支片的音乐开头。
 */
export async function previewStyles(topic: string, o: VibeOptions & { styles?: number } = {}): Promise<StylePreview[]> {
  const { dir, log, plan, d, script } = await loadPlan(topic, o);
  const size = SIZES[d.aspect as keyof typeof SIZES] ?? SIZES["9:16"];
  const grid0 = musicGrid(d.music, 1);
  const voice = await localVoice(script[0]!.narration, { voice: o.voice, signal: o.signal });
  const bars = shotBars(script[0]!, voice.seconds, grid0, VIBE_STEP);
  // 开头取整到小节：至少 4 秒，最多 6 秒
  let n = 1;
  while (n * grid0.bar < 4 && (n + 1) * grid0.bar <= 6.01) n++;
  const until = +(Math.min(bars, n) * grid0.bar).toFixed(3);
  const work = join(dir, `d${plan.chosen + 1}`, "styles");
  await mkdir(work, { recursive: true });
  await log(`风格小样：出 ${o.styles ?? 3} 种风格`);
  const options = await proposeStyles(topic, d, o.styles ?? 3, { usage: o.usage, signal: o.signal });
  const grid = musicGrid(d.music, until);
  const music = await renderMusic(d.music, until + 0.5, Array.from({ length: grid.bars + 1 }, () => script[0]!.energy), o.signal);
  return Promise.all(options.map(async (opt, k) => {
    const brief = vibeBrief({ topic, oneThing: plan.oneThing, d, script, i: 0, bars, seconds: bars * grid0.bar, grid: grid0, size, style: opt.style, until });
    const pageNote = `（风格小样：只做这一镜开头的 ${until.toFixed(1)} 秒，用「${opt.name}」这种风格：${opt.look}。第 0 帧就要完整，能代表这种风格。）`;
    const a = await writePage({ ...brief, picture: `${brief.picture}${pageNote}` }, { usage: o.usage, signal: o.signal });
    const page = buildMotionPage(assemble(a.html, { brief, chars: [], voiceOffset: 0, captions: false }), { width: size.width, height: size.height, background: opt.style.colors.bg });
    const sub = join(work, `s${k + 1}`);
    await mkdir(sub, { recursive: true });
    await writeFile(join(sub, "page.html"), a.html);
    const v = await renderShotVideo(join(sub, "render"), { page, width: size.width, height: size.height, fps: o.fps ?? 30 }, until, { signal: o.signal });
    const video = join(sub, "preview.mp4");
    await run(FFMPEG, ["-y", "-v", "error", "-i", v.file, "-i", music, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-af", `afade=t=out:st=${Math.max(0, until - 0.6).toFixed(2)}:d=0.6`, "-c:a", "aac", "-b:a", "160k", "-shortest", "-movflags", "+faststart", video], { signal: o.signal });
    await rm(join(sub, "render"), { recursive: true, force: true }); // 渲染的中间帧用完就删（一种风格几百 MB）
    const poster = join(sub, "poster.jpg");
    await run(FFMPEG, ["-y", "-v", "error", "-ss", (until * 0.6).toFixed(2), "-i", video, "-frames:v", "1", "-q:v", "3", poster], { signal: o.signal });
    await log(`风格小样 ${k + 1}「${opt.name}」：${a.note}`);
    return { name: opt.name, look: opt.look, style: opt.style, video, poster, note: a.note, seconds: until } satisfies StylePreview;
  })).then(async (all) => { await writeAtomic(join(work, "styles.json"), JSON.stringify(all, null, 1)); return all; });
}
