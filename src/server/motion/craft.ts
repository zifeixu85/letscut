import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { captionLayer, withCaptions } from "../../core/motion/captions.ts";
import { filmLook } from "../../core/motion/look.ts";
import { inspectShot, type CaptionLine, type InspectFinding } from "../../core/motion/inspect.ts";
import { contentShare, EMPTY_CONTENT, SEEK_CONTENT } from "../../core/motion/picture.ts";
import { buildMotionPage, lintMotionPage } from "../../core/motion/page.ts";
import { styleVars } from "../../core/motion/style.ts";
import { captionLines, type CharTime } from "../../core/motion/voice.ts";
import { isTall } from "../../core/safe-area.ts";
import { checkReproducible } from "./check.ts";
import type { ReasoningEffort } from "../../core/agent-effort.ts";
import { strictReview, writePage, type ReviewType, type StrictReview, type WriteBrief } from "./craft-ai.ts";
import { motionLog } from "./motion-log.ts";
import { contactSheet, measureShot, probeFrames, renderFrames, renderShotVideo, sumUnpainted, type Measured, type PageFiles, type PageSoundEvent, type ProbeOut, type Unpainted } from "./renderer.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * 一镜代码动画从写到成片（不套模板）：AI 按配音时间写页面 → 小样（新页面渲两次）+ 每 0.25 秒量一次字和画面 + 手机宽度截图
 * → 没看过创作过程的 AI 严格复查（每轮最多 3 个问题）→ 写页面的 AI 改 → … 同一类问题最多修 5 次，修不好记成已知问题 → 成片。
 */

/** seek：直接跳到这一帧画不出来（从头播却有画面），小样就不可信 */
export type ProblemType = InspectFinding["type"] | ReviewType | "repro" | "error" | "seek" | "unpainted";

export interface Problem {
  type: ProblemType;
  at?: number;
  what: string;
  fix?: string;
  /** 脚本量出来的（observed）还是复查 AI 看出来的 */
  by: "measure" | "review";
  severity?: "P0" | "P1";
  /** false：页面改不了（字幕跟着配音走），记成还剩的问题，不交回去 */
  fixable?: false;
}

/** 每一步在做什么（分镜卡上写「第 2/3 轮：复查中」用）：round 从 1 数，of 是最多几轮 */
export interface CraftStage { round: number; of: number; step: "write" | "sample" | "review" | "fix" | "render" | "hook" }

/**
 * 硬伤：字被切掉、出画、页面报错、画面只有字（empty）、直接跳到这一帧画不出来（seek）。
 * 有硬伤不交草稿；硬伤每轮都交回去改（不受「同一个问题改过一次不再交」的限制）。
 */
export const HARD: ReadonlySet<ProblemType> = new Set(["cut", "offscreen", "error", "empty", "seek"]);

/** 交出去的草稿：这一轮小样里必须读懂的那一刻（没有就取中点）的一帧 */
export interface CraftDraft { round: number; frame: string; at: number; sheet: string; html: string }

export interface CraftInput {
  brief: WriteBrief;
  /** 配音在这一镜里从第几秒开始 */
  voiceOffset: number;
  /** 旁白每个字的时间（从配音开头算） */
  chars: CharTime[];
  fps: number;
  /** 工作目录（这一镜的所有中间文件） */
  dir: string;
  images?: Record<string, string>;
  /** 第一版页面已经有了（比如用户或模板给的）：不再让 AI 写第一版 */
  initialHtml?: string;
  /** 把跟配音走的字幕画进画面（默认画；分镜台的项目里字幕是单独一层，就不画） */
  captions?: boolean;
  /** 字幕会出现在画面上（画进去，或在项目里单独一层）：量「读得完」时算上字幕。默认跟 captions 一样 */
  subtitles?: boolean;
  /** 加画面质感层（暗角 + 颗粒），默认加 */
  look?: boolean;
  /** 最多改几轮（出 maxRounds + 1 次小样）；默认 4 */
  maxRounds?: number;
  maxPerType?: number;
  writer?: typeof writePage;
  /** false：不做严格复查，只用脚本量 */
  reviewer?: typeof strictReview | false;
  usage?: { projectDir: string; label: string };
  signal?: AbortSignal;
  onProgress?: (p: number, message: string, stage?: CraftStage) => void;
  /** 这一镜要画出主体（讲解片）：除了字几乎什么都没画算硬伤；通用的代码动画（标题卡等）不查 */
  picture?: boolean;
  /** 写页面、改页面、复查的思考强度；不给就和以前一样（单镜重做要 10 分钟以上，比低思考） */
  effort?: ReasoningEffort;
  /** 第一张没有硬伤（HARD）的小样一出来就交（只交一次）：界面先放一张图，后面接着改 */
  onDraft?: (d: CraftDraft) => void | Promise<void>;
}

export interface CraftRound {
  round: number;
  sees?: string;
  problems: Problem[];
  sheet: string;
  phoneSheet?: string;
  /** 这一轮出小样时渲染器等过几次重绘（新开窗口第一次截图大片纯黑）；没等过就没有 */
  unpainted?: Unpainted;
}

export interface CraftResult {
  /** AI 写的页面（不含字幕层和风格变量） */
  html: string;
  note: string;
  /** 成片（MP4，无声） */
  video: string;
  sheet: string;
  phoneSheet?: string;
  rounds: CraftRound[];
  /** 修不好的问题：随结果交给用户 */
  known: Problem[];
  /** 可复现：新页面渲两次一样、成片里的同一帧和小样一样 */
  reproducible: boolean;
  /** 写页面的 AI 给的音效清单（这一镜里的秒数） */
  sfx?: Array<{ at: number; sound: string; event: string }>;
  /** 最后一轮量出来的画面（每 0.25 秒）：按它自动补音效 */
  measure?: Measured[];
  /** 页面自己报的音效事件（window.soundEvents，和画面同一套公式算的）；有它就以它为准 */
  events?: PageSoundEvent[] | null;
  /** 这一镜（各轮小样 + 成片）渲染器一共等过几次重绘；没等过就没有 */
  unpainted?: Unpainted;
}

/** 这一镜要截的时刻：第一帧、每个关键词说完后站稳的时刻、必须读懂的字出现后、中点、最后一帧（最多 8 个） */
export function craftMarks(b: WriteBrief, fps: number): Array<{ index: number; at: number; label: string }> {
  const last = Math.max(0, b.seconds - 1 / fps);
  const raw = [
    { at: 0, label: b.opening ? "封面（第一帧）" : "第一帧" },
    ...b.cues.map((c) => ({ at: c.at + 0.6, label: `「${c.phrase}」之后` })),
    ...b.mustRead.map((m) => ({ at: Math.min(m.to, m.from + 0.9), label: `必须读懂：${m.text}` })),
    { at: b.seconds / 2, label: "中点" },
    { at: last, label: "最后一帧" },
  ].map((m) => ({ ...m, at: Math.min(last, Math.max(0, m.at)) })).sort((a, c) => a.at - c.at);
  const out: Array<{ index: number; at: number; label: string }> = [];
  for (const m of raw) {
    const index = Math.round(m.at * fps);
    if (out.some((x) => Math.abs(x.index - index) < fps * 0.3)) continue;
    out.push({ index, at: index / fps, label: m.label });
  }
  // 太多时留第一帧、最后一帧和均匀的几个
  if (out.length <= 8) return out;
  const keep = [out[0]!, ...Array.from({ length: 6 }, (_, k) => out[1 + Math.round((k * (out.length - 3)) / 5)]!), out[out.length - 1]!];
  return [...new Map(keep.map((m) => [m.index, m])).values()];
}

/** 页面 + 风格变量 + 跟配音走的字幕 */
export function assemble(html: string, input: Pick<CraftInput, "brief" | "chars" | "voiceOffset" | "captions" | "look">): string {
  const { brief } = input;
  const vars = `<style>${styleVars(brief.style, brief.size)}</style>`;
  const withVars0 = /<head(?=[\s>])[^>]*>/i.test(html) ? html.replace(/<head(?=[\s>])[^>]*>/i, (m) => `${m}${vars}`) : `${vars}${html}`;
  const withVars = input.look === false ? withVars0 : withCaptions(withVars0, filmLook(brief.style, brief.size));
  if (input.captions === false || !input.chars.length) return withVars;
  const shifted = input.chars.map((c) => ({ start: c.start + input.voiceOffset, end: c.end + input.voiceOffset }));
  return withCaptions(withVars, captionLayer(brief.narration, shifted, brief.style, brief.size));
}

/** 画进画面的字幕各行在这一镜里的时间（算阅读量用）；不画字幕就没有 */
function captionsOf(input: Pick<CraftInput, "brief" | "chars" | "voiceOffset" | "captions" | "subtitles">): CaptionLine[] {
  if (!(input.subtitles ?? input.captions !== false) || !input.chars.length) return [];
  return captionLines(input.brief.narration, input.chars, isTall(input.brief.size) ? 14 : 22).map((c) => ({ text: c.text, start: c.start + input.voiceOffset, end: c.end + input.voiceOffset }));
}

const label = (p: Problem) => `${p.at !== undefined ? `${p.at.toFixed(2)} 秒 · ` : ""}${p.what}${p.fix ? ` → ${p.fix}` : ""}`;

async function sampleRound(input: CraftInput, html: string, round: number): Promise<{ files: PageFiles; probes: ProbeOut[]; problems: Problem[]; sheet: string; phoneSheet?: string; measuredText: string[]; marks: Array<{ index: number; at: number; label: string }>; measure: Measured[]; events: PageSoundEvent[] | null; unpainted?: Unpainted }> {
  const { brief, fps } = input;
  const dir = join(input.dir, `r${round}`);
  await mkdir(dir, { recursive: true });
  const source = assemble(html, input);
  const page = buildMotionPage(source, { width: brief.size.width, height: brief.size.height, background: brief.style.colors.bg });
  const files: PageFiles = { page, width: brief.size.width, height: brief.size.height, fps, assets: input.images ?? {} };
  const marks = craftMarks(brief, fps);
  const frames = marks.map((m) => m.index);
  const problems: Problem[] = lintMotionPage(html).map((n) => ({ type: "motion", what: n.what, fix: n.fix, by: "measure" }));
  const probe = await probeFrames(join(dir, "probe"), files, frames, input.signal);
  // 每个探针帧连同前面 5 帧连着渲（抓沿用上一帧的问题）
  const seqFrames = [...new Set(frames.flatMap((i) => Array.from({ length: Math.min(i, 5) + 1 }, (_, k) => i - Math.min(i, 5) + k)))].sort((a, b) => a - b);
  const seq = await renderFrames(join(dir, "seq"), files, seqFrames, { signal: input.signal });
  const repro = await checkReproducible(probe.probes, seq.frames, fps, brief.size.width);
  problems.push(...repro.findings.map((f) => ({ type: "repro" as const, at: f.at, what: f.what, fix: f.fix, by: "measure" as const })));
  for (const e of [...new Set([...probe.errors, ...seq.errors])].slice(0, 3)) problems.push({ type: "error", what: `页面报错：${e}`, fix: "修好这段脚本", by: "measure" });
  // 每 0.25 秒量一次：字停得够不够读、有没有空转、版面
  const step = 0.25;
  const times = Array.from({ length: Math.floor(brief.seconds / step) + 1 }, (_, k) => Math.min(brief.seconds - 1 / fps, k * step));
  // 手机宽度截图、字看不看得清：只在小样那几刻（离它最近的测量时刻）
  const atMarks = marks.map((x) => x.at).filter((t) => times.some((s) => Math.abs(s - t) < step / 2)).map((t) => times.reduce((a, s) => (Math.abs(s - t) < Math.abs(a - t) ? s : a), 0));
  const m = await measureShot(join(dir, "measure"), files, times, { hideCaptions: true, phone: atMarks, legible: atMarks, signal: input.signal });
  problems.push(...inspectShot(m.measure, { size: brief.size, seconds: brief.seconds, mustRead: brief.mustRead, captionBand: brief.caption, narration: brief.narration, hold: brief.hold, captions: captionsOf(input), picture: input.picture }).map((f) => ({ type: f.type, at: f.at, what: f.what, fix: f.fix, by: "measure" as const, ...(f.fixable === false ? { fixable: false as const } : {}) })));
  const blank = await seekBlank(marks, probe.probes, m.measure, brief.size.width);
  problems.push(...blank);
  if (m.eventsError) problems.push({ type: "error", what: `window.soundEvents 报错：${m.eventsError.slice(0, 200)}`, fix: "修好算音效事件的那段，用和 render 同一套常量", by: "measure" });
  const sheet = join(dir, "sheet.jpg");
  // 小样跳帧画不出来：复查看从头播时截的那几刻（手机宽度那组，和小样同一批时刻），不看黑屏
  const nearPhone = (at: number) => m.measure.filter((x) => x.phone).reduce<Measured | null>((a, x) => (!a || Math.abs(x.t - at) < Math.abs(a.t - at) ? x : a), null)?.phone;
  const tile = (mk: { index: number; at: number }) => (blank.length && nearPhone(mk.at)) || probe.probes.find((p) => p.index === mk.index)!.file;
  await contactSheet(sheet, brief.size, marks.map((mk) => ({ file: tile(mk), label: `#${mk.index} ${mk.at.toFixed(2)}s`, note: mk.label })), `第 ${brief.index} 镜 · 第 ${round + 1} 轮${blank.length ? "（从头播时截的）" : ""}`, input.signal);
  const phones = m.measure.filter((x) => x.phone).map((x) => ({ file: x.phone!, label: `${x.t.toFixed(2)}s`, note: "手机宽度" }));
  let phoneSheet: string | undefined;
  if (phones.length) {
    phoneSheet = join(dir, "phone.jpg");
    await contactSheet(phoneSheet, { width: 360, height: Math.round((360 * brief.size.height) / brief.size.width) }, phones, `第 ${brief.index} 镜 · 手机宽度 360px`, input.signal);
  }
  const unpainted = sumUnpainted([probe.unpainted, seq.unpainted, m.unpainted]);
  return { files, probes: probe.probes, problems, sheet, phoneSheet, measuredText: problems.map(label), marks, measure: m.measure, events: m.events, ...(unpainted ? { unpainted } : {}) };
}

/**
 * 成片里重渲过一次、还像没画完的帧（渲染器的 unpainted.left），给用户的一句（分镜的「AI 自查」，前面带「x 秒：」）。
 * 说清三件事：哪一秒（前面的时刻）、不是内容的问题、怎么办（先用这一版）。
 * 一镜做好以后抽屉里没有「重做」按钮（「⋯ → 用更细的再做一次」只在低思考做的镜头上有），所以指向左边对话。
 */
export const UNPAINTED_SAY = (shot: number): string => `有一帧可能没画好，是渲染时电脑太忙造成的，不是内容的问题；在左边对话里说「第 ${shot} 镜再做一次动画」就能重做这一镜`;

/** 成片里还像没画完的帧：每帧一条还剩的问题，不交给 AI 改 */
export function unpaintedProblems(left: readonly number[], fps: number, shot: number): Problem[] {
  return left.map((i) => ({ type: "unpainted" as const, at: +(i / fps).toFixed(1), what: UNPAINTED_SAY(shot), fix: "重做这一镜（渲染时电脑别太忙）", by: "measure" as const, fixable: false as const }));
}

/** 这几帧和小样对不上，是没画好造成的：从「不可复现」里拿掉（不交给 AI 改页面） */
export function withoutUnpainted<F extends { at?: number }>(findings: readonly F[], left: readonly number[], fps: number): F[] {
  if (!left.length) return [...findings];
  const frames = new Set(left);
  return findings.filter((f) => f.at === undefined || !frames.has(Math.round(f.at * fps)));
}

/** 同一个问题认得出来：同一类、同一处（半秒内）；没有时刻的按说法 */
export function problemKey(p: Pick<Problem, "type" | "at" | "what">): string {
  return `${p.type}|${p.at !== undefined ? Math.round(p.at * 2) / 2 : p.what}`;
}

/**
 * 直接跳到这一帧画不出来（安装版第 2 镜，小样从第 2 帧起全黑，从头播却正常；复查对着黑屏提意见，
 * 改到第 5 轮把画面删空了）：小样那几刻，从头播下来字以外有画面（SEEK_CONTENT 以上），直接跳过去的那张却几乎是空的。
 * 同一张页面在开发机上跳帧是好的，所以多半是渲染环境（WebGL）而不是页面写错：不交回去改，复查改看从头播时截的画面。
 */
async function seekBlank(marks: Array<{ index: number; at: number }>, probes: ProbeOut[], measure: Measured[], width: number): Promise<Problem[]> {
  const blank: number[] = [];
  for (const mk of marks) {
    const p = probes.find((x) => x.index === mk.index);
    const near = measure.reduce<Measured | null>((a, f) => (!a || Math.abs(f.t - mk.at) < Math.abs(a.t - mk.at) ? f : a), null);
    if (!p?.thumb || !near || near.content === undefined || near.content < SEEK_CONTENT) continue;
    const buf = await readFile(p.thumb.file).catch(() => null);
    if (!buf) continue;
    const c = contentShare(new Uint8Array(buf.buffer, buf.byteOffset, buf.length), p.thumb.width, p.thumb.height, near.texts.map((x) => x.rect), p.thumb.width / width);
    if (c < EMPTY_CONTENT) blank.push(mk.at);
  }
  if (!blank.length) return [];
  return [{
    type: "seek", at: blank[0], by: "measure", fixable: false,
    // 用户看得见（分镜的「AI 自查」，前面带「x 秒：」）：不怪页面，说清成片不受影响
    what: `${blank.length > 1 ? `直接跳到这几刻（${blank.map((t) => t.toFixed(1)).join("、")} 秒）` : "直接跳到这一刻"}时小样没画出来，从头播是正常的，成片不受影响，不用处理`,
    fix: "不用改：成片是从头播着做的；复查看的是从头播时截的画面",
  }];
}

/**
 * 还能修的问题：页面改不了的（fixable false）不交；同一类问题最多修 maxPerType 次；
 * 交回去改过一次（sent 里有）还在的，不再交回去（等了 26 分钟，几轮都在改同一个改不掉的问题）。都记成还剩的问题。
 */
export function actionable(problems: Problem[], tries: Map<ProblemType, number>, maxPerType: number, sent?: ReadonlySet<string>): Problem[] {
  return problems.filter((p) => p.fixable !== false && (tries.get(p.type) ?? 0) < maxPerType && (!sent?.has(problemKey(p)) || HARD.has(p.type)));
}

/**
 * 渲染器自己出的事（进程退出、GPU、截图失败），不是页面写错了。机器忙的时候还有两种：截到的一直不是这一帧
 * （「第 N 帧一直没有画出来」）、打开页面或算一帧超时（「…秒没有完成」）。这些先同一版再试一次，还不行才当成页面的问题交回去改
 * （11-11：全量测试时机器忙，被当成页面写错，多写了一次页面）。
 */
const RENDERER_TROUBLE = /退出码|UnknownVizError|page ended|render-process-gone|GPU|gpu_|截图|capture|一直没有画出来|秒没有完成/i;
export const rendererTrouble = (message: string): boolean => RENDERER_TROUBLE.test(message);

/** 渲染器出事时同一版再试一次（页面本身的错照常抛出去） */
async function retryRenderer<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (!rendererTrouble(e instanceof Error ? e.message : String(e))) throw e;
    return run();
  }
}

/** 草稿取哪一刻：最后一个「必须读懂」（东西都出来了），没有就取中点 */
export function draftMark<M extends { index: number; at: number; label: string }>(marks: M[]): M {
  return [...marks].reverse().find((m) => m.label.startsWith("必须读懂")) ?? marks.find((m) => m.label === "中点") ?? marks[Math.floor(marks.length / 2)]!;
}

export async function craftShot(input: CraftInput): Promise<CraftResult> {
  const write = input.writer ?? writePage;
  const review = input.reviewer === false ? null : input.reviewer ?? strictReview;
  const maxRounds = input.maxRounds ?? 4;
  const maxPerType = input.maxPerType ?? 5;
  const of = maxRounds + 1;
  const progress = (p: number, m: string, stage?: CraftStage) => input.onProgress?.(p, m, stage);
  const rounds: CraftRound[] = [];
  const tries = new Map<ProblemType, number>();
  const sent = new Set<string>();
  let drafted = false;
  // 渲染器等过几次重绘（再出黑帧时，从 motion-log.jsonl 直接查得到）
  const waits: Array<Unpainted | undefined> = [];
  const noteWait = async (u: Unpainted | undefined, when: string) => {
    if (!u) return;
    waits.push(u);
    await motionLog(input.usage, { step: "渲染等重绘", shot: input.brief.index, when, ...u });
  };
  progress(0.02, "写页面", { round: 1, of, step: "write" });
  let html = input.initialHtml ?? "";
  let note = "";
  let sfx: CraftResult["sfx"] = [];
  const take = (a: { html: string; note: string; sfx?: CraftResult["sfx"] }) => { html = a.html; note = a.note; sfx = a.sfx ?? sfx; };
  if (!html) take(await write(input.brief, { usage: input.usage, signal: input.signal, ...(input.effort ? { effort: input.effort } : {}) }));
  type Sampled = Awaited<ReturnType<typeof sampleRound>>;
  // 在下面的函数里赋值：写成联合类型，免得被收窄成 null
  let last = null as Sampled | null;
  let lastHtml = "";
  let remaining: Problem[] = [];
  let round = 0;
  /** 出小样 → 量 → 复查 → 改，直到没问题或到 until 轮 */
  const rounds_ = async (until: number) => {
    for (; ; round++) {
      progress(Math.min(0.7, 0.1 + round * 0.12), `出小样（第 ${round + 1} 轮）`, { round: round + 1, of, step: "sample" });
      let s: Sampled | null = null;
      try {
        s = await retryRenderer(() => sampleRound(input, html, round));
      } catch (e) {
        // 页面根本打不开：交回去改
        const p: Problem = { type: "error", what: `页面渲染失败：${e instanceof Error ? e.message.slice(0, 300) : String(e)}`, fix: "修好页面脚本，确保设置了 window.render", by: "measure" };
        if (round >= until || (tries.get("error") ?? 0) >= maxPerType) {
          // 新改的这版渲不出来、但上一版能渲：退回上一版，不让整片失败
          if (last) { html = lastHtml; round++; break; }
          throw new Error(`第 ${input.brief.index} 镜的页面一直渲染不出来：${p.what}`);
        }
        tries.set("error", (tries.get("error") ?? 0) + 1);
        progress(Math.min(0.74, 0.2 + round * 0.12), "页面渲染失败，交回去改", { round: round + 1, of, step: "fix" });
        take(await write(input.brief, { previous: html, problems: [label(p)], usage: input.usage, signal: input.signal, ...(input.effort ? { effort: input.effort } : {}) }));
        continue;
      }
      last = s;
      lastHtml = html;
      await noteWait(s.unpainted, `第 ${round + 1} 轮小样`);
      let problems = s.problems;
      let sees: string | undefined;
      // 草稿：量出来没有硬伤就先交一张图（复查之前，越早越好）
      if (input.onDraft && !drafted && !s.problems.some((p) => HARD.has(p.type))) {
        drafted = true;
        const mk = draftMark(s.marks);
        const frame = s.probes.find((pr) => pr.index === mk.index)?.file;
        if (frame) await input.onDraft({ round: round + 1, frame, at: mk.at, sheet: s.sheet, html });
      }
      if (review) {
        progress(Math.min(0.72, 0.15 + round * 0.12), "严格复查", { round: round + 1, of, step: "review" });
        const r: StrictReview = await review({ index: input.brief.index, total: input.brief.total, narration: input.brief.narration, mustRead: input.brief.mustRead, marks: s.marks, sheet: s.sheet, phone: s.phoneSheet, measured: s.measuredText, opening: input.brief.opening, usage: input.usage, signal: input.signal, ...(input.effort ? { effort: input.effort } : {}) });
        sees = r.sees;
        const byFrame = new Map(s.marks.map((mk) => [`#${mk.index}`, mk.at]));
        // 复查看出除了字什么都没画（canvas 上画的字量不出来，靠这一条）：和量出来的「只有字」一样算硬伤
        if (input.picture && r.blank && !problems.some((p) => p.type === "empty")) problems = [...problems, { type: "empty" as const, what: "复查看到画面除了字几乎什么都没画", fix: "照画面说明把主体画出来（这一镜要看见的那个东西），字只是辅助；不要为了改别的问题把画面删空", by: "review" as const }];
        problems = [...problems, ...r.issues.slice(0, 3).map((i) => ({ type: i.type, at: byFrame.get(i.frame.trim().replace(/^(\d)/, "#$1")), what: `${i.where}：${i.what}`, fix: `${i.fix}（保留：${i.keep}）`, by: "review" as const, severity: i.severity }))];
      }
      rounds.push({ round, sees, problems, sheet: s.sheet, phoneSheet: s.phoneSheet, ...(s.unpainted ? { unpainted: s.unpainted } : {}) });
      // 每轮的问题当场写下来：没做完的镜头也查得到卡在哪
      await writeAtomic(join(input.dir, "rounds.json"), JSON.stringify({ of, rounds }, null, 1)).catch(() => undefined);
      const fix = actionable(problems, tries, maxPerType, sent);
      remaining = problems;
      if (!fix.length || round >= until) { round++; break; }
      for (const p of fix) { tries.set(p.type, (tries.get(p.type) ?? 0) + 1); sent.add(problemKey(p)); }
      progress(Math.min(0.74, 0.2 + round * 0.12), `按 ${fix.length} 个问题改页面`, { round: round + 1, of, step: "fix" });
      // 只把能修的交回去；修过 5 次的那一类不再提，记成已知问题
      take(await write(input.brief, { previous: html, problems: fix.map(label), usage: input.usage, signal: input.signal, ...(input.effort ? { effort: input.effort } : {}) }));
    }
  };
  await rounds_(maxRounds);
  let video: Awaited<ReturnType<typeof renderShotVideo>>;
  let again: Awaited<ReturnType<typeof checkReproducible>>;
  for (let final = 0; ; final++) {
    if (!last) throw new Error(`第 ${input.brief.index} 镜没有出成小样`);
    const sampled: Sampled = last;
    progress(0.75, "逐帧渲染成片", { round: Math.min(round, of), of, step: "render" });
    await rm(join(input.dir, "full"), { recursive: true, force: true });
    video = await retryRenderer(async () => {
      await rm(join(input.dir, "full"), { recursive: true, force: true });
      return renderShotVideo(join(input.dir, "full"), sampled.files, input.brief.seconds, { signal: input.signal, onProgress: (p) => progress(0.75 + p * 0.22, "逐帧渲染成片") });
    });
    await noteWait(video.unpainted, "成片");
    // 从第 0 帧连着渲下来的成片，同一帧和小样再比一次：有的浏览器缓存要从头渲才露出来（小样阶段抓不到）
    again = await checkReproducible(sampled.probes, video.frames, input.fps, input.brief.size.width);
    // 重渲过还像没画完的帧和小样对不上，是没画好造成的，不交给 AI 改
    again = { ...again, findings: withoutUnpainted(again.findings, video.unpainted?.left ?? [], input.fps) };
    if (!again.findings.length || final >= 1 || (tries.get("repro") ?? 0) >= maxPerType) break;
    // 再给一次机会：把位置和可能的原因交回去改，改完重出小样、复查，再渲成片
    tries.set("repro", (tries.get("repro") ?? 0) + 1);
    const repro = again.findings.map((f) => ({ type: "repro" as const, at: f.at, what: f.what, fix: f.fix, by: "measure" as const }));
    progress(0.74, "成片不可复现，交回去改", { round: Math.min(round, of), of, step: "fix" });
    take(await write(input.brief, { previous: html, problems: [...new Set(repro.map(label))], usage: input.usage, signal: input.signal, ...(input.effort ? { effort: input.effort } : {}) }));
    await rounds_(round + 1);
  }
  const known = [
    ...remaining,
    ...again.findings.filter((f) => !remaining.some((r) => r.what === f.what)).map((f) => ({ type: "repro" as const, at: f.at, what: f.what, fix: f.fix, by: "measure" as const })),
    ...unpaintedProblems(video.unpainted?.left ?? [], input.fps, input.brief.index),
  ];
  const out = join(input.dir, "shot.mp4");
  await rm(out, { force: true });
  await rename(video.file, out);
  await rm(join(input.dir, "full"), { recursive: true, force: true });
  for (const r of rounds) await Promise.all(["probe", "seq", "measure"].map((d) => rm(join(input.dir, `r${r.round}`, d), { recursive: true, force: true })));
  await writeFile(join(input.dir, "page.html"), html);
  await writeAtomic(join(input.dir, "craft.json"), JSON.stringify({ note, rounds, known, sfx, events: last!.events, measure: last!.measure }, null, 1));
  await writeAtomic(join(input.dir, "rendered.json"), JSON.stringify({ key: renderKey(last!.files, input.brief.seconds) }));
  // 每一镜都记一行合计（没等过也记 0），查的时候分得清「没等过」和「没记」
  const unpainted = sumUnpainted(waits);
  await motionLog(input.usage, { step: "渲染合计", shot: input.brief.index, rounds: rounds.length, waited: unpainted?.waited ?? 0, kept: unpainted?.kept ?? 0 });
  progress(1, "完成");
  return { html, note, video: out, sheet: last.sheet, phoneSheet: last.phoneSheet, rounds, known, reproducible: !known.some((k) => k.type === "repro"), sfx, measure: last.measure, events: last.events, ...(unpainted ? { unpainted } : {}) };
}

/** 成片对应的页面（含字幕、风格变量）、尺寸、帧率、长度：变了才要重渲 */
export function renderKey(files: PageFiles, seconds: number): string {
  return createHash("sha1").update(`${files.width}x${files.height}@${files.fps}|${seconds}|${files.page.html}`).digest("hex").slice(0, 16);
}

/**
 * 做好的一镜直接用；页面外面的东西变了（字幕断行、长度）就只重渲成片，不再找 AI 写和复查。
 * 页面本身要重写的镜头不走这里（用 craftShot）。
 */
export async function reuseShot(input: Pick<CraftInput, "brief" | "chars" | "voiceOffset" | "fps" | "dir" | "images" | "captions" | "look" | "signal">): Promise<CraftResult | null> {
  const dir = input.dir;
  if (!existsSync(join(dir, "craft.json")) || !existsSync(join(dir, "page.html"))) return null;
  const html = await readFile(join(dir, "page.html"), "utf8");
  const craft = JSON.parse(await readFile(join(dir, "craft.json"), "utf8")) as { note: string; rounds: CraftRound[]; known: Problem[]; sfx?: CraftResult["sfx"]; measure?: Measured[]; events?: PageSoundEvent[] | null };
  const { brief, fps } = input;
  const page = buildMotionPage(assemble(html, input), { width: brief.size.width, height: brief.size.height, background: brief.style.colors.bg });
  const files: PageFiles = { page, width: brief.size.width, height: brief.size.height, fps, assets: input.images ?? {} };
  const key = renderKey(files, brief.seconds);
  const done = existsSync(join(dir, "rendered.json")) ? (JSON.parse(await readFile(join(dir, "rendered.json"), "utf8")) as { key: string }).key : "";
  let known = craft.known;
  let reused: Unpainted | undefined;
  const out = join(dir, "shot.mp4");
  if (done !== key || !existsSync(out)) {
    const marks = craftMarks(brief, fps);
    const probe = await probeFrames(join(dir, "reprobe"), files, marks.map((m) => m.index), input.signal);
    await rm(join(dir, "full"), { recursive: true, force: true });
    const video = await renderShotVideo(join(dir, "full"), files, brief.seconds, { signal: input.signal });
    const left = video.unpainted?.left ?? [];
    const again = await checkReproducible(probe.probes, video.frames, fps, brief.size.width);
    reused = sumUnpainted([probe.unpainted, video.unpainted]);
    known = [
      ...known.filter((k) => k.type !== "repro" && k.type !== "unpainted"),
      ...withoutUnpainted(again.findings, left, fps).map((f) => ({ type: "repro" as const, at: f.at, what: f.what, fix: f.fix, by: "measure" as const })),
      ...unpaintedProblems(left, fps, brief.index),
    ];
    await rm(out, { force: true });
    await rename(video.file, out);
    await Promise.all(["full", "reprobe"].map((d) => rm(join(dir, d), { recursive: true, force: true })));
    await writeAtomic(join(dir, "craft.json"), JSON.stringify({ ...craft, known }, null, 1));
    await writeAtomic(join(dir, "rendered.json"), JSON.stringify({ key }));
  }
  const last = craft.rounds[craft.rounds.length - 1];
  return { html, note: craft.note, video: out, sheet: last?.sheet ?? "", phoneSheet: last?.phoneSheet, rounds: craft.rounds, known, reproducible: !known.some((k) => k.type === "repro"), sfx: craft.sfx, measure: craft.measure, events: craft.events ?? null, ...(reused ? { unpainted: reused } : {}) };
}
