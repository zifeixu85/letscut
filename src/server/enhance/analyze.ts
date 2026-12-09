import { z } from "zod";
import { originalOf } from "../../core/derived.ts";
import type { Asset } from "../../core/model.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import type { Services } from "../services.ts";
import { registerTool } from "../tools.ts";
import { SOUND_NAMES, soundEvents, soundMix, soundWindows, type SoundEvent } from "./sounds.ts";
import { vision, visionCapabilities } from "./vision.ts";

/**
 * A quick look at footage before editing it: how loud and how noisy the voice is, what can be heard (speech, music,
 * applause…), where the shots change and how big the speaker is. Everything runs on this Mac in seconds and comes
 * back with plain suggestions the AI can act on (enhance, focus, captions…).
 */

interface Loudness { lufs: number; peak: number; range: number; noiseFloor: number | null }
interface Sound { label: string; name: string; share: number }
interface FaceInfo { seen: number; height: number; center: { x: number; y: number } | null }

const sec = (us: number) => (us / 1e6).toFixed(3);

async function loudness(a: Asset, start: number, end: number): Promise<Loudness | null> {
  if (!a.hasAudio) return null;
  const r = await run(FFMPEG, ["-hide_banner", "-nostats", "-ss", sec(start), "-t", sec(end - start), "-i", a.path, "-vn", "-af", "astats=metadata=0,loudnorm=print_format=json", "-f", "null", "-"], { check: false, nice: true });
  const json = /\{[^{}]*"input_i"[^{}]*\}/.exec(r.stderr);
  if (!json) return null;
  const j = JSON.parse(json[0]) as Record<string, string>;
  // astats prints per channel, then "Overall"; the quietest 50 ms window is a fair noise-floor estimate
  const overall = r.stderr.slice(r.stderr.lastIndexOf("Overall"));
  const trough = /RMS trough dB:\s*(-?[\d.]+|-inf)/.exec(overall)?.[1];
  return {
    lufs: Number(j.input_i), peak: Number(j.input_tp), range: Number(j.input_lra),
    noiseFloor: trough && trough !== "-inf" ? Math.round(Number(trough)) : null,
  };
}

async function shots(a: Asset, start: number, end: number): Promise<number[]> {
  if (a.kind !== "video") return [];
  const r = await run(FFMPEG, ["-hide_banner", "-nostats", "-ss", sec(start), "-t", sec(end - start), "-i", a.path, "-an", "-vf", "scale=320:-2,scdet=threshold=12", "-f", "null", "-"], { check: false, nice: true });
  return [...r.stderr.matchAll(/lavfi\.scd\.time:\s*([\d.]+)/g)].map((m) => Math.round((Number(m[1]) + start / 1e6) * 100) / 100);
}

async function sounds(a: Asset, start: number, end: number): Promise<{ mix: Sound[]; events: SoundEvent[] }> {
  const windows = a.hasAudio ? await soundWindows(a.path) : null;
  if (!windows) return { mix: [], events: [] };
  const mix = Object.entries(soundMix(windows, start / 1e6, end / 1e6)).slice(0, 6).map(([label, share]) => ({ label, name: SOUND_NAMES[label] ?? label, share }));
  return { mix, events: soundEvents(windows, { from: start / 1e6, to: end / 1e6 }).slice(0, 40) };
}

async function faces(a: Asset, start: number, end: number): Promise<FaceInfo | null> {
  if (a.kind !== "video" || !(await visionCapabilities())?.faces) return null;
  const step = Math.max(1, (end - start) / 1e6 / 24);
  const out = await vision<{ samples: { t: number; faces: { box: [number, number, number, number] }[] }[] }>(["faces", "--in", a.path, "--start", sec(start), "--end", sec(end), "--step", step.toFixed(2)]);
  const main = out.samples.flatMap((x) => x.faces.sort((p, q) => q.box[3] - p.box[3]).slice(0, 1));
  if (!main.length) return { seen: 0, height: 0, center: null };
  const avg = (f: (b: [number, number, number, number]) => number) => main.reduce((t, x) => t + f(x.box), 0) / main.length;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return { seen: r2(main.length / out.samples.length), height: r2(avg((b) => b[3])), center: { x: r2(avg((b) => b[0] + b[2] / 2)), y: r2(avg((b) => b[1] + b[3] / 2)) } };
}

function suggest(l: Loudness | null, s: Sound[], f: FaceInfo | null, cuts: number[], seconds: number): string[] {
  const out: string[] = [];
  if (l) {
    if (l.noiseFloor !== null && l.noiseFloor > -55) out.push(`底噪偏高（约 ${l.noiseFloor} dB）：enhance effect=voice，denoise ${l.noiseFloor > -45 ? "0.7" : "0.5"}`);
    if (Math.abs(l.lufs + 16) > 3) out.push(`响度 ${l.lufs} LUFS，平台标准约 -16：enhance effect=voice（level 开）`);
    if (l.peak > -0.5) out.push("峰值接近削波：enhance effect=voice 会压住峰值");
  }
  const speech = s.find((x) => x.label === "speech")?.share ?? 0;
  const music = s.find((x) => x.label === "music")?.share ?? 0;
  if (speech > 0.3 && music > 0.2) out.push("人声下面一直有音乐：配新 BGM 前先确认原音乐要不要保留");
  if (f && f.seen > 0.6 && f.height < 0.2) {
    const c = f.center;
    const corner = c && (c.x > 0.75 || c.x < 0.25) && (c.y < 0.3 || c.y > 0.7);
    out.push(corner
      ? `录屏加角落人像（脸高约 ${Math.round(f.height * 100)}%）：竖屏可以上下分屏（屏幕 + 放大的人像），或 background mode=remove 把人抠出来叠在画面上`
      : `说话人在画面里偏小（脸高约 ${Math.round(f.height * 100)}%）：竖屏可以用 focus 跟随人脸裁切`);
  }
  if (f && f.seen > 0.6 && f.height >= 0.2) out.push("说话人清楚：适合 background（去背景叠到幻灯片/虚化/纯色）");
  if (cuts.length === 0 && seconds > 60 && speech > 0.5) out.push("一镜到底的长口播：靠 transcript 剪口误、停顿，再加字幕和 B-roll 提节奏");
  return out;
}

export async function analyzeMedia(services: Services, projectId: string, input: { assetId?: string; clipId?: string; start?: number; end?: number }) {
  const p = await services.store.get(projectId);
  const clip = input.clipId ? p.tracks.flatMap((t) => t.clips).find((c) => c.id === input.clipId) : undefined;
  const picked = p.assets.find((a) => a.id === (input.assetId ?? clip?.assetId));
  if (!picked) throw new Error("找不到这个素材或片段");
  const a = originalOf(p, picked);
  const off = picked.derivedFrom?.offset ?? 0;
  const start = input.start !== undefined ? input.start * 1e6 : clip ? clip.in + off : 0;
  const end = Math.min(a.duration, input.end !== undefined ? input.end * 1e6 : clip ? clip.in + off + clip.duration * clip.speed : a.duration);
  if (end <= start) throw new Error("时间范围不对");
  const [l, heard, f, cuts] = await Promise.all([loudness(a, start, end), sounds(a, start, end), faces(a, start, end), shots(a, start, end)]);
  const s = heard.mix;
  return {
    asset: { id: picked.id, name: picked.name, effects: picked.derivedFrom?.effects.map((e) => e.id) ?? [] },
    range: { start: start / 1e6, end: end / 1e6 },
    loudness: l, sounds: s, soundEvents: heard.events, faces: f, shotChanges: cuts,
    suggestions: suggest(l, s, f, cuts, (end - start) / 1e6),
  };
}

registerTool({
  name: "analyze_media",
  title: "分析素材",
  description: "Look at footage on this Mac before editing (seconds, no upload): loudness (LUFS, peak, noise floor dB), what is heard (speech/music/laughter… with share), shot changes (seconds in the source), how big and where the main face is, plus suggestions (e.g. enhance voice, focus crop, background). Give clipId (that clip's used part) or assetId (+ start/end seconds in the source, default whole file).",
  input: z.object({ projectId: z.string(), clipId: z.string().optional(), assetId: z.string().optional(), start: z.number().min(0).optional(), end: z.number().positive().optional() }),
  handler: async (ctx, i) => analyzeMedia(ctx.services, i.projectId, i),
});

registerTool({
  name: "find_sounds",
  title: "找声音",
  description: `Where things can be heard on the timeline (on this Mac, cached per file): runs of sound classes as timeline times (seconds), e.g. laughter / applause / cheering for highlights and reaction sound effects, music to know where the footage already has a song, speech, singing. labels default to reactions (${["laughter", "applause", "cheering", "clapping", "gasp", "screaming", "whistling"].join(", ")}); other useful ones: speech, music, singing, crowd, silence, typing, dog_bark, car_horn. Times follow cuts and speed changes.`,
  input: z.object({ projectId: z.string(), labels: z.array(z.string()).max(20).optional(), minConfidence: z.number().min(0.1).max(1).default(0.5) }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const out: Array<{ clipId: string; label: string; name: string; start: number; end: number; confidence: number }> = [];
    for (const t of p.tracks.filter((x) => ["video", "overlay", "voice", "music", "sfx"].includes(x.kind) && !x.muted)) {
      for (const c of t.clips) {
        const picked = c.assetId ? p.assets.find((a) => a.id === c.assetId) : undefined;
        if (!picked?.hasAudio) continue;
        const a = originalOf(p, picked);
        const off = picked.derivedFrom?.offset ?? 0;
        const from = (c.in + off) / 1e6, to = (c.in + off + c.duration * c.speed) / 1e6;
        const windows = await soundWindows(a.path);
        if (!windows) continue;
        for (const e of soundEvents(windows, { labels: i.labels, minConfidence: i.minConfidence, from, to })) {
          const tl = (src: number) => Math.round(((c.start + ((src * 1e6 - c.in - off) / c.speed)) / 1e6) * 100) / 100;
          out.push({ clipId: c.id, label: e.label, name: e.name, start: tl(e.start), end: tl(e.end), confidence: e.confidence });
        }
      }
    }
    return { events: out.sort((x, y) => x.start - y.start).slice(0, 200), note: out.length > 200 ? `共 ${out.length} 处，只列出前 200 处` : undefined };
  },
});
