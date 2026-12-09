import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReasoningEffort } from "../../core/agent-effort.ts";
import { US, type Asset } from "../../core/model.ts";
import { inspectShot } from "../../core/motion/inspect.ts";
import type { MusicGrid } from "../../core/motion/music.ts";
import { buildMotionPage } from "../../core/motion/page.ts";
import type { SfxEvent } from "../../core/motion/sfx.ts";
import type { StyleSpec } from "../../core/motion/style.ts";
import type { CharTime } from "../../core/motion/voice.ts";
import type { ShotResult } from "../../core/storyboard/contract.ts";
import type { Services } from "../services.ts";
import type { Author } from "../store.ts";
import { StalledError } from "../structured.ts";
import { writePage, type OneThing, type strictReview, type WriteBrief } from "./craft-ai.ts";
import { assemble, craftMarks, draftMark, HARD, type CraftStage } from "./craft.ts";
import type { HookResult, VibeDirection, VibeShot } from "./film-ai.ts";
import { craftVibeShot, vibeBrief } from "./film3.ts";
import { measureShot, renderFrames, sumUnpainted, type PageFiles, type Unpainted } from "./renderer.ts";
import { MOTION_DIR, shotReviewOf, toFindings, type CodePlan } from "./shot.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * 分镜台按镜出讲解片（里程碑：一句话 → 60 秒讲解片；画面、音乐、音效、配音、字幕在剪辑台里各占一条轨）。
 *
 * 和整片流程 `makeVibeFilm` 用同一份规矩（`craftVibeShot`）：小节、拍点、风格、情绪、读得完 → 写页面、量、严格复查、改；
 * 第一镜过开头 3 秒的检查（没过重写一次）；音效从页面报的事件和量出来的画面变化取。
 *
 * 先出静态帧，界面上叫「示意图」（安装版里曾经等了 26 分钟一张画面都没出来）：
 * - `renderVibeStill`：只写一次页面，渲这一镜必须读懂的那一刻；没有硬伤（字被切、出画、页面报错）才交，页面留作草稿。
 * - `renderVibeShot`：有草稿就不再写第一版；第一张没有硬伤的小样一出来就 `onDraft` 交；最多改 `FIX_ROUNDS` 轮就出片。
 * - 用户改了这一镜：分镜那边 abort 掉 `signal`，后台的写、量、复查、渲染都停。
 */

/** 每一步在做什么（分镜卡写「第 2/3 轮：复查中」）：round 从 1 数，of 是最多几轮；step 是 write / sample / review / fix / render / hook */
export type { CraftStage };

export interface RenderVibeShotInput {
  /** 成片加进这个项目的素材（只加素材，不放时间线），带标签 shot:<storyboardId>/<shotId> */
  projectId: string;
  storyboardId: string;
  shotId: string;
  topic: string;
  oneThing: OneThing;
  /** proposeVibeDirections 给的、用户选的那一个 */
  direction: VibeDirection;
  /** 用这个风格（默认方向的风格） */
  style?: StyleSpec;
  /** 整条分镜（前后镜的画面、连贯性要用） */
  script: VibeShot[];
  /** 第几镜，从 0 开始 */
  index: number;
  /** 分镜台用 shotBars + musicGrid 算好的：这一镜长度 = bars × grid.bar */
  bars: number;
  grid: MusicGrid;
  size: { width: number; height: number };
  fps?: number;
  /** localVoice 读出来的每个字的时间；配音在这一镜里从 offset 秒开始（分镜台用 0.25，和 film3 一样） */
  voice: { chars: CharTime[]; offset: number };
  /** 默认 false：字幕是项目里单独一层（字幕带照样留空，读得完照样算字幕）。true 时画进画面 */
  captions?: boolean;
  userBrief?: string;
  /** 只是长度变了：沿用这一版的页面（shotReviewOf(...).plan），不再让 AI 重写 */
  previous?: { assetId: string };
  signal?: AbortSignal;
  /** stage：这一刻在第几轮、做什么（没有 stage 的是一句说明，比如开头 3 秒的检查结果） */
  onProgress?: (p: number, message: string, stage?: CraftStage) => void;
  /** 第一张没有硬伤的小样一出来就交（只交一次）：图已经放进项目（标签「示意图」「动画小样」），后面接着改，做完换成成片 */
  onDraft?: (d: VibeDraft) => void | Promise<void>;
  /** 最多改几轮（默认 FIX_ROUNDS = 2）；到了照样出片，还剩的问题在 result.review.findings */
  rounds?: number;
  /** 写页面、改页面、复查的思考强度；不给就和以前一样（要不要默认低思考还没定） */
  effort?: ReasoningEffort;
  /** 换掉写页面 / 严格复查的 AI（测试、分镜台的快档检查用）；reviewer false 是不复查 */
  writer?: typeof writePage;
  reviewer?: typeof strictReview | false;
  /** 不沿用做好的，重做（也不用静态帧的草稿页面） */
  force?: boolean;
  author?: Author;
}

/** 交出去的一张草稿图（已经是项目里的图片素材） */
export interface VibeDraft { assetId: string; image: string; round: number; at: number }

export interface RenderVibeStillInput extends Omit<RenderVibeShotInput, "voice" | "previous" | "reviewer" | "rounds" | "onDraft" | "effort"> {
  /** 配音还没做时不给：字幕带照样留空（有旁白就有字幕） */
  voice?: RenderVibeShotInput["voice"];
  /** 渲哪一刻（这一镜里的秒数）；默认最后一个「必须读懂」的字出来以后，没有就取中点 */
  at?: number;
  /** 写示意图页面的思考强度，默认 STILL_EFFORT（低）：opus 默认强度写一镜 4–7 分钟，低强度 46–73 秒，画面一样看得懂（11-11 实测） */
  effort?: ReasoningEffort;
}

/** 示意图默认的思考强度（11-11 四组对比：opus 低思考两镜都看得懂，最快） */
export const STILL_EFFORT: ReasoningEffort = "low";

export interface RenderVibeStillOutput {
  /** 没有硬伤才有：项目里的图片素材（标签 shot:<storyboardId>/<shotId>、示意图）；界面上叫「示意图」 */
  assetId?: string;
  image?: string;
  at: number;
  seconds: number;
  /** 改过一次还在的硬伤（给 AI 改页面用的长句，带改法）；有的话不交图 */
  problems: string[];
  /** 没交图时给分镜卡的一句短话（「字出了画面」「页面出错，画不出来」「AI 写的页面不能用」），卡上写成「示意图没放：…」 */
  reason?: string;
  /** 写出来的页面（能接着做动画的代码）：renderVibeShot 按画面内容自己找到它、从这一页接着改；这里给出来只是方便查看。AI 两次都没写出能用的页面时没有 */
  page?: string;
  /** 沿用了上次做好的，没有调 AI */
  reused: boolean;
}

/**
 * 示意图的页面只按画面认：这一镜的画面说明、画面字、节拍，尺寸、风格、字幕画不画进画面。
 * 旁白、前后镜、长度、配音变了照样认得：分镜那边只改旁白、只改前后镜时不重出示意图，做动画也要从同一页接着做，前后长得一样。
 */
export function draftKey(x: Pick<RenderVibeShotInput, "script" | "index" | "size" | "captions">, style: StyleSpec): string {
  const s = x.script[x.index];
  return createHash("sha1").update(JSON.stringify({
    v: 2, style, size: [x.size.width, x.size.height], captions: x.captions === true,
    picture: s?.picture ?? "", lines: s?.lines ?? [], beats: (s?.beats ?? []).map((b) => ({ action: b.action, line: b.line })),
  })).digest("hex").slice(0, 16);
}

/** 出示意图的每一步当场记进这张图的目录（log.jsonl，一行一步）：慢在哪、哪一次没写成，事后查得到 */
function stillLog(dir: string, x: Pick<RenderVibeStillInput, "shotId" | "index">): (step: string, detail?: Record<string, unknown>) => Promise<void> {
  const t0 = Date.now();
  return (step, detail = {}) => appendFile(join(dir, "log.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ms: Date.now() - t0, shot: x.shotId, index: x.index + 1, step, ...detail })}\n`).catch(() => undefined);
}
const DRAFTS = () => join(MOTION_DIR, "vibe-drafts");

/** 一张图放进项目（已有就不再加） */
async function addImage(services: Services, x: Pick<RenderVibeShotInput, "projectId" | "storyboardId" | "shotId" | "size" | "author">, a: { id: string; name: string; path: string; tags: string[]; label: string }): Promise<void> {
  if ((await services.store.get(x.projectId)).assets.some((y) => y.id === a.id)) return;
  const asset: Asset = { id: a.id, kind: "image", name: a.name, path: a.path, duration: US, width: x.size.width, height: x.size.height, hasAudio: false, role: "image", tags: ["代码动画", "讲解片", ...a.tags, `shot:${x.storyboardId}/${x.shotId}`] };
  await services.store.edit(x.projectId, [{ type: "addAssets", assets: [asset] }], { author: x.author ?? "system", label: a.label });
}

/** 渲一帧，顺便量这一帧有没有硬伤（字被切、出画、页面报错） */
/** 没交图的原因，给分镜卡的一句短话 */
export const STILL_REASON = {
  page: "页面出错，画不出来", written: "AI 写的页面不能用", cut: "有字被切掉了", offscreen: "有字出了画面", empty: "画面只有字，没有主体", contrast: "有字压在画面上看不清",
  // the local AI went quiet while it wrote the page (StalledError of structured.ts): it is not the page that was bad
  quiet: "本机 AI 没有回应，可能是网络问题", quietTwice: "本机 AI 两次都没有回应，可能是网络问题",
} as const;

const bare = (t: string) => t.replace(/[\s，。！？、；：,.!?;:“”"'‘’（）()／/]/gu, "");
/** 这段字是不是这一镜的画面字（lines）：示意图上只有画面字看不清才算硬伤，别的小字只记下来 */
const isLine = (text: string, lines: readonly string[]) => {
  const t = bare(text);
  return t.length > 0 && lines.some((l) => { const b = bare(l); return b.length > 0 && (t.includes(b) || b.includes(t)); });
};

async function stillFrame(dir: string, html: string, brief: WriteBrief, at: number, fps: number, lines: readonly string[], signal?: AbortSignal): Promise<{ frame?: string; problems: string[]; reason?: string; notes: string[]; unpainted?: Unpainted }> {
  const page = buildMotionPage(assemble(html, { brief, chars: [], voiceOffset: 0, captions: false }), { width: brief.size.width, height: brief.size.height, background: brief.style.colors.bg });
  const files: PageFiles = { page, width: brief.size.width, height: brief.size.height, fps, assets: {} };
  const index = Math.round(at * fps);
  let r: Awaited<ReturnType<typeof renderFrames>>, m: Awaited<ReturnType<typeof measureShot>>;
  try {
    [r, m] = await Promise.all([renderFrames(join(dir, "frame"), files, [index], { signal }), measureShot(join(dir, "measure"), files, [index / fps], { hideCaptions: true, legible: [index / fps], signal })]);
  } catch (e) {
    if (signal?.aborted) throw e;
    return { problems: [`页面渲染失败：${e instanceof Error ? e.message.slice(0, 200) : String(e)} → 修好页面脚本，确保设置了 window.render`], reason: STILL_REASON.page, notes: [] };
  }
  const errors = [...new Set([...r.errors, ...m.errors])].slice(0, 3).map((e) => `页面报错：${e} → 修好这段脚本`);
  const found = inspectShot(m.measure, { size: brief.size, seconds: brief.seconds, picture: true });
  // 硬伤：字被切、出画；画面字压在画面上看不清。别的小字看不清只记下来，不拦
  const blur = found.filter((f) => f.type === "contrast");
  const blurText = (f: (typeof found)[number]) => /「(.*)」/u.exec(f.what)?.[1] ?? "";
  const hardFound = [...found.filter((f) => HARD.has(f.type)), ...blur.filter((f) => isLine(blurText(f), lines))];
  const notes = blur.filter((f) => !isLine(blurText(f), lines)).map((f) => f.what);
  const hard = hardFound.map((f) => `${f.what} → ${f.fix}`);
  const frame = r.frames[0]?.file;
  const problems = [...errors, ...hard, ...(frame ? [] : ["页面没有渲出画面 → 确保设置了 window.render"])];
  // 卡上只写一句：页面出错最要紧，其次字被切、出画、看不清
  const first = hardFound[0]?.type;
  const reason = !problems.length ? undefined : errors.length || !frame ? STILL_REASON.page : first === "cut" ? STILL_REASON.cut : first === "offscreen" ? STILL_REASON.offscreen : first === "empty" ? STILL_REASON.empty : STILL_REASON.contrast;
  const unpainted = sumUnpainted([r.unpainted, m.unpainted]);
  return { frame, problems, notes, ...(reason ? { reason } : {}), ...(unpainted ? { unpainted } : {}) };
}

/**
 * 一镜的静态帧（分镜写完马上出，先让人看懂这一镜要表达什么）：写一次页面，渲必须读懂的那一刻，不复查、不改。
 * 有硬伤就带着问题改一次，还有就不交图。页面留作草稿，renderVibeShot 从这一页接着做动画，前后长得一样。
 */
export async function renderVibeStill(services: Services, x: RenderVibeStillInput): Promise<RenderVibeStillOutput> {
  const n = x.index + 1;
  let step = "准备";
  let log: ReturnType<typeof stillLog> = async () => undefined;
  try {
    const s = x.script[x.index];
    if (!s) throw new Error(`分镜里没有第 ${n} 镜`);
    const style = x.style ?? x.direction.style;
    const fps = x.fps ?? 30;
    const seconds = +(x.bars * x.grid.bar).toFixed(3);
    const brief = vibeBrief({ topic: x.topic, oneThing: x.oneThing, d: x.direction, script: x.script, i: x.index, bars: x.bars, seconds, grid: x.grid, size: x.size, style, captions: x.voice ? x.voice.chars.length > 0 : Boolean(s.narration.trim()) });
    const at = Math.min(seconds - 1 / fps, Math.max(0, x.at ?? draftMark(craftMarks(brief, fps)).at));
    const key = draftKey(x, style);
    const dir = join(DRAFTS(), key);
    await mkdir(dir, { recursive: true });
    log = stillLog(dir, x);
    const image = join(dir, "still.png");
    const asset = { id: `ast_vs_${key.slice(0, 12)}`, name: `第${n}镜·示意图.png`, path: image, tags: ["示意图"], label: `讲解动画：第 ${n} 镜的示意图` };
    if (!x.force && existsSync(join(dir, "page.html")) && existsSync(image)) {
      step = "放进项目";
      await addImage(services, x, asset);
      await log("沿用", { assetId: asset.id });
      return { assetId: asset.id, image, at, seconds, problems: [], reused: true, page: join(dir, "page.html") };
    }
    await log("开始", { at, seconds, effort: x.effort ?? STILL_EFFORT, force: Boolean(x.force) });
    const usage = { projectDir: services.store.projectDir(x.projectId), label: `讲解动画：第 ${n} 镜（示意图）` };
    const write = x.writer ?? writePage;
    let html = "";
    let problems: string[] = [];
    let reason: string | undefined;
    let frame: string | undefined;
    /** how many writes went quiet (the local AI did not answer); the last one did when quiet */
    let stalls = 0;
    let quiet = false;
    // 写坏了（没有 window.render）、页面报错、渲不出画面、字被切或出画，都算硬伤：带着原因改一次，还有就不交图（不交白图）。
    // 本机 AI 没有动静不是页面写坏了：重新写一次，进度上说在重来（和分镜写分镜一样），两次都这样卡上写清楚
    for (let attempt = 0; attempt < 2; attempt++) {
      const fixing = attempt > 0 && Boolean(html);
      const again = attempt > 0 && quiet;
      step = attempt && !again ? "改硬伤" : "写页面";
      x.onProgress?.(attempt ? 0.5 : 0.05, again ? "AI 没有回应，正在重来" : attempt ? `按 ${problems.length} 个硬伤改页面` : "写页面", { round: 1, of: 1, step: attempt && !again ? "fix" : "write" });
      await log(fixing ? "改页面" : "写页面", { attempt: attempt + 1, ...(fixing ? { problems } : {}) });
      try {
        const effort = x.effort ?? STILL_EFFORT;
        html = (await write(brief, fixing ? { previous: html, problems, usage, signal: x.signal, effort } : { usage, signal: x.signal, effort })).html;
        await log("写好页面", { attempt: attempt + 1, bytes: html.length });
      } catch (e) {
        if (x.signal?.aborted) throw e;
        quiet = e instanceof StalledError;
        if (quiet) stalls++;
        html = "";
        problems = [`写出来的页面不能用：${e instanceof Error ? e.message.slice(0, 200) : String(e)} → 完整的 HTML，设置 window.render`];
        reason = quiet ? (stalls > 1 ? STILL_REASON.quietTwice : STILL_REASON.quiet) : STILL_REASON.written;
        await log("页面没写成", { attempt: attempt + 1, error: e instanceof Error ? e.message.slice(0, 500) : String(e) });
        continue;
      }
      step = "渲一帧";
      x.onProgress?.(0.8 + attempt * 0.08, "渲一帧", { round: 1, of: 1, step: "sample" });
      quiet = false;
      const shot = await stillFrame(join(dir, `try${attempt}`), html, brief, at, fps, s.lines, x.signal);
      problems = shot.problems;
      reason = shot.reason;
      frame = shot.frame;
      await log("渲好一帧", { attempt: attempt + 1, hard: problems, ...(reason ? { reason } : {}), ...(shot.notes.length ? { notes: shot.notes } : {}), ...(shot.unpainted ? { unpainted: shot.unpainted } : {}) });
      if (!problems.length) break;
    }
    // 有硬伤也把写出来的页面留着：动画从这一页接着改
    const page = join(dir, "page.html");
    if (html) await writeFile(page, html);
    if (!problems.length && frame) await copyFile(frame, image);
    else await rm(image, { force: true });
    await Promise.all(["try0", "try1"].map((d) => rm(join(dir, d), { recursive: true, force: true })));
    if (problems.length) {
      await log("不交图", { reason: reason ?? STILL_REASON.page, problems });
      return { at, seconds, problems, reason: reason ?? STILL_REASON.page, reused: false, ...(html ? { page } : {}) };
    }
    step = "放进项目";
    await addImage(services, x, asset);
    await log("交图", { assetId: asset.id });
    x.onProgress?.(1, "完成");
    return { assetId: asset.id, image, at, seconds, problems: [], reused: false, page };
  } catch (e) {
    await log(x.signal?.aborted ? "停下" : "出错", { step, error: e instanceof Error ? e.message.slice(0, 500) : String(e) });
    if (x.signal?.aborted) throw e;
    throw new Error(`讲解动画第 ${n} 镜的示意图在「${step}」这一步失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

export interface RenderVibeShotOutput {
  /** assetId、seconds、review（修不好的问题）、review.sheet 小样图绝对路径 */
  result: ShotResult;
  /** 这一镜的音效，时间从这一镜开头算；第 2 镜起带开头的换镜 whoosh；没卡拍，分镜台按整片的 grid 统一 snapToGrid（exact 的是页面按动画事件报的，不挪）。文件 sfxFile(id)，音量 gain ?? sfxInfo(id).gain（dB） */
  sfx: SfxEvent[];
  /** 只有第一镜：开头 3 秒的检查结果（没过时已经重写过一次） */
  hook?: HookResult & { retried?: boolean };
  /**
   * 这一镜渲染器等过几次重绘（新开窗口第一次截图大片纯黑，等它画出来再截）：waited 等到了，kept 等满还是黑、照用。
   * 没等过就没有。分镜台可以记进 steps.jsonl；项目目录的 motion-log.jsonl 里已经有（「渲染等重绘」「渲染合计」）
   */
  unpainted?: Unpainted;
}

export async function renderVibeShot(services: Services, x: RenderVibeShotInput): Promise<RenderVibeShotOutput> {
  const n = x.index + 1;
  let step = "准备";
  try {
    const s = x.script[x.index];
    if (!s) throw new Error(`分镜里没有第 ${n} 镜`);
    const style = x.style ?? x.direction.style;
    // 只改长度：沿用上一版的页面
    step = "读上一版的页面";
    let initialHtml: string | undefined;
    if (x.previous) {
      const prev = (await services.store.get(x.projectId)).assets.find((a) => a.id === x.previous!.assetId);
      initialHtml = prev ? (await shotReviewOf(prev))?.plan?.html : undefined;
      if (!initialHtml) throw new Error(`找不到上一版（素材 ${x.previous.assetId}）的页面`);
    }
    const key = createHash("sha1").update(JSON.stringify({
      v: 1, topic: x.topic, direction: { name: x.direction.name, music: x.direction.music, protagonist: x.direction.protagonist }, style,
      shot: s, before: x.script[x.index - 1]?.picture ?? null, after: x.script[x.index + 1]?.picture ?? null,
      bars: x.bars, bar: x.grid.bar, size: [x.size.width, x.size.height, x.fps ?? 30], captions: x.captions === true, voice: x.voice,
      userBrief: x.userBrief ?? null, previous: initialHtml ? createHash("sha1").update(initialHtml).digest("hex") : null,
    })).digest("hex").slice(0, 16);
    const dir = join(MOTION_DIR, "vibe-shots", key);
    const projectDir = services.store.projectDir(x.projectId);
    // 静态帧写好的页面：不再写第一版
    const draftPage = join(DRAFTS(), draftKey(x, style), "page.html");
    const draftHtml = !initialHtml && !x.force && existsSync(draftPage) ? await readFile(draftPage, "utf8") : undefined;
    let p = 0;
    step = "写页面、量、复查";
    const done = await craftVibeShot({
      topic: x.topic, oneThing: x.oneThing, direction: x.direction, style, script: x.script, index: x.index, bars: x.bars, grid: x.grid,
      size: x.size, fps: x.fps, dir, voice: { chars: x.voice.chars }, voiceOffset: x.voice.offset, captions: x.captions === true,
      userBrief: x.userBrief, initialHtml, draftHtml, rounds: x.rounds, effort: x.effort, redo: x.force, writer: x.writer, reviewer: x.reviewer,
      usage: { projectDir, label: `讲解动画：第 ${n} 镜` }, signal: x.signal,
      onStage: (stage, m) => {
        step = stage.step === "hook" ? "开头 3 秒的检查" : stage.step === "render" ? "渲染成片" : "写页面、量、复查";
        x.onProgress?.(Math.min(0.95, (p += 0.04)), m, stage);
      },
      // 每步的说明已经由 onStage 报了；这里只转别的（开头 3 秒的检查结果、这一镜做完的小结）
      onLog: (line) => { if (!/^第 \d+ 镜：/.test(line)) x.onProgress?.(Math.min(0.95, p), line); },
      ...(x.onDraft ? {
        onDraft: async (d) => {
          const image = join(dir, `draft-r${d.round}.png`);
          await copyFile(d.frame, image);
          const id = `ast_vd_${key.slice(0, 12)}`;
          await addImage(services, x, { id, name: `第${n}镜·示意图.png`, path: image, tags: ["示意图", "动画小样"], label: `讲解动画：第 ${n} 镜的示意图` });
          await x.onDraft!({ assetId: id, image, round: d.round, at: d.at });
        },
      } : {}),
    });
    // 改满轮数还是只有字、没有画面主体：不能当成做好交出去
    step = "检查画面";
    const empty = done.result.known.find((k) => k.type === "empty");
    if (empty) throw new Error(`画面只有字，没有画出主体（改了 ${done.result.rounds.length} 轮还是这样），没有交出去`);
    step = "放进项目";
    // 和 renderCodeShot 一样留做法（页面 + 风格），按新长度重渲时 shotReviewOf 能拿回来
    await writeAtomic(join(dir, "source.json"), JSON.stringify({ sheet: done.result.sheet, phoneSheet: done.result.phoneSheet, known: done.result.known, plan: { html: done.result.html, style } satisfies CodePlan, rounds: done.result.rounds.map((r) => ({ round: r.round, sees: r.sees, problems: r.problems, ...(r.unpainted ? { unpainted: r.unpainted } : {}) })), sfx: done.sfx, hook: done.hook }, null, 1));
    x.onProgress?.(0.98, "放进项目");
    const asset: Asset = {
      id: `ast_vb_${key.slice(0, 12)}`, kind: "video", name: `第${n}镜·讲解动画.mp4`, path: done.result.video,
      duration: Math.round(done.seconds * 1e6), width: x.size.width, height: x.size.height, fps: x.fps ?? 30, hasAudio: false, role: "footage",
      tags: ["代码动画", "讲解片", `shot:${x.storyboardId}/${x.shotId}`],
    };
    // 渲染可能很久，项目在这期间可能被改过：现读
    if (!(await services.store.get(x.projectId)).assets.some((a) => a.id === asset.id)) {
      await services.store.edit(x.projectId, [{ type: "addAssets", assets: [asset] }], { author: x.author ?? "system", label: `讲解动画：第 ${n} 镜` });
    }
    x.onProgress?.(1, "完成");
    return {
      result: { shotId: x.shotId, assetId: asset.id, seconds: done.seconds, review: { sheet: done.result.sheet, findings: toFindings(done.result.known) } },
      sfx: done.sfx,
      ...(done.hook ? { hook: done.hook } : {}),
      ...(done.result.unpainted ? { unpainted: done.result.unpainted } : {}),
    };
  } catch (e) {
    if (x.signal?.aborted) throw e;
    throw new Error(`讲解动画第 ${n} 镜在「${step}」这一步失败：${e instanceof Error ? e.message : String(e)}`);
  }
}
