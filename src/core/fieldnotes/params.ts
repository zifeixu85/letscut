import { z } from "zod";

/**
 * Parameters of the 「现场手记」 scenes. Text marked with [[…]] is highlighted (an underline marker sweeps in).
 * Fields marked "derived" are filled from the project by `syncOps` (chapters, total length, the camera
 * sequence), so they follow edits of the timeline; the rest is what a person edits.
 */

const Str = (max: number) => z.string().max(max);
const Line = z.string().min(1).max(60);
const Color = z.enum(["ok", "sig", "warn"]);

/** Chapter as shown in the table of contents and the progress bar (derived from the chapter track). */
export const ChapterInfo = z.object({ no: Str(4), title: Str(30), sub: Str(60).default(""), start: z.number().nonnegative() });
export type ChapterInfo = z.infer<typeof ChapterInfo>;

/** Fields every scene has. */
export const Common = z.object({
  /** continues the previous shot of the same layout: no entrance, the camera keeps pushing in */
  hold: z.boolean().default(false),
  /** seconds the looping motion (floating chips, flowing dots, orbits) has already run: a split shot continues it */
  phase: z.number().min(0).max(3600).default(0),
  /** derived: where this clip sits in its camera sequence (seconds from the sequence start, sequence length) */
  cam: z.object({ at: z.number().min(0), of: z.number().min(0) }).optional(),
});

export const OpenerParams = Common.extend({
  tag: Str(40).default(""),
  title: z.array(Line).min(1).max(3),
  sub: Str(60).default(""),
  pills: z.array(Str(20)).max(4).default([]),
  /** floating keyword chips on the right */
  words: z.array(Str(16)).max(8).default([]),
  cta: Str(16).default(""),
  ctaSub: Str(24).default(""),
});

const GuideTag = z.object({ label: Str(12), hot: z.boolean().default(false), chapters: z.array(z.number().int().min(0).max(59)) });
export const TocParams = Common.extend({
  title: Str(30).default("这条视频的结构"),
  /** chapters lit up (0 = the first chapter); the others are dimmed */
  focus: z.array(z.number().int().min(0).max(59)).default([]),
  /** show who should watch which parts */
  guide: z.boolean().default(false),
  guideTags: z.array(GuideTag).max(3).default([]),
  chapters: z.array(ChapterInfo).max(60).default([]),
  /** derived: video length, seconds */
  total: z.number().nonnegative().default(0),
});

export const ChapterParams = Common.extend({
  no: Str(4),
  title: Line,
  sub: Str(60).optional(),
  /** derived: numbers of all chapters, in order (for the progress pills and "PART 03 / 08") */
  parts: z.array(Str(4)).max(60).default([]),
});

export const StatementParams = Common.extend({
  tag: Str(30).optional(),
  lines: z.array(Line).min(1).max(4),
  sub: Str(90).optional(),
  big: z.boolean().default(false),
  icon: Str(20).optional(),
  /** side: text left, icon badge right; center: centred text */
  layout: z.enum(["side", "center"]).default("side"),
});

export const QuoteParams = Common.extend({ tag: Str(30).optional(), text: z.string().min(1).max(90), by: Str(40).optional() });

export const BulletsParams = Common.extend({ tag: Str(30).optional(), title: Str(40).optional(), items: z.array(Line).min(1).max(6) });

export const FlowParams = Common.extend({ tag: Str(30).optional(), title: Str(40).optional(), steps: z.array(Line).min(1).max(6) });

const Side = z.object({ name: Str(16), items: z.array(Str(30)).min(1).max(5) });
export const CompareParams = Common.extend({ tag: Str(30).optional(), title: Str(40).optional(), left: Side, right: Side });

export const LayersParams = Common.extend({ title: Str(40).optional(), items: z.array(Line).min(1).max(4), hi: z.number().int().min(0).max(3).optional() });

const Msg = z.object({ who: Str(12), text: z.string().min(1).max(60), side: z.enum(["l", "r"]).optional() });
export const ChatParams = Common.extend({ tag: Str(30).optional(), title: Str(20).optional(), msgs: z.array(Msg).min(1).max(4) });

export const TermParams = Common.extend({ tag: Str(30).optional(), en: Str(30).min(1), zh: Str(40).default(""), def: z.string().min(1).max(60), eg: Str(60).optional(), icon: Str(20).optional() });

export const NumberParams = Common.extend({ tag: Str(30).optional(), value: Str(16).min(1), unit: Str(6).optional(), label: Line, sub: Str(60).optional() });

const Bar = z.object({ label: Str(12), value: z.number().nonnegative() });
export const BarsParams = Common.extend({ title: Str(40), note: Str(60).default(""), source: Str(80).optional(), items: z.array(Bar).min(1).max(8), hi: z.number().int().min(0).max(7).optional() });

export const HubParams = Common.extend({ title: Str(40).optional(), center: Str(12).min(1), nodes: z.array(Str(10)).min(2).max(8) });

const Row = z.object({ k: Str(12), v: Str(40) });
export const CasefileParams = Common.extend({ tag: Str(30).default("CASE FILE"), rows: z.array(Row).min(1).max(5), stamp: Str(10).optional(), stampColor: Color.default("warn") });

export const LoopParams = Common.extend({ tag: Str(30).optional(), title: Str(30).optional(), center: Str(10).min(1), nodes: z.array(Str(8)).length(4) });

export const StampParams = Common.extend({ tag: Str(30).optional(), text: Str(12).min(1), sub: Str(90).optional(), color: Color.default("warn") });

const When = z.object({ y: Str(10), t: Str(40) });
export const TimelineParams = Common.extend({ title: Str(40).optional(), items: z.array(When).min(1).max(5) });

export const ChecklistParams = Common.extend({
  title: Str(40).optional(),
  items: z.array(Line).min(1).max(5),
  /** items before this index are already ticked (a continued list) */
  from: z.number().int().min(0).max(5).default(0),
  /** item to keep bright, the others dim */
  focus: z.number().int().min(0).max(4).nullable().default(null),
});

export const EndParams = Common.extend({
  title: Str(20).default(""),
  sub: Str(60).optional(),
  keysLabel: Str(30).default(""),
  keys: z.array(Str(20)).max(6).default([]),
  cta: Str(24).default(""),
});

export type OpenerParams = z.infer<typeof OpenerParams>;
export type TocParams = z.infer<typeof TocParams>;
export type ChapterParams = z.infer<typeof ChapterParams>;
export type StatementParams = z.infer<typeof StatementParams>;
export type QuoteParams = z.infer<typeof QuoteParams>;
export type BulletsParams = z.infer<typeof BulletsParams>;
export type FlowParams = z.infer<typeof FlowParams>;
export type CompareParams = z.infer<typeof CompareParams>;
export type LayersParams = z.infer<typeof LayersParams>;
export type ChatParams = z.infer<typeof ChatParams>;
export type TermParams = z.infer<typeof TermParams>;
export type NumberParams = z.infer<typeof NumberParams>;
export type BarsParams = z.infer<typeof BarsParams>;
export type HubParams = z.infer<typeof HubParams>;
export type CasefileParams = z.infer<typeof CasefileParams>;
export type LoopParams = z.infer<typeof LoopParams>;
export type StampParams = z.infer<typeof StampParams>;
export type TimelineParams = z.infer<typeof TimelineParams>;
export type ChecklistParams = z.infer<typeof ChecklistParams>;
export type EndParams = z.infer<typeof EndParams>;
export type CommonParams = z.infer<typeof Common>;
