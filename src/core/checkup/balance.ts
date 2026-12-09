import { clipEnd, type Clip, type Project, type Track } from "../model.ts";
import { duckGain, duckLevel, ducks, isSpeakingClip, speechSpans, trackVolume, type Span } from "../speech-spans.ts";
import { clockOf, findingOf, type Finding } from "./model.ts";

/** How far the voice stands above the music, from each file's level over time and the timeline's own gains. */

/** A file's level over time: root mean square per `step` µs (1 = full scale). */
export interface Envelope { step: number; rms: number[] }

export interface Balance {
  /** moments compared */
  windows: number;
  /** voice above music, dB, the middle moment */
  medianGap: number;
  /** share of moments with the voice within CLOSE dB of the music */
  closeShare: number;
  /** timeline seconds of the hardest moment */
  worstAt: number;
  worstGap: number;
}

const WINDOW = 250_000;
/** quieter than this is a pause, not speech */
const SILENT = 10 ** (-45 / 20);
/** quieter than this is no music at all */
const NO_MUSIC = 10 ** (-60 / 20);
/** the voice is fighting the music */
const CLOSE = 3;
/** clearly on top of it; narration is usually mixed well above this */
const CLEAR = 9;
const MANY = 0.25;

const db = (ratio: number) => 20 * Math.log10(ratio);

interface Source { track: Track; clip: Clip; env: Envelope }

/** Level of one clip at timeline time `us`, with its volume and fades; 0 outside it. */
function levelAt({ track, clip, env }: Source, us: number): number {
  if (us < clip.start || us >= clipEnd(clip)) return 0;
  const inside = us - clip.start;
  const fadeIn = clip.fadeIn ? Math.min(1, inside / clip.fadeIn) : 1;
  const fadeOut = clip.fadeOut ? Math.min(1, (clip.duration - inside) / clip.fadeOut) : 1;
  const rms = env.rms[Math.floor((clip.in + inside * clip.speed) / env.step)] ?? 0;
  return rms * clip.volume * trackVolume(track) * fadeIn * fadeOut;
}

const sum = (levels: number[]) => Math.sqrt(levels.reduce((a, x) => a + x * x, 0));

function sources(p: Project, envs: ReadonlyMap<string, Envelope>, keep: (t: Track, c: Clip) => boolean): Source[] {
  return p.tracks.flatMap((track) => track.clips.flatMap((clip) => {
    const env = clip.assetId ? envs.get(clip.assetId) : undefined;
    return env && keep(track, clip) ? [{ track, clip, env }] : [];
  }));
}

function moments(spans: readonly Span[]): number[] {
  return spans.flatMap((s) => Array.from({ length: Math.floor((s.end - s.start) / WINDOW) }, (_, i) => s.start + (i + 0.5) * WINDOW));
}

/** Null when there is nothing to compare: no speech, or no music under it. */
export function voiceOverMusic(p: Project, envs: ReadonlyMap<string, Envelope>): Balance | null {
  const spans = speechSpans(p);
  const voices = sources(p, envs, isSpeakingClip);
  const songs = sources(p, envs, (t) => t.kind === "music" && !t.muted);
  const duckTo = duckLevel(p.settings);
  const near = (list: Source[], us: number) => list.filter((s) => us >= s.clip.start && us < clipEnd(s.clip));
  const gaps = moments(spans).flatMap((us) => {
    const voice = sum(near(voices, us).map((s) => levelAt(s, us)));
    const music = sum(near(songs, us).map((s) => levelAt(s, us) * (ducks(s.track, s.clip) ? duckGain(spans, us, duckTo) : 1)));
    return voice < SILENT || music < NO_MUSIC ? [] : [{ us, gap: db(voice / music) }];
  });
  if (!gaps.length) return null;
  const sorted = [...gaps].sort((a, b) => a.gap - b.gap);
  const worst = sorted[0]!;
  return {
    windows: gaps.length,
    medianGap: sorted[sorted.length >> 1]!.gap,
    closeShare: gaps.filter((g) => g.gap < CLOSE).length / gaps.length,
    worstAt: worst.us / 1e6,
    worstGap: worst.gap,
  };
}

export function balanceFindings(b: Balance): Finding[] {
  const hit = { t: b.worstAt, note: `人声平均只比配乐高 ${b.medianGap.toFixed(0)} 分贝（${CLEAR} 分贝以上才听得清楚），${clockOf(b.worstAt)} 最吃力` };
  if (b.medianGap < CLOSE) return findingOf("must", "balance", "配乐压住人声", [hit]);
  return b.medianGap < CLEAR || b.closeShare >= MANY ? findingOf("suggest", "balance", "配乐偏响", [hit]) : [];
}
