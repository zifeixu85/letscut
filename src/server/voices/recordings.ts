import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { FFMPEG, probe } from "../media.ts";
import { run } from "../process.ts";
import { atomicJson } from "./files.ts";
import { AppError } from "../base/app-error.ts";

/**
 * 我的录音: voice recordings kept on this Mac to clone from — read aloud in the app (the microphone)
 * or a file someone sent (a client records at home and sends it over). Every take is stored as a 48 kHz mono wav
 * with whose voice it is, the language read and when, and gets the same checks (length, level, clipping, background
 * noise). Nothing leaves this Mac until the user clones from it, with the owner's consent (Voices.clone).
 */

export const RecordingCheck = z.object({
  id: z.enum(["short", "long", "silent", "quiet", "clipping", "noisy"]),
  message: z.string(),
});
export type RecordingCheck = z.infer<typeof RecordingCheck>;

export const Recording = z.object({
  id: z.string(),
  name: z.string().min(1).max(60),
  /** whose voice it is (「我」 for the user, or the client's name) */
  owner: z.string().max(80).default(""),
  /** language read: "zh", "en" or a market code */
  lang: z.string().max(20).default("zh"),
  /** "mic" = recorded in the app; "file" = a file someone sent */
  source: z.enum(["mic", "file"]),
  /** file name it came in as (uploads) */
  originalName: z.string().max(200).optional(),
  seconds: z.number().nonnegative(),
  createdAt: z.string(),
  /** what to fix before cloning; empty = fine */
  checks: z.array(RecordingCheck).default([]),
});
export type Recording = z.infer<typeof Recording>;

export const RecordingInput = z.object({
  name: z.string().trim().min(1).max(60),
  owner: z.string().trim().max(80).default(""),
  lang: z.string().max(20).default("zh"),
  source: z.enum(["mic", "file"]).default("file"),
  originalName: z.string().max(200).optional(),
});
export type RecordingInput = z.input<typeof RecordingInput>;

export const RecordingPatch = z.object({ name: z.string().trim().min(1).max(60), owner: z.string().trim().max(80), lang: z.string().max(20) }).partial();

/** a take shorter than this clones poorly (the services want a minute or two of speech) */
export const MIN_SECONDS = 30;
/** cloning reads at most this much (Voices.clone) */
export const MAX_SECONDS = 300;
/** longest file kept at all */
const KEEP_SECONDS = 600;
const SR = 48_000;
/** one level reading per 50 ms */
const WINDOW = SR / 20;

export interface Level { rms: number; peak: number }

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))]!;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

/**
 * What is wrong with a take, from its 50 ms levels (dBFS). Speech = the loud tenth, background = the quiet tenth,
 * so pauses between sentences show the room. Pure: unit-tested.
 */
export function assess(levels: readonly Level[], seconds: number): RecordingCheck[] {
  const out: RecordingCheck[] = [];
  if (seconds < MIN_SECONDS) out.push({ id: "short", message: `只有 ${Math.round(seconds)} 秒，至少录 ${MIN_SECONDS} 秒，1–2 分钟最好` });
  if (seconds > MAX_SECONDS) out.push({ id: "long", message: `有 ${mmss(seconds)}，复刻只用前 5 分钟` });
  if (!levels.length) return out;
  const rms = levels.map((l) => l.rms).sort((a, b) => a - b);
  const speech = pct(rms, 0.9);
  const room = pct(rms, 0.1);
  if (speech < -50) {
    out.push({ id: "silent", message: "几乎听不到声音：检查选对了麦克风、没有静音" });
    return out;
  }
  const quiet = speech < -30;
  if (quiet) out.push({ id: "quiet", message: "声音太小：离麦克风近一点（一拳左右），或把输入音量调大" });
  const clipped = levels.filter((l) => l.peak >= -0.1).length;
  if (clipped >= 3) out.push({ id: "clipping", message: `有 ${clipped} 处爆音：离麦克风远一点，或把输入音量调小` });
  // a quiet voice is fixed first (louder): the room cannot be told from it then
  if (!quiet && room > -50 && speech - room < 25) out.push({ id: "noisy", message: "底噪偏大：换个安静的房间，关掉风扇、空调，不要放背景音乐" });
  return out;
}

const level = (s: string | undefined) => { const v = Number(s); return Number.isFinite(v) ? v : -120; };

/** 50 ms levels of a 48 kHz mono wav. */
export async function measure(file: string, signal?: AbortSignal): Promise<Level[]> {
  const r = await run(FFMPEG, ["-hide_banner", "-v", "error", "-i", file, "-af", `asetnsamples=n=${WINDOW}:p=0,astats=metadata=1:reset=1,ametadata=print:file=-`, "-f", "null", "-"], { signal });
  const out: Level[] = [];
  let cur: Partial<Level> = {};
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("frame:")) { if (cur.rms !== undefined) out.push({ rms: cur.rms, peak: cur.peak ?? cur.rms }); cur = {}; continue; }
    const [k, v] = line.split("=");
    if (k === "lavfi.astats.Overall.RMS_level") cur.rms = level(v);
    else if (k === "lavfi.astats.Overall.Peak_level") cur.peak = level(v);
  }
  if (cur.rms !== undefined) out.push({ rms: cur.rms, peak: cur.peak ?? cur.rms });
  return out;
}

export class Recordings {
  constructor(readonly dir: string) {}

  private get index() { return join(this.dir, "recordings.json"); }
  private file(id: string) { return join(this.dir, `${id}.wav`); }

  async list(): Promise<Recording[]> {
    if (!existsSync(this.index)) return [];
    const raw = JSON.parse(await readFile(this.index, "utf8")) as unknown[];
    return raw.flatMap((x) => { const r = Recording.safeParse(x); return r.success ? [r.data] : []; }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async get(id: string): Promise<Recording> {
    const r = (await this.list()).find((x) => x.id === id);
    if (!r) throw new AppError("voices.server.recordingGone", { status: 404 });
    return r;
  }

  /** The wav of a recording (to play, or to clone from). */
  async path(id: string): Promise<string> {
    await this.get(id);
    return this.file(id);
  }

  /**
   * Keep a take: `incoming` is the file as it arrived (the app's wav, or whatever a client sent: m4a, mp3, a video).
   * It becomes a 48 kHz mono wav here and is checked; `incoming` is removed either way.
   */
  async add(incoming: string, input: RecordingInput, signal?: AbortSignal): Promise<Recording> {
    const meta = RecordingInput.parse(input);
    const id = `rec_${nanoid(10)}`;
    const out = this.file(id);
    await mkdir(this.dir, { recursive: true });
    try {
      if (!(await probe(incoming).catch(() => ({ hasAudio: false }))).hasAudio) throw new AppError("voices.server.noSoundPickAnother");
      await run(FFMPEG, ["-y", "-v", "error", "-i", incoming, "-vn", "-map", "0:a:0", "-t", String(KEEP_SECONDS), "-ac", "1", "-ar", String(SR), "-c:a", "pcm_s16le", `${out}.part.wav`], { signal });
      await rename(`${out}.part.wav`, out);
      const levels = await measure(out, signal);
      const seconds = (levels.length * WINDOW) / SR;
      const record: Recording = { id, ...meta, seconds: Math.round(seconds * 10) / 10, createdAt: new Date().toISOString(), checks: assess(levels, seconds) };
      await atomicJson(this.index, [...(await this.list()), record]);
      return record;
    } catch (e) {
      await rm(out, { force: true });
      await rm(`${out}.part.wav`, { force: true });
      throw e;
    } finally {
      await rm(incoming, { force: true });
    }
  }

  async update(id: string, patch: z.input<typeof RecordingPatch>): Promise<Recording> {
    const p = RecordingPatch.parse(patch);
    const all = await this.list();
    const at = all.findIndex((x) => x.id === id);
    if (at < 0) throw new AppError("voices.server.recordingGone", { status: 404 });
    const next = { ...all[at]!, ...p };
    await atomicJson(this.index, all.map((x, i) => (i === at ? next : x)));
    return next;
  }

  /** Only a recording in the list is deleted: the id comes from a URL and never names another file. */
  async remove(id: string): Promise<void> {
    const all = await this.list();
    if (!all.some((x) => x.id === id)) throw new AppError("voices.server.recordingGone", { status: 404 });
    await atomicJson(this.index, all.filter((x) => x.id !== id));
    await rm(this.file(id), { force: true });
  }

  /** A scratch path for an incoming upload (inside this folder, so a rename never crosses disks). */
  async incoming(ext: string): Promise<string> {
    await mkdir(join(this.dir, "incoming"), { recursive: true });
    return join(this.dir, "incoming", `${nanoid(10)}${ext}`);
  }

  /** For tests: write a wav as if it came in. */
  async addBuffer(data: Buffer, ext: string, input: RecordingInput): Promise<Recording> {
    const tmp = await this.incoming(ext);
    await writeFile(tmp, data);
    return this.add(tmp, input);
  }
}
