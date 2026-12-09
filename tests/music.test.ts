import { vi } from "vitest";
// app data (analysis cache, fitted files) in a temp dir, set before any module reads it
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-music-test-${process.pid}`;
});
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Project } from "../src/core/model.ts";
import { barDistance, barLines, planFit, playedLength, seamFade, type FitPlan, type MusicGrid, type MusicShape } from "../src/core/music/fit.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { analyzeMusic, barFeatures, decodeMono, detectEnding, RATE } from "../src/server/music/analyze.ts";
import { importMusicTake, IMPORT_STEPS, MUSIC_PROMPT_MAX, musicRequestBody, musicResultUrls, placeMusicOps, planClips, spanOf } from "../src/server/music/kind.ts";
import { listLibrary } from "../src/server/music/library.ts";
import { probe } from "../src/server/media.ts";
import { musicHooks } from "../src/server/generate/kinds.ts";
import type { PlanView } from "../src/web/generate/api.ts";
import { musicPicks, pickHint } from "../src/web/music/picks.ts";
import { renderFit } from "../src/server/music/render.ts";
import { run } from "../src/server/process.ts";
import type { Services } from "../src/server/services.ts";

beforeAll(async () => { await mkdir(DATA_ROOT, { recursive: true }); });
afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true }); });

const S = 1_000_000;

/** A steady grid: beats every 60/bpm s from 0, bars of 4 beats, flat energy unless given per bar. */
function grid(bpm: number, seconds: number, confidence = 0.8, barEnergy?: (bar: number) => number): MusicGrid {
  const period = 60e6 / bpm;
  const beats: number[] = [];
  for (let t = 0; t < seconds * S; t += period) beats.push(Math.round(t));
  const downbeats = beats.map((_, i) => i).filter((i) => i % 4 === 0);
  const energy = beats.map((_, i) => barEnergy?.(Math.floor(i / 4)) ?? 0.7);
  return { bpm, beats, downbeats, energy, confidence, duration: Math.round(seconds * S) };
}

const onBar = (g: MusicGrid, t: number) => barLines(g).some((x) => Math.abs(x - t) < 2);

/** Checks every plan must pass: inside the music, inside the span, length consistent with the segments. */
function sane(p: FitPlan, music: MusicShape, span: number) {
  for (const s of p.segments) {
    expect(s.from).toBeGreaterThanOrEqual(0);
    expect(s.to).toBeLessThanOrEqual(music.duration);
    expect(s.to).toBeGreaterThan(s.from);
  }
  expect(p.offset + p.length).toBeLessThanOrEqual(span + 1);
  expect(p.length).toBeLessThanOrEqual(playedLength(p) + 1);
  expect(p.fadeIn + p.fadeOut).toBeLessThanOrEqual(p.length);
  expect(p.why.length).toBeGreaterThan(4);
}

describe("fitting music to the edit", () => {
  it("plays music that is about the right length as it is", () => {
    const music = { duration: 95.3 * S, grid: grid(120, 95.3) };
    const p = planFit(music, { length: 95 * S });
    expect(p.mode).toBe("as-is");
    expect(p.segments).toEqual([{ from: 0, to: 95 * S }]);
    sane(p, music, 95 * S);
  });

  it("stops flat music on the last bar line before the end and fades over it", () => {
    const g = grid(120, 180);
    const music = { duration: 180 * S, grid: g };
    const p = planFit(music, { length: 95 * S });
    expect(p.mode).toBe("trim");
    const stop = p.segments[0]!.to - p.fadeOut;
    expect(onBar(g, stop)).toBe(true);
    expect(p.segments[0]!.to).toBeLessThanOrEqual(95 * S);
    expect(95 * S - stop).toBeLessThanOrEqual(4 * S);
    sane(p, music, 95 * S);
  });

  it("lands a bar line on the landing point when one is given (music stops after the last sentence)", () => {
    const g = grid(100, 180);
    const music = { duration: 180 * S, grid: g };
    const p = planFit(music, { length: 95 * S, land: 80 * S });
    const stop = p.segments[0]!.to - p.fadeOut;
    expect(onBar(g, stop)).toBe(true);
    expect(stop).toBeLessThanOrEqual(80 * S);
    expect(80 * S - stop).toBeLessThan(4 * 0.6 * S + S + 1);
    sane(p, music, 95 * S);
  });

  it("backtimes music with an ending when the pulse is unclear: its last hit lands where the tail fills the span", () => {
    const music = { duration: 180 * S, grid: grid(120, 180, 0.1), ending: { at: 176 * S, tail: 4 * S } };
    const p = planFit(music, { length: 95 * S });
    expect(p.mode).toBe("backtime");
    expect(p.segments).toEqual([{ from: 85 * S, to: 180 * S }]);
    expect(p.offset + (176 * S - p.segments[0]!.from)).toBe(91 * S);
    expect(p.fadeIn).toBe(S);
    sane(p, music, 95 * S);
  });

  it("backtimes onto an explicit landing point, starting late when the music is too short before its ending", () => {
    const music = { duration: 40 * S, grid: null, ending: { at: 36 * S, tail: 4 * S } };
    const p = planFit(music, { length: 60 * S, land: 50 * S, mode: "backtime" });
    expect(p.segments[0]!.from).toBe(0);
    expect(p.offset).toBe(14 * S);
    expect(p.offset + 36 * S).toBe(50 * S);
    sane(p, music, 60 * S);
  });

  it("cuts whole bars out of the middle where the bars sound alike, keeping the intro and the ending", () => {
    const g = grid(120, 180);
    const lines = barLines(g);
    // bars 20 and 63 (and the bars before them) match; everything else differs
    const barFeatures = lines.map((_, k) => (k === 19 || k === 62 ? [1, 0, 0] : k === 20 || k === 63 ? [0, 1, 0] : [Math.sin(k), Math.cos(k * 1.7), 0.2]));
    const music = { duration: 180 * S, grid: g, ending: { at: 176 * S, tail: 4 * S }, barFeatures };
    const p = planFit(music, { length: 95 * S });
    expect(p.mode).toBe("cut");
    expect(p.segments).toHaveLength(2);
    const x = seamFade(g);
    expect(x).toBe(500_000);
    const a = p.segments[0]!.to - x / 2, b = p.segments[1]!.from + x / 2;
    expect(onBar(g, a) && onBar(g, b)).toBe(true);
    expect(a).toBe(lines[20]);
    expect(b).toBe(lines[63]);
    // removed whole bars, at least the excess, less than one more bar than needed
    expect(b - a).toBeGreaterThanOrEqual(85 * S);
    expect(b - a).toBeLessThan(85 * S + 2 * S);
    expect(p.segments[1]!.to).toBe(180 * S);
    sane(p, music, 95 * S);
  });

  it("with a landing point, a cut lines the ending's last hit up with it exactly", () => {
    const g = grid(120, 180);
    const music = { duration: 180 * S, grid: g, ending: { at: 176 * S, tail: 4 * S } };
    const p = planFit(music, { length: 95 * S, land: 85 * S });
    expect(p.mode).toBe("cut");
    const removed = (p.segments[1]!.from + p.crossfade / 2) - (p.segments[0]!.to - p.crossfade / 2);
    expect(p.offset + 176 * S - removed).toBe(85 * S);
    sane(p, music, 95 * S);
  });

  it("loops whole bars of short music, keeping its own ending last", () => {
    const g = grid(120, 40);
    const music = { duration: 40 * S, grid: g, ending: { at: 38 * S, tail: 2 * S } };
    const p = planFit(music, { length: 120 * S });
    expect(p.mode).toBe("loop");
    expect(p.segments.length).toBeGreaterThanOrEqual(2);
    const x = p.crossfade;
    const a = p.segments[p.segments.length - 1]!.from + x / 2;
    const b = p.segments[0]!.to - x / 2;
    expect(onBar(g, a) && onBar(g, b)).toBe(true);
    expect(p.segments[p.segments.length - 1]!.to).toBe(40 * S);
    // fills the span, or stops at most two bars short with the natural ending
    expect(120 * S - p.length).toBeLessThanOrEqual(4 * S);
    sane(p, music, 120 * S);
  });

  it("repeats the whole piece with a 2 s crossfade when the pulse is unclear", () => {
    const music = { duration: 30 * S, grid: grid(90, 30, 0.2) };
    const p = planFit(music, { length: 100 * S });
    expect(p.mode).toBe("loop");
    expect(p.crossfade).toBe(2 * S);
    expect(p.segments.every((s) => s.from === 0 && s.to === 30 * S)).toBe(true);
    expect(p.length).toBe(100 * S);
    expect(playedLength(p)).toBeGreaterThanOrEqual(100 * S);
    sane(p, music, 100 * S);
  });

  it("falls back from a cut to backtiming when the middle is too short to cut", () => {
    const g = grid(120, 20);
    const music = { duration: 20 * S, grid: g, ending: { at: 18 * S, tail: 2 * S } };
    // keeping two bars of intro and two before the last hit leaves nothing to remove 14 s from
    const p = planFit(music, { length: 6 * S, mode: "cut" });
    expect(p.mode).toBe("backtime");
    sane(p, music, 6 * S);
  });

  it("gives every time in whole µs, also on a tempo whose bars are not whole µs (the store takes nothing else)", () => {
    const g = grid(117.3, 200, 0.8);
    const shapes: MusicShape[] = [
      { duration: 200 * S, grid: g },
      { duration: 200 * S, grid: g, ending: { at: 196 * S, tail: 4 * S } },
      { duration: 8 * S, grid: grid(117.3, 8, 0.8) },
      { duration: 8 * S, grid: null },
    ];
    for (const music of shapes) {
      for (const mode of ["auto", "as-is", "trim", "backtime", "cut", "loop"] as const) {
        for (const length of [12 * S, 61_234_567, 95 * S]) {
          const p = planFit(music, { length, mode, land: mode === "trim" ? length - 3_333_333 : undefined });
          const nums = [p.crossfade, p.offset, p.fadeIn, p.fadeOut, p.length, ...p.segments.flatMap((x) => [x.from, x.to])];
          expect(nums.every(Number.isInteger)).toBe(true);
          for (const op of planClips("ast_1", p, 1_000_001, 0.6) as unknown as Array<{ clip: Record<string, number> }>) {
            expect(["start", "in", "duration", "fadeIn", "fadeOut"].every((k) => Number.isInteger(op.clip[k]))).toBe(true);
            expect(op.clip.duration).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it("refuses empty music or an empty span", () => {
    expect(() => planFit({ duration: 0, grid: null }, { length: S })).toThrow();
    expect(() => planFit({ duration: S, grid: null }, { length: 0 })).toThrow();
  });
});

describe("music kind steps for the generation runner", () => {
  it("builds the platform request: instrumental unless asked, the label as title, nothing left undefined", () => {
    const body = musicRequestBody({ model: "suno-v6", prompt: "warm piano, calm", label: "全片配乐 · 温暖钢琴", music: { duration: 95, bpm: 72, avoid: "vocals" } }, 12, "aicut:abc:take_1");
    expect(body).toEqual({ model: "suno-v6", prompt: "warm piano, calm", instrumental: true, title: "全片配乐 · 温暖钢琴", duration: 95, bpm: 72, avoid: "vocals", max_credits: 12, client_ref: "aicut:abc:take_1" });
    // a song sings its lyrics; the platform refuses a voice without words, and words that are instrumental
    expect(() => musicRequestBody({ model: "music", prompt: "lofi", label: "x", music: { instrumental: false } }, 12, "r")).toThrow("要人声就要给歌词");
    expect(() => musicRequestBody({ model: "music", prompt: "lofi", label: "x", music: { instrumental: true, lyrics: "[Verse]\n啦" } }, 12, "r")).toThrow("写了歌词又选了纯音乐");
    const sung = musicRequestBody({ model: "suno-v6", prompt: "warm folk, female vocal, Chinese", label: "主题曲", music: { lyrics: "  [Verse]\n晚风吹过旧街口\n[Chorus]\n我们一起向前走  " } }, 12, "r");
    expect(sung).toMatchObject({ instrumental: false, lyrics: "[Verse]\n晚风吹过旧街口\n[Chorus]\n我们一起向前走" });
    expect(() => musicRequestBody({ model: "music", prompt: "lofi", label: "x", music: { duration: 900 } }, 12, "r")).toThrow();
  });

  it("keeps the prompt within what the platform takes (1000 characters with bpm and key), cutting at a comma", () => {
    const long = Array.from({ length: 200 }, (_, i) => `tag${i}`).join(", ");
    const body = musicRequestBody({ model: "music", prompt: long, label: "x", music: { bpm: 72, key: "C major" } }, 12, "r");
    const sent = body.prompt as string;
    expect(sent.length).toBeLessThanOrEqual(MUSIC_PROMPT_MAX);
    expect(long.startsWith(sent)).toBe(true);
    expect(sent.endsWith(",")).toBe(false);
    expect(musicRequestBody({ model: "music", prompt: "  warm piano  ", label: "x" }, 12, "r").prompt).toBe("warm piano");
  });

  it("reads every song of a finished task", () => {
    const urls = musicResultUrls({ audios: [{ url: "https://cdn.example/1.mp3", seconds: 96.4, title: "a" }, { url: "https://cdn.example/2.mp3" }, { nope: 1 }] });
    expect(urls).toEqual([{ url: "https://cdn.example/1.mp3", seconds: 96.4, title: "a" }, { url: "https://cdn.example/2.mp3" }]);
    expect(musicResultUrls({})).toEqual([]);
  });

  it("swapping a version keeps the start and volume; music that ran to the end of the edit keeps running to it", () => {
    const clips = [{ id: "c1", start: 2 * S, duration: 90 * S, in: 0, speed: 1, volume: 0.45, fadeIn: 0, fadeOut: 0 }];
    expect(spanOf(clips, 93 * S)).toEqual({ start: 2 * S, end: 93 * S, volume: 0.45 });
    expect(spanOf(clips, 120 * S)).toEqual({ start: 2 * S, end: 92 * S, volume: 0.45 });
  });

  it("registers itself with the generation runner when loaded", () => {
    const hooks = musicHooks();
    expect(hooks).not.toBeNull();
    expect(hooks!.resultUrls({ id: "mt_1", status: "succeeded", audios: [{ url: "https://cdn.example/a.mp3" }] } as never)).toEqual([{ url: "https://cdn.example/a.mp3" }]);
  });

  it("plays a one-segment plan as a plain music clip from its in-point", () => {
    const plan = planFit({ duration: 180 * S, grid: null, ending: { at: 176 * S, tail: 4 * S } }, { length: 95 * S });
    expect(planClips("ast_1", plan, 5 * S, 0.6)).toEqual([{
      type: "addClip", trackKind: "music",
      clip: { assetId: "ast_1", start: 5 * S, in: 85 * S, duration: 95 * S, volume: 0.6, fadeIn: S, fadeOut: 300_000, label: "AI 配乐" },
    }]);
  });

  it("plays a cut as clips of the same file that overlap by the crossfade on the bar lines", () => {
    const g = grid(120, 180);
    const plan = planFit({ duration: 180 * S, grid: g, ending: { at: 176 * S, tail: 4 * S } }, { length: 95 * S });
    expect(plan.mode).toBe("cut");
    const ops = planClips("ast_1", plan, 0, 0.6) as Array<{ clip: { assetId: string; start: number; in: number; duration: number; fadeIn: number; fadeOut: number } }>;
    expect(ops).toHaveLength(2);
    const [a, b] = [ops[0]!.clip, ops[1]!.clip];
    expect(a.assetId).toBe("ast_1");
    expect(b.assetId).toBe("ast_1");
    // the second starts one crossfade before the first ends, and both fade over that overlap
    expect(b.start).toBe(a.start + a.duration - plan.crossfade);
    expect(a.fadeOut).toBe(plan.crossfade);
    expect(b.fadeIn).toBe(plan.crossfade);
    expect(b.in).toBe(plan.segments[1]!.from);
    expect(b.start + b.duration).toBe(plan.offset + plan.length);
  });

  it("loops long stretches rather than a few bars, so a long edit needs few clips", () => {
    const g = grid(120, 120);
    const plan = planFit({ duration: 120 * S, grid: g, ending: { at: 116 * S, tail: 4 * S } }, { length: 600 * S });
    expect(plan.mode).toBe("loop");
    const period = (plan.segments[0]!.to - plan.crossfade / 2) - (plan.segments.at(-1)!.from + plan.crossfade / 2);
    expect(period).toBeGreaterThanOrEqual(40 * S);
    expect(plan.segments.length).toBeLessThanOrEqual(13);
  });
});

/** A 120 BPM pulse: a 220 Hz tone that hits every half second and decays. */
async function pulseFile(name: string, seconds: number): Promise<string> {
  const out = join(DATA_ROOT, name);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `aevalsrc='0.6*sin(2*PI*220*t)*exp(-6*mod(t,0.5))+0.3*sin(2*PI*110*t)*exp(-3*mod(t,2))':s=48000:d=${seconds}`, "-ac", "2", "-c:a", "pcm_s16le", out]);
  return out;
}

describe("music analysis and rendering", () => {
  it("finds an ending only where the music decays at the end", () => {
    const frames = (body: number, n: number) => Array.from({ length: n }, () => body);
    const decay = Array.from({ length: 60 }, (_, k) => 0.5 * Math.exp(-k / 12));
    const ends = Float32Array.from([...frames(0.5, 400), ...decay]);
    const stops = Float32Array.from(frames(0.5, 460));
    const ending = detectEnding(ends);
    expect(ending).toBeDefined();
    // the decay starts at frame 400 (50 ms frames); the hit is found within a quarter second of it
    expect(Math.abs(ending!.at - 400 * 50_000)).toBeLessThanOrEqual(250_000);
    expect(ending!.tail).toBeGreaterThanOrEqual(S);
    expect(detectEnding(stops)).toBeUndefined();
  });

  it("tells bars of the same chord from bars of another chord", () => {
    const chord = (freqs: number[], seconds: number) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => freqs.reduce((s, f) => s + Math.sin((2 * Math.PI * f * i) / RATE), 0) / freqs.length);
    const C = [261.6, 329.6, 392], A = [220, 261.6, 329.6], F = [174.6, 220, 261.6];
    const x = new Float32Array(8 * RATE);
    [C, A, C, F].forEach((ch, k) => x.set(chord(ch, 2), k * 2 * RATE));
    const g: MusicGrid = { bpm: 120, beats: Array.from({ length: 16 }, (_, i) => i * 500_000), downbeats: [0, 4, 8, 12], energy: Array(16).fill(0.7), confidence: 0.9, duration: 8 * S };
    const f = barFeatures(x, g);
    expect(f).toHaveLength(4);
    expect(barDistance(f[0], f[2])).toBeLessThan(0.02);
    expect(barDistance(f[0], f[3])).toBeGreaterThan(barDistance(f[0], f[2]) + 0.05);
  });

  it("renders a cut on bar lines into a file of exactly the planned length, without a click at the seam", async () => {
    const src = await pulseFile("pulse-40.wav", 40);
    const plan: FitPlan = { mode: "cut", segments: [{ from: 0, to: 10.25 * S }, { from: 29.75 * S, to: 40 * S }], crossfade: 500_000, offset: 0, fadeIn: 300_000, fadeOut: 300_000, length: 20 * S, why: "test" };
    const out = join(DATA_ROOT, "fit", "cut.wav");
    await renderFit(src, plan, out);
    const x = await decodeMono(out);
    expect(Math.abs(x.length / RATE - 20)).toBeLessThan(0.005);
    let jump = 0;
    for (let i = Math.round(9.5 * RATE); i < Math.round(10.5 * RATE); i++) jump = Math.max(jump, Math.abs(x[i]! - x[i - 1]!));
    expect(jump).toBeLessThan(0.25);
  });

  it("reports each step while it prepares a downloaded piece, and keeps it in the AI music library", async () => {
    const src = await pulseFile("download-1.wav", 30);
    const assets: Array<{ id: string; path: string; tags: string[] }> = [];
    const edits: unknown[] = [];
    const services = {
      store: { get: async () => ({ id: "prj_t", assets, tracks: [] }), edit: async (_id: string, ops: unknown[]) => { edits.push(...ops); return { project: { version: 2 } }; } },
      importMedia: async (_id: string, paths: string[]) => {
        const a = { ...(await probe(paths[0]!, "music")), tags: [] as string[] };
        assets.push(a);
        return { assets: [a] };
      },
    } as unknown as Services;
    const steps: Array<[number, string]> = [];
    const r = await importMusicTake(services, "prj_t", src, { label: "全片配乐 · 第 1 版", model: "suno-v6", prompt: "warm piano", credits: 12, author: "user", onProgress: (x, m) => steps.push([x, m]) });
    expect(steps.map(([, m]) => m)).toEqual(IMPORT_STEPS.map((s) => s.message));
    expect(steps.every(([x], k) => k === 0 || x > steps[k - 1]![0])).toBe(true);
    expect(r.assetId).toBe(assets[0]!.id);
    expect(Math.abs(r.seconds - 30)).toBeLessThan(0.1);
    expect(edits).toEqual([expect.objectContaining({ type: "updateAsset", assetId: r.assetId, patch: expect.objectContaining({ tags: expect.arrayContaining(["ai-generated", "AI 音乐"]) }) })]);
    const kept = await listLibrary();
    expect(kept.some((k) => k.note.title === "全片配乐 · 第 1 版" && k.note.model === "suno-v6" && k.note.credits === 12)).toBe(true);
    // a progress callback that throws never stops the work
    await expect(importMusicTake(services, "prj_t", src, { label: "x", model: "suno-v6", prompt: "p", author: "user", onProgress: () => { throw new Error("ui gone"); } })).resolves.toBeDefined();
  });

  it("analyses a steady pulse and fits it to a shorter span as one plain clip", async () => {
    const src = await pulseFile("pulse-60.wav", 60);
    const shape = await analyzeMusic(src);
    expect(shape.grid && Math.abs(shape.grid.bpm - 120) < 2).toBe(true);
    expect(shape.ending).toBeUndefined();
    const project = {
      id: "prj_t", version: 1, assets: [{ id: "ast_m", kind: "audio", name: "pulse.wav", path: src, duration: 60 * S, hasAudio: true, role: "music", tags: [] }],
      tracks: [{ id: "trk_v", kind: "video", name: "画面", muted: false, hidden: false, locked: false, clips: [{ id: "c_v", start: 0, duration: 30 * S, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 }] }],
    } as unknown as Project;
    const services = { store: { get: async () => project } } as unknown as Services;
    const { ops, plan } = await placeMusicOps(services, "prj_t", "ast_m");
    expect(plan.mode).toBe("trim");
    expect(ops).toHaveLength(1);
    const op = ops[0] as { type: string; trackKind: string; clip: { assetId: string; duration: number; start: number } };
    expect(op).toMatchObject({ type: "addClip", trackKind: "music", clip: { assetId: "ast_m", start: 0 } });
    expect(op.clip.duration).toBeLessThanOrEqual(30 * S);
    expect(op.clip.duration).toBeGreaterThan(26 * S);
  });
});

describe("the songs of a music card in the chat", () => {
  const at = "2026-10-30T10:00:00.000Z";
  const song = (id: string, n: number, extra: Record<string, unknown> = {}) => ({ id, n, status: "done", credits: n === 1 ? 12 : 0, assetId: `ast_${id}`, at, music: { seconds: 61.5, bpm: 96.4, vocals: false }, ...extra });
  const card = (item: Record<string, unknown>) => ({
    items: [{ id: "itm_1", kind: "music", label: "全片配乐", status: "approved", place: { start: 0 }, placed: [], results: [], ...item }],
  }) as unknown as Pick<PlanView, "items">;

  it("lists both songs of one request in order, marks the one on the track, and lets the other replace it", () => {
    const groups = musicPicks(card({
      results: [song("t2", 2, { from: "t1" }), song("t1", 1)],
      placed: [{ takeId: "t1", clipId: "c1", start: 0 }, { takeId: "t1", clipId: "c2", start: 30 }],
    }));
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g.songs.map((s) => [s.n, s.on])).toEqual([[1, true], [2, false]]);
    expect(g.songs[0]).toMatchObject({ takeId: "t1", assetId: "ast_t1", duration: 61_500_000, bpm: 96.4, vocals: false });
    expect(g.canUse).toBe(true);
    expect(g.elsewhere).toBe(false);
    // one of them is on the track: 「正在用」 and 「用这首」 say it, no words above
    expect(pickHint(g)).toBe("");
  });

  it("only listens when the card did not say where the music goes and none of it is on the track", () => {
    const g = musicPicks(card({ place: undefined, results: [song("t1", 1), song("t2", 2, { from: "t1" })] }))[0]!;
    expect(g.canUse).toBe(false);
    expect(pickHint(g)).toBe("都在素材里");
  });

  it("knows when the track plays a version from another card", () => {
    const g = musicPicks(card({ results: [song("t1", 3), song("t2", 4, { from: "t1" })], placed: [{ takeId: "t0", clipId: "c1", start: 0 }] }))[0]!;
    expect(g.songs.some((s) => s.on)).toBe(false);
    expect(g.elsewhere).toBe(true);
    expect(pickHint(g)).toBe("时间线上是另一版");
  });

  it("shows nothing for unfinished, failed or declined music, or for pictures", () => {
    expect(musicPicks(card({ results: [{ ...song("t1", 1), status: "running", assetId: undefined }] }))).toEqual([]);
    expect(musicPicks(card({ results: [{ ...song("t1", 1), status: "failed" }] }))).toEqual([]);
    expect(musicPicks(card({ status: "declined" }))).toEqual([]);
    expect(musicPicks(card({ kind: "image", results: [song("t1", 1)] }))).toEqual([]);
    // nothing on the track yet (placing failed, or it was taken off): said in a few words
    expect(pickHint(musicPicks(card({ results: [song("t1", 1)] }))[0]!)).toBe("还没放上时间线");
  });
});
