/**
 * Reading a progress bar burned into a video, from its pixels alone. A bar is the one part of a picture whose pixels
 * change colour exactly once (from the bar's colour to the progress colour) at a time that grows in step with x. That
 * finds it whatever its colours, place or size. Then, at full size: its edges, the lines between segments, its colours.
 *
 * Pure functions on RGB frames (server/progressbar/detect.ts reads them with FFmpeg). Times in seconds, places in px of
 * the frames given.
 */

export interface RgbFrame {
  /** seconds into the video */
  t: number;
  width: number;
  height: number;
  /** rgb24, row by row */
  data: Uint8Array;
}

export interface Rgb { r: number; g: number; b: number }
interface Box { x: number; y: number; w: number; h: number }

/** Seconds at the progress front as a function of x: t = a + b·x (x in px of the full frame). */
export interface Sweep { a: number; b: number }

export interface BandGuess {
  /** rows of the small frames */
  top: number;
  bottom: number;
  sweep: Sweep;
  track: Rgb;
  fill: Rgb;
  /** how many pixels behaved like a bar, 0–1 of the band */
  score: number;
}

export interface BurnedBar {
  /** the bar and everything drawn on it, a little larger so nothing of it shows past a cover */
  box: Box;
  /** its own left and right edge, without the margin */
  left: number;
  right: number;
  sweep: Sweep;
  /** x of the lines (or gaps) between segments */
  dividers: number[];
  track: Rgb;
  fill: Rgb;
  text: Rgb;
}

const MIN_CONTRAST = 45;
const MAX_NOISE = 16;
/** a row of the bar: this share of its pixels change once, in step with x */
const MIN_COVERAGE = 0.3;
const MIN_FIT = 0.85;
/** colour distance that still counts as the same colour */
const SAME = 38;
/** far enough from both bar colours to be drawn on the bar (text, a line) */
const OTHER = 70;

const at = (f: RgbFrame, x: number, y: number): Rgb => {
  const i = (y * f.width + x) * 3;
  return { r: f.data[i]!, g: f.data[i + 1]!, b: f.data[i + 2]! };
};
const dist = (p: Rgb, q: Rgb) => Math.hypot(p.r - q.r, p.g - q.g, p.b - q.b);

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1]!;
}
const medianRgb = (xs: Rgb[]): Rgb => ({ r: median(xs.map((c) => c.r)), g: median(xs.map((c) => c.g)), b: median(xs.map((c) => c.b)) });

export const hex = (c: Rgb): string => `#${[c.r, c.g, c.b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

interface Split { k: number; contrast: number; early: Rgb; late: Rgb }

/**
 * Where one pixel's colour changes, if it changes once and otherwise holds still: the split of its series into two runs of
 * steady colour, with the least left over.
 */
function splitPixel(frames: readonly RgbFrame[], i: number): Split | null {
  const n = frames.length;
  const sr = new Float64Array(n + 1);
  const sg = new Float64Array(n + 1);
  const sb = new Float64Array(n + 1);
  const sq = new Float64Array(n + 1);
  for (let k = 0; k < n; k++) {
    const d = frames[k]!.data;
    const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!;
    sr[k + 1] = sr[k]! + r;
    sg[k + 1] = sg[k]! + g;
    sb[k + 1] = sb[k]! + b;
    sq[k + 1] = sq[k]! + r * r + g * g + b * b;
  }
  const sse = (from: number, to: number) => {
    const m = to - from;
    const r = sr[to]! - sr[from]!, g = sg[to]! - sg[from]!, b = sb[to]! - sb[from]!;
    return sq[to]! - sq[from]! - (r * r + g * g + b * b) / m;
  };
  let best = Infinity;
  let k = -1;
  for (let s = 1; s < n; s++) {
    const e = sse(0, s) + sse(s, n);
    if (e < best) { best = e; k = s; }
  }
  if (k < 0 || Math.sqrt(Math.max(0, best) / (n * 3)) > MAX_NOISE) return null;
  const mean = (from: number, to: number): Rgb => ({ r: (sr[to]! - sr[from]!) / (to - from), g: (sg[to]! - sg[from]!) / (to - from), b: (sb[to]! - sb[from]!) / (to - from) });
  const early = mean(0, k);
  const late = mean(k, n);
  const contrast = dist(early, late);
  return contrast < MIN_CONTRAST ? null : { k, contrast, early, late };
}

function fitLine(xs: number[], ys: number[]): { a: number; b: number; r2: number } {
  const n = xs.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i]! - mx) * (ys[i]! - my); sxx += (xs[i]! - mx) ** 2; syy += (ys[i]! - my) ** 2; }
  const b = sxx ? sxy / sxx : 0;
  return { a: my - b * mx, b, r2: syy && sxx ? (sxy * sxy) / (sxx * syy) : 0 };
}

interface Hit { x: number; y: number; t: number; early: Rgb; late: Rgb }

function bandIn(frames: readonly RgbFrame[], scale: number): BandGuess | null {
  const { width: w, height: h } = frames[0]!;
  const span = frames[frames.length - 1]!.t - frames[0]!.t;
  const rows: Hit[][] = [];
  for (let y = 0; y < h; y++) {
    const row: Hit[] = [];
    for (let x = 0; x < w; x++) {
      const s = splitPixel(frames, (y * w + x) * 3);
      if (s) row.push({ x: (x + 0.5) * scale, y, t: (frames[s.k - 1]!.t + frames[s.k]!.t) / 2, early: s.early, late: s.late });
    }
    rows.push(row);
  }
  // a row of the bar: many pixels change once, and later the further right they are
  const good = rows.map((row) => {
    if (row.length < w * MIN_COVERAGE) return 0;
    const f = fitLine(row.map((p) => p.x), row.map((p) => p.t));
    const reach = f.b * (row[row.length - 1]!.x - row[0]!.x);
    return f.b > 0 && f.r2 >= MIN_FIT && reach >= span * 0.3 ? (row.length / w) * f.r2 : 0;
  });
  let best: { top: number; bottom: number; sum: number } | null = null;
  for (let y = 0; y < h; y++) {
    if (!good[y]) continue;
    let end = y;
    let sum = 0;
    // one weak row (a line of text across the bar) does not break the band
    while (end < h && (good[end] || good[end + 1])) { sum += good[end]!; end++; }
    if (!best || sum > best.sum) best = { top: y, bottom: end - 1, sum };
    y = end;
  }
  if (!best) return null;
  const hits = rows.slice(best.top, best.bottom + 1).flat();
  let xs = hits.map((p) => p.x);
  let ts = hits.map((p) => p.t);
  let f = fitLine(xs, ts);
  // twice: a few pixels of the picture that happened to change once do not bend the sweep
  for (let pass = 0; pass < 2; pass++) {
    const res = ts.map((t, i) => Math.abs(t - (f.a + f.b * xs[i]!)));
    const limit = Math.max(span / frames.length, 3 * Math.sqrt(res.reduce((s, r) => s + r * r, 0) / res.length));
    const keep = res.map((r) => r <= limit);
    xs = xs.filter((_, i) => keep[i]);
    ts = ts.filter((_, i) => keep[i]);
    f = fitLine(xs, ts);
  }
  return {
    top: best.top, bottom: best.bottom, sweep: { a: f.a, b: f.b },
    track: medianRgb(hits.map((p) => p.early)), fill: medianRgb(hits.map((p) => p.late)),
    score: best.sum / (best.bottom - best.top + 1),
  };
}

/**
 * Find the bar in small frames sampled over the video (`scale`: full width / small width). The bar may be missing at
 * the start or end (a title, an outro): the frames in between are tried too, and the best band wins.
 */
export function findBand(frames: readonly RgbFrame[], scale: number): BandGuess | null {
  const n = frames.length;
  if (n < 6) return null;
  const cut = Math.max(1, Math.round(n * 0.12));
  const windows: Array<[number, number]> = [[0, n], [0, n - cut], [cut, n], [cut, n - cut]];
  let best: BandGuess | null = null;
  for (const [from, to] of windows) {
    const g = bandIn(frames.slice(from, to), scale);
    if (g && (!best || g.score * (g.bottom - g.top + 1) > best.score * (best.bottom - best.top + 1))) best = g;
  }
  return best;
}

/** x of the progress front at `t`. */
export const frontAt = (s: Sweep, t: number): number => (t - s.a) / s.b;
/** when the progress front reaches `x`. */
export const timeAt = (s: Sweep, x: number): number => s.a + s.b * x;

/**
 * Is the bar on screen in this small frame (`scale`: full width / small width): much of its band shows the progress colour
 * left of where the front should be at that moment, and the bar's own colour right of it. Titles cover the rest; a picture
 * that happens to share a colour does not have both on the right sides.
 */
export function barVisible(f: RgbFrame, band: Pick<BandGuess, "top" | "bottom" | "track" | "fill" | "sweep">, scale: number): boolean {
  const front = frontAt(band.sweep, f.t);
  const soft = (f.width * scale) * 0.05;
  let same = 0;
  let all = 0;
  for (let y = band.top; y <= band.bottom; y++) {
    for (let x = 0; x < f.width; x++) {
      const fx = (x + 0.5) * scale;
      const want = fx < front - soft ? band.fill : fx > front + soft ? band.track : null;
      if (!want) continue;
      all++;
      if (dist(at(f, x, y), want) < SAME) same++;
    }
  }
  return all > 0 && same >= all * 0.4;
}

interface Views {
  /** a full-size frame with little progress: most of the bar shows its own colour */
  early: RgbFrame;
  /** one with much progress */
  late: RgbFrame;
}

/** Each pixel's kind in a frame: the bar's colour, the progress colour, something drawn on the bar, or the picture. */
function classify(f: RgbFrame, x: number, y: number, track: Rgb, fill: Rgb): "track" | "fill" | "other" {
  const p = at(f, x, y);
  if (dist(p, track) < SAME) return "track";
  if (dist(p, fill) < SAME) return "fill";
  return "other";
}

/**
 * The bar at full size: the rows and columns that show its colours in either view (the progress may be thinner than
 * the bar behind it), the lines between segments, its colours. `margin` (px) is added on every side.
 */
export function measureBar(guess: BandGuess, scale: number, v: Views, margin = Math.max(2, Math.round(v.early.height / 640))): BurnedBar | null {
  const { early, late } = v;
  const W = early.width;
  const H = early.height;
  const soft = Math.round(W * 0.05) + 6;
  const edgeEarly = frontAt(guess.sweep, early.t);
  const edgeLate = frontAt(guess.sweep, late.t);
  const from = Math.max(0, Math.floor((guess.top - 2) * scale));
  const to = Math.min(H - 1, Math.ceil((guess.bottom + 3) * scale));
  // rows: the bar's own colour right of the front early on, the progress colour left of it later
  const rows: number[] = [];
  for (let y = from; y <= to; y++) {
    let a = 0, an = 0, b = 0, bn = 0;
    for (let x = 0; x < W; x += 2) {
      if (x > edgeEarly + soft) { an++; if (classify(early, x, y, guess.track, guess.fill) === "track") a++; }
      if (x < edgeLate - soft) { bn++; if (classify(late, x, y, guess.track, guess.fill) === "fill") b++; }
    }
    if ((an && a / an >= 0.5) || (bn && b / bn >= 0.5)) rows.push(y);
  }
  if (rows.length < 2) return null;
  const top = Math.min(...rows);
  const bottom = Math.max(...rows);
  // columns: the bar's colours anywhere down it, in either view
  const inside = (x: number) => {
    let n = 0;
    for (let y = top; y <= bottom; y++) if (classify(early, x, y, guess.track, guess.fill) !== "other" || classify(late, x, y, guess.track, guess.fill) !== "other") n++;
    return n >= (bottom - top + 1) * 0.5;
  };
  let left = 0;
  while (left < W - 1 && !inside(left)) left++;
  let right = W - 1;
  while (right > left && !inside(right)) right--;
  if (right - left < W * 0.2) return null;

  // drawn on the bar in both views (holds still while the progress passes), a tall thin run with bar colour either side
  const height = bottom - top + 1;
  const marked = (x: number, y: number) => classify(early, x, y, guess.track, guess.fill) === "other" && classify(late, x, y, guess.track, guess.fill) === "other";
  const columns: number[] = [];
  const pad = Math.max(3, Math.round(W / 270));
  // a line between segments stands alone: nothing joins it from either side (the vertical stroke of a character has
  // its crossing strokes), all the way along
  const near = [pad * 1.5, pad * 2, pad * 2.5, pad * 3].map(Math.round);
  for (let x = left + pad * 3; x <= right - pad * 3; x++) {
    let run = 0, longest = 0, joined = 0, rowsSeen = 0;
    for (let y = top; y <= bottom; y++) {
      if (marked(x, y)) {
        run++;
        longest = Math.max(longest, run);
        rowsSeen++;
        if (near.some((d) => marked(x - d, y) || marked(x + d, y))) joined++;
      } else run = 0;
    }
    if (longest >= height * 0.45 && joined <= rowsSeen * 0.04) columns.push(x);
  }
  const dividers: number[] = [];
  for (const x of columns) {
    const last = dividers[dividers.length - 1];
    if (last !== undefined && x - last <= pad * 2) dividers[dividers.length - 1] = (last + x) / 2;
    else dividers.push(x);
  }

  // colours, at full size: the bar's own colour right of the early front, the progress left of the late one
  const own: Rgb[] = [];
  const progress: Rgb[] = [];
  const drawn: Rgb[] = [];
  for (let y = top; y <= bottom; y += 2) {
    for (let x = left; x <= right; x += 3) {
      const e = at(early, x, y);
      const l = at(late, x, y);
      if (x > edgeEarly + soft && dist(e, guess.track) < SAME * 1.5) own.push(e);
      if (x < edgeLate - soft && dist(l, guess.fill) < SAME * 1.5) progress.push(l);
      if (dist(e, guess.track) > OTHER && dist(e, guess.fill) > OTHER && dist(l, guess.track) > OTHER && dist(l, guess.fill) > OTHER && dist(e, l) < SAME) drawn.push(e);
    }
  }
  const track = own.length ? medianRgb(own) : guess.track;
  const fill = progress.length ? medianRgb(progress) : guess.fill;
  const lum = (c: Rgb) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const text = drawn.length >= 20 ? medianRgb(drawn) : lum(track) > 140 ? { r: 26, g: 26, b: 26 } : { r: 247, g: 247, b: 245 };
  const x0 = Math.max(0, left - margin);
  const y0 = Math.max(0, top - margin);
  return {
    box: { x: x0, y: y0, w: Math.min(W, right + 1 + margin) - x0, h: Math.min(H, bottom + 1 + margin) - y0 },
    left, right: right + 1, sweep: guess.sweep, dividers, track, fill, text,
  };
}
