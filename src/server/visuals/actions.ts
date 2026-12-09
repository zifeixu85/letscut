import { z } from "zod";
import { Mask, clipEnd, projectDuration, type Asset, type AssetVisual, type Project } from "../../core/model.ts";
import { clipGeometry } from "../../core/visuals/layout.ts";
import type { OpInput } from "../../core/ops.ts";
import { DEFAULT_WINDOW, OpsBuilder, RING_SCALE, SPEAKER_SIZE, footageOps, graphicOps, newGroup, personAt, preparedAvatarOps, speechSegments, speakerWindowOps, subjectAt, type PreparedAvatar, type SpeakerWindow } from "../../core/visuals/packaging.ts";
import { averageGrids, choosePlacement, rectCovered } from "../../core/visuals/scene.ts";
import { RING_LOOP_SECONDS, voiceRingHtml } from "../../core/visuals/ring.ts";
import { cornerBox } from "../../core/visuals/layout.ts";
import { timelineSentences } from "../../core/visuals/transcript.ts";
import { renderGraphicCached } from "../graphics.ts";
import { busyNear, pictureAt } from "./scene.ts";
import { clearWarning, sizeKey, type Behind } from "../../core/visuals/surface.ts";
import { honestSpec, templateInfo, visualLabel } from "../../core/visuals/templates.ts";
import { themeById } from "../../core/visuals/themes.ts";
import { detectSubjects, focusOps, mainClipAt } from "./subject.ts";
import { probe } from "../media.ts";
import type { Services } from "../services.ts";
import type { Author } from "../store.ts";
import { visualAsset } from "./assets.ts";
import { measureBehind } from "./behind.ts";
import { downloadStock, type StockItem } from "./stock.ts";
import { AppError } from "../base/app-error.ts";

/**
 * Visual edits shared by the agent tools, the editor and the packaging workbench. Each one is a single
 * undoable change made through ProjectStore.edit.
 */

export interface Meta { author: Author; label?: string; turnId?: string }

export const Corner = z.enum(["tl", "tr", "bl", "br"]);
export const WindowInput = z.object({
  corner: Corner.default(DEFAULT_WINDOW.corner),
  shape: z.enum(["circle", "rounded"]).default(DEFAULT_WINDOW.shape),
  size: z.number().min(0.12).max(0.6).default(DEFAULT_WINDOW.size),
  border: z.number().min(0).max(30).default(DEFAULT_WINDOW.border),
  borderColor: z.string().default(DEFAULT_WINDOW.borderColor),
  shadow: z.number().min(0).max(1).default(DEFAULT_WINDOW.shadow),
  zoom: z.number().min(1).max(4).default(DEFAULT_WINDOW.zoom),
});
export type WindowInput = z.infer<typeof WindowInput>;

/** A top corner (captions sit at the bottom), on the side away from where the speaker is. */
export function freeCorner(p: Project, at: number): "tl" | "tr" | "bl" | "br" {
  return subjectAt(p, at).x > 0.55 ? "tl" : "tr";
}

/**
 * Side of the frame taken by a shaped picture (speaker window, footage window) during [start, end):
 * an "auto" chart then goes to the other side.
 */
export function busySide(p: Project, start: number, end: number): "left" | "right" | null {
  const canvas = { width: p.settings.width, height: p.settings.height };
  for (const t of p.tracks) {
    if (t.kind !== "overlay" || t.hidden) continue;
    for (const c of t.clips) {
      if (!c.mask || c.start >= end || clipEnd(c) <= start) continue;
      const a = p.assets.find((x) => x.id === c.assetId);
      if (!a) continue;
      const g = clipGeometry(canvas, t.kind, c, a);
      return g.box.x + g.box.w / 2 > canvas.width / 2 ? "right" : "left";
    }
  }
  return null;
}

/** Projects whose subject was looked for in this session (once each: it asks the local AI). */
const subjectTried = new Set<string>();

/**
 * Where the speaker is, found once when a chart goes on footage nobody looked at yet (the editor and the AI's
 * create_chart; 包装台 does it before planning). Without a local AI the chart is placed by content alone.
 */
async function ensureSubject(services: Services, projectId: string, p: Project, at: number, meta: Meta): Promise<Project> {
  const c = mainClipAt(p, at);
  if (!c || c.focus || subjectTried.has(projectId)) return p;
  subjectTried.add(projectId);
  try {
    const r = await detectSubjects(p, undefined, { projectDir: services.store.projectDir(projectId), label: "找画面主体" });
    const ops = focusOps(p, r.focus);
    if (ops.length) return (await services.store.edit(projectId, ops, { author: meta.author, label: "记录人物位置", turnId: meta.turnId })).project;
  } catch { /* no local AI: placement by content */ }
  return p;
}

/** Chart / card: render it for the project size and put it on the graphics layer. */
export async function addVisual(services: Services, projectId: string, v: AssetVisual & { start: number; seconds?: number; label?: string }, meta: Meta) {
  let p = await services.store.get(projectId);
  const t = templateInfo(v.template);
  if (!t) throw new AppError("errors.visualsNoTemplate", { name: v.template });
  const seconds = v.seconds ?? t.seconds;
  const canvas = { width: p.settings.width, height: p.settings.height };
  const place = (v.params as { placement?: string }).placement;
  let speaker = false;
  const notes: string[] = [];
  const honest = honestSpec(v);
  if (honest.note) notes.push(honest.note);
  v = { ...v, ...honest.spec };
  if ((!place || place === "auto") && PLACEABLE.has(v.template)) {
    // keep clear of the speaker's face, what is already in the picture (on-screen text) and a speaker window
    p = await ensureSubject(services, projectId, p, v.start, meta);
    const grid = await busyNear(p, v.start / 1e6 + Math.min(1.5, seconds / 2));
    const personVisible = personAt(p, v.start);
    const face = personVisible ? subjectAt(p, v.start) : undefined;
    const choice = choosePlacement(grid, canvas, { personVisible, avoid: busySide(p, v.start, v.start + seconds * 1e6), face });
    v = { ...v, params: { ...v.params, placement: choice.placement, ...(choice.bg ? { bg: choice.bg } : {}) } };
    speaker = Boolean(choice.speaker);
    notes.push(choice.why);
  }
  // the speaker window sits in a corner: the panel leaves it free
  if (speaker) v = { ...v, params: { ...v.params, speakerWindow: { corner: DEFAULT_WINDOW.corner, size: SPEAKER_SIZE } } };
  // what the chart sits on, in every output size: no scrim where the picture is clean enough, never over the face
  v = await measureBehind(p, v, v.start, seconds).catch(() => v);
  // asked for no scrim: say so when it will not read there
  if ((v.params as { surface?: string }).surface === "clear" && t.group === "chart") {
    const warning = clearWarning(themeById(v.style), (v.params as { behind?: Record<string, Behind> }).behind?.[sizeKey(canvas)]);
    if (warning) notes.push(warning);
  }
  const why = notes.filter(Boolean).join("；");
  const asset = await visualAsset(v, canvas, p.settings.fps, seconds);
  const b = new OpsBuilder(p);
  const label = v.label ?? visualLabel(asset.visual!);
  const group = speaker ? newGroup() : undefined;
  const clipId = graphicOps(b, asset, v.start, label, group);
  if (speaker && group) {
    try { speakerWindowOps(b, { ...DEFAULT_WINDOW, size: SPEAKER_SIZE, start: v.start, end: v.start + asset.duration, group }); } catch { /* no main picture there */ }
  }
  const r = await services.store.edit(projectId, b.ops, { author: meta.author, label: meta.label ?? `图形：${label}`, turnId: meta.turnId });
  return { clipId, assetId: asset.id, version: r.project.version, placement: (v.params as { placement?: string }).placement ?? "auto", ...(why ? { why } : {}), ...(speaker ? { speakerWindow: true } : {}) };
}

/** Templates whose position is chosen around the picture's content when left on "auto". */
const PLACEABLE = new Set(["counter", "bar", "line", "donut", "compare", "timeline", "list", "emphasis"]);

export type FootageSource = { assetId: string } | { path: string } | { stock: StockItem };

/** Make sure a footage source is a project asset (import a file or a downloaded stock item without placing it). */
export async function footageAsset(services: Services, projectId: string, src: FootageSource, meta: Meta): Promise<string> {
  if ("assetId" in src) {
    const p = await services.store.get(projectId);
    if (!p.assets.some((a) => a.id === src.assetId)) throw new AppError("errors.visualsNoAsset", { id: src.assetId });
    return src.assetId;
  }
  const path = "path" in src ? src.path : await downloadStock(src.stock);
  const p = await services.store.get(projectId);
  const known = p.assets.find((a) => a.path === path);
  if (known) return known.id;
  const asset = await probe(path, "footage");
  if (asset.kind === "audio") throw new AppError("errors.visualsAudioNotPicture");
  const credit = "stock" in src ? `${src.stock.provider === "pexels" ? "Pexels" : "Pixabay"} · ${src.stock.author} · ${src.stock.page}` : undefined;
  const tags = ["素材画面", ...("stock" in src ? [src.stock.license] : [])];
  await services.store.edit(projectId, [{ type: "addAssets", assets: [{ ...asset, tags, ...(credit ? { credit } : {}) }] }], { author: meta.author, label: `导入素材：${asset.name}`, turnId: meta.turnId });
  return asset.id;
}

export const FootageInput = z.object({
  start: z.number().int().nonnegative(),
  duration: z.number().int().positive(),
  in: z.number().int().nonnegative().optional(),
  mode: z.enum(["fill", "window"]).default("fill"),
  /** speaker shrinks into a corner window while the footage fills the frame */
  speaker: z.union([z.literal(false), WindowInput]).default(WindowInput.parse({})),
  volume: z.number().min(0).max(2).default(0),
});
export type FootageInput = z.infer<typeof FootageInput>;

/** Footage over the speech (optionally with the speaker in a corner window), as one change. */
export function footageOpsFor(p: Project, assetId: string, f: FootageInput): { ops: OpInput[]; group: string } {
  const b = new OpsBuilder(p);
  const group = newGroup();
  footageOps(b, { assetId, start: f.start, duration: f.duration, in: f.in, mode: f.mode, volume: f.volume, group });
  const footage = b.p.tracks.flatMap((t) => t.clips).find((c) => c.group === group)!;
  if (f.speaker && f.mode === "fill") {
    const w = WindowInput.parse(f.speaker);
    speakerWindowOps(b, { ...w, start: footage.start, end: footage.start + footage.duration, group } satisfies SpeakerWindow);
  }
  return { ops: b.ops, group };
}

export async function insertFootage(services: Services, projectId: string, src: FootageSource, f: FootageInput, meta: Meta) {
  const assetId = await footageAsset(services, projectId, src, meta);
  const p = await services.store.get(projectId);
  const { ops, group } = footageOpsFor(p, assetId, f);
  const name = p.assets.find((a) => a.id === assetId)?.name ?? "素材";
  const r = await services.store.edit(projectId, ops, { author: meta.author, label: meta.label ?? `素材画面：${name}${f.speaker && f.mode === "fill" ? " + 人物小窗" : ""}`, turnId: meta.turnId });
  return { group, version: r.project.version, assetId };
}

/** Only the speaker window (e.g. while a full-frame chart explains a number). */
export async function addSpeakerWindow(services: Services, projectId: string, w: WindowInput & { start: number; end: number }, meta: Meta) {
  const p = await services.store.get(projectId);
  const b = new OpsBuilder(p);
  const group = newGroup();
  speakerWindowOps(b, { ...WindowInput.parse(w), start: w.start, end: w.end, group });
  const r = await services.store.edit(projectId, b.ops, { author: meta.author, label: meta.label ?? "人物缩成小窗", turnId: meta.turnId });
  return { group, version: r.project.version };
}

export const MaskInput = z.object({
  shape: z.enum(["none", "circle", "rounded", "rect"]),
  radius: z.number().min(0).max(0.5).optional(),
  border: z.number().min(0).max(60).optional(),
  borderColor: z.string().optional(),
  shadow: z.number().min(0).max(1).optional(),
  cx: z.number().min(0).max(1).optional(),
  cy: z.number().min(0).max(1).optional(),
  zoom: z.number().min(0.5).max(8).optional(),
  aspect: z.number().min(0.2).max(5).optional(),
});

export function maskOps(p: Project, clipId: string, m: z.infer<typeof MaskInput>): OpInput[] {
  const clip = p.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!clip) throw new AppError("errors.visualsNoClip", { id: clipId });
  if (m.shape === "none") return clip.mask ? [{ type: "unsetClipFields", clipId, fields: ["mask"] }] : [];
  const { shape, ...rest } = m;
  const defined = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  return [{ type: "updateClip", clipId, patch: { mask: Mask.parse({ ...clip.mask, ...defined, shape }) } }];
}

export const AvatarInput = z.object({
  /** "auto": the corner with the least content under it */
  corner: z.union([Corner, z.literal("auto")]).default("auto"),
  size: z.number().min(0.12).max(0.5).default(0.24),
  /** the "speaking" ripple while words are spoken */
  ring: z.boolean().default(true),
  ringColor: z.string().default("#FFFFFF"),
  /** timeline µs; the whole video when omitted */
  start: z.number().int().nonnegative().optional(),
  end: z.number().int().positive().optional(),
});
export type AvatarInput = z.infer<typeof AvatarInput>;

/** The seamless ripple loop for a photo circle of `boxPx` (rendered once, cached by content). */
async function ringAsset(boxPx: number, color: string, fps: number): Promise<Asset> {
  const size = Math.round((boxPx * RING_SCALE) / 2) * 2;
  const html = voiceRingHtml(size, color, RING_LOOP_SECONDS);
  const out = await renderGraphicCached(html, size, size, Math.min(30, fps), RING_LOOP_SECONDS);
  return { id: `ast_ring_${size}_${color.replace(/\W/g, "")}`, kind: "video", name: "说话光圈.webm", path: out.webm, altPath: out.mov, html, duration: Math.round(RING_LOOP_SECONDS * 1e6), width: size, height: size, fps: Math.min(30, fps), hasAudio: false, role: "footage", tags: ["头像光圈"] };
}

/** The corner whose box covers the least content in the original picture. */
export async function emptiestCorner(p: Project, size: number, at: number[]): Promise<"tl" | "tr" | "bl" | "br"> {
  const canvas = { width: p.settings.width, height: p.settings.height };
  const shots = await pictureAt(p, at).catch(() => []);
  const grid = averageGrids(shots.map((s) => s.grid));
  if (!grid) return "br";
  const corners = ["br", "tr", "bl", "tl"] as const;
  const scored = corners.map((c) => {
    const b = cornerBox(canvas, c, size, 1, 0.05);
    return { c, v: rectCovered(grid, { x: b.x / canvas.width, y: b.y / canvas.height, w: b.w / canvas.width, h: b.h / canvas.height }) };
  });
  // the bottom corners hold captions in most videos: prefer the top unless it is clearly busier
  return scored.sort((a, b) => a.v + (a.c.startsWith("b") ? 0.05 : 0) - (b.v + (b.c.startsWith("b") ? 0.05 : 0)))[0]!.c;
}

export async function prepareAvatar(services: Services, projectId: string, src: { assetId: string } | { path: string }, input: AvatarInput, meta: Meta): Promise<PreparedAvatar> {
  const assetId = await footageAsset(services, projectId, src, meta);
  const p = await services.store.get(projectId);
  const photo = p.assets.find((a) => a.id === assetId);
  if (!photo || photo.kind !== "image") throw new AppError("errors.visualsPhotoOnlyHeic");
  const dur = projectDuration(p);
  const start = input.start ?? 0;
  const end = Math.min(dur, input.end ?? dur);
  if (end - start < 500_000) throw new AppError("errors.visualsTooShortForAvatar");
  const corner = input.corner === "auto" ? await emptiestCorner(p, input.size, [0.25, 0.5, 0.75].map((k) => Math.round(((start + (end - start) * k) / 1e6) * 10) / 10)) : input.corner;
  if (!input.ring) return { spec: { assetId, start, end, corner, size: input.size } };
  const short = Math.min(p.settings.width, p.settings.height);
  const ring = await ringAsset(short * input.size, input.ringColor, p.settings.fps);
  const segments = speechSegments(timelineSentences(p)).filter((x) => x.end > start && x.start < end);
  return { spec: { assetId, start, end, corner, size: input.size, ring: { assetId: ring.id, loop: ring.duration, segments } }, ring };
}

/** Put the speaker's photo in a corner (a video without a visible speaker), with a ripple while speaking. */
export async function addPhotoAvatar(services: Services, projectId: string, src: { assetId: string } | { path: string }, input: AvatarInput, meta: Meta) {
  const prepared = await prepareAvatar(services, projectId, src, input, meta);
  const b = new OpsBuilder(await services.store.get(projectId));
  const group = newGroup();
  preparedAvatarOps(b, prepared, group);
  const r = await services.store.edit(projectId, b.ops, { author: meta.author, label: meta.label ?? "加头像", turnId: meta.turnId });
  return { group, corner: prepared.spec.corner, version: r.project.version, speaking: prepared.spec.ring?.segments.length ?? 0 };
}
