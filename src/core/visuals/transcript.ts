import { sourceToTimeline, type Project } from "../model.ts";
import { sentences } from "../speech.ts";

export interface TimedSentence {
  start: number;
  end: number;
  text: string;
  assetId: string;
  /** the clauses it was joined from (timeline µs), to time a word inside the sentence */
  parts?: Array<{ start: number; end: number; text: string }>;
}

/** Timeline time when the character at `offset` of a sentence is spoken (start of its clause, or interpolated). */
export function timeAt(s: TimedSentence, offset: number): number {
  let pos = 0;
  for (const part of s.parts ?? []) {
    if (offset < pos + part.text.length) return part.start;
    pos += part.text.length;
  }
  return s.parts?.length ? s.parts.at(-1)!.start : Math.round(s.start + (s.end - s.start) * Math.min(1, offset / Math.max(1, s.text.length)));
}

const FULL_STOP = /[。！？!?…]$|\.$/;

interface Clause { start: number; end: number; text: string; parts?: Array<{ start: number; end: number; text: string }> }

/** Clauses ("从去年的120万，") joined into sentences up to a full stop, a pause or ~60 characters. */
export function fullSentences<T extends Clause>(clauses: T[], pause = 900_000, maxChars = 60): T[] {
  const out: T[] = [];
  let cur = null as T | null;
  for (const c of clauses) {
    if (cur && (c.start - cur.end > pause || cur.text.length + c.text.length > maxChars)) { out.push(cur); cur = null; }
    const prev: T | null = cur;
    cur = prev ? (Object.assign({}, prev, { end: c.end, text: prev.text + c.text, parts: prev.parts && c.parts ? [...prev.parts, ...c.parts] : prev.parts }) as T) : (Object.assign({}, c) as T);
    if (FULL_STOP.test(c.text.trim())) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}

/** Spoken sentences of the main speech in timeline time (µs), in order. Sentences cut out of the edit are skipped. */
export function timelineSentences(p: Project): TimedSentence[] {
  const out: TimedSentence[] = [];
  const clips = p.tracks.filter((t) => (t.kind === "video" || t.kind === "voice") && !t.muted).flatMap((t) => t.clips.filter((c) => !c.sync));
  for (const a of p.assets) {
    if (!a.words?.length) continue;
    const mine = clips.filter((c) => c.assetId === a.id);
    if (!mine.length) continue;
    const toT = (s: number) => { for (const c of mine) { const t = sourceToTimeline(c, s); if (t !== null) return t; } return null; };
    const clauses = sentences(a.words).flatMap((s) => {
      const t0 = toT(s.start);
      const t1 = toT(s.end);
      return t0 === null || t1 === null || t1 <= t0 ? [] : [{ start: t0, end: t1, text: s.text }];
    });
    for (const s of fullSentences(clauses.map((c) => ({ ...c, parts: [c] })))) {
      // trimming only the ends keeps clause offsets aligned with the text
      out.push({ start: s.start, end: s.end, text: s.text.replace(/\s+$/, ""), assetId: a.id, parts: s.parts });
    }
  }
  return out.sort((x, y) => x.start - y.start);
}

/** The whole spoken text with timeline times, for prompts: "[00:12] 句子". */
export function transcriptForPrompt(list: TimedSentence[], maxChars = 12_000): string {
  const lines: string[] = [];
  let total = 0;
  for (const s of list) {
    const sec = Math.floor(s.start / 1e6);
    const line = `[${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}] ${s.text}`;
    total += line.length + 1;
    if (total > maxChars) { lines.push("…（后面省略）"); break; }
    lines.push(line);
  }
  return lines.join("\n");
}
