/**
 * Music tempo and beat estimation, written from the published methods (no code copied):
 * onset strength = log-compressed spectral flux (as in librosa's onset_strength), tempo = autocorrelation of
 * the onset envelope weighted by a log-normal prior around 120 BPM, beats = Ellis (2007) dynamic programming
 * ("Beat Tracking by Dynamic Programming") with tightness 100, bars = the 4-beat phase with the strongest
 * low-frequency accents. Pure functions over PCM samples so they can be unit tested. Shared: the editor's music fitting
 * (src/server/music/analyze.ts) and the remix workbench both use it, so it lives here, not in a workbench.
 */

/** What analyzeBeats finds in a piece of music; times are integer µs from the start of the file. */
export interface BeatGrid {
  bpm: number;
  /** beat times (µs from the start of the file) */
  beats: number[];
  /** indexes into beats that start a bar (4/4) */
  downbeats: number[];
  /** 0..1 loudness of each beat interval */
  energy: number[];
  /** 0..1 how clear the pulse is */
  confidence: number;
  duration: number;
}

export const FRAME = 1024;
export const HOP = 256;
const BANDS = 24;

/** In-place iterative radix-2 FFT (length must be a power of two). */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti;
        re[a] = re[a]! + tr; im[a] = im[a]! + ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

export interface Onsets {
  /** broadband onset strength per frame, 0..1 */
  env: Float32Array;
  /** low-band (kick / bass) onset strength per frame, 0..1 */
  low: Float32Array;
  /** RMS loudness per frame */
  rms: Float32Array;
  /** frames per second */
  frameRate: number;
  /** seconds from frame index to its centre time */
  offset: number;
}

const normalize = (x: Float32Array) => {
  let m = 0;
  for (const v of x) m = Math.max(m, v);
  if (m > 0) for (let i = 0; i < x.length; i++) x[i] = x[i]! / m;
  return x;
};

/** Remove the slow trend (moving average over `w` frames) and keep the rises. */
function detrend(x: Float32Array, w: number): Float32Array {
  const out = new Float32Array(x.length);
  let sum = 0;
  const half = Math.max(1, Math.floor(w / 2));
  const pre = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) { sum += x[i]!; pre[i + 1] = sum; }
  for (let i = 0; i < x.length; i++) {
    const a = Math.max(0, i - half), b = Math.min(x.length, i + half + 1);
    const mean = (pre[b]! - pre[a]!) / (b - a);
    out[i] = Math.max(0, x[i]! - mean);
  }
  return out;
}

export function onsetEnvelope(samples: Float32Array, sampleRate: number): Onsets {
  const frames = Math.max(0, Math.floor((samples.length - FRAME) / HOP) + 1);
  const bins = FRAME / 2 + 1;
  const hann = new Float64Array(FRAME);
  for (let i = 0; i < FRAME; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1));
  // log-spaced bands (a coarse mel-like scale) weighted towards kick / snare so off-beat hats do not win
  const edges = Array.from({ length: BANDS + 1 }, (_, b) => 40 * (10000 / 40) ** (b / BANDS));
  const binOf = (hz: number) => Math.max(1, Math.min(bins - 1, Math.round((hz * FRAME) / sampleRate)));
  const bands = edges.slice(0, -1).map((lo, b) => {
    const a = binOf(lo);
    const z = Math.max(a + 1, binOf(edges[b + 1]!));
    const mid = Math.sqrt(lo * edges[b + 1]!);
    return { a, z, w: mid < 200 ? 1.6 : mid < 2500 ? 1 : 0.45, low: mid < 180 };
  });
  const env = new Float32Array(frames);
  const low = new Float32Array(frames);
  const rms = new Float32Array(frames);
  // SuperFlux-style reference (Böck & Widmer 2013): compare with the max of neighbouring bands two hops
  // back, so a pitch sweep (kick drums, vibrato) gives one onset instead of a smear of them
  const history: Float64Array[] = [new Float64Array(BANDS), new Float64Array(BANDS)];
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  for (let f = 0; f < frames; f++) {
    const o = f * HOP;
    let e = 0;
    for (let i = 0; i < FRAME; i++) { const s = samples[o + i]!; e += s * s; re[i] = s * hann[i]!; im[i] = 0; }
    rms[f] = Math.sqrt(e / FRAME);
    fft(re, im);
    const cur = new Float64Array(BANDS);
    let flux = 0, lf = 0;
    bands.forEach((band, b) => {
      let m = 0;
      for (let k = band.a; k < band.z; k++) m += Math.hypot(re[k]!, im[k]!);
      cur[b] = Math.log1p((100 * m) / (band.z - band.a) / (FRAME / 4));
      const ref = history[0]!;
      const d = cur[b]! - Math.max(ref[b]!, ref[b - 1] ?? 0, ref[b + 1] ?? 0);
      if (d > 0) { flux += band.w * d; if (band.low) lf += d; }
    });
    if (f > 1) { env[f] = flux; low[f] = lf; }
    history.shift();
    history.push(cur);
  }
  const frameRate = sampleRate / HOP;
  const w = Math.round(frameRate * 0.4);
  return { env: normalize(detrend(env, w)), low: normalize(detrend(low, w)), rms, frameRate, offset: FRAME / 2 / sampleRate };
}

/** Light smoothing so an onset that falls between two frames still lines up across beats. */
function smooth(x: Float32Array): Float32Array {
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = 0.25 * (x[i - 1] ?? x[i]!) + 0.5 * x[i]! + 0.25 * (x[i + 1] ?? x[i]!);
  return out;
}

/** Tempo from the onset autocorrelation with a log-normal prior (centre 120 BPM, one octave wide). */
export function estimateTempo(env: Float32Array, frameRate: number, minBpm = 60, maxBpm = 200, center = 120): { bpm: number; confidence: number } {
  const x = smooth(smooth(env));
  const n = x.length;
  const minLag = Math.max(1, Math.floor((frameRate * 60) / maxBpm));
  const maxLag = Math.min(n - 2, Math.ceil((frameRate * 60) / minBpm));
  if (maxLag <= minLag + 2) return { bpm: center, confidence: 0 };
  const ac = new Float64Array(maxLag * 2 + 2);
  for (let lag = 1; lag < ac.length && lag < n; lag++) {
    let s = 0;
    for (let t = 0; t + lag < n; t++) s += x[t]! * x[t + lag]!;
    ac[lag] = s / (n - lag);
  }
  // fractional periods spread over neighbouring lags: compare lags by their local sum
  const acs = (l: number) => (ac[l - 1] ?? 0) * 0.5 + (ac[l] ?? 0) + (ac[l + 1] ?? 0) * 0.5;
  let best = -1, bestLag = minLag, sum = 0, count = 0;
  const score = (lag: number) => {
    const bpm = (frameRate * 60) / lag;
    const prior = Math.exp(-0.5 * Math.log2(bpm / center) ** 2);
    const harmonic = acs(lag) + 0.25 * acs(2 * lag);
    return harmonic * prior;
  };
  for (let lag = minLag; lag <= maxLag; lag++) {
    const s = score(lag);
    sum += s; count++;
    if (s > best) { best = s; bestLag = lag; }
  }
  // parabolic interpolation around the peak for sub-frame period
  const a = score(Math.max(minLag, bestLag - 1)), b = best, c = score(Math.min(maxLag, bestLag + 1));
  const denom = a - 2 * b + c;
  const shift = denom !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0;
  const lag = bestLag + shift;
  const mean = sum / Math.max(1, count);
  return { bpm: (frameRate * 60) / lag, confidence: Math.max(0, Math.min(1, (best - mean) / (best + 1e-9))) };
}

/** Ellis dynamic-programming beat tracker; returns frame indexes of beats. */
export function trackBeats(env: Float32Array, frameRate: number, bpm: number, tightness = 100): number[] {
  const n = env.length;
  if (!n) return [];
  const period = (frameRate * 60) / bpm;
  // local score: onset strength smoothed by a Gaussian a fraction of a beat wide
  const half = Math.max(1, Math.round(period));
  const win = Array.from({ length: half * 2 + 1 }, (_, i) => Math.exp(-0.5 * (((i - half) * 32) / period) ** 2));
  const local = new Float64Array(n);
  for (let t = 0; t < n; t++) {
    let s = 0;
    for (let k = -half; k <= half; k++) { const j = t + k; if (j >= 0 && j < n) s += env[j]! * win[k + half]!; }
    local[t] = s;
  }
  const cum = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++) {
    const lo = Math.max(0, Math.round(t - 2 * period));
    const hi = Math.round(t - period / 2);
    let best = -Infinity, arg = -1;
    for (let p = lo; p <= hi; p++) {
      const s = cum[p]! - tightness * Math.log((t - p) / period) ** 2;
      if (s > best) { best = s; arg = p; }
    }
    cum[t] = local[t]! + (arg >= 0 ? best : 0);
    back[t] = arg;
  }
  // last beat: the last local maximum of the cumulative score that is reasonably strong
  const maxima: number[] = [];
  for (let t = 1; t < n - 1; t++) if (cum[t]! >= cum[t - 1]! && cum[t]! > cum[t + 1]!) maxima.push(t);
  if (!maxima.length) return [];
  const vals = maxima.map((t) => cum[t]!).sort((x, y) => x - y);
  const median = vals[Math.floor(vals.length / 2)]!;
  let end = maxima[maxima.length - 1]!;
  for (let i = maxima.length - 1; i >= 0; i--) if (cum[maxima[i]!]! >= 0.5 * median) { end = maxima[i]!; break; }
  const beats: number[] = [];
  for (let t = end; t >= 0; t = back[t]!) beats.push(t);
  beats.reverse();
  // drop leading beats before the music really starts
  const strong = [...beats].map((b) => local[b]!).sort((x, y) => x - y);
  const floor = 0.1 * (strong[Math.floor(strong.length * 0.75)] ?? 0);
  while (beats.length > 2 && local[beats[0]!]! < floor) beats.shift();
  return beats;
}

/** Least-squares slope of values against their index (mean interval of a beat list). */
function slope(xs: number[]): number {
  const k = xs.length;
  const mx = (k - 1) / 2;
  const my = xs.reduce((a, b) => a + b, 0) / k;
  let num = 0, den = 0;
  xs.forEach((b, i) => { num += (i - mx) * (b - my); den += (i - mx) ** 2; });
  return den ? num / den : 1;
}

/** Move a beat onto the strongest onset within ±`r` frames (the DP keeps beats near, not on, the hit). */
function snapToPeak(env: Float32Array, f: number, r: number): number {
  let best = f;
  for (let k = Math.max(0, f - r); k <= Math.min(env.length - 1, f + r); k++) if (env[k]! > env[best]! * 1.05) best = k;
  return best;
}

/** Full analysis: tempo, beats, bars and per-beat energy (times in µs). */
export function analyzeBeats(samples: Float32Array, sampleRate: number): BeatGrid {
  const duration = Math.round((samples.length / sampleRate) * 1e6);
  const o = onsetEnvelope(samples, sampleRate);
  if (o.env.length < 16) return { ...virtualGrid(duration, 120), confidence: 0 };
  const tempo = estimateTempo(o.env, o.frameRate);
  let frames = trackBeats(o.env, o.frameRate, tempo.bpm);
  if (frames.length < 4) return { ...virtualGrid(duration, tempo.bpm), confidence: 0 };
  // second pass with the tempo measured from the first beats: a slightly wrong period drifts off the onsets
  const refined = (60 * o.frameRate) / slope(frames);
  if (Math.abs(refined - tempo.bpm) / tempo.bpm > 0.002 && Math.abs(refined - tempo.bpm) / tempo.bpm < 0.08) frames = trackBeats(o.env, o.frameRate, refined);
  frames = frames.map((f) => snapToPeak(o.env, f, 2));
  const toUs = (f: number) => Math.round((f / o.frameRate + o.offset) * 1e6);
  const beats = frames.map(toUs);
  // tempo from the tracked beats (least squares slope), more precise than the autocorrelation peak
  const ibi = slope(beats);
  const bpm = Math.round((60e6 / ibi) * 10) / 10;
  // bar phase: the beat position (0..3) with the strongest low-end accents
  let phase = 0, bestAccent = -1;
  for (let ph = 0; ph < 4; ph++) {
    let s = 0, c = 0;
    for (let i = ph; i < frames.length; i += 4) { s += o.low[frames[i]!]! + 0.35 * o.env[frames[i]!]!; c++; }
    const acc = c ? s / c : 0;
    if (acc > bestAccent) { bestAccent = acc; phase = ph; }
  }
  const downbeats = beats.map((_, i) => i).filter((i) => i % 4 === phase);
  // loudness per beat interval
  const energyRaw = frames.map((f, i) => {
    const to = frames[i + 1] ?? Math.min(o.rms.length, f + Math.round(ibi / 1e6 * o.frameRate));
    let s = 0, c = 0;
    for (let j = f; j < to && j < o.rms.length; j++) { s += o.rms[j]!; c++; }
    return c ? s / c : 0;
  });
  const maxE = Math.max(1e-9, ...energyRaw);
  const energy = energyRaw.map((e) => Math.round((e / maxE) * 1000) / 1000);
  // pulse clarity: onset strength on beats vs. everywhere
  let onBeat = 0;
  for (const f of frames) onBeat += o.env[f]!;
  onBeat /= frames.length;
  let all = 0;
  for (const v of o.env) all += v;
  all /= o.env.length;
  const clarity = Math.max(0, Math.min(1, (onBeat / (all + 1e-9) - 1) / 4));
  return { bpm, beats, downbeats, energy, confidence: Math.round(Math.max(clarity, tempo.confidence * 0.5) * 100) / 100, duration };
}

/** A metronome grid for footage without music (cuts still follow a steady pulse). */
export function virtualGrid(durationUs: number, bpm = 120): BeatGrid {
  const period = 60e6 / bpm;
  const n = Math.max(1, Math.floor(durationUs / period) + 1);
  const beats = Array.from({ length: n }, (_, i) => Math.round(i * period));
  return { bpm, beats, downbeats: beats.map((_, i) => i).filter((i) => i % 4 === 0), energy: beats.map(() => 1), confidence: 1, duration: durationUs };
}

/** Beat time `k` beats after beat index `from`, extrapolating past the end of the music. */
export function beatAt(grid: BeatGrid, from: number, k: number): number {
  const i = from + k;
  if (i < grid.beats.length) return grid.beats[i]!;
  const period = 60e6 / grid.bpm;
  const last = grid.beats.length - 1;
  return Math.round(grid.beats[last]! + (i - last) * period);
}

/**
 * Good places to start the music for a cut of `lengthUs`: downbeats where the next stretch is loud and the
 * energy rises (the drop / chorus), at least two bars apart. Best first.
 */
export function musicInPoints(grid: BeatGrid, lengthUs: number, max = 6): number[] {
  const period = 60e6 / grid.bpm;
  const span = Math.max(1, Math.round(lengthUs / period));
  const cands = grid.downbeats.map((i) => {
    const window = grid.energy.slice(i, i + span);
    const fits = grid.beats[i]! + lengthUs <= grid.duration + 200_000;
    const mean = window.length ? window.reduce((a, b) => a + b, 0) / window.length : 0;
    const before = grid.energy.slice(Math.max(0, i - 4), i);
    const rise = before.length ? mean - before.reduce((a, b) => a + b, 0) / before.length : 0.2;
    return { i, score: (fits ? 1 : 0.2) * (mean + 0.4 * Math.max(0, rise)) };
  }).sort((a, b) => b.score - a.score);
  const picked: number[] = [];
  for (const c of cands) {
    if (picked.length >= max) break;
    if (picked.every((p) => Math.abs(p - c.i) >= 8)) picked.push(c.i);
  }
  if (!picked.length) picked.push(grid.downbeats[0] ?? 0);
  return picked;
}
