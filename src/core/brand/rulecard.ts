import { z } from "zod";
import { hexDelta, luminance, hexToRgb, paletteOf, type Swatch } from "./color.ts";

/**
 * 参考视频变数字: a reference video measured into a rule card — colours, caption size and place, shot length and
 * rhythm, how often big text and sound hits come, loudness, the first frame. The editor's AI and 分镜台 follow the
 * card, and the 出片体检 compares against it. Everything here only reads numbers; src/server/brand/reference.ts
 * measures them.
 */

const Hex = z.string().regex(/^#[0-9A-F]{6}$/);

export const RuleCard = z.object({
  id: z.string(),
  name: z.string(),
  source: z.object({ file: z.string(), name: z.string(), seconds: z.number(), width: z.number(), height: z.number() }),
  measuredAt: z.string(),
  palette: z.array(z.object({ hex: Hex, share: z.number() })),
  captions: z.object({
    /** a band of text keeps coming back at the same height */
    found: z.boolean(),
    /** height of one line of caption text, a fraction of the frame height */
    lineHeight: z.number().optional(),
    /** middle of the caption band, a fraction of the frame height from the top */
    centerY: z.number().optional(),
    color: Hex.optional(),
    /** the outline or box colour around the letters */
    edge: Hex.optional(),
    /** share of the looked-at frames that show captions */
    share: z.number(),
  }),
  cuts: z.object({
    shots: z.number().int(),
    /** seconds */
    average: z.number(),
    median: z.number(),
    /** average shot length in the first seconds (OPENING_SECONDS) */
    opening: z.number(),
    perMinute: z.number(),
    /** each shot's length in seconds, in order */
    lengths: z.array(z.number()),
  }),
  rates: z.object({
    /** big text (titles, words on screen) appearing, per minute */
    bigText: z.number().optional(),
    /** short sharp sounds (sound effects, hits), per minute */
    hits: z.number().optional(),
  }),
  loudness: z.object({ lufs: z.number().optional(), truePeak: z.number().optional() }),
  firstFrame: z.object({
    /** the first frame as a picture, kept next to the card */
    file: z.string().optional(),
    /** mean brightness 0–1 */
    luma: z.number(),
    fadeIn: z.boolean(),
    text: z.boolean(),
  }),
  /** what is inferred rather than measured exactly, for people reading the card */
  notes: z.array(z.string()).default([]),
});
export type RuleCard = z.infer<typeof RuleCard>;

/** The opening counts separately: feeds start faster than the rest of a video. */
export const OPENING_SECONDS = 5;

const round = (x: number, k = 100) => Math.round(x * k) / k;
const median = (xs: readonly number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Shot lengths from the cut times (seconds) of a video `seconds` long. */
export function cutStats(cuts: readonly number[], seconds: number): RuleCard["cuts"] {
  const marks = [0, ...[...cuts].filter((t) => t > 0.05 && t < seconds - 0.05).sort((a, b) => a - b), seconds];
  const lengths = marks.slice(1).map((t, i) => t - marks[i]!).filter((d) => d > 0.04);
  const openingSpan = Math.min(OPENING_SECONDS, seconds);
  // shots that start inside the opening (the end of the video is no shot)
  const openingCuts = marks.slice(0, -1).filter((t) => t < openingSpan);
  return {
    shots: lengths.length,
    average: round(seconds / Math.max(1, lengths.length)),
    median: round(median(lengths)),
    opening: round(openingSpan / Math.max(1, openingCuts.length)),
    perMinute: round(((lengths.length - 1) / Math.max(1e-6, seconds)) * 60, 10),
    lengths: lengths.map((d) => round(d)),
  };
}

/**
 * Times (seconds) of short sharp sounds in a level envelope (dB per `stepMs`): a jump of `rise` dB over the level
 * just before, loud enough, at least `gapMs` after the previous one. Fed the high-pitched part of the sound, this finds
 * clicks, dings and whooshes far more than speech; it is still an inference, not a recognised sound effect.
 */
export function onsets(db: readonly number[], stepMs: number, opts: { rise?: number; floor?: number; gapMs?: number; lookMs?: number } = {}): number[] {
  const { rise = 14, gapMs = 250, lookMs = 400 } = opts;
  const look = Math.max(1, Math.round(lookMs / stepMs));
  // a hit stands out from the whole track too: louder than nine in ten moments of it (speech hisses are common, hits are not)
  const sorted = [...db].sort((a, b) => a - b);
  const floor = Math.max(opts.floor ?? -42, sorted[Math.floor(sorted.length * 0.9)] ?? -Infinity);
  const out: number[] = [];
  let last = -Infinity;
  for (let i = look; i < db.length; i++) {
    const before = median(db.slice(i - look, i));
    const t = i * stepMs;
    if (db[i]! > floor && db[i]! - before >= rise && t - last >= gapMs) {
      out.push(round(t / 1000, 1000));
      last = t;
    }
  }
  return out;
}

/** A classifier's look at 1.5 s of sound (src/server/enhance/sounds.ts SoundWindow). */
export interface HeardWindow { t: number; d: number; top: ReadonlyArray<{ label: string; confidence: number }> }

/**
 * Voices and music beds are not hits; nor are animals and insects, which the classifier hears in synthetic voices and
 * pads far more often than edited videos contain them.
 */
const NOT_A_HIT = /speech|speak|sing|choir|music|rapping|humming|whisper|chant|silence|conversation|narration|babbl|chatter|crowd|battle_cry|guitar|piano|synth|bass|orchestra|violin|cello|string|organ|harp|flute|saxophone|trumpet|brass|accordion|ukulele|mandolin|banjo|insect|mosquito|buzz|bee|fly|cricket|pig|oink|bird|chirp|frog|cow|dog|cat|horse|sheep|goat|duck|goose|chicken|rooster/;

/**
 * Keep the jumps in level that the sound classifier also hears as something other than voice or music (a click,
 * a whoosh, a bell…) with at least `minConfidence`. A hit under constant speech is lost this way: it undercounts
 * rather than counting hissed words.
 */
export function confirmedHits(times: readonly number[], windows: readonly HeardWindow[], minConfidence = 0.5): number[] {
  return times.filter((t) => windows.some((w) => t >= w.t && t < w.t + w.d && w.top.some((c) => c.confidence >= minConfidence && !NOT_A_HIT.test(c.label))));
}

/** A horizontal band of rows (fractions of the frame height); `sig` sums up what is in it, to tell when it changes. */
export interface Band { top: number; bottom: number; sig?: number[] }

/**
 * Bands of text in one frame from its row profile: the share of each row's pixels on a strong left–right edge.
 * Letters make many such edges in a row; a band is a run of busy rows the height of a line of text.
 */
export function textBands(profile: readonly number[], opts: { busy?: number; minLine?: number; maxLine?: number } = {}): Band[] {
  const { busy = 0.12, minLine = 0.012, maxLine = 0.14 } = opts;
  const H = profile.length;
  const bands: Band[] = [];
  let start = -1;
  for (let y = 0; y <= H; y++) {
    const on = y < H && profile[y]! >= busy;
    if (on && start < 0) start = y;
    if (!on && start >= 0) {
      const h = (y - start) / H;
      if (h >= minLine && h <= maxLine) bands.push({ top: start / H, bottom: y / H });
      start = -1;
    }
  }
  return bands;
}

/** Bands this close (fraction of the height) are the same place. */
const SAME_PLACE = 0.035;
/** Captions stay: the band must be on at least this share of the looked-at frames. */
const CAPTION_SHARE = 0.2;
/** A band at least this tall (fraction of the height) is big text. */
const BIG_LINE = 0.055;

export interface FrameText { t: number; bands: Band[] }

/** Captions change: in at least this share of the moments a band is seen twice in a row, its content differs. */
const CAPTION_CHANGES = 0.12;
/** Two looks at a band differ when their sums differ by this much on average (0–1). */
const SIG_DIFFERS = 0.05;

export const sigDiffers = (a?: readonly number[], b?: readonly number[]): boolean => {
  if (!a || !b || a.length !== b.length || !a.length) return false;
  return a.reduce((s, x, i) => s + Math.abs(x - b[i]!), 0) / a.length > SIG_DIFFERS;
};

interface Place { c: number; bands: Band[]; frames: Set<number>; changes: number }

/** Bands that come back at the same height, grouped; how often each group's content changes. */
function places(frames: readonly FrameText[]): Place[] {
  const centers = frames.flatMap((f, i) => f.bands.map((b) => ({ c: (b.top + b.bottom) / 2, b, i })));
  const out: Place[] = [];
  const used = new Set<number>();
  // densest heights first, so a group is centred on where the band mostly is
  const order = centers.map((x, k) => ({ k, n: centers.filter((y) => Math.abs(y.c - x.c) <= SAME_PLACE).length })).sort((a, b) => b.n - a.n);
  for (const { k } of order) {
    if (used.has(k)) continue;
    const c = centers[k]!.c;
    const members = centers.map((y, j) => ({ y, j })).filter(({ y, j }) => !used.has(j) && Math.abs(y.c - c) <= SAME_PLACE);
    members.forEach(({ j }) => used.add(j));
    const byFrame = new Map(members.map(({ y }) => [y.i, y.b]));
    let pairs = 0;
    let changed = 0;
    for (const [i, b] of byFrame) {
      const next = byFrame.get(i + 1);
      if (!next) continue;
      pairs++;
      if (sigDiffers(b.sig, next.sig)) changed++;
    }
    out.push({ c, bands: members.map(({ y }) => y.b), frames: new Set(byFrame.keys()), changes: pairs ? changed / pairs : 0 });
  }
  return out;
}

/**
 * Where captions sit: the band that keeps coming back at the same height AND keeps changing (a title that stays put
 * is not a caption). Also how often big text appears outside it, and the text that never changes.
 */
export function captionPlace(frames: readonly FrameText[]): { band?: Band & { share: number }; bigText: number[]; fixed: Band[] } {
  const all = places(frames);
  const share = (p: Place) => p.frames.size / Math.max(1, frames.length);
  const hasSig = frames.some((f) => f.bands.some((b) => b.sig));
  const best = all.filter((p) => share(p) >= CAPTION_SHARE && (!hasSig || p.changes >= CAPTION_CHANGES)).sort((a, b) => b.frames.size - a.frames.size)[0];
  const caption = best ? { top: median(best.bands.map((b) => b.top)), bottom: median(best.bands.map((b) => b.bottom)), share: share(best) } : undefined;
  const fixed = hasSig ? all.filter((p) => p !== best && share(p) >= 0.5 && p.changes < CAPTION_CHANGES / 2).map((p) => ({ top: median(p.bands.map((b) => b.top)), bottom: median(p.bands.map((b) => b.bottom)) })) : [];
  const isFixed = (b: Band) => fixed.some((x) => Math.abs((x.top + x.bottom) / 2 - (b.top + b.bottom) / 2) <= SAME_PLACE);
  // big text outside the caption band and outside text that never changes: count when it appears, not every frame it stays
  const bigAt = frames.map((f) => f.bands.some((b) => b.bottom - b.top >= BIG_LINE && !isFixed(b) && (!caption || Math.abs((b.top + b.bottom) / 2 - (caption.top + caption.bottom) / 2) > SAME_PLACE)));
  const bigText = frames.filter((f, i) => bigAt[i] && !bigAt[i - 1]).map((f) => f.t);
  return { ...(caption ? { band: caption } : {}), bigText, fixed };
}

/** What a band holds, summed up: the mean brightness of `columns` slices across it (0–1 each). */
export function bandSig(gray: Uint8Array, width: number, height: number, band: Band, columns = 24): number[] {
  const y0 = Math.max(0, Math.floor(band.top * height));
  const y1 = Math.min(height, Math.ceil(band.bottom * height));
  return Array.from({ length: columns }, (_, c) => {
    const x0 = Math.floor((c * width) / columns);
    const x1 = Math.floor(((c + 1) * width) / columns);
    let s = 0;
    let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { s += gray[y * width + x]!; n++; }
    return n ? Math.round((s / n / 255) * 1000) / 1000 : 0;
  });
}

/**
 * The colour of the letters and of their outline: colours inside the caption band that come back frame after frame
 * (the picture behind changes, the letters do not). Each frame gives its band pixels (rgb24).
 */
export function captionColors(bandPixels: readonly Uint8Array[]): { color?: string; edge?: string } {
  const counts: Array<{ hex: string; frames: number }> = [];
  for (const px of bandPixels) {
    for (const s of paletteOf(px, { max: 6, merge: 10, minShare: 0.06 })) {
      const near = counts.find((c) => hexDelta(c.hex, s.hex) < 12);
      if (near) near.frames++;
      else counts.push({ hex: s.hex, frames: 1 });
    }
  }
  const steady = counts.filter((c) => c.frames >= Math.max(2, bandPixels.length * 0.5)).sort((a, b) => b.frames - a.frames);
  if (!steady.length) return {};
  // the letters are the lighter of the steady colours on dark-edged captions, the darker on light boxes
  const byLight = [...steady].sort((a, b) => luminance(hexToRgb(b.hex)) - luminance(hexToRgb(a.hex)));
  const color = byLight[0]!.hex;
  const edge = byLight.length > 1 ? byLight[byLight.length - 1]!.hex : undefined;
  return { color, ...(edge && hexDelta(edge, color) > 25 ? { edge } : {}) };
}

/** Mean brightness 0–1 of rgb24 pixels. */
export function meanLuma(px: Uint8Array): number {
  const n = Math.floor(px.length / 3);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += 0.2126 * px[i * 3]! + 0.7152 * px[i * 3 + 1]! + 0.0722 * px[i * 3 + 2]!;
  return round(sum / n / 255, 1000);
}

/** A first frame that is much darker than a moment later is fading in. */
export const isFadingIn = (first: number, later: number): boolean => first < 0.2 && later - first > 0.12 && first < later * 0.6;

/** Share of each row's pixels sitting on a strong left–right brightness edge (gray, `width` px a row). */
export function rowProfile(gray: Uint8Array, width: number, edge = 60): number[] {
  const rows = Math.floor(gray.length / width);
  return Array.from({ length: rows }, (_, y) => {
    let busy = 0;
    for (let x = 1; x < width; x++) if (Math.abs(gray[y * width + x]! - gray[y * width + x - 1]!) >= edge) busy++;
    return busy / Math.max(1, width - 1);
  });
}

export const toGray = (rgb: Uint8Array): Uint8Array => {
  const n = Math.floor(rgb.length / 3);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(0.299 * rgb[i * 3]! + 0.587 * rgb[i * 3 + 1]! + 0.114 * rgb[i * 3 + 2]!);
  return out;
};

const pct = (x: number) => `${round(x * 100, 10)}%`;

/** The one sentence the AI follows (written into its prompt). */
export function ruleCardText(card: RuleCard): string {
  const parts: string[] = [];
  const colors = card.palette.slice(0, 4).map((s: Swatch) => s.hex);
  if (colors.length) parts.push(`主要颜色 ${colors.join("、")}`);
  const cap = card.captions;
  if (cap.found && cap.lineHeight && cap.centerY) {
    parts.push(`字幕${cap.color ? ` ${cap.color}` : ""}${cap.edge ? `、边 ${cap.edge}` : ""}，一行字高约画高 ${pct(cap.lineHeight)}，中线在画高 ${pct(cap.centerY)}`);
  } else parts.push("看不出固定字幕");
  parts.push(`平均 ${card.cuts.average} 秒一刀，开头 ${OPENING_SECONDS} 秒约 ${card.cuts.opening} 秒一刀`);
  const rates = [card.rates.bigText !== undefined ? `画面大字约每分钟 ${card.rates.bigText} 次` : "", card.rates.hits !== undefined ? `短促音效约每分钟 ${card.rates.hits} 个` : ""].filter(Boolean);
  if (rates.length) parts.push(rates.join("、"));
  if (card.loudness.lufs !== undefined) parts.push(`响度 ${card.loudness.lufs} LUFS`);
  parts.push(card.firstFrame.fadeIn ? "第一帧在淡入（我们不学这个：第一帧要能当封面）" : `第一帧${card.firstFrame.text ? "就有字" : "没有字"}，不淡入`);
  return `参考「${card.name}」：${parts.join("；")}。`;
}
