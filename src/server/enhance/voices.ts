import { z } from "zod";
import { originalOf } from "../../core/derived.ts";
import type { Asset, Project } from "../../core/model.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import type { Services } from "../services.ts";
import { TOOL_WAIT_MS } from "../services.ts";
import { registerTool, type ToolContext } from "../tools.ts";
import type { TaskPart } from "../../core/tasks.ts";
import { enhance, VoiceParams } from "./index.ts";
import { startMatchVoices } from "./tasks.ts";

/**
 * Make the voices of several recordings sound alike (two microphones, two rooms, a pickup recorded later): measure
 * each recording's tone in three bands on its speech only, correct every one towards the reference (the recording
 * used most, or the one named), and put them all through the same voice chain (denoise, clarity, -16 LUFS).
 */

interface Tone { low: number; mid: number; high: number }
// steep (4-pole) bands well apart, so one band's energy does not leak into the next
const band = (lo: number, hi: number) => `highpass=f=${lo},highpass=f=${lo},lowpass=f=${hi},lowpass=f=${hi}`;
const BANDS: Record<keyof Tone, string> = { low: band(100, 220), mid: band(500, 2000), high: band(3500, 7500) };
const rmsOf = (stderr: string) => Number(/RMS level dB:\s*(-?[\d.]+)/.exec(stderr.slice(stderr.lastIndexOf("Overall")))?.[1] ?? NaN);

/** Band levels (dB RMS) of the speech in [from, to) seconds of a file; silences are left out. */
export async function speechTone(path: string, from: number, to: number): Promise<Tone | null> {
  const span = ["-hide_banner", "-nostats", "-ss", from.toFixed(3), "-t", (to - from).toFixed(3), "-i", path, "-vn"];
  // pauses are what is 18 dB below the recording's own level (quiet and loud recordings alike)
  const level = rmsOf((await run(FFMPEG, [...span, "-af", "aformat=channel_layouts=mono,astats=metadata=0", "-f", "null", "-"], { check: false, nice: true })).stderr);
  if (!Number.isFinite(level)) return null;
  const out: Partial<Tone> = {};
  for (const [name, filter] of Object.entries(BANDS) as Array<[keyof Tone, string]>) {
    const r = await run(FFMPEG, [...span, "-af", `aformat=channel_layouts=mono,silenceremove=stop_periods=-1:stop_duration=0.3:stop_threshold=${(level - 18).toFixed(1)}dB,${filter},astats=metadata=0`, "-f", "null", "-"], { check: false, nice: true });
    const v = rmsOf(r.stderr);
    if (!Number.isFinite(v)) return null;
    out[name] = v;
  }
  return out as Tone;
}

/** Speech recordings on the timeline: each original once, with the part the clips use and the seconds used. */
function speechSources(p: Project) {
  const by = new Map<string, { asset: Asset; clipId: string; from: number; to: number; used: number; camera: boolean }>();
  for (const t of p.tracks.filter((x) => (x.kind === "video" || x.kind === "voice") && !x.muted)) {
    for (const c of t.clips) {
      const picked = c.assetId ? p.assets.find((a) => a.id === c.assetId) : undefined;
      if (!picked?.hasAudio || c.volume === 0) continue;
      const a = originalOf(p, picked);
      if (a.role === "music" || a.role === "sfx") continue;
      const off = picked.derivedFrom?.offset ?? 0;
      const from = (c.in + off) / 1e6, to = (c.in + off + c.duration * c.speed) / 1e6;
      const cur = by.get(a.id);
      if (cur) Object.assign(cur, { from: Math.min(cur.from, from), to: Math.max(cur.to, to), used: cur.used + (to - from) });
      else by.set(a.id, { asset: a, clipId: c.id, from, to, used: to - from, camera: t.kind === "video" });
    }
  }
  return [...by.values()];
}

export async function matchVoices(services: Services, projectId: string, input: { referenceClipId?: string; denoise?: number; strength: number }, meta: Pick<ToolContext, "author" | "turnId">, report: (x: number, msg?: string) => void, parted: (parts: TaskPart[]) => void = () => {}) {
  const p = await services.store.get(projectId);
  const sources = speechSources(p);
  if (sources.length === 0) throw new Error("时间线上没有带人声的视频或配音");
  report(0.02, "正在听每段的音色");
  const tones = [];
  for (const [i, s] of sources.entries()) {
    tones.push({ ...s, tone: await speechTone(s.asset.path, s.from, s.to) });
    report(0.02 + (0.18 * (i + 1)) / sources.length, `正在听每段的音色 ${i + 1}/${sources.length}`);
  }
  const refClip = input.referenceClipId ? p.tracks.flatMap((t) => t.clips).find((c) => c.id === input.referenceClipId) : undefined;
  const refAsset = refClip?.assetId ? originalOf(p, p.assets.find((a) => a.id === refClip.assetId)!) : undefined;
  const measured = tones.filter((t) => t.tone);
  // the reference: the one named, else the camera recording used most (a voiceover only when there is no camera sound)
  const ref = measured.find((t) => t.asset.id === refAsset?.id) ?? [...measured].sort((a, b) => Number(b.camera) - Number(a.camera) || b.used - a.used)[0];
  if (!ref?.tone) throw new Error("没听出人声（可能都是静音或音乐）");
  const clamp = (v: number) => Math.round(Math.max(-6, Math.min(6, v * input.strength)) * 10) / 10;
  const results = [];
  // one part per recording, kept with the task: cut off halfway, it says how many already sound alike
  const parts: TaskPart[] = tones.map((s) => ({ id: s.clipId, label: s.asset.name, status: "queued", progress: null }));
  const mark = (k: number, status: TaskPart["status"]) => { parts[k] = { ...parts[k]!, status }; parted(parts.map((x) => ({ ...x }))); };
  parted(parts.map((x) => ({ ...x })));
  for (const [i, s] of tones.entries()) {
    mark(i, "running");
    const rel = (t: Tone) => ({ low: t.low - t.mid, high: t.high - t.mid });
    const eq = s.tone && s !== ref ? { low: clamp(rel(ref.tone).low - rel(s.tone).low), mid: 0, high: clamp(rel(ref.tone).high - rel(s.tone).high) } : { low: 0, mid: 0, high: 0 };
    // keep a recording's existing voice settings (its denoise strength), change only the tone
    const current = p.assets.find((a) => a.derivedFrom?.assetId === s.asset.id)?.derivedFrom?.effects.find((e) => e.id === "voice");
    const params = { ...VoiceParams.parse(current?.params ?? {}), ...(input.denoise !== undefined ? { denoise: input.denoise } : {}), eq };
    await enhance(services, projectId, { clipId: s.clipId, effect: "voice", params }, meta, (x, msg) => report(0.2 + (0.8 * (i + x)) / tones.length, `${s.asset.name}：${msg ?? ""}`));
    results.push({ name: s.asset.name, reference: s === ref, eq, measured: s.tone ? { lowVsMid: Math.round((s.tone.low - s.tone.mid) * 10) / 10, highVsMid: Math.round((s.tone.high - s.tone.mid) * 10) / 10 } : null });
    mark(i, "done");
  }
  return { reference: ref.asset.name, recordings: results };
}

registerTool({
  name: "match_voices",
  title: "统一人声",
  description: "Make every speech recording on the timeline sound alike (on this Mac, free): measures each recording's tone (low / high vs mid, speech only), corrects the others towards the reference (the recording used most, or referenceClipId) with up to ±6 dB EQ, and puts all of them through the same voice cleanup (denoise, clarity, -16 LUFS). Use when a video mixes microphones, rooms or recording days, or a pickup line sounds different. strength 0–1 (default 0.8) scales the correction. Runs in the background (status running → wait_job).",
  input: z.object({ projectId: z.string(), referenceClipId: z.string().optional(), denoise: z.number().min(0).max(1).optional(), strength: z.number().min(0).max(1).default(0.8) }),
  mutates: true,
  handler: async (ctx, i) => {
    const job = startMatchVoices(ctx.services, { projectId: i.projectId, referenceClipId: i.referenceClipId, denoise: i.denoise, strength: i.strength }, { author: ctx.author, turnId: ctx.turnId });
    const done = await ctx.services.jobs.settle(job.id, TOOL_WAIT_MS);
    if (done.status === "error") throw new Error(done.message ?? "处理失败");
    return done;
  },
});
