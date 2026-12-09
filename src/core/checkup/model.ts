/**
 * 出片体检: what is wrong with a video before anyone exports it. The rules live here and in the files next to this
 * one and only read numbers; src/server/checkup measures those numbers (text on screen, faces, sound levels).
 *
 * must = a viewer will see it as a mistake; suggest = worth a look, it can also be a choice.
 */

export type CheckLevel = "must" | "suggest";
export type FindingKind = "outside" | "wide" | "clipped" | "cut" | "edge" | "platform" | "caption-low" | "face" | "reading" | "hole" | "past-end" | "still" | "frozen" | "balance"
  // 事实与自检 (2026-11-10): the first frame is the cover, facts are not made up, what can be measured is measured
  | "first-frame" | "first-text" | "name" | "sync" | "color" | "av-length" | "clipping" | "loudness" | "rule"
  // 第二轮 (2026-11-10): text stays long enough to be read, and the film never idles
  | "reading-text" | "idle"
  // 第三轮 (2026-11-10): an explainer keeps a music bed from the first frame to the last
  | "bed"
  // a hard seam in speech with running speech on a side: a person listens (docs/requests/checkup-speech-seams.md)
  | "seam";

export interface Finding {
  level: CheckLevel;
  kind: FindingKind;
  title: string;
  /** one line for the user: where and what */
  detail: string;
  /** how many places */
  count: number;
  /** timeline seconds of the first few places */
  times: number[];
  /** one click fixes it (see core/safe-area.ts) */
  fix?: "raise-captions";
  /** the smallest change that fixes it, in a few words (for the AI, and under the detail in the export window) */
  how?: string;
  /** how it is known: measured or seen in the frames (observed), worked out (inferred), or not sure (unknown) */
  basis?: "observed" | "inferred" | "unknown";
}

/** Only the finished file shows these, so they are new when an export ends. */
export const FOUND_ON_FILE: readonly FindingKind[] = ["frozen", "color", "av-length", "clipping", "loudness"];

export interface CheckupReport {
  /** nothing must be fixed, and every part that applies did run */
  ok: boolean;
  must: Finding[];
  suggest: Finding[];
  /** what was looked at */
  covered: string[];
  /** what was not looked at, and why; failed = it should have been (not: it does not apply here) */
  skipped: Array<{ name: string; why: string; failed?: boolean }>;
  /** numbers measured that are no finding by themselves (sound effects per minute…), with what references measure */
  numbers?: Measured[];
}

/** A measured number shown next to what the references measure; it says nothing right or wrong by itself. */
export interface Measured { name: string; value: string; reference?: string }

/** left, top, right, bottom in canvas px */
export type Box = [number, number, number, number];

/** A piece of text on screen at one moment, in canvas px. */
export interface TextSample {
  /** timeline seconds */
  t: number;
  from: "caption" | "text" | "graphic";
  /** the same place: a clip id, or a graphic and the row its text is on */
  key: string;
  /** a graphic: which of its looks this is, in order */
  look?: number;
  /** a graphic: its track, counted from the top; pictures above it hide it, it does not hide them */
  depth?: number;
  text: string;
  rect: Box;
  /** cut off by its own box */
  clipped?: boolean;
  /** partly hidden by a box around it */
  cut?: boolean;
}

/** A place with a problem, before places of the same kind are counted together. */
export interface Hit { t: number; note: string }

const MAX_TIMES = 5;
const MAX_NOTES = 3;

export const clockOf = (seconds: number): string => {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Text short enough for one line of a report. */
export const quote = (text: string, max = 18): string => `「${text.length > max ? `${text.slice(0, max)}…` : text}」`;

/** All places of one kind as one finding (no places: none). */
export function findingOf(level: CheckLevel, kind: FindingKind, title: string, hits: readonly Hit[], extra: Pick<Finding, "how" | "basis"> = {}): Finding[] {
  if (!hits.length) return [];
  const sorted = [...hits].sort((a, b) => a.t - b.t);
  const notes = sorted.slice(0, MAX_NOTES).map((h) => h.note).join("；");
  const round = (t: number) => Math.round(t * 100) / 100;
  return [{
    level, kind, title,
    detail: sorted.length > MAX_NOTES ? `${notes}…共 ${sorted.length} 处` : notes,
    count: sorted.length,
    times: sorted.slice(0, MAX_TIMES).map((h) => round(h.t)),
    ...extra,
  }];
}

export function buildReport(findings: readonly Finding[], covered: string[], skipped: CheckupReport["skipped"]): CheckupReport {
  const must = findings.filter((f) => f.level === "must");
  return { ok: must.length === 0 && !skipped.some((x) => x.failed), must, suggest: findings.filter((f) => f.level === "suggest"), covered, skipped };
}

/** Area shared by two boxes. */
export function overlapArea(a: Box, b: Box): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? w * h : 0;
}

export const boxArea = (b: Box): number => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);

/**
 * The places a problem stays. Captions and titles are looked at once, when they have settled. A graphic is looked at
 * again and again and its text can fly in from outside, so there a problem has to be there on two looks in a row;
 * one unbroken stretch is one place (its text may change meanwhile: a line that scrolls or types itself out).
 */
export function lasting<T extends TextSample>(hits: readonly T[]): T[] {
  const byKey = new Map<string, T[]>();
  for (const h of hits) byKey.set(h.key, [...(byKey.get(h.key) ?? []), h]);
  return [...byKey.values()].flatMap((group) => {
    if (group[0]!.from !== "graphic") return [group[0]!];
    const sorted = [...group].sort((a, b) => (a.look ?? 0) - (b.look ?? 0));
    const stretches = sorted.reduce<T[][]>((all, h) => {
      const last = all[all.length - 1];
      if (last && (h.look ?? 0) - (last[last.length - 1]!.look ?? 0) <= 1) last.push(h);
      else all.push([h]);
      return all;
    }, []);
    return stretches.filter((s) => new Set(s.map((h) => h.look)).size >= 2).map((s) => s[0]!);
  });
}
