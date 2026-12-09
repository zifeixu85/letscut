import { clipEnd, projectDuration, type Project } from "../model.ts";

/**
 * 整片小样: one frame for each part of the film and one at each transition, plus the first and the last frame, laid
 * out on one picture. The AI looks it over before it says the video is done (先小样后成片): it is the whole film at a
 * glance, the way the 出片体检 cannot see it (taste, sense, whether parts match).
 */

const US = 1_000_000;
export const MAX_TILES = 24;
/** a graphic shorter than this is a pop, not a part of the film */
const PART_US = 1.5 * US;
/** moments closer than this show the same thing */
const SAME_US = 600_000;

export interface SheetMoment { t: number; what: string; kind: "first" | "part" | "transition" | "last" }

export function sheetMoments(p: Project, max = MAX_TILES): SheetMoment[] {
  const total = projectDuration(p);
  if (total <= 0) return [];
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const pictureTracks = p.tracks.filter((t) => (t.kind === "video" || t.kind === "overlay") && !t.hidden);
  const parts = pictureTracks.flatMap((t) => t.clips.filter((c) => {
    const a = c.assetId ? assets.get(c.assetId) : undefined;
    return a && a.kind !== "audio" && (t.kind === "video" || (a.role === "graphic" && c.duration >= PART_US));
  }).map((c) => ({ c, a: assets.get(c.assetId!)! }))).sort((x, y) => x.c.start - y.c.start);
  const cuts = pictureTracks.flatMap((t) => t.clips.filter((c) => c.transition).map((c) => clipEnd(c))).filter((us) => us > 0 && us < total);
  const first: SheetMoment = { t: 0, what: "第一帧（封面）", kind: "first" };
  const last: SheetMoment = { t: Math.max(0, (total - 100_000) / US), what: "最后一帧", kind: "last" };
  const transitions = cuts.map((us): SheetMoment => ({ t: us / US, what: "转场", kind: "transition" }));
  let middles = parts.map(({ c, a }, i): SheetMoment => ({ t: (c.start + c.duration / 2) / US, what: `第 ${i + 1} 段「${(c.label ?? a.name).replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 16)}」`, kind: "part" }));
  const room = Math.max(0, max - 2 - transitions.length);
  if (middles.length > room) middles = Array.from({ length: room }, (_, k) => middles[Math.floor(((k + 0.5) * middles.length) / room)]!);
  const all = [first, ...middles, ...transitions.slice(0, Math.max(0, max - 2)), last].sort((a, b) => a.t - b.t);
  return all.filter((m, i) => i === 0 || m.t * US - all[i - 1]!.t * US >= SAME_US || m.kind === "last").slice(0, max);
}
