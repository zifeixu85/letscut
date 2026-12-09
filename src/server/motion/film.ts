import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { captionBand } from "../../core/motion/captions.ts";
import { isVoiced, phraseTime, readSeconds } from "../../core/motion/voice.ts";
import { isTall } from "../../core/safe-area.ts";
import { DATA_ROOT } from "../config.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { craftShot, reuseShot, type CraftResult } from "./craft.ts";
import { proposeDirections, writeScript, type Direction, type OneThing, type ScriptShot, type WriteBrief } from "./craft-ai.ts";
import { localVoice, type Voiced } from "./voice.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * 一个题目做成一条代码动画讲解片（第二轮方向，不套模板）：AI 出两三个创意方向 → 按选中的方向写分镜 → 每镜先配音、
 * 拿到每个字的时间 → 每镜按配音时间自由写页面、严格复查、改 → 成片拼起来配上声音。
 * 分镜台以后接的是同一套：方向和分镜在分镜台的表里，每一镜交给 craftShot。
 */

export const FILMS_DIR = join(DATA_ROOT, "motion", "films");
/** 配音在每一镜里晚开始一点（字幕和画面先站住） */
const LEAD = 0.15;

export interface FilmOptions {
  /** 大约多长（秒），按它取舍内容 */
  seconds?: number;
  /** 用第几个创意方向（默认第一个，即推荐的那个） */
  direction?: number;
  /** 系统声音名 */
  voice?: string;
  fps?: number;
  /** 同时做几镜 */
  concurrency?: number;
  /** 这几镜（从 1 数）重新写；其余做好的镜头直接用，页面外面的东西变了只重渲 */
  redo?: number[];
  reviewer?: false;
  usage?: { projectDir: string; label: string };
  signal?: AbortSignal;
  onLog?: (line: string) => void;
}

export interface FilmShot {
  index: number;
  script: ScriptShot;
  seconds: number;
  voice: Voiced;
  result: CraftResult;
}

export interface FilmResult {
  dir: string;
  video: string;
  topic: string;
  oneThing: OneThing;
  directions: Direction[];
  chosen: number;
  shots: FilmShot[];
  seconds: number;
}

interface Plan { topic: string; oneThing: OneThing; directions: Direction[]; chosen: number; script?: ScriptShot[]; /** 每个方向各自的分镜 */ scripts?: Record<string, ScriptShot[]> }

const sizeOf = (aspect: Direction["aspect"]) => (aspect === "9:16" ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 });

/** 主要内容的安全区（竖屏顶部 168px 不放东西、右侧按钮区不放字；字幕带上面为止） */
export function contentArea(size: { width: number; height: number }): WriteBrief["safe"] {
  const band = captionBand(size);
  const u = Math.min(size.width, size.height) / 1080;
  return isTall(size)
    ? { top: Math.round(size.height * 0.0875), bottom: band.top - Math.round(24 * u), left: Math.round(size.width * 0.075), right: Math.round(size.width * 0.88) }
    : { top: Math.round(size.height * 0.08), bottom: band.top - Math.round(20 * u), left: Math.round(size.width * 0.06), right: Math.round(size.width * 0.94) };
}

/** 一镜的写作说明：时间都换成这一镜里的秒数（配音从 LEAD 开始） */
export function shotBrief(o: { topic: string; plan: Plan; script: ScriptShot[]; index: number; voice: Voiced; seconds: number }): WriteBrief {
  const d = o.plan.directions[o.plan.chosen]!;
  const s = o.script[o.index]!;
  const size = sizeOf(d.aspect);
  const at = (phrase: string) => (phrase ? phraseTime(s.narration, o.voice.chars, phrase) : null);
  const cues = s.cues.map((c) => ({ phrase: c.phrase, action: c.action, at: +((at(c.phrase)?.start ?? 0) + LEAD).toFixed(2) }));
  const starts = s.mustRead.map((m) => +((at(m.phrase)?.start ?? 0) + LEAD).toFixed(2));
  const mustRead = s.mustRead.map((m, k) => {
    const from = Math.min(starts[k]!, o.seconds - 0.5);
    const next = starts.filter((x) => x > from + 0.3).sort((a, b) => a - b)[0] ?? o.seconds;
    return { text: m.text, visual: m.visual, from, to: +Math.min(o.seconds, Math.max(next, from + readSeconds(m.text, isVoiced(m.text, s.narration)))).toFixed(2) };
  });
  return {
    topic: o.topic, oneThing: o.plan.oneThing, direction: { name: d.name, oneLine: d.oneLine, beats: d.beats }, style: d.style,
    index: o.index + 1, total: o.script.length, size, seconds: o.seconds, narration: s.narration, picture: s.picture, cues, mustRead,
    safe: contentArea(size), caption: captionBand(size),
    before: o.index > 0 ? o.script[o.index - 1]!.picture : undefined, after: o.index + 1 < o.script.length ? o.script[o.index + 1]!.picture : undefined,
    opening: o.index === 0,
  };
}

async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  }));
  return out;
}

/** 成片：各镜视频接起来，每镜的配音放在它开始后 LEAD 秒，响度拉到 -16 LUFS */
async function mux(dir: string, shots: FilmShot[], signal?: AbortSignal): Promise<string> {
  const list = join(dir, "shots.txt");
  await writeFile(list, shots.map((s) => `file '${s.result.video.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
  const out = join(dir, "film.mp4");
  let t = 0;
  const delays = shots.map((s) => { const d = t + LEAD; t += s.seconds; return Math.round(d * 1000); });
  const inputs = shots.flatMap((s) => ["-i", s.voice.file]);
  const graph = `${shots.map((_, i) => `[${i + 1}:a]adelay=${delays[i]}:all=1[a${i}]`).join(";")};${shots.map((_, i) => `[a${i}]`).join("")}amix=inputs=${shots.length}:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11,apad[aout]`;
  await run(FFMPEG, ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, ...inputs, "-filter_complex", graph, "-map", "0:v", "-map", "[aout]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-shortest", "-movflags", "+faststart", out], { signal });
  return out;
}

export async function makeFilm(topic: string, o: FilmOptions = {}): Promise<FilmResult> {
  const key = createHash("sha1").update(`${topic}|${o.seconds ?? 45}`).digest("hex").slice(0, 12);
  const dir = join(FILMS_DIR, key);
  await mkdir(dir, { recursive: true });
  const log = async (line: string) => { o.onLog?.(line); await appendFile(join(dir, "log.txt"), `${new Date().toISOString()} ${line}\n`); };
  const planFile = join(dir, "plan.json");
  // 方向和分镜存下来：中途停了可以接着做，也方便看 AI 想了什么
  let plan: Plan;
  if (existsSync(planFile)) plan = JSON.parse(await readFile(planFile, "utf8")) as Plan;
  else {
    await log(`出创意方向：${topic}`);
    const d = await proposeDirections(topic, { usage: o.usage, signal: o.signal });
    plan = { topic, oneThing: d.oneThing, directions: d.directions, chosen: 0 };
  }
  // 换一个方向：分镜按方向分开存，各镜也各放一个文件夹
  plan.scripts ??= plan.script ? { [String(plan.chosen)]: plan.script } : {};
  plan.chosen = Math.min(o.direction ?? plan.chosen, plan.directions.length - 1);
  const d = plan.directions[plan.chosen]!;
  await log(`方向「${d.name}」：${d.oneLine}（${d.aspect}，风格「${d.style.name}」）`);
  if (!plan.scripts[String(plan.chosen)]) {
    await log("写分镜");
    plan.scripts[String(plan.chosen)] = await writeScript(topic, plan.oneThing, d, { seconds: o.seconds, usage: o.usage, signal: o.signal });
  }
  const script = plan.scripts[String(plan.chosen)]!;
  plan.script = script;
  await writeAtomic(planFile, JSON.stringify(plan, null, 1));
  const work = join(dir, `d${plan.chosen + 1}`);
  await log(`${script.length} 镜，配音`);
  const voices = await pool(script, 3, (s) => localVoice(s.narration, { voice: o.voice, signal: o.signal }));
  const seconds = voices.map((v, i) => +(LEAD + v.seconds + (i === script.length - 1 ? 1.2 : 0.45)).toFixed(3));
  await log(`配音共 ${seconds.reduce((a, b) => a + b, 0).toFixed(1)} 秒（${voices[0]!.voice}）`);
  const shots = await pool(script, o.concurrency ?? 3, async (s, i) => {
    const brief = shotBrief({ topic, plan, script, index: i, voice: voices[i]!, seconds: seconds[i]! });
    const base = { brief, voiceOffset: LEAD, chars: voices[i]!.chars, fps: o.fps ?? 30, dir: join(work, `shot${i + 1}`), signal: o.signal };
    const reused = o.redo?.includes(i + 1) ? null : await reuseShot(base);
    const result = reused ?? await craftShot({ ...base, reviewer: o.reviewer, usage: o.usage, onProgress: (_p, m) => { void log(`第 ${i + 1} 镜：${m}`); } });
    await log(`第 ${i + 1} 镜${reused ? "沿用" : "完成"}：${result.rounds.length} 轮，剩 ${result.known.length} 个问题${result.reproducible ? "" : "，不可复现"}`);
    return { index: i + 1, script: s, seconds: seconds[i]!, voice: voices[i]!, result } satisfies FilmShot;
  });
  const video = await mux(work, shots, o.signal);
  const total = seconds.reduce((a, b) => a + b, 0);
  const result: FilmResult = { dir: work, video, topic, oneThing: plan.oneThing, directions: plan.directions, chosen: plan.chosen, shots, seconds: total };
  await writeAtomic(join(work, "film.json"), JSON.stringify({ ...result, shots: shots.map((s) => ({ index: s.index, seconds: s.seconds, narration: s.script.narration, picture: s.script.picture, note: s.result.note, sheet: s.result.sheet, phoneSheet: s.result.phoneSheet, rounds: s.result.rounds.map((r) => ({ round: r.round, sees: r.sees, problems: r.problems })), known: s.result.known, reproducible: s.result.reproducible })) }, null, 1));
  await log(`成片 ${video}（${total.toFixed(1)} 秒）`);
  return result;
}
