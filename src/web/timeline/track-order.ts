import type { Track, TrackKind } from "../../core/model.ts";
import { t as tr } from "../../core/i18n/index.ts";

export type Family = "visual" | "text" | "audio";
export const family = (k: TrackKind): Family => (k === "video" || k === "overlay" ? "visual" : k === "caption" || k === "text" ? "text" : "audio");

/** The main picture stays at the bottom of the picture tracks (it fills the frame and would hide the rest). */
export const canDragTrack = (t: Track) => t.kind !== "video";

/**
 * Where a dragged track may go among the shown tracks: slot i = just above shown[i], slot shown.length = after the
 * last. Only next to tracks of its own group; picture-in-picture tracks stay above the main picture.
 */
export function dropSlots(shown: readonly Track[], dragged: Track): number[] {
  const fam = family(dragged.kind);
  const members = shown.map((t, i) => ({ t, i })).filter(({ t }) => family(t.kind) === fam);
  if (!members.length) return [];
  const slots = new Set<number>();
  for (const { i } of members) slots.add(i);
  slots.add(members[members.length - 1]!.i + 1);
  const firstMain = fam === "visual" ? shown.findIndex((t) => t.kind === "video") : -1;
  const here = shown.indexOf(dragged);
  return [...slots].filter((s) => (firstMain < 0 || s <= firstMain) && s !== here && s !== here + 1).sort((a, b) => a - b);
}

/** The slot nearest to `y`, given the top of each shown track and the bottom of the last. */
export function nearestSlot(slots: readonly number[], edges: readonly number[], y: number): number | null {
  let best: number | null = null;
  let dist = Infinity;
  for (const s of slots) {
    const d = Math.abs((edges[s] ?? Infinity) - y);
    if (d < dist) { dist = d; best = s; }
  }
  return best;
}

/** The tracks the timeline shows: those with clips, and always the main picture, caption and music lanes. */
export const shownTracks = (all: readonly Track[]) => all.filter((t) => t.clips.length || t.kind === "video" || t.kind === "caption" || t.kind === "music");

/** A slot as the track it lands next to, by id (the project may be replaced while dragging). */
export type Anchor = { before: string } | { after: string };
export const slotAnchor = (shown: readonly Track[], slot: number): Anchor =>
  slot < shown.length ? { before: shown[slot]!.id } : { after: shown[shown.length - 1]!.id };

/** The moveTrack index (in the current track list, with the dragged track taken out); null if the anchor is gone. */
export function moveIndex(all: readonly Track[], draggedId: string, anchor: Anchor): number | null {
  const rest = all.filter((t) => t.id !== draggedId);
  const id = "before" in anchor ? anchor.before : anchor.after;
  if (id === draggedId) return rest.length;
  const i = rest.findIndex((t) => t.id === id);
  if (i < 0) return null;
  return "before" in anchor ? i : i + 1;
}

/** The track one step up or down within its group, as a slot (for the menu's 上移 / 下移). */
export function stepSlot(shown: readonly Track[], dragged: Track, dir: -1 | 1): number | null {
  const here = shown.indexOf(dragged);
  const slots = dropSlots(shown, dragged);
  if (dir < 0) return slots.filter((s) => s < here).pop() ?? null;
  return slots.find((s) => s > here + 1) ?? null;
}

export const kindLabel = (k: TrackKind) => tr(`editor.timeline.kind.${k}`);

/** Empty tracks can be deleted, except the last main picture, caption or music track (their lanes are always shown). */
export function canDeleteTrack(all: readonly Track[], t: Track): boolean {
  if (t.clips.length) return false;
  if (t.kind !== "video" && t.kind !== "caption" && t.kind !== "music") return true;
  return all.some((x) => x !== t && x.kind === t.kind);
}

/** Tracks whose sound can be heard (and so have a volume). */
export const hasVolume = (t: Track) => family(t.kind) !== "text";
