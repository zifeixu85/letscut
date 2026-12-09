import { clipEnd, projectDuration, type Project, type Track } from "../model.ts";
import { clockOf, findingOf, type Finding } from "./model.ts";

/**
 * 背景声 (讲解这类内容背景音乐很重要，要给人沉浸感): a knowledge or
 * vibe explainer keeps one music bed from the first frame to the last. Talking-head videos are not checked.
 *
 * Measured 2026-11-10 in 100 ms windows (half a second averages a voice's pauses away and cannot tell a bed from
 * bare voice): the 5 reference films are almost silent (below QUIET_DB) 0.4–6.7% of the time, our brand film with
 * music 0.5%, the two sample films with only a system voice 15.5% and 15.8% (silence between every phrase). So above
 * QUIET_SHARE the bed is missing or too quiet.
 *
 * Sound effects per minute are only given as a number next to the references' (2–53): their right density depends on
 * the film.
 */

const US = 1_000_000;
export const QUIET_DB = -50;
export const QUIET_WINDOW_S = 0.1;
export const QUIET_SHARE = 0.1;
/** the references measured, for the report */
export const REFERENCE_QUIET = "参考片 0.4–6.7%";
export const REFERENCE_SFX = "参考片 2–53 个";
/** music missing this long anywhere is a break in the bed */
const BREAK_S = 1;
/** footage with a transcript under this share of the film makes it a talking-head video */
const TALKING_SHARE = 0.5;

export type FilmKind = "explainer" | "talking";

export interface Span { start: number; end: number }

const heard = (t: Track) => !t.muted && (t.volume ?? 1) > 0;

/** Seconds covered by music on the timeline. */
export function musicSpans(p: Project): Span[] {
  const spans = p.tracks.filter((t) => t.kind === "music" && heard(t)).flatMap((t) => t.clips.filter((c) => c.volume > 0))
    .map((c) => ({ start: c.start / US, end: clipEnd(c) / US })).sort((a, b) => a.start - b.start);
  return spans.reduce<Span[]>((all, s) => {
    const last = all[all.length - 1];
    if (last && s.start <= last.end + 0.05) last.end = Math.max(last.end, s.end);
    else all.push({ ...s });
    return all;
  }, []);
}

/** Stretches of the film without music, at least BREAK_S long. */
export function bedBreaks(p: Project): Span[] {
  const total = projectDuration(p) / US;
  const out: Span[] = [];
  let from = 0;
  for (const s of musicSpans(p)) {
    if (s.start - from >= BREAK_S) out.push({ start: from, end: s.start });
    from = Math.max(from, s.end);
  }
  if (total - from >= BREAK_S) out.push({ start: from, end: total });
  return out;
}

/** Most of the film is footage of someone talking (footage with a transcript on the main track). */
export function isTalking(p: Project): boolean {
  const total = projectDuration(p);
  if (!total) return false;
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const talking = p.tracks.filter((t) => t.kind === "video" && heard(t) && !t.hidden).flatMap((t) => t.clips)
    .filter((c) => { const a = c.assetId ? assets.get(c.assetId) : undefined; return a?.kind === "video" && a.role === "footage" && Boolean(a.words?.length) && c.volume > 0; })
    .reduce((n, c) => n + c.duration, 0);
  return talking / total >= TALKING_SHARE;
}

/** Sound effects per minute on the timeline. */
export function sfxPerMinute(p: Project): number {
  const total = projectDuration(p) / US;
  const n = p.tracks.filter((t) => t.kind === "sfx" && heard(t)).reduce((k, t) => k + t.clips.filter((c) => c.volume > 0).length, 0);
  return total > 0 ? Math.round((n / total) * 60 * 10) / 10 : 0;
}

/** Share of `db` levels (QUIET_WINDOW_S each) below QUIET_DB. */
export const quietShare = (db: readonly number[]): number => (db.length ? db.filter((v) => v < QUIET_DB).length / db.length : 0);

const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;

/**
 * An explainer without a music bed, with breaks in it, or (on the file) with too much near-silence. One cause, one
 * finding: no music at all says only that.
 */
export function bedFindings(p: Project, quiet?: number): Finding[] {
  const spans = musicSpans(p);
  const total = projectDuration(p) / US;
  if (!spans.length) {
    return findingOf("must", "bed", "没有背景音乐", [{ t: 0, note: `全片 ${Math.round(total)} 秒都没有配乐${quiet !== undefined ? `，${pct(quiet)} 的时间几乎无声（${REFERENCE_QUIET}）` : ""}` }],
      { how: "铺一条从第一帧到最后一帧的背景音乐（自己的音乐、以前生成的，或 create_audio 本机合成）", basis: "observed" });
  }
  const breaks = bedBreaks(p);
  if (breaks.length) {
    return findingOf("suggest", "bed", "背景音乐断开", breaks.map((b) => ({ t: b.start, note: `${clockOf(b.start)} 起 ${(b.end - b.start).toFixed(1)} 秒没有配乐` })),
      { how: "把配乐接上、延长到片尾，或换一段够长的", basis: "observed" });
  }
  if (quiet !== undefined && quiet > QUIET_SHARE) {
    return findingOf("suggest", "bed", "背景音乐太轻", [{ t: 0, note: `有配乐，但成片 ${pct(quiet)} 的时间几乎无声（${REFERENCE_QUIET}）` }],
      { how: "调高配乐，或让说话时的压低少一点", basis: "observed" });
  }
  return [];
}
