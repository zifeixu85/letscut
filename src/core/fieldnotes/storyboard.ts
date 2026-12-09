import { FIELDNOTES_ENGINE } from "../edition/index.ts";
import type { EngineTexts } from "../edition/types.ts";
import { US } from "../model.ts";
import { parseFieldnotesParams } from "./templates.ts";
import { SCENES } from "./scenes.ts";
import { chapterText } from "./sync.ts";

/**
 * A storyboard of the 16:9 engine (storyboard.mjs + timeline.json of the narration) as the parts of an editor
 * project. Beat timing follows build-data.mjs: a shot starts LEAD seconds before its sentence and lasts until
 * the next shot. Texts the engine hard-codes in its layouts (opener, ending, table of contents guide, chart
 * source) become parameters with the engine's values, so the project shows exactly what the 16:9 cut showed.
 */

export interface EngineBeat { id: string; text: string; v: { type: string } & Record<string, unknown>; hold?: boolean; ch?: string }
export interface EngineChapter { no: string; title: string; sub?: string; from: string }
export interface NarrationSegment { id: string; file: string; start: number; duration: number; text?: string }
export interface CaptionLine { start: number; end: number; text: string }

export interface StoryboardInput {
  name: string;
  header: string;
  beats: EngineBeat[];
  chapters: EngineChapter[];
  segments: NarrationSegment[];
  /** length of the narration timeline, seconds */
  total: number;
  captions: CaptionLine[];
  /** shots start this much before their sentence (build-data.mjs LEAD) */
  lead?: number;
}

export interface PlannedScene { beat: string; start: number; duration: number; template: string; params: Record<string, unknown>; label: string }
export interface ProjectPlan {
  scenes: PlannedScene[];
  chapters: Array<{ start: number; duration: number; text: string }>;
  voice: Array<{ beat: string; file: string; start: number; duration: number }>;
  captions: Array<{ start: number; duration: number; text: string }>;
  brand: string;
  orb: { name: string; note: string };
  /** beats that could not be placed (no narration segment), with the reason */
  skipped: string[];
}

/**
 * What scenes.js of the engine writes into its layouts regardless of the storyboard: the private build's own values, a
 * made-up channel in the open build (src/core/edition/open.ts).
 */
export const ENGINE_FIXED: EngineTexts = FIELDNOTES_ENGINE;

const us = (s: number) => Math.round(s * US);
/** engine.js shows a caption line this early and keeps it this long after its end */
const CAPTION_EARLY = 50_000;
const CAPTION_LINGER = 300_000;
/** length of a chapter marker clip on the chapter track */
const CHAPTER_MARK = 3 * US;

/** Scene params of one engine beat (`i` is the beat's position, which the engine uses to alternate layouts). */
export function beatParams(v: EngineBeat["v"], i: number, hold: boolean): { template: string; params: Record<string, unknown> } {
  const { type, ...rest } = v;
  if (!(type in SCENES)) throw new Error(`横版引擎没有这个版式：${type}`);
  const base: Record<string, unknown> = { ...rest, hold };
  switch (type) {
    case "opener": Object.assign(base, ENGINE_FIXED.opener); break;
    case "toc": Object.assign(base, { focus: rest.focus ?? [], guide: Boolean(rest.guide), guideTags: ENGINE_FIXED.toc.guideTags }); break;
    case "statement": base.layout = i % 2 === 0 ? "side" : "center"; break;
    case "bars": Object.assign(base, { items: (rest.items as Array<[string, number]>).map(([label, value]) => ({ label, value })), source: ENGINE_FIXED.bars.source }); break;
    case "casefile": base.rows = (rest.rows as Array<[string, string]>).map(([k, val]) => ({ k, v: val })); break;
    case "end": Object.assign(base, ENGINE_FIXED.end, { sub: rest.sub }); delete base.next; break;
    default: break;
  }
  return { template: `fn-${type}`, params: parseFieldnotesParams(`fn-${type}`, base) };
}

export function planStoryboard(input: StoryboardInput): ProjectPlan {
  const lead = input.lead ?? 0.25;
  const seg = new Map(input.segments.map((s) => [s.id, s]));
  const skipped: string[] = [];
  const beats = input.beats.filter((b) => {
    if (seg.has(b.id)) return true;
    skipped.push(`${b.id}：旁白里没有这一句，跳过`);
    return false;
  });
  const scenes: PlannedScene[] = beats.map((b, i) => {
    const s = seg.get(b.id)!;
    const next = beats[i + 1] && seg.get(beats[i + 1]!.id);
    const start = i === 0 ? 0 : s.start - lead;
    const end = next ? next.start - lead : input.total;
    const prev = beats[i - 1];
    const hold = Boolean(b.hold || (b.v.type === "toc" && prev?.v.type === "toc"));
    const { template, params } = beatParams(b.v, i, hold);
    return { beat: b.id, start: us(start), duration: us(end) - us(start), template, params, label: `${b.id} ${b.text}`.slice(0, 40) };
  });
  const startOf = new Map(scenes.map((s) => [s.beat, s.start]));
  const marks = input.chapters
    .map((c) => ({ c, start: startOf.get(c.from) }))
    .filter((x): x is { c: EngineChapter; start: number } => x.start !== undefined)
    .sort((a, b) => a.start - b.start);
  const end = us(input.total);
  // short markers (a chapter is where its clip starts), so a chapter can be dragged or added anywhere
  const chapters = marks.map((m, i) => ({ start: m.start, duration: Math.min(CHAPTER_MARK, (marks[i + 1]?.start ?? end) - m.start), text: chapterText({ no: m.c.no, title: m.c.title, sub: m.c.sub ?? "" }) }));
  const voice = beats.map((b) => { const s = seg.get(b.id)!; return { beat: b.id, file: s.file, start: us(s.start), duration: us(s.duration) }; });
  // the engine shows a line from 0.05 s before it starts until 0.3 s after it ends, or until the next one
  const lines = input.captions.filter((c) => c.end > c.start && c.text.trim()).sort((a, b) => a.start - b.start);
  const captions = lines.flatMap((c, i) => {
    const start = Math.max(0, us(c.start) - CAPTION_EARLY);
    const next = lines[i + 1];
    const stop = Math.min(us(c.end) + CAPTION_LINGER, next ? us(next.start) - CAPTION_EARLY : end);
    return stop - start >= 40_000 ? [{ start, duration: stop - start, text: c.text.trim() }] : [];
  });
  return { scenes, chapters, voice, captions, brand: input.header, orb: ENGINE_FIXED.orb, skipped };
}
