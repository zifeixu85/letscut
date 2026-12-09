import { nanoid } from "nanoid";
import { US, clipEnd, type Asset, type AssetVisual, type Clip, type Project, type Track } from "../model.ts";
import type { OpInput } from "../ops.ts";
import { BG_FPS, DARK_SWITCH, HUD_FPS, LEVEL_HISTORY, type BgParams, type HudParams } from "./layers.ts";
import type { ChapterInfo } from "./params.ts";
import { fieldnotesTemplate, isDarkScene, sceneType } from "./templates.ts";

/**
 * A 「现场手记」 project keeps its shots on one track and derives everything global from the timeline:
 *
 * - 章节 (hidden text track): one text clip per chapter, "01｜标题｜副标题". Renaming or moving a clip there
 *   renames or moves the chapter everywhere (chapter label, progress bar, table of contents).
 * - 画面 (overlay): the scenes. Each scene is rebuilt to fit its clip (a trimmed shot enters again at its new
 *   start); shots marked `hold` continue the previous one, and the camera push runs across them.
 * - 背景·声纹 / 颗粒 / 章节·进度: generated clips (see layers.ts), regenerated here whenever the timeline changes.
 *
 * `syncOps` compares what the timeline implies with what is there and returns the ops that bring the
 * generated parts up to date (none when nothing changed), so it can run after every edit.
 */

export const TRACKS = {
  chapters: "trk_fn_chapters",
  hud: "trk_fn_hud",
  scenes: "trk_fn_scenes",
  grain: "trk_fn_grain",
  bg: "trk_fn_bg",
} as const;

/** Longest graphic rendered in one piece: 15 s at 30 fps (450 frames); longer shots are split, continuing. */
export const MAX_GRAPHIC_SECONDS = 15;
/** The progress bar is drawn at 2 fps, so its pieces can be longer for the same number of frames. */
export const MAX_HUD_SECONDS = 120;
export const STYLE_TAG = "现场手记";

const FRAME = Math.round(US / 30);
/** ids are chosen here, not by applyOps: the same ops are applied once to plan and once for real */
const clipId = () => `clp_fn_${nanoid(8)}`;
const ms = (x: number) => Math.round(x * 1000) / 1000;
const sec = (us: number) => us / US;

export interface Chapter extends ChapterInfo { end: number }

/** "01｜标题｜副标题" (also accepts "01 标题 / 副标题"). */
export function parseChapterText(text: string, index: number): Omit<ChapterInfo, "start"> {
  const parts = text.includes("｜") ? text.split("｜") : text.split(/\s+\/\s+/);
  let [head = "", ...rest] = parts.map((s) => s.trim());
  let no = "";
  const m = /^(\d{1,3})(?:\s+(.+))?$/.exec(head);
  if (m) { no = m[1]!.padStart(2, "0"); head = m[2] ?? ""; }
  if (!head && rest.length) head = rest.shift()!;
  return { no: no || String(index + 1).padStart(2, "0"), title: head.slice(0, 30), sub: rest.join("｜").slice(0, 60) };
}

export const chapterText = (c: Pick<ChapterInfo, "no" | "title" | "sub">) => [c.no, c.title, c.sub].filter(Boolean).join("｜");

const trackOf = (p: Project, id: string): Track | undefined => p.tracks.find((t) => t.id === id);
export const isFieldnotesProject = (p: Project) => Boolean(trackOf(p, TRACKS.scenes));

/** Where the content ends: everything but the generated layers. */
export function contentEnd(p: Project): number {
  let end = 0;
  for (const t of p.tracks) {
    if (t.id === TRACKS.bg || t.id === TRACKS.hud || t.id === TRACKS.grain || t.id === TRACKS.chapters) continue;
    for (const c of t.clips) end = Math.max(end, clipEnd(c));
  }
  return end;
}

export function chaptersOf(p: Project): Chapter[] {
  const clips = [...(trackOf(p, TRACKS.chapters)?.clips ?? [])].filter((c) => c.text?.trim()).sort((a, b) => a.start - b.start);
  const end = sec(contentEnd(p));
  return clips.map((c, i) => ({ ...parseChapterText(c.text!, i), start: ms(sec(c.start)), end: ms(i + 1 < clips.length ? sec(clips[i + 1]!.start) : end) }));
}

interface SceneHit { clip: Clip; asset: Asset; visual: AssetVisual; dark: boolean }

export function scenesOf(p: Project): SceneHit[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const out: SceneHit[] = [];
  for (const c of trackOf(p, TRACKS.scenes)?.clips ?? []) {
    const a = c.assetId ? assets.get(c.assetId) : undefined;
    if (!a?.visual || !sceneType(a.visual.template)) continue;
    out.push({ clip: c, asset: a, visual: a.visual, dark: isDarkScene(a.visual.template) });
  }
  return out.sort((x, y) => x.clip.start - y.clip.start);
}

/** What a generated or rebuilt graphic should be. */
export interface GraphicSpec { template: string; params: Record<string, unknown>; seconds: number; fps: number; label: string }

/** Turns a spec into a project asset (HTML built, content-addressed id and render path): supplied by the server. */
export type AssetFor = (spec: GraphicSpec) => Asset;

/** Voice level 0–100 at `count` times 1/30 s apart, starting at `from` seconds of the timeline (may be negative). */
export type LevelFn = (from: number, count: number) => number[];

export interface SyncContext {
  assetFor: AssetFor;
  level: LevelFn;
  /** the still grain image for this canvas (one clip over the whole video); without it the grain track stays as is */
  grain?: () => Asset;
  /** brand line and voiceprint label when the project has no generated layers yet */
  defaults?: { brand?: string; orb?: BgParams["orb"] };
}

/** A clip already shows `s` when it plays, from its start, the asset `s` builds to (assets are content-addressed:
 * the id changes with the params, the length and the template code itself). */
const sameSpec = (a: Asset, c: Clip, s: GraphicSpec, ctx: SyncContext) => c.in === 0 && a.id === ctx.assetFor(s).id;

/** Scene params that follow the timeline: camera sequence, chapters, length. */
function derivedSceneParams(h: SceneHit, cam: { at: number; of: number }, chapters: Chapter[], total: number): Record<string, unknown> {
  const params: Record<string, unknown> = { ...h.visual.params, cam: { at: ms(cam.at), of: ms(cam.of) } };
  const type = sceneType(h.visual.template);
  if (type === "toc") Object.assign(params, { chapters: chapters.map(({ end: _e, ...c }) => c), total: ms(total) });
  if (type === "chapter") params.parts = chapters.map((c) => c.no);
  return params;
}

const labelOf = (template: string, params: Record<string, unknown>) => {
  const name = fieldnotesTemplate(template)?.name.replace(/^现场手记·/, "") ?? template;
  const p = params as { title?: string | string[]; text?: string; lines?: string[]; en?: string; center?: string };
  const what = (Array.isArray(p.title) ? p.title.join("") : p.title) || p.text || p.lines?.join("") || p.en || p.center || "";
  return `${name}${what ? `：${String(what).replace(/\[\[|\]\]/g, "")}` : ""}`.slice(0, 40);
};

/** Scene clips rebuilt to fit their clip, with derived params; long ones split into continuing pieces. */
function sceneOps(p: Project, ctx: SyncContext, chapters: Chapter[], total: number, add: (a: Asset) => void): OpInput[] {
  const ops: OpInput[] = [];
  const hits = scenesOf(p);
  let seqStart = 0;
  const seqOf: number[] = [];
  // camera sequences: a held shot that starts where the previous one ends continues it
  hits.forEach((h, i) => {
    const prev = hits[i - 1];
    const cont = Boolean(prev && h.visual.params.hold && Math.abs(h.clip.start - clipEnd(prev.clip)) <= FRAME);
    if (!cont) seqStart = i;
    seqOf[i] = seqStart;
  });
  hits.forEach((h, i) => {
    const first = hits[seqOf[i]!]!;
    let last = i;
    while (last + 1 < hits.length && seqOf[last + 1] === seqOf[i]) last++;
    const of = sec(clipEnd(hits[last]!.clip) - first.clip.start);
    const at = sec(h.clip.start - first.clip.start);
    const params = derivedSceneParams(h, { at, of }, chapters, total);
    const seconds = ms(sec(h.clip.duration));
    const pieces = Math.max(1, Math.ceil(seconds / MAX_GRAPHIC_SECONDS - 1e-6));
    const len = h.clip.duration / pieces;
    for (let k = 0; k < pieces; k++) {
      const start = Math.round(h.clip.start + k * len);
      const duration = Math.round(h.clip.start + (k + 1) * len) - start;
      const pp = k === 0 ? params : { ...params, hold: true, phase: ms(Number(params.phase ?? 0) + sec(start - h.clip.start)), cam: { at: ms(at + sec(start - h.clip.start)), of: ms(of) } };
      const spec: GraphicSpec = { template: h.visual.template, params: pp, seconds: ms(sec(duration)), fps: 30, label: h.clip.label ?? labelOf(h.visual.template, pp) };
      if (k === 0 && pieces === 1 && sameSpec(h.asset, h.clip, spec, ctx)) continue;
      const asset = ctx.assetFor(spec);
      add(asset);
      if (k === 0) ops.push({ type: "updateClip", clipId: h.clip.id, patch: { assetId: asset.id, in: 0, duration, speed: 1 } });
      else ops.push({ type: "addClip", trackId: TRACKS.scenes, clip: { id: clipId(), assetId: asset.id, start, duration, label: spec.label } });
    }
  });
  return ops;
}

/** Darkness (0/1) of the scene showing at time `us`, and of the one before it. */
function darkAt(hits: SceneHit[], us: number): { now: number; prev: number; sceneStart: number | null } {
  let k = -1;
  for (let i = 0; i < hits.length; i++) if (hits[i]!.clip.start <= us) k = i;
  if (k < 0) return { now: hits[0]?.dark ? 1 : 0, prev: hits[0]?.dark ? 1 : 0, sceneStart: null };
  const now = hits[k]!.dark ? 1 : 0;
  return { now, prev: k > 0 ? (hits[k - 1]!.dark ? 1 : 0) : now, sceneStart: hits[k]!.clip.start };
}

/** Cut [a, b) into equal pieces no longer than `max` µs. */
function pieces(a: number, b: number, max: number): Array<[number, number]> {
  const n = Math.max(1, Math.ceil((b - a) / max - 1e-9));
  return Array.from({ length: n }, (_, k) => [Math.round(a + ((b - a) * k) / n), Math.round(a + ((b - a) * (k + 1)) / n)]);
}

/** Sorted cut points in [0, end], none closer than a frame, always ending exactly at `end`. */
function cutPoints(xs: number[], end: number): number[] {
  const sorted = [...new Set(xs.map((x) => Math.round(x)))].filter((x) => x >= 0 && x < end).sort((x, y) => x - y);
  const out: number[] = [];
  for (const x of sorted) if (!out.length || x - out[out.length - 1]! > FRAME) out.push(x);
  if (out.length && end - out[out.length - 1]! <= FRAME) out.pop();
  return [...out, end];
}

/** Background clock at timeline time `us`, read off the background clip showing there (it travels with the content). */
function clockAt(p: Project, us: number): number | null {
  const t = trackOf(p, TRACKS.bg);
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  for (const c of t?.clips ?? []) {
    if (us < c.start || us >= clipEnd(c)) continue;
    const v = c.assetId ? assets.get(c.assetId)?.visual : undefined;
    if (v?.template !== "fn-bg") continue;
    return Number(v.params.clock ?? 0) + sec(c.in + (us - c.start) * c.speed);
  }
  return null;
}

function firstParams(p: Project, track: string, template: string): Record<string, unknown> | undefined {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  for (const c of trackOf(p, track)?.clips ?? []) {
    const v = c.assetId ? assets.get(c.assetId)?.visual : undefined;
    if (v?.template === template) return v.params;
  }
  return undefined;
}

interface Planned { start: number; duration: number; spec: GraphicSpec }

function bgPlan(p: Project, ctx: SyncContext, hits: SceneHit[], end: number): Planned[] {
  // a piece per shot (long shots in pieces of at most 15 s): an edit inside a shot changes only its piece,
  // the others move with the content and keep their clock and voice
  const cuts = cutPoints([0, ...hits.map((h) => h.clip.start)], end);
  const orb = (firstParams(p, TRACKS.bg, "fn-bg")?.orb as BgParams["orb"] | undefined) ?? ctx.defaults?.orb ?? null;
  const out: Planned[] = [];
  let clock = 0;
  for (let i = 0; i + 1 < cuts.length; i++) {
    for (const [a, b] of pieces(cuts[i]!, cuts[i + 1]!, MAX_GRAPHIC_SECONDS * US)) {
      const d = darkAt(hits, a);
      // the background eases from the previous shot's paper / night only where a shot starts
      const from = d.sceneStart === a ? d.prev : d.now;
      clock = ms(clockAt(p, a) ?? clock);
      const seconds = ms(sec(b - a));
      const params: BgParams = { clock, from, to: d.now, level: ctx.level(sec(a) - LEVEL_HISTORY / BG_FPS, LEVEL_HISTORY + Math.ceil(seconds * BG_FPS) + 3), orb };
      out.push({ start: a, duration: b - a, spec: { template: "fn-bg", params, seconds, fps: BG_FPS, label: "背景·声纹（自动）" } });
      clock = ms(clock + seconds);
    }
  }
  return out;
}

function hudPlan(p: Project, ctx: SyncContext, hits: SceneHit[], chapters: Chapter[], end: number): Planned[] {
  const total = ms(sec(end));
  const first = chapters[0]?.start ?? total;
  const segs = [...(first > 0.001 ? [{ no: "00", start: 0, end: first }] : []), ...chapters.map((c) => ({ no: c.no, start: c.start, end: Math.min(c.end, total) }))];
  if (!segs.length) segs.push({ no: "00", start: 0, end: total });
  const flips = hits.filter((h, i) => i > 0 && h.dark !== hits[i - 1]!.dark).map((h) => h.clip.start + Math.round(DARK_SWITCH * US));
  const cuts = cutPoints([0, ...chapters.map((c) => Math.round(c.start * US)), ...flips], end);
  const brand = (firstParams(p, TRACKS.hud, "fn-hud")?.brand as string | undefined) ?? ctx.defaults?.brand ?? "";
  const out: Planned[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    for (const [a, b] of pieces(cuts[i]!, cuts[i + 1]!, MAX_HUD_SECONDS * US)) {
      const t = sec(a) + 1e-4;
      const ch = [...chapters].reverse().find((c) => c.start <= t);
      const d = darkAt(hits, a);
      // the colours switch DARK_SWITCH after a scene of the other kind starts
      const dark = d.sceneStart !== null && a < d.sceneStart + Math.round(DARK_SWITCH * US) ? d.prev : d.now;
      const params: HudParams = { t0: ms(sec(a)), total, segs, label: ch ? `${ch.no} · ${ch.title}` : "00 · 开场", dark: dark === 1, brand };
      const exact = sec(b - a);
      out.push({ start: a, duration: b - a, spec: { template: "fn-hud", params, seconds: ms(Math.ceil(exact * HUD_FPS - 1e-6) / HUD_FPS), fps: HUD_FPS, label: "章节·进度（自动）" } });
    }
  }
  return out;
}

/** Replace a generated track's clips with the plan, keeping clips that already match. */
function layerOps(p: Project, trackId: string, plan: Planned[], ctx: SyncContext, add: (a: Asset) => void): OpInput[] {
  const t = trackOf(p, trackId);
  if (!t) return [];
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const keep = new Set<string>();
  const ops: OpInput[] = [];
  const fresh: OpInput[] = [];
  for (const item of plan) {
    const hit = t.clips.find((c) => c.start === item.start && c.duration === item.duration && c.assetId && assets.has(c.assetId) && sameSpec(assets.get(c.assetId)!, c, item.spec, ctx));
    if (hit) { keep.add(hit.id); continue; }
    const asset = ctx.assetFor(item.spec);
    add(asset);
    fresh.push({ type: "addClip", trackId, clip: { id: clipId(), assetId: asset.id, start: item.start, duration: item.duration, label: item.spec.label } });
  }
  const drop = t.clips.filter((c) => !keep.has(c.id)).map((c) => c.id);
  if (drop.length) ops.push({ type: "removeClips", clipIds: drop });
  return [...ops, ...fresh];
}

/** The grain: one still image over the whole video. */
function grainOps(p: Project, ctx: SyncContext, end: number, add: (a: Asset) => void): OpInput[] {
  const t = trackOf(p, TRACKS.grain);
  if (!t || !ctx.grain) return [];
  const asset = ctx.grain();
  if (t.clips.length === 1 && t.clips[0]!.assetId === asset.id && t.clips[0]!.start === 0 && t.clips[0]!.duration === end) return [];
  add(asset);
  return [
    ...(t.clips.length ? [{ type: "removeClips" as const, clipIds: t.clips.map((c) => c.id) }] : []),
    { type: "addClip", trackId: TRACKS.grain, clip: { id: clipId(), assetId: asset.id, start: 0, duration: end, label: "颗粒（自动）" } },
  ];
}

/**
 * Ops that bring the derived parts of a 「现场手记」 project up to date with its timeline: scene params that
 * follow the timeline, split long shots, the background and the progress bar. Empty when all is current.
 */
export function syncOps(p: Project, ctx: SyncContext): OpInput[] {
  if (!isFieldnotesProject(p)) return [];
  const added = new Map<string, Asset>();
  const add = (a: Asset) => { if (!p.assets.some((x) => x.id === a.id)) added.set(a.id, a); };
  const end = contentEnd(p);
  if (end <= 0) return [];
  const chapters = chaptersOf(p);
  const scenes = sceneOps(p, ctx, chapters, sec(end), add);
  // the background and the progress bar are planned from the scenes as they will be after `scenes`
  const hits = scenesOf(p);
  const layers = [...layerOps(p, TRACKS.bg, bgPlan(p, ctx, hits, end), ctx, add), ...grainOps(p, ctx, end, add), ...layerOps(p, TRACKS.hud, hudPlan(p, ctx, hits, chapters, end), ctx, add)];
  const ops = [...scenes, ...layers];
  if (!ops.length) return [];
  return [...(added.size ? [{ type: "addAssets" as const, assets: [...added.values()] }] : []), ...ops];
}

/**
 * Ops that give a project the 「现场手记」 tracks (chapters, progress bar, scenes, background) when it has none:
 * the progress bar and scenes go above the other overlays, the background under the main picture.
 */
export function fieldnotesTrackOps(p: Project): OpInput[] {
  if (isFieldnotesProject(p)) return [];
  const firstOverlay = p.tracks.findIndex((t) => t.kind === "overlay" || t.kind === "video");
  const at = firstOverlay >= 0 ? firstOverlay : p.tracks.findIndex((t) => t.kind === "voice" || t.kind === "music" || t.kind === "sfx");
  const top = at >= 0 ? at : p.tracks.length;
  const lastVisual = p.tracks.map((t) => t.kind === "video" || t.kind === "overlay").lastIndexOf(true);
  const bottom = (lastVisual >= 0 ? lastVisual + 1 : top) + 4;
  return [
    { type: "addTrack", kind: "text", name: "章节（改这里的文字或位置，目录和进度条跟着变）", id: TRACKS.chapters, index: top },
    { type: "updateTrack", trackId: TRACKS.chapters, patch: { hidden: true } },
    { type: "addTrack", kind: "overlay", name: "章节·进度（自动）", id: TRACKS.hud, index: top + 1 },
    { type: "addTrack", kind: "overlay", name: "画面（现场手记）", id: TRACKS.scenes, index: top + 2 },
    { type: "addTrack", kind: "overlay", name: "颗粒（自动）", id: TRACKS.grain, index: top + 3 },
    { type: "addTrack", kind: "video", name: "背景·声纹（自动）", id: TRACKS.bg, index: bottom },
  ];
}

/** Generated assets no clip uses any more (old versions of edited scenes and layers). */
export function unusedGenerated(p: Project): string[] {
  const used = new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.assetId)));
  return p.assets.filter((a) => a.tags.includes(STYLE_TAG) && !used.has(a.id)).map((a) => a.id);
}
