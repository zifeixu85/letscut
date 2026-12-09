import { existsSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { z } from "zod";
import { PRODUCT } from "../../core/product.ts";
import { lyricsOf, MUSIC_PROMPT_MAX, MusicParams, MusicPlace, voiceProblem } from "../../core/generate/plan.ts";
import { clipEnd, projectDuration, type Asset, type Clip, type Project } from "../../core/model.ts";
import { clearGrid, planFit, type FitPlan } from "../../core/music/fit.ts";
import type { OpInput } from "../../core/ops.ts";
import { timelineSentences } from "../../core/visuals/transcript.ts";
import { soundMix, soundWindows } from "../enhance/sounds.ts";
import { registerMusicKind } from "../generate/kinds.ts";
import type { Services } from "../services.ts";
import type { Author } from "../store.ts";
import { analyzeMusic } from "./analyze.ts";
import { saveToLibrary } from "./library.ts";
import { masterMusic } from "./render.ts";

/**
 * Music as one kind of paid generation: the generation runner
 * (src/server/generate, AI 生图生视频) proposes, gets approval, submits and downloads; these are the music-only steps
 * it calls — the request body, the result files (one task can give two songs), what happens after a download
 * (loudness, a vocal check, beats, the AI music library) and placing / swapping a version on the music track. They
 * are registered with the runner once at load (registerMusicKind, below).
 *
 * A fitted piece is placed as clips of the version's own file (one per segment of the plan, neighbours overlapping
 * by the crossfade on bar lines), never as a rendered copy: every clip then shows the version it came from, so the
 * card, the version strip and「换一版」always find it.
 */

const US = 1_000_000;
/** music clips sit under the voice at this volume unless the card says otherwise (same as the editor's own music) */
export const MUSIC_VOLUME = 0.6;

/** Where to place a piece: the card's MusicPlace, plus how to fit it (the fit_music tool). */
export const Placement = MusicPlace.extend({ fit: z.enum(["auto", "as-is", "trim", "backtime", "cut", "loop"]).optional() });
export type Placement = z.infer<typeof Placement>;

/**
 * Longest music prompt sent (one constant with the card, src/core/generate/plan.ts): the platform takes 1000
 * characters together with the text it makes of bpm and key (protocol v1.14 §4.4e), so a little is left for those.
 */
export { MUSIC_PROMPT_MAX };

/** A prompt cut to MUSIC_PROMPT_MAX at the last comma or space before the limit (the card refuses longer ones already). */
export function fitPrompt(prompt: string): string {
  const p = prompt.trim();
  if (p.length <= MUSIC_PROMPT_MAX) return p;
  const head = p.slice(0, MUSIC_PROMPT_MAX);
  const cut = Math.max(head.lastIndexOf(","), head.lastIndexOf("，"), head.lastIndexOf(" "), head.lastIndexOf("、"));
  return (cut > MUSIC_PROMPT_MAX * 0.6 ? head.slice(0, cut) : head).replace(/[\s,，、]+$/, "");
}

/** The platform request (POST /v1/music/generations) for one approved version. */
export function musicRequestBody(item: { model: string; prompt: string; label: string; music?: MusicParams }, maxCredits: number, clientRef: string): Record<string, unknown> {
  const m = MusicParams.parse(item.music ?? {});
  // a song sings its lyrics; a voice without words is refused by the platform, so it is refused here first
  const problem = voiceProblem(item.label, m);
  if (problem) throw new Error(problem);
  const lyrics = lyricsOf(m);
  const body: Record<string, unknown> = {
    model: item.model, prompt: fitPrompt(item.prompt), instrumental: !lyrics, ...(lyrics ? { lyrics } : {}), title: (m.title ?? item.label).slice(0, 60),
    duration: m.duration, bpm: m.bpm, key: m.key, avoid: m.avoid, max_credits: maxCredits, client_ref: clientRef,
  };
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined && v !== ""));
}

export interface MusicResult { url: string; seconds?: number; title?: string }

/** The songs of a finished music task (`audios`), in order. */
export function musicResultUrls(task: { audios?: unknown }): MusicResult[] {
  const list = Array.isArray(task.audios) ? task.audios : [];
  return list.flatMap((a): MusicResult[] => {
    if (!a || typeof a !== "object" || typeof (a as { url?: unknown }).url !== "string") return [];
    const x = a as { url: string; seconds?: unknown; title?: unknown };
    return [{ url: x.url, ...(typeof x.seconds === "number" ? { seconds: x.seconds } : {}), ...(typeof x.title === "string" ? { title: x.title } : {}) }];
  });
}

/** Whether a piece has singing or talking in it, from this Mac's sound classifier (null when it cannot tell). */
export async function hasVocals(path: string): Promise<boolean | null> {
  const windows = await soundWindows(path).catch(() => null);
  if (!windows?.length) return null;
  const mix = soundMix(windows, 0, Infinity, 0.3);
  return (mix.singing ?? 0) + (mix.speech ?? 0) >= 0.15;
}

/** Steps after a music download, with how far along each one starts (0–1 of this piece's processing). */
export const IMPORT_STEPS = [
  { at: 0, message: "统一响度" },
  { at: 0.35, message: "导入项目" },
  { at: 0.5, message: "测节拍、查人声" },
  { at: 0.9, message: "存进 AI 音乐库" },
] as const;

/**
 * After a version downloads: a loudness-normalized copy goes into the project as music (tagged ai-generated and AI 音乐,
 * with where it came from), checked for vocals and beats, and the downloaded file is kept in the AI music library.
 * `onProgress` hears each step (0–1 of this piece), for the job's progress line in the task list.
 */
export async function importMusicTake(services: Services, projectId: string, file: string, meta: { label: string; model: string; prompt: string; credits?: number; author: Author; turnId?: string; commercial?: boolean | null; onProgress?: (fraction: number, message: string) => void }): Promise<{ assetId: string; vocals: boolean | null; bpm?: number; seconds: number; warning?: string }> {
  const step = (k: number) => { try { meta.onProgress?.(IMPORT_STEPS[k]!.at, IMPORT_STEPS[k]!.message); } catch { /* a progress line never stops the work */ } };
  const mastered = join(dirname(file), `${basename(file, extname(file))}-master.wav`);
  step(0);
  if (!existsSync(mastered)) await masterMusic(file, mastered);
  step(1);
  const p = await services.store.get(projectId);
  const asset = p.assets.find((a) => a.path === mastered)
    ?? (await services.importMedia(projectId, [mastered], { place: false, role: "music", transcribe: false, author: meta.author, keepCanvas: true })).assets[0];
  if (!asset) throw new Error("生成的音乐没能导入项目");
  step(2);
  const [shape, vocals] = await Promise.all([analyzeMusic(mastered), hasVocals(mastered)]);
  const bpm = shape.grid && clearGrid(shape.grid) ? Math.round(shape.grid.bpm) : undefined;
  const date = new Date().toISOString();
  const tags = [...new Set([...asset.tags, "ai-generated", "AI 音乐", ...(vocals ? ["有人声"] : [])])];
  const ops: OpInput[] = [{ type: "updateAsset", assetId: asset.id, patch: { name: `${meta.label}.wav`, tags, credit: `AI 生成 · ${meta.model} · ${PRODUCT.platform.nameZh} · ${date.slice(0, 10)}` } }];
  await services.store.edit(projectId, ops, { author: meta.author, label: `AI 音乐：${meta.label}`, turnId: meta.turnId });
  step(3);
  // never throws: the piece was paid for and is in the project; a failure is said and tried again later (library.ts)
  const kept = await saveToLibrary(file, {
    title: meta.label, prompt: meta.prompt, model: meta.model, seconds: Math.round(shape.duration / 1e5) / 10, bpm, vocals,
    credits: meta.credits, license: { commercial: meta.commercial ?? null }, source: PRODUCT.platform.nameZh, projectId, createdAt: date,
  }, asset.id.slice(-8));
  if (kept.warning) { try { meta.onProgress?.(0.95, kept.warning); } catch { /* a progress line never stops the work */ } }
  return { assetId: asset.id, vocals, bpm, seconds: shape.duration / US, ...(kept.warning ? { warning: kept.warning } : {}) };
}

/** Where the music should finish inside a span: just after the last sentence, when that falls inside it. */
export function landAfterSpeech(p: Project, start: number, end: number, gap = 300_000): number | undefined {
  const last = timelineSentences(p).filter((s) => s.end > start && s.end < end).at(-1);
  return last ? Math.min(end - start, last.end - start + gap) : undefined;
}

/** The span and volume of music clips already on the timeline (to put another version in their place). */
export function spanOf(clips: Clip[], programEnd: number): { start: number; end: number; volume: number } {
  const start = Math.min(...clips.map((c) => c.start));
  const end = Math.max(...clips.map(clipEnd));
  const first = [...clips].sort((a, b) => a.start - b.start)[0];
  // music that ran to (about) the end of the edit keeps running to it
  return { start, end: programEnd - end <= 3 * US && programEnd > end ? programEnd : end, volume: first?.volume ?? MUSIC_VOLUME };
}

/**
 * The clips that play a plan from `assetId`: one per segment, each from its in-point, neighbours overlapping by the
 * crossfade (the timeline puts an overlapping clip on another music track), the plan's own fades at the outer edges.
 */
export function planClips(assetId: string, plan: FitPlan, spanStart: number, volume: number): OpInput[] {
  const ops: OpInput[] = [];
  const r = Math.round;
  const end = r(spanStart + plan.offset + plan.length);
  let at = r(spanStart + plan.offset);
  plan.segments.forEach((s, k) => {
    const last = k === plan.segments.length - 1;
    const from = r(s.from), to = r(s.to);
    const duration = Math.min(to - from, end - at);
    if (duration <= 0) return;
    ops.push({ type: "addClip", trackKind: "music", clip: {
      assetId, start: at, in: from, duration, volume,
      fadeIn: r(k === 0 ? plan.fadeIn : plan.crossfade),
      fadeOut: r(last || at + duration >= end ? plan.fadeOut : plan.crossfade),
      label: "AI 配乐",
    } });
    at += to - from - r(plan.crossfade);
  });
  return ops;
}

/** Plan `asset` over [start, end) of `p` and the clips that put it there. */
async function fitOps(p: Project, asset: Asset, start: number, end: number, volume: number, opts: Pick<Placement, "ending" | "fit">): Promise<{ ops: OpInput[]; plan: FitPlan }> {
  if (!(end > start)) throw new Error("要铺音乐的范围是空的");
  const shape = await analyzeMusic(asset.path);
  const land = opts.ending === "speech" ? landAfterSpeech(p, start, end) : undefined;
  const plan = planFit({ ...shape, duration: Math.min(shape.duration, asset.duration || shape.duration) }, { length: end - start, land, mode: opts.fit ?? "auto" });
  return { ops: planClips(asset.id, plan, start, volume), plan };
}

/** Ops that put a music asset on the music track, fitted to the span the card (or the AI) asked for. */
export async function placeMusicOps(services: Services, projectId: string, assetId: string, place: Placement = {}): Promise<{ ops: OpInput[]; plan: FitPlan }> {
  const p = await services.store.get(projectId);
  const asset = p.assets.find((a) => a.id === assetId);
  if (!asset) throw new Error("找不到这首音乐");
  const at = Placement.parse(place);
  const start = Math.round((at.start ?? 0) * US);
  const end = at.end !== undefined ? Math.round(at.end * US) : projectDuration(p) || start + asset.duration;
  return fitOps(p, asset, start, end, at.volume ?? MUSIC_VOLUME, at);
}

/**
 * Ops that put another version where these music clips are: same start and volume, the length fitted again (two
 * songs are never equally long). One undoable change together with the removal of the old clips.
 */
export async function swapMusicOps(services: Services, projectId: string, clipIds: string[], toAssetId: string, opts: Pick<Placement, "ending" | "fit"> = {}): Promise<{ ops: OpInput[]; plan: FitPlan }> {
  const p = await services.store.get(projectId);
  const clips = p.tracks.filter((t) => t.kind === "music").flatMap((t) => t.clips).filter((c) => clipIds.includes(c.id));
  if (!clips.length) throw new Error("找不到要换的音乐片段");
  const asset = p.assets.find((a) => a.id === toAssetId);
  if (!asset) throw new Error("找不到这一版音乐");
  const span = spanOf(clips, projectDuration(p));
  const fit = await fitOps(p, asset, span.start, span.end, span.volume, opts);
  return { ops: [{ type: "removeClips", clipIds: clips.map((c) => c.id) }, ...fit.ops], plan: fit.plan };
}

registerMusicKind({
  requestBody: musicRequestBody,
  resultUrls: musicResultUrls,
  importTake: importMusicTake,
  // {ops, plan}: the card shows plan.why under the version
  placeOps: placeMusicOps,
  swapOps: (services, projectId, clipIds, toAssetId) => swapMusicOps(services, projectId, clipIds, toAssetId),
});
