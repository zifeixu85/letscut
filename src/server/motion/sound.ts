import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { QUIET_DB, QUIET_SHARE, QUIET_WINDOW_S, quietShare, REFERENCE_QUIET, REFERENCE_SFX } from "../../core/checkup/bed.ts";
import { musicProgram, type MusicSpec } from "../../core/motion/music.ts";
import { sfxInfo, sfxPerMinute, sfxProgram, SFX_DENSITY, type SfxEvent, type SfxId } from "../../core/motion/sfx.ts";
import { DATA_ROOT, SFX_DIR } from "../config.ts";
import { FFMPEG } from "../media.ts";
import { mixLevels } from "../checkup/bed.ts";
import { run } from "../process.ts";
import { renderToneAudio } from "./renderer.ts";

/**
 * 声音（第三轮：声音先行）：背景音乐和合成音效本机渲染并缓存；混音出两种版本（只有音乐 + 画面字 / 音乐 + 配音，配音时音乐自动压低）；
 * 再量一遍：背景声有没有断、音效密不密。
 */

const SOUND_DIR = join(DATA_ROOT, "motion", "sound");

export async function renderMusic(spec: MusicSpec, seconds: number, energy: number[], signal?: AbortSignal): Promise<string> {
  const program = musicProgram(spec, seconds, energy);
  const key = createHash("sha1").update(`${seconds}|${program}`).digest("hex").slice(0, 16);
  const out = join(SOUND_DIR, "music", `${key}.wav`);
  if (existsSync(out)) return out;
  await mkdir(join(SOUND_DIR, "music"), { recursive: true });
  const tmp = `${out}.tmp.wav`;
  await renderToneAudio(program, seconds, tmp, signal);
  await rename(tmp, out);
  return out;
}

/** 一个音效的文件：Kenney 的直接用，合成的渲一次就缓存 */
export async function sfxFile(id: SfxId, signal?: AbortSignal): Promise<string> {
  const info = sfxInfo(id);
  if (!info) throw new Error(`没有这个音效：${id}`);
  if (info.kenney) {
    const f = join(SFX_DIR, info.kenney);
    if (existsSync(f)) return f;
  }
  const prog = sfxProgram(id) ?? sfxProgram("whoosh")!;
  const out = join(SOUND_DIR, "sfx", `${id}.wav`);
  if (existsSync(out)) return out;
  await mkdir(join(SOUND_DIR, "sfx"), { recursive: true });
  const tmp = `${out}.tmp.wav`;
  await renderToneAudio(prog[0], prog[1], tmp, signal);
  await rename(tmp, out);
  return out;
}

export interface MixInput {
  seconds: number;
  music: string;
  /** 音乐整体音量（dB），默认 0 */
  musicGain?: number;
  sfx: SfxEvent[];
  /** 配音片段：在第几秒开始 */
  voices?: Array<{ at: number; file: string }>;
  out: string;
  signal?: AbortSignal;
}

/**
 * 说话时音乐让开多少：只让开一半（最多约 6 dB），停下 0.4 秒内回来。原来压到人声比音乐高 25–29 dB，
 * 说话时几乎听不见音乐；这类片子音乐要一直听得见。
 */
const DUCK = "threshold=0.02:ratio=6:attack=30:release=400:makeup=1:mix=0.5";
/** 配音版里，说话时人声比音乐高多少（中位数，dB）：混音前先量，再调音乐的音量落到这里 */
export const VOICE_OVER_MUSIC_DB = 14;

/** 按量出来的差值定配音版的音乐音量（dB）：差值大就把音乐调大，最多 +6、最少 -10 */
export const musicGainFor = (gapAtZero: number): number => Math.round(Math.min(6, Math.max(-10, gapAtZero - VOICE_OVER_MUSIC_DB)) * 10) / 10;

/**
 * 说话时人声比音乐高多少（dB，中位数）：人声和让开后的音乐分开混（同样的增益，不拉响度），在人声响着的 0.1 秒窗口里比。
 * 音乐音量变 x dB，这个数就变 -x dB。
 */
export async function speechGap(m: { seconds: number; music: string; musicGain?: number; voices: Array<{ at: number; file: string }>; signal?: AbortSignal }): Promise<number> {
  if (!m.voices.length) return Infinity;
  const inputs = [m.music, ...m.voices.map((v) => v.file)].flatMap((f) => ["-i", f]);
  const graph = [
    `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${m.musicGain ?? 0}dB,apad,atrim=0:${m.seconds.toFixed(3)}[mus]`,
    ...m.voices.map((v, i) => `[${i + 1}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${Math.round(v.at * 1000)}:all=1[v${i}]`),
    `${m.voices.map((_, i) => `[v${i}]`).join("")}amix=inputs=${m.voices.length}:normalize=0:duration=longest,volume=2dB,apad,atrim=0:${m.seconds.toFixed(3)},asplit=2[vox][side]`,
    `[mus][side]sidechaincompress=${DUCK}[duck]`,
    "[vox]aformat=channel_layouts=mono[vm]",
    "[duck]aformat=channel_layouts=mono[dm]",
    "[vm][dm]join=inputs=2:channel_layout=stereo[out]",
  ].join(";");
  const raw = `${m.music}.${process.pid}.gap.f32`;
  try {
    await run(FFMPEG, ["-y", "-v", "error", ...inputs, "-filter_complex", graph, "-map", "[out]", "-ar", "8000", "-f", "f32le", raw], { signal: m.signal });
    const b = await readFile(raw);
    const x = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~3)));
    const per = Math.round(8000 * QUIET_WINDOW_S);
    const gaps: number[] = [];
    for (let i = 0; i + per * 2 <= x.length; i += per * 2) {
      let v = 0, u = 0;
      for (let k = i; k < i + per * 2; k += 2) { v += x[k]! * x[k]!; u += x[k + 1]! * x[k + 1]!; }
      const vd = 10 * Math.log10(v / per + 1e-12);
      if (vd > -30) gaps.push(vd - 10 * Math.log10(u / per + 1e-12));
    }
    gaps.sort((a, c) => a - c);
    return gaps.length ? gaps[Math.floor((gaps.length - 1) / 2)]! : Infinity;
  } finally {
    await rm(raw, { force: true });
  }
}

/**
 * 混音：音乐铺满全片；音效按时间放上（各自的音量）；有配音时音乐用配音做侧链压低（说话时让开，不说话时回来）。
 * 最后响度拉到 -15 LUFS（参考片在 -12 到 -17 之间）。
 */
export async function mixFilm(m: MixInput): Promise<string> {
  const files: string[] = [m.music];
  const parts: string[] = [];
  const sfx = await Promise.all(m.sfx.map(async (e) => ({ e, file: await sfxFile(e.id, m.signal) })));
  for (const { file } of sfx) files.push(file);
  const voices = m.voices ?? [];
  for (const v of voices) files.push(v.file);
  const inputs = files.flatMap((f) => ["-i", f]);
  // 音乐
  parts.push(`[0:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${m.musicGain ?? 0}dB,apad,atrim=0:${m.seconds.toFixed(3)}[mus]`);
  // 音效
  sfx.forEach(({ e }, i) => parts.push(`[${i + 1}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${(e.gain ?? sfxInfo(e.id)!.gain).toFixed(1)}dB,adelay=${Math.round(e.at * 1000)}:all=1[s${i}]`));
  const sfxBus = sfx.length ? `${sfx.map((_, i) => `[s${i}]`).join("")}amix=inputs=${sfx.length}:normalize=0:duration=longest[fx]` : "";
  if (sfxBus) parts.push(sfxBus);
  let musicOut = "[mus]";
  if (voices.length) {
    const base = 1 + sfx.length;
    voices.forEach((v, i) => parts.push(`[${base + i}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${Math.round(v.at * 1000)}:all=1[v${i}]`));
    parts.push(`${voices.map((_, i) => `[v${i}]`).join("")}amix=inputs=${voices.length}:normalize=0:duration=longest,volume=2dB,asplit=2[vox][side]`);
    parts.push(`[mus][side]sidechaincompress=${DUCK}[duck]`);
    musicOut = "[duck]";
  }
  const all = [musicOut, ...(sfxBus ? ["[fx]"] : []), ...(voices.length ? ["[vox]"] : [])];
  parts.push(`${all.join("")}amix=inputs=${all.length}:normalize=0:duration=first,loudnorm=I=-15:TP=-1.5:LRA=11,atrim=0:${m.seconds.toFixed(3)}[out]`);
  await mkdir(join(m.out, ".."), { recursive: true });
  const tmp = `${m.out}.tmp.m4a`;
  await run(FFMPEG, ["-y", "-v", "error", ...inputs, "-filter_complex", parts.join(";"), "-map", "[out]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", tmp], { signal: m.signal });
  await rename(tmp, m.out);
  return m.out;
}

export interface BedReport {
  /** 每 0.5 秒一格，低于 -50 dBFS 的占比 */
  silentShare: number;
  /** 最长连续安静（秒） */
  longestSilence: number;
  /** 最安静的 5% 是多少 dBFS */
  quietest5: number;
}

/** 量背景声：每 0.5 秒一格的音量（参考片「全程不断」：低于 -50 dBFS 的只占 0–4%） */
export async function measureBed(file: string, signal?: AbortSignal): Promise<BedReport> {
  // 和剪辑台体检用同一把尺子（src/core/checkup/bed.ts，实测定的）：每 0.1 秒一个音量，低于 -50 dBFS 算几乎无声
  const dbs = await mixLevels(file, signal);
  const edge = Math.round(0.5 / QUIET_WINDOW_S); // 片头片尾各 0.5 秒不算（淡入淡出）
  const body = dbs.slice(edge, Math.max(edge, dbs.length - edge));
  let longest = 0, run_ = 0;
  for (const d of body) { run_ = d < QUIET_DB ? run_ + 1 : 0; longest = Math.max(longest, run_); }
  const sorted = [...body].sort((a, c) => a - c);
  return { silentShare: body.length ? quietShare(body) : 1, longestSilence: +(longest * QUIET_WINDOW_S).toFixed(1), quietest5: +(sorted[Math.floor(sorted.length * 0.05)] ?? -120).toFixed(1) };
}

export interface SoundFinding { level: "error" | "warn"; what: string; fix: string }

/** 会失败的声音检查：没有背景声报错；音效太稀、太密提醒 */
export function soundFindings(bed: BedReport, sfx: SfxEvent[], seconds: number): SoundFinding[] {
  const out: SoundFinding[] = [];
  if (bed.silentShare > QUIET_SHARE || bed.longestSilence >= 1) out.push({ level: "error", what: `背景声断了：${(bed.silentShare * 100).toFixed(1)}% 的时间几乎无声（${REFERENCE_QUIET}），最长安静 ${bed.longestSilence.toFixed(1)} 秒`, fix: "加一条从头到尾的背景音乐（或延长到片尾）" });
  const per = sfxPerMinute(sfx, seconds);
  if (per < SFX_DENSITY.min) out.push({ level: "warn", what: `音效太稀：每分钟 ${per.toFixed(0)} 个（${REFERENCE_SFX}）`, fix: "镜头移动配呼啸、元素出现配轻点、数字跳动配嘀嗒" });
  if (per > SFX_DENSITY.max) out.push({ level: "warn", what: `音效太密：每分钟 ${per.toFixed(0)} 个`, fix: "只留卡在节拍和重要变化上的" });
  return out;
}
