import { z } from "zod";

/**
 * 背景音乐（第三轮：声音先行，音乐当时钟）。按题目定一份「音乐数字」，生成一段 Tone.js 离线程序，本机渲染成 WAV，不花钱。
 * 节拍是算出来的（不用再测拍点）：一拍 60/bpm 秒，一小节 4 拍，镜头长度按小节取整，画面出现和转场卡在拍上。
 *
 * 声部：铺底和弦（pad）、低音（bass）、琶音（arp）、拨弦旋律（pluck）、轻打击（kick / hat）、底噪（air），按「调色」组合，
 * 每小节的强度（0–1）决定开几层、滤波开多大。随机都用固定种子，同一份数字每次渲出来一样。
 */

export const Palette = z.enum(["pulse", "ambient", "pluck", "warm", "glass"]);
export type Palette = z.infer<typeof Palette>;

export const PALETTES: Record<Palette, string> = {
  pulse: "冷、带律动：锯齿琶音 + 八分音符低音脉冲 + 轻底鼓和镲（物理、科技、数据）",
  ambient: "氛围铺底：长和弦 + 低音持续 + 稀疏的高音点（哲学、宇宙、思考）",
  pluck: "拨弦：拨弦琶音和旋律 + 柔和铺底（故事、历史、人物）",
  warm: "温暖：电钢琴式和弦 + 低音 + 轻打击（生活、心理、人与人）",
  glass: "玻璃感：铃音琶音 + 宽铺底（数学、结构、精密）",
};

export const SCALES = { minor: [0, 2, 3, 5, 7, 8, 10], major: [0, 2, 4, 5, 7, 9, 11], dorian: [0, 2, 3, 5, 7, 9, 10], lydian: [0, 2, 4, 6, 7, 9, 11], phrygian: [0, 1, 3, 5, 7, 8, 10], mixolydian: [0, 2, 4, 5, 7, 9, 10] } as const;
export type ScaleName = keyof typeof SCALES;
const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export const MusicSpec = z.object({
  bpm: z.number().min(60).max(140),
  root: z.enum(NOTES as [string, ...string[]]),
  scale: z.enum(Object.keys(SCALES) as [ScaleName, ...ScaleName[]]),
  /** 和弦进行：音阶上的级数（1–7），一小节一个，循环 */
  progression: z.array(z.number().int().min(1).max(7)).min(2).max(8),
  palette: Palette,
  seed: z.number().int().default(7),
});
export type MusicSpec = z.infer<typeof MusicSpec>;

export interface MusicGrid { beat: number; bar: number; bars: number }

export function musicGrid(spec: Pick<MusicSpec, "bpm">, seconds: number): MusicGrid {
  const beat = 60 / spec.bpm;
  return { beat, bar: beat * 4, bars: Math.ceil(seconds / (beat * 4)) };
}

/** 一段时间按小节取整：至少 minBars，取偶数小节（乐句）；step 0.5 是按半小节取整（换镜落在第 1 拍或第 3 拍） */
export function barsFor(seconds: number, grid: MusicGrid, minBars = 2, even = true, step = 1): number {
  const n = Math.max(minBars, Math.ceil(seconds / (grid.bar * step) - 1e-6) * step);
  return even && n % 2 ? Math.ceil(n / 2) * 2 : n;
}

/**
 * 每小节的强度（给 renderMusic）：按时间看这一小节的中间落在哪一镜，取那一镜的强度；最后多一小节收尾（end）。
 * 镜头可以是半小节（2.5 小节），不能按小节数一镜一镜地铺。
 */
export function barEnergy(shots: ReadonlyArray<{ bars: number; energy: number }>, end = 0.25): number[] {
  const total = shots.reduce((a, s) => a + s.bars, 0);
  const out: number[] = [];
  for (let b = 0; b < Math.ceil(total - 1e-6); b++) {
    let at = 0;
    const mid = b + 0.5;
    const s = shots.find((x) => (at += x.bars) > mid) ?? shots[shots.length - 1];
    out.push(s?.energy ?? end);
  }
  return [...out, end];
}

/** 某个调里第 degree 级和弦（三和弦）的半音，从根音算 */
export function chordOf(spec: Pick<MusicSpec, "scale">, degree: number): number[] {
  const s = SCALES[spec.scale];
  const at = (k: number) => s[k % 7]! + 12 * Math.floor(k / 7);
  const d = degree - 1;
  return [at(d), at(d + 2), at(d + 4)];
}

/**
 * 整段音乐的 Tone.js 程序（离线渲染时在页面里执行，参数是 Tone）。energy：每小节的强度 0–1（长度 = 小节数）。
 * 最后一小节回到主和弦，结尾 2 秒淡出。
 */
export function musicProgram(spec: MusicSpec, seconds: number, energy: number[]): string {
  const g = musicGrid(spec, seconds);
  const rootMidi = 48 + NOTES.indexOf(spec.root); // C3 起
  const e = Array.from({ length: g.bars }, (_, i) => Math.max(0, Math.min(1, energy[i] ?? energy[energy.length - 1] ?? 0.5)));
  const prog = spec.progression;
  const chords = Array.from({ length: g.bars }, (_, i) => (i === g.bars - 1 ? [...chordOf(spec, 1)] : chordOf(spec, prog[i % prog.length]!)));
  const scale = [...SCALES[spec.scale]];
  return `
const P = ${JSON.stringify({ palette: spec.palette, bpm: spec.bpm, seconds, bar: g.bar, beat: g.beat, root: rootMidi, chords, energy: e, scale, seed: spec.seed })};
let s = P.seed >>> 0 || 1;
const rnd = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const master = new Tone.Gain(0.9);
const limiter = new Tone.Limiter(-1.5).toDestination();
const comp = new Tone.Compressor({ threshold: -18, ratio: 3, attack: 0.02, release: 0.25 });
master.connect(comp); comp.connect(limiter);
// 结尾淡出
master.gain.setValueAtTime(0.9, Math.max(0, P.seconds - 2.2));
master.gain.linearRampToValueAtTime(0.0001, P.seconds - 0.05);
const verb = new Tone.Reverb({ decay: P.palette === "ambient" ? 7 : P.palette === "glass" ? 5 : 3.2, wet: 1 });
await verb.generate();
const verbIn = new Tone.Gain(P.palette === "ambient" ? 0.55 : 0.32).connect(verb);
verb.connect(master);
const bus = (dry, wet) => { const g = new Tone.Gain(dry).connect(master); const w = new Tone.Gain(wet).connect(verbIn); return { g, w, input: (node) => { node.connect(g); node.connect(w); } }; };
const E = (bar) => P.energy[Math.min(P.energy.length - 1, Math.max(0, bar))];
const T = (bar, beat) => bar * P.bar + beat * P.beat;
const voice = (chord, base) => chord.map((n) => base + n);

// 铺底和弦：每小节一个，滤波随强度打开
const padFilter = new Tone.Filter({ type: "lowpass", frequency: 900, Q: 0.6 });
const pad = new Tone.PolySynth(Tone.Synth, { oscillator: { type: P.palette === "warm" ? "fatsine" : P.palette === "glass" ? "fattriangle" : "fatsawtooth", count: 3, spread: 18 }, envelope: { attack: P.palette === "pulse" ? 0.4 : 1.2, decay: 0.4, sustain: 0.8, release: 2.5 } });
pad.maxPolyphony = 16;
pad.volume.value = P.palette === "pulse" ? -20 : -16;
pad.connect(padFilter);
bus(0.8, 0.5).input(padFilter);
for (let b = 0; b < P.chords.length; b++) {
  const t = T(b, 0);
  if (t >= P.seconds) break;
  padFilter.frequency.setValueAtTime(500 + 2400 * E(b), t);
  const notes = voice(P.chords[b], P.root + 12).map(hz);
  pad.triggerAttackRelease(notes, Math.min(P.bar * 0.98, P.seconds - t), t, 0.35 + 0.35 * E(b));
}

// 低音：pulse / warm 是八分音符脉冲，其余是每小节一个长音
const bass = new Tone.MonoSynth({ oscillator: { type: P.palette === "pulse" ? "sawtooth" : "sine" }, filter: { Q: 1, type: "lowpass" }, filterEnvelope: { attack: 0.005, decay: 0.15, sustain: 0.3, baseFrequency: 120, octaves: 2.5 }, envelope: { attack: 0.01, decay: 0.2, sustain: 0.6, release: 0.3 } });
bass.volume.value = P.palette === "pulse" ? -14 : P.palette === "ambient" ? -19 : -15;
bus(1, 0.05).input(bass);
for (let b = 0; b < P.chords.length; b++) {
  const root = hz(P.root - 12 + P.chords[b][0]);
  if (P.palette === "pulse" || P.palette === "warm") {
    if (E(b) < 0.25) { bass.triggerAttackRelease(root, P.bar * 0.9, T(b, 0), 0.5); continue; }
    for (let k = 0; k < 8; k++) { const t = T(b, k / 2); if (t < P.seconds - 0.1) bass.triggerAttackRelease(root, P.beat * 0.42, t, k % 2 ? 0.45 : 0.7); }
  } else if (T(b, 0) < P.seconds - 0.1) bass.triggerAttackRelease(root, Math.min(P.bar * 0.95, P.seconds - T(b, 0)), T(b, 0), 0.55);
}

// 琶音：强度过 0.35 才有，越强越密
const arpSynth = P.palette === "pluck" ? new Tone.PluckSynth({ attackNoise: 0.8, dampening: 3800, resonance: 0.92 }) : new Tone.Synth({ oscillator: { type: P.palette === "glass" ? "sine" : P.palette === "pulse" ? "square" : "triangle" }, envelope: { attack: 0.004, decay: 0.18, sustain: 0.05, release: 0.35 } });
arpSynth.volume.value = P.palette === "pulse" ? -24 : P.palette === "glass" ? -18 : -17;
const arpDelay = new Tone.FeedbackDelay({ delayTime: P.beat * 0.75, feedback: 0.28, wet: 0.25 });
arpSynth.connect(arpDelay);
bus(0.7, 0.45).input(arpDelay);
for (let b = 0; b < P.chords.length; b++) {
  if (E(b) < 0.35) continue;
  const steps = E(b) > 0.75 ? 16 : 8;
  const tones = [...voice(P.chords[b], P.root + 24), P.root + 36 + P.chords[b][0]];
  for (let k = 0; k < steps; k++) {
    const t = T(b, (4 * k) / steps);
    if (t >= P.seconds - 0.2) break;
    const n = tones[(k + (b % 2)) % tones.length];
    arpSynth.triggerAttackRelease(hz(n), P.beat * (steps === 16 ? 0.22 : 0.4), t, 0.5 + 0.3 * rnd());
  }
}

// 拨弦旋律：稀疏，落在拍上，音阶里挑（ambient / pluck / glass）
if (P.palette !== "pulse") {
  const mel = new Tone.PluckSynth({ attackNoise: 1.2, dampening: 2600, resonance: 0.96 });
  mel.volume.value = -12;
  bus(0.6, 0.6).input(mel);
  for (let b = 1; b < P.chords.length - 1; b++) {
    if (E(b) < 0.2) continue;
    for (let beat = 0; beat < 4; beat++) {
      if (rnd() > 0.28 + 0.35 * E(b)) continue;
      const deg = Math.floor(rnd() * P.scale.length);
      const t = T(b, beat + (rnd() < 0.3 ? 0.5 : 0));
      if (t < P.seconds - 0.5) mel.triggerAttack(hz(P.root + 24 + P.scale[deg]), t);
    }
  }
}

// 轻打击：pulse / warm 才有；强度过 0.5 加底鼓，过 0.7 加镲
if (P.palette === "pulse" || P.palette === "warm") {
  const kick = new Tone.MembraneSynth({ pitchDecay: 0.03, octaves: 5, envelope: { attack: 0.001, decay: 0.32, sustain: 0, release: 0.1 } });
  kick.volume.value = P.palette === "pulse" ? -10 : -14;
  kick.connect(master);
  const hat = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.045, sustain: 0 } });
  const hatF = new Tone.Filter({ type: "highpass", frequency: 7000 });
  hat.connect(hatF); hatF.connect(master);
  hat.volume.value = -30;
  for (let b = 0; b < P.chords.length - 1; b++) {
    if (E(b) >= 0.5) for (const beat of [0, 2]) { const t = T(b, beat); if (t < P.seconds - 0.3) kick.triggerAttackRelease("C1", "8n", t, 0.8); }
    if (E(b) >= 0.7) for (let k = 0; k < 8; k++) { const t = T(b, k / 2 + 0.5 * 0); if (k % 2 && t < P.seconds - 0.3) hat.triggerAttackRelease("32n", t, 0.6); }
  }
}

// 底噪：很轻的粉噪声，过一个带通，让声音从不断
const air = new Tone.Noise("pink");
const airF = new Tone.Filter({ type: "bandpass", frequency: 1800, Q: 0.4 });
air.volume.value = -42;
air.connect(airF); airF.connect(master);
air.start(0); air.stop(P.seconds);
`;
}

/** 默认的强度曲线：开头低、慢慢起、中后段最高、结尾回落（bars 小节） */
export function defaultEnergy(bars: number): number[] {
  return Array.from({ length: bars }, (_, i) => {
    const x = bars > 1 ? i / (bars - 1) : 0;
    if (x < 0.15) return 0.3;
    if (x < 0.5) return 0.45 + (x - 0.15) * 0.8;
    if (x < 0.85) return 0.85;
    return 0.4;
  });
}
