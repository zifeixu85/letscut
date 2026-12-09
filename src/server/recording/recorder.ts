import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { z } from "zod";
import { jsonFile } from "../base/json-file.ts";
import { localAbsolutePath } from "../base/os.ts";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkSpans, mergeSpans, sortActions, type PageAction, type Span } from "../../core/recording/actions.ts";
import { RECORDING_CLOCK_JS, type MediaPlay } from "../../core/recording/clock.ts";
import { RECORDING_DECK_JS, type DeckInfo } from "../../core/recording/deck.ts";
import { BUNDLED, REPO_ROOT, DEV_ELECTRON } from "../config.ts";
import { encodeArgs } from "../encode.ts";
import { FFMPEG, FFPROBE } from "../media.ts";
import { run } from "../process.ts";

/**
 * 照脚本录网页：起离屏录制器（render-page.cjs）、把它交回的逐帧段和定格段拼成一个视频、按页面的播放表混进声音。
 */

/** 画面连续不变多久（秒）就改成定格 */
export const SETTLE_SECONDS = 0.5;
/** 一次录制最长多久（秒）：一节课的分享 */
export const MAX_SECONDS = 3 * 3600;
const RENDER_LIMIT_MS = 6 * 3600_000;

export interface PageTarget {
  /** 交给窗口打开的地址 */
  url: string;
  /** 本机文件页：页面能读的目录（它自己所在的文件夹）；网址页没有 */
  root?: string;
}

/** 本机路径、file:// 或 http(s) 网址 → 窗口打开的地址。本机文件必须存在 */
export function pageTarget(input: string): PageTarget {
  const s = input.trim();
  if (/^https?:\/\//i.test(s)) return { url: s };
  const isUrl = /^file:\/\//i.test(s);
  // 网址里的 ?参数 和 #页码 原样带上：网页 PPT 靠它们选放映模式、从第几页开始
  const tail = isUrl ? (s.match(/[?#].*$/)?.[0] ?? "") : "";
  const file = isUrl ? fileURLToPath(s.replace(/[?#].*$/, "")) : s;
  if (!localAbsolutePath(file)) throw new Error(`要给完整路径：${input}`);
  if (!existsSync(file)) throw new Error(`找不到这个文件：${file}`);
  return { url: pathToFileURL(file).href + tail, root: dirname(file) };
}

export function pageRendererCommand(): { cmd: string; args: (job: string) => string[]; env: NodeJS.ProcessEnv } {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (BUNDLED) return { cmd: process.execPath, args: (job) => ["--render-page", job], env };
  return { cmd: DEV_ELECTRON, args: (job) => [join(REPO_ROOT, "src/server/recording/render-page.cjs"), job], env };
}

interface RenderResult {
  deck: DeckInfo;
  spans?: Array<Span & { file: string }>;
  media?: MediaPlay[];
  hashes?: Array<[number, string]>;
  errors: string[];
  stats?: { rendered: number; held: number; retries: number; maxFrameMs: number; ms: number; failedActions: Array<{ at: number; kind: string; why: string }> };
}

async function runRenderer(dir: string, job: Record<string, unknown>, o: { signal?: AbortSignal; onProgress?: (v: number) => void }): Promise<RenderResult> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, "job.json");
  await jsonFile({ path: file, schema: z.record(z.string(), z.unknown()), fallback: () => ({}), indent: 0 }).write({ ...job, outDir: dir });
  await rm(join(dir, "result.json"), { force: true });
  const r = pageRendererCommand();
  const onStdout = (chunk: string) => {
    for (const m of chunk.matchAll(/progress=([\d.]+)/g)) o.onProgress?.(Number(m[1]));
  };
  const out = await run(r.cmd, r.args(file), { env: r.env, signal: AbortSignal.any([AbortSignal.timeout(RENDER_LIMIT_MS), ...(o.signal ? [o.signal] : [])]), nice: true, check: false, keepStdout: false, onStdout, pool: "electron" });
  const resultFile = join(dir, "result.json");
  if (out.code !== 0 || !existsSync(resultFile)) throw new Error(`录网页失败：${out.stderr.trim().split("\n").filter((l) => !/task_policy_set/.test(l)).slice(-4).join(" ").slice(-600) || `退出码 ${out.code}`}`);
  return JSON.parse(await readFile(resultFile, "utf8")) as RenderResult;
}

/** 打开页面读结构（网页 PPT 的页、步、字、备注） */
export async function inspectPage(target: PageTarget, dir: string, o: { width?: number; height?: number; signal?: AbortSignal } = {}): Promise<{ deck: DeckInfo; errors: string[] }> {
  try {
    const r = await runRenderer(dir, { mode: "inspect", url: target.url, root: target.root, width: o.width ?? 1920, height: o.height ?? 1080, clockJs: RECORDING_CLOCK_JS, deckJs: RECORDING_DECK_JS }, { signal: o.signal });
    return { deck: r.deck, errors: r.errors };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface RecordOptions {
  width: number;
  height: number;
  fps: number;
  /** 一共录多少秒 */
  seconds: number;
  actions: readonly PageAction[];
  /** 成片写到哪（.mp4） */
  out: string;
  /** 中间文件放哪（录完删掉） */
  workDir: string;
  settleSeconds?: number;
  signal?: AbortSignal;
  onProgress?: (v: number, message: string) => void;
}

export interface RecordResult {
  file: string;
  seconds: number;
  frames: number;
  /** 逐帧算了多少帧，定格了多少帧 */
  rendered: number;
  held: number;
  spans: Span[];
  deck: DeckInfo;
  media: MediaPlay[];
  /** 混进去的声音有几段（页面里没有带声音的播放就是 0） */
  mixed: number;
  failedActions: Array<{ at: number; kind: string; why: string }>;
  /** 逐帧算的每一帧的位图哈希（前 12 位），比两遍是否一样用 */
  hashes: Array<[number, string]>;
  errors: string[];
  ms: number;
}

/** 照脚本录：逐帧 / 定格段 → 拼成一个视频 → 混进页面放的声音 */
export async function recordPage(target: PageTarget, o: RecordOptions): Promise<RecordResult> {
  if (!(o.seconds > 0 && o.seconds <= MAX_SECONDS)) throw new Error(`录制时长要在 0–${MAX_SECONDS} 秒之间`);
  const frames = Math.max(1, Math.round(o.seconds * o.fps));
  const actions = sortActions(o.actions).filter((a) => a.at < o.seconds);
  const videoArgs = await encodeArgs({ width: o.width, height: o.height, fps: o.fps });
  const dir = resolve(o.workDir);
  try {
    const r = await runRenderer(dir, {
      mode: "record", url: target.url, root: target.root, width: o.width, height: o.height, fps: o.fps, frames, actions,
      settleFrames: Math.max(2, Math.round((o.settleSeconds ?? SETTLE_SECONDS) * o.fps)), ffmpeg: FFMPEG, videoArgs,
      clockJs: RECORDING_CLOCK_JS, deckJs: RECORDING_DECK_JS,
    }, { signal: o.signal, onProgress: (v) => o.onProgress?.(v * 0.95, "逐帧录制") });
    const spans = r.spans ?? [];
    const bad = checkSpans(spans, frames);
    if (bad) throw new Error(`录制结果不完整：${bad}`);
    o.onProgress?.(0.96, "拼接");
    const joined = join(dir, "joined.mp4");
    const list = join(dir, "list.txt");
    await writeFile(list, spans.map((s) => `file '${s.file.replace(/'/g, "'\\''")}'`).join("\n"));
    await run(FFMPEG, ["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", joined], { signal: o.signal, pool: "ffmpeg" });
    const media = r.media ?? [];
    await mkdir(dirname(o.out), { recursive: true });
    const mixed = await withSound(joined, media, o.seconds, o.out, o.signal);
    const stats = r.stats!;
    return {
      file: o.out, seconds: frames / o.fps, frames, rendered: stats.rendered, held: stats.held,
      spans: mergeSpans(spans.map(({ kind, from, to }) => ({ kind, from, to }))), deck: r.deck, media, mixed,
      failedActions: stats.failedActions, hashes: r.hashes ?? [], errors: r.errors, ms: stats.ms,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 页面里一段播放的素材在本机哪里：本机文件页里的 file:// 才混（data:、网址里的声音先不取） */
function localSource(src: string): string | null {
  if (!/^file:\/\//i.test(src)) return null;
  try {
    const f = fileURLToPath(src);
    return existsSync(f) ? f : null;
  } catch {
    return null;
  }
}

async function hasAudio(file: string): Promise<boolean> {
  const r = await run(FFPROBE, ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", file], { check: false });
  return r.code === 0 && r.stdout.trim().length > 0;
}

/** 按播放表把页面里放的声音混进成片；没有可混的就只换个名字。返回混了几段 */
export async function withSound(video: string, plays: readonly MediaPlay[], seconds: number, out: string, signal?: AbortSignal): Promise<number> {
  const usable: Array<{ file: string; play: MediaPlay }> = [];
  for (const play of plays) {
    if (play.muted || !(play.volume > 0)) continue;
    const file = localSource(play.src);
    if (file && (await hasAudio(file))) usable.push({ file, play });
  }
  if (!usable.length) {
    await run(FFMPEG, ["-y", "-hide_banner", "-loglevel", "error", "-i", video, "-c", "copy", "-movflags", "+faststart", out], { signal, pool: "ffmpeg" });
    return 0;
  }
  const inputs = usable.flatMap(({ file, play }) => [...(play.loop ? ["-stream_loop", "-1"] : []), "-ss", play.from.toFixed(3), "-i", file]);
  const parts = usable.map(({ play }, i) => {
    const len = Math.max(0.01, (play.until ?? seconds) - play.at);
    return `[${i + 1}:a]atrim=0:${len.toFixed(3)},asetpts=PTS-STARTPTS,volume=${play.volume.toFixed(3)},adelay=${Math.round(play.at * 1000)}:all=1[a${i}]`;
  });
  const graph = `${parts.join(";")};${usable.map((_, i) => `[a${i}]`).join("")}amix=inputs=${usable.length}:normalize=0:duration=longest,atrim=0:${seconds.toFixed(3)}[mix]`;
  await run(FFMPEG, ["-y", "-hide_banner", "-loglevel", "error", "-i", video, ...inputs, "-filter_complex", graph, "-map", "0:v", "-map", "[mix]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out], { signal, pool: "ffmpeg" });
  return usable.length;
}
