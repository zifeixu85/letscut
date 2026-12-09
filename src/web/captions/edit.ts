import type { CaptionWord, Clip, Project } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";

/**
 * Editing caption lines like in 剪映: Enter inside a line splits it at the cursor, Backspace at the start of a
 * line joins it to the line above (Delete at the end joins the line below). Each is one undoable edit built from
 * plain clip ops; timing comes from the word timestamps, and the lines are marked 手改 so transcript edits no
 * longer re-flow them.
 */

/** Neither part of a split may be shorter than this. */
const MIN_PART = 200_000;
const HAND = "手改";

const norm = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, "");

/**
 * Where a line splits in time (µs from the clip start) when the cursor is at `at` in `text`: the moment the
 * first character after the cursor is spoken, from the word timestamps (inside a word, in proportion); without
 * usable timestamps, in proportion to the characters. Null when the line is too short to split there.
 */
export function splitTime(clip: Pick<Clip, "duration" | "words" | "text">, text: string, at: number): number | null {
  if (at <= 0 || at >= text.length) return null;
  let t = Math.round(clip.duration * (at / text.length));
  const words = clip.words ?? [];
  if (words.length) {
    const owner: Array<{ word: CaptionWord; nth: number; of: number }> = [];
    let spoken = "";
    for (const w of words) {
      const chars = [...norm(w.text)];
      chars.forEach((ch, nth) => { spoken += ch; owner.push({ word: w, nth, of: chars.length }); });
    }
    const full = norm(text);
    // the words of a caption can start with the tail of the previous sentence: find where this line begins
    const probe = full.slice(0, Math.min(4, full.length));
    const base = probe ? Math.max(0, spoken.indexOf(probe)) : 0;
    const hit = owner[base + norm(text.slice(0, at)).length];
    if (hit) t = hit.word.t + Math.round((hit.word.d * hit.nth) / hit.of);
  }
  if (clip.duration < MIN_PART * 2) return null;
  return Math.max(MIN_PART, Math.min(clip.duration - MIN_PART, t));
}

const keep = (keywords: string[] | undefined, text: string) => {
  const k = (keywords ?? []).filter((w) => text.includes(w));
  return k.length ? k : undefined;
};

/**
 * Ops that split `clip` (its text possibly just edited to `text`) at character `at`, the new second line taking
 * `newId`. The translation stays with the first part (it was written for the whole sentence). Null when the
 * cursor is at an end or either part would be empty or too short.
 */
export function splitCaptionOps(clip: Clip, trackId: string, text: string, at: number, newId: string): OpInput[] | null {
  const first = text.slice(0, at).trimEnd();
  const second = text.slice(at).trimStart();
  if (!first || !second) return null;
  const cut = splitTime(clip, text, at);
  if (cut === null) return null;
  const words = clip.words ?? [];
  return [
    { type: "updateClip", clipId: clip.id, patch: { text: first, duration: cut, words: words.filter((w) => w.t < cut), keywords: keep(clip.keywords, first) ?? [], label: HAND } },
    {
      type: "addClip", trackId,
      clip: {
        id: newId, start: clip.start + cut, duration: clip.duration - cut, text: second, label: HAND,
        words: words.filter((w) => w.t >= cut).map((w) => ({ ...w, t: w.t - cut })),
        ...(keep(clip.keywords, second) ? { keywords: keep(clip.keywords, second) } : {}),
        ...(clip.style ? { style: clip.style } : {}),
      },
    },
  ];
}

/** Two lines joined: Latin words keep a space between them, Chinese runs straight on. */
export const joinText = (a: string, b: string) => `${a}${/[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b) ? " " : ""}${b}`;

/** Ops that join `next` onto the end of `prev` (same track, `prev` before `next`), keeping timing and emphasis. */
export function mergeCaptionOps(prev: Clip, next: Clip, prevText = prev.text ?? "", nextText = next.text ?? ""): OpInput[] {
  const shift = next.start - prev.start;
  const langs = new Set([...Object.keys(prev.translations ?? {}), ...Object.keys(next.translations ?? {})]);
  const translations = langs.size
    ? Object.fromEntries([...langs].map((l) => [l, joinText(prev.translations?.[l] ?? "", next.translations?.[l] ?? "").trim()]))
    : undefined;
  const keywords = [...new Set([...(prev.keywords ?? []), ...(next.keywords ?? [])])];
  // the line below goes first: lengthening the line above while it still exists would overlap it
  return [
    { type: "removeClips", clipIds: [next.id] },
    {
      type: "updateClip", clipId: prev.id,
      patch: {
        text: joinText(prevText, nextText), duration: next.start + next.duration - prev.start, label: HAND,
        words: [...(prev.words ?? []), ...(next.words ?? []).map((w) => ({ ...w, t: w.t + shift }))],
        ...(keywords.length ? { keywords } : {}), ...(translations ? { translations } : {}),
      },
    },
  ];
}

/** The caption track holding `clipId` and the lines just before and after it on that track. */
export function captionNeighbours(p: Project, clipId: string): { trackId: string; prev?: Clip; next?: Clip } | null {
  for (const t of p.tracks) {
    if (t.kind !== "caption") continue;
    const clips = [...t.clips].sort((a, b) => a.start - b.start);
    const i = clips.findIndex((c) => c.id === clipId);
    if (i >= 0) return { trackId: t.id, prev: clips[i - 1], next: clips[i + 1] };
  }
  return null;
}
