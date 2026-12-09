import { clipEnd, projectDuration, type Asset, type Clip, type Project, type Track } from "../model.ts";
import { clipGeometry } from "../visuals/layout.ts";
import { clockOf, findingOf, type Finding } from "./model.ts";

/** What the timeline itself gives away, without looking at a single frame. Times here are seconds unless named `us`. */

const US = 1_000_000;
/** a stretch without a picture this long is seen as black (the export's black-frame check uses the same 1 second) */
const HOLE_US = US;
/** a clip may overshoot its footage by rounding */
const OVERSHOOT_US = 500_000;
/** one image standing this long loses people */
const STILL_US = 15 * US;
/** an overlay covering at least this share of the canvas fills a gap in the main picture */
const FILLS = 0.5;

const seconds = (us: number) => us / US;
interface Span { start: number; end: number }
const isPicture = (t: Track) => (t.kind === "video" || t.kind === "overlay") && !t.hidden;

/** 字幕停留 moved to ./reading.ts (it now tells words being spoken from words nobody reads out). */
export { readingFindings } from "./reading.ts";

const assetsOf = (p: Project) => new Map(p.assets.map((a) => [a.id, a]));

function shareOfCanvas(p: Project, t: Track, c: Clip, a: Asset): number {
  const canvas = { width: p.settings.width, height: p.settings.height };
  const { box } = clipGeometry(canvas, t.kind, c, a);
  const w = Math.max(0, Math.min(box.x + box.w, canvas.width) - Math.max(box.x, 0));
  const h = Math.max(0, Math.min(box.y + box.h, canvas.height) - Math.max(box.y, 0));
  return (w * h) / (canvas.width * canvas.height);
}

/** Nothing under this asset shows through: a graphic only says so itself, the rest are transparent by file type. */
export function isOpaque(a: Asset): boolean {
  if (a.role === "graphic") return (a.visual?.params as { opaque?: boolean } | undefined)?.opaque === true;
  return !a.path.endsWith(".webm");
}

/** Does this clip stand for "the picture" at its time: the main track, or an overlay big enough to fill in for it. */
function fillsPicture(p: Project, t: Track, c: Clip, a: Asset | undefined): a is Asset {
  return Boolean(a) && a!.kind !== "audio" && (t.kind === "video" || shareOfCanvas(p, t, c, a!) >= FILLS);
}

/**
 * Stretches with no picture. A full-frame graphic counts: most bring their own background (whole films are made of
 * them), and a lower third on black looks the same from here.
 */
function holes(p: Project): Span[] {
  const assets = assetsOf(p);
  const spans = p.tracks.filter(isPicture)
    .flatMap((t) => t.clips.filter((c) => fillsPicture(p, t, c, c.assetId ? assets.get(c.assetId) : undefined)))
    .map((c) => ({ start: c.start, end: clipEnd(c) })).sort((a, b) => a.start - b.start);
  const gaps: Span[] = [];
  let reached = 0;
  for (const s of spans) {
    if (s.start - reached >= HOLE_US) gaps.push({ start: reached, end: s.start });
    reached = Math.max(reached, s.end);
  }
  const total = projectDuration(p);
  if (total - reached >= HOLE_US) gaps.push({ start: reached, end: total });
  return gaps;
}

/** The longest stretch of a clip with no other picture on the timeline at that moment (a background under graphics is not standing still). */
function longestBare(c: Clip, others: readonly Clip[]): { start: number; end: number } {
  const over = others.filter((o) => o.start < clipEnd(c) && clipEnd(o) > c.start).sort((a, b) => a.start - b.start);
  let best = { start: c.start, end: c.start };
  let from = c.start;
  for (const o of [...over, { start: clipEnd(c), duration: 0 } as Clip]) {
    if (o.start - from > best.end - best.start) best = { start: from, end: o.start };
    from = Math.max(from, clipEnd(o));
  }
  return best;
}

export function pictureFindings(p: Project): Finding[] {
  const assets = assetsOf(p);
  const clips = p.tracks.filter(isPicture).flatMap((t) => t.clips);
  const past = clips.flatMap((c) => {
    const a = c.assetId ? assets.get(c.assetId) : undefined;
    if (a?.kind !== "video") return [];
    const over = c.in + c.duration * c.speed - a.duration;
    if (over <= OVERSHOOT_US) return [];
    const at = clipEnd(c) - over / c.speed;
    return [{ t: seconds(at), note: `${clockOf(seconds(at))} 这段比素材长 ${seconds(over / c.speed).toFixed(1)} 秒，后面没有画面` }];
  });
  const stills = clips.filter((c) => (c.assetId ? assets.get(c.assetId) : undefined)?.kind === "image").flatMap((c) => {
    const bare = longestBare(c, clips.filter((o) => o !== c));
    if (bare.end - bare.start < STILL_US) return [];
    return [{ t: seconds(bare.start), note: `${clockOf(seconds(bare.start))} 起一张图停了 ${Math.round(seconds(bare.end - bare.start))} 秒` }];
  });
  return [
    ...findingOf("must", "hole", "这段没有画面", holes(p).map((h) => ({ t: seconds(h.start), note: `${clockOf(seconds(h.start))} 起 ${seconds(h.end - h.start).toFixed(1)} 秒没有画面，会是黑屏` }))),
    ...findingOf("must", "past-end", "片段超出素材", past),
    ...findingOf("suggest", "still", "一张图停太久", stills),
  ];
}

/** The top picture at `t` that hides what is under it and is big enough to be what people look at. */
function topPicture(p: Project, us: number): Asset | null {
  const assets = assetsOf(p);
  for (const t of p.tracks.filter(isPicture)) {
    for (const c of t.clips) {
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      if (us >= c.start && us < clipEnd(c) && fillsPicture(p, t, c, a) && isOpaque(a)) return a;
    }
  }
  return null;
}

/** Frozen stretches of the export (seconds). Footage that stops moving is the problem; an image or a graphic may stand. */
export function freezeFindings(frozen: ReadonlyArray<{ start: number; end: number }>, p: Project): Finding[] {
  const hits = frozen.filter((f) => {
    const a = topPicture(p, ((f.start + f.end) / 2) * US);
    return a?.kind === "video" && a.role !== "graphic";
  }).map((f) => ({ t: f.start, note: `${clockOf(f.start)} 起 ${(f.end - f.start).toFixed(1)} 秒画面没动` }));
  return findingOf("suggest", "frozen", "画面冻住", hits);
}
