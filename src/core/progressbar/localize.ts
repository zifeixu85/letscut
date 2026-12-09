import type { Project, Track } from "../model.ts";
import type { OpInput } from "../ops.ts";
import { barFit, type BarFitIssue } from "./layout.ts";
import { BAR_TRACK } from "./model.ts";
import { barClips, barLayout, barTrack } from "./timeline.ts";

/**
 * The bar in another language (多语言台): the same segments, times, place and look, other titles. Translation is the
 * localize workbench's; this only puts the words in and says which do not fit.
 */

/** The titles in order, to translate. */
export const barTitles = (p: Project): string[] => barLayout(p)?.segments.map((s) => s.title) ?? [];

function checked(p: Project, titles: readonly string[]): string[] {
  const n = barClips(p).length;
  if (!n) throw new Error("这个项目没有进度条");
  if (titles.length !== n) throw new Error(`进度条有 ${n} 段，给了 ${titles.length} 个段名`);
  return titles.map((t) => t.trim());
}

/** The bar's track with these titles (ids kept, so a project built from it has the bar). */
function retitled(track: Track, titles: string[]): Track {
  const order = [...track.clips].filter((c) => !c.assetId).sort((a, b) => a.start - b.start).map((c) => c.id);
  return { ...track, clips: track.clips.map((c) => (c.assetId ? c : { ...c, text: titles[order.indexOf(c.id)] ?? c.text })) };
}

export interface LocalizedBar {
  /** the whole track, id `trk_progressbar`, for a project being built */
  track: Track;
  /** titles that do not fit, with how many characters do (Latin letters take about half a Chinese character) */
  issues: BarFitIssue[];
}

/** The source's bar with translated titles; null when the source has none. */
export function barForLanguage(source: Project, titles: readonly string[]): LocalizedBar | null {
  const track = barTrack(source);
  if (!track || !barLayout(source)) return null;
  const next = retitled(track, checked(source, titles));
  const project = { ...source, tracks: source.tracks.map((t) => (t.id === BAR_TRACK ? next : t)) };
  return { track: next, issues: barFit(project) };
}

/** Edits that give a project's own bar these titles. */
export function retitleOps(p: Project, titles: readonly string[]): OpInput[] {
  const words = checked(p, titles);
  return barClips(p).map((c, i) => ({ type: "updateClip", clipId: c.id, patch: { text: words[i]! } }));
}
