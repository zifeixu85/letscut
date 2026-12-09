import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { alignNarration, type CharTime } from "../../core/motion/voice.ts";
import { asrAvailable, transcribe } from "../asr.ts";
import { DATA_ROOT } from "../config.ts";
import { FFMPEG, probe } from "../media.ts";
import { run } from "../process.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * 免费的本机配音（macOS 自带的系统声音，不花钱、不联网），再用本机转写拿到每个字的时间。
 * 分镜台合成时用的正式配音可以换成别的声音；只要给出音频文件，timeVoice 同样能拿到字的时间。
 */

export interface Voiced {
  /** 48 kHz 单声道 WAV */
  file: string;
  seconds: number;
  text: string;
  /** 旁白里每个字的时间 */
  chars: CharTime[];
  voice: string;
}

const VOICE_DIR = join(DATA_ROOT, "motion", "voice");

/** 系统里装好的中文声音，按好听程度排（Premium 是系统自带的高质量版，不用下载的才用） */
export async function systemVoice(prefer?: string): Promise<string> {
  const r = await run("/usr/bin/say", ["-v", "?"], { check: false });
  const zh = r.stdout.split("\n").filter((l) => /\bzh_CN\b/.test(l)).map((l) => l.replace(/\s+zh_CN.*$/, "").trim());
  if (prefer && zh.includes(prefer)) return prefer;
  const best = zh.find((v) => /Premium/.test(v)) ?? zh.find((v) => /Enhanced/.test(v)) ?? zh[0];
  if (!best) throw new Error("这台电脑没有中文系统声音：在「系统设置 › 辅助功能 › 朗读内容」里可以添加（需要下载，先问用户）");
  return best;
}

/** 一段音频里旁白每个字的时间（本机转写 + 按字对齐） */
export async function timeVoice(file: string, text: string, signal?: AbortSignal): Promise<{ seconds: number; chars: CharTime[] }> {
  const avail = asrAvailable();
  const asset = await probe(file, "voice");
  const seconds = asset.duration / 1e6;
  if (!avail.ok) throw new Error(`拿不到配音里每个字的时间：${avail.reason}`);
  const words = await transcribe(asset, signal);
  return { seconds, chars: alignNarration(text, words.map((w) => ({ text: w.text, start: w.start / 1e6, end: w.end / 1e6 })), seconds) };
}

/** 用系统声音读一段旁白，带每个字的时间；同样的字、声音、语速只做一次 */
export async function localVoice(text: string, o: { voice?: string; rate?: number; signal?: AbortSignal } = {}): Promise<Voiced> {
  const voice = await systemVoice(o.voice);
  const key = createHash("sha1").update(`${voice}|${o.rate ?? 0}|${text}`).digest("hex").slice(0, 16);
  const dir = join(VOICE_DIR, key);
  const meta = join(dir, "voice.json");
  if (existsSync(meta)) return JSON.parse(await readFile(meta, "utf8")) as Voiced;
  await mkdir(dir, { recursive: true });
  const aiff = join(dir, "say.aiff");
  const wav = join(dir, "voice.wav");
  try {
    // 旁白是数据：从文件读，不拼进命令行
    const src = join(dir, "text.txt");
    await writeFile(src, text);
    await run("/usr/bin/say", ["-v", voice, ...(o.rate ? ["-r", String(o.rate)] : []), "-o", aiff, "-f", src], { signal: o.signal });
    const tmp = `${wav}.tmp.wav`;
    await run(FFMPEG, ["-y", "-v", "error", "-i", aiff, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", tmp], { signal: o.signal });
    await rename(tmp, wav);
  } finally {
    await rm(aiff, { force: true });
  }
  const t = await timeVoice(wav, text, o.signal);
  const out: Voiced = { file: wav, seconds: t.seconds, text, chars: t.chars, voice };
  await writeAtomic(meta, JSON.stringify(out));
  return out;
}
