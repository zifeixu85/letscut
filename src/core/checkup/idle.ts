import { clipEnd, projectDuration, type Project, type Track } from "../model.ts";
import { clockOf, findingOf, type Finding, type FindingKind } from "./model.ts";
import type { Beat, Spoken } from "./sync.ts";

/**
 * 空转: more than IDLE_S seconds in which neither the picture nor the sound changes. Sound
 * changes are words spoken and sound effects; a music bed alone carries on without saying anything new. Picture
 * changes are clips and captions starting or ending, footage playing, graphics moving. On the finished file the
 * picture is measured (the whole frame standing still); before export only stills can be known to stand still, so
 * stretches of graphics or footage are left to the export.
 */

export const IDLE_S = 3;
const US = 1_000_000;
/** a word or a hit keeps the sound changing this long (seconds) when its length is not known */
const HEARD_S = 0.4;

export interface Span { start: number; end: number }

/** Seconds where something new is heard: words (with their length) and sound effects. */
export function heardSpans(spoken: readonly Spoken[], beats: readonly Beat[]): Span[] {
  return [
    ...spoken.map((w) => ({ start: w.t, end: w.t + Math.max(w.d ?? HEARD_S, 0.1) })),
    ...beats.filter((b) => b.kind === "sound").map((b) => ({ start: b.t, end: b.t + HEARD_S })),
  ].sort((a, b) => a.start - b.start);
}

/** The parts of `within` (seconds) not covered by `busy`, at least `min` long. */
export function gaps(within: Span, busy: readonly Span[], min = IDLE_S): Span[] {
  const out: Span[] = [];
  let from = within.start;
  for (const b of [...busy].sort((x, y) => x.start - y.start)) {
    if (b.end <= from) continue;
    if (b.start >= within.end) break;
    if (b.start - from >= min) out.push({ start: from, end: b.start });
    from = Math.max(from, b.end);
  }
  if (within.end - from >= min) out.push({ start: from, end: within.end });
  return out;
}

const isPicture = (t: Track) => (t.kind === "video" || t.kind === "overlay") && !t.hidden;

/**
 * Before export: stretches where only still images are on screen and nothing starts or ends (captions included).
 * Footage and graphics may move, so they never count as standing still here.
 */
export function stillSpans(p: Project): Span[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const total = projectDuration(p) / US;
  const marks = new Set<number>([0, total]);
  const moving: Span[] = [];
  for (const t of p.tracks) {
    if (t.hidden) continue;
    for (const c of t.clips) {
      if (t.kind === "caption" || t.kind === "text" || isPicture(t)) { marks.add(c.start / US); marks.add(clipEnd(c) / US); }
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      if (isPicture(t) && a && a.kind !== "image") moving.push({ start: c.start / US, end: clipEnd(c) / US });
    }
  }
  const cuts = [...marks].sort((a, b) => a - b);
  return cuts.slice(1).map((end, i) => ({ start: cuts[i]!, end }))
    .filter((s) => s.end - s.start >= IDLE_S && !moving.some((m) => m.start < s.end && m.end > s.start));
}

/** Idle stretches: picture standing still (measured on the file, or stillSpans) with nothing new heard. */
export const idleSpans = (still: readonly Span[], heard: readonly Span[]): Span[] => still.flatMap((s) => gaps(s, heard));

/** The idle stretches as one finding; a music bed playing there is said (it is not counted as a change). */
export function idleFindings(p: Project, idle: readonly Span[], measured: boolean): Finding[] {
  const music = p.tracks.filter((t) => t.kind === "music" && !t.muted).flatMap((t) => t.clips.map((c) => ({ start: c.start / US, end: clipEnd(c) / US })));
  return findingOf("suggest", "idle", "画面和声音都没变化", idle.map((s) => {
    const bed = music.some((m) => m.start < s.end && m.end > s.start);
    return { t: s.start, note: `${clockOf(s.start)} 起 ${(s.end - s.start).toFixed(1)} 秒画面不动、${bed ? "只有配乐" : "没有声音变化"}` };
  }), { how: "这几秒加一个变化（旁白提前、出一个字或动效），或者剪短", basis: measured ? "observed" : "inferred" });
}

/** One cause, one finding: picture standing still where the film is idle anyway is said by the idle finding. */
export function withoutIdle(findings: readonly Finding[], idle: readonly Span[], kinds: readonly FindingKind[] = ["frozen", "still"]): Finding[] {
  if (!idle.length) return [...findings];
  const covered = (t: number) => idle.some((s) => t >= s.start - IDLE_S && t <= s.end);
  return findings.filter((f) => !kinds.includes(f.kind) || !f.times.every(covered));
}
