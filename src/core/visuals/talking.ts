import { z } from "zod";
import { Mask, clipEnd, type Asset, type Clip, type Project } from "../model.ts";
import { baseSize, clipGeometry, cornerBox, maskWindow, sourceSize, transformFor, type Corner, type Size } from "./layout.ts";
import { OpsBuilder, PKG_TRACKS, footageOps } from "./packaging.ts";

/**
 * A photo that talks: the speech is cut into pieces a lip-sync service accepts, each piece comes back as a
 * short video of the photo speaking it, and those videos go where the still photo was (a corner circle) or
 * over the whole picture. The original voice keeps playing; the generated videos are silent copies.
 */

/** Talking clips sit on their own track, right above the photo avatar. */
export const TALK_TRACK = "trk_pkg_talk";

export interface Span { start: number; end: number }

/**
 * Pieces of speech of at most `maxUs`: sentences closer than `gap` are joined, a piece never cuts a sentence
 * unless that one sentence is longer than the limit. A little air before and after each piece lets the
 * mouth open and close naturally; pieces never overlap.
 */
export function talkChunks(sentences: Span[], maxUs: number, opts: { gap?: number; range?: Span; padBefore?: number; padAfter?: number } = {}): Span[] {
  const gap = opts.gap ?? 800_000;
  const lo = opts.range?.start ?? 0;
  const hi = opts.range?.end ?? Number.POSITIVE_INFINITY;
  const parts = [...sentences].sort((a, b) => a.start - b.start)
    .map((s) => ({ start: Math.max(lo, s.start), end: Math.min(hi, s.end) }))
    .filter((s) => s.end - s.start > 100_000)
    // one sentence longer than the limit: even pieces
    .flatMap((s) => {
      const n = Math.ceil((s.end - s.start) / maxUs);
      const len = (s.end - s.start) / n;
      return Array.from({ length: n }, (_, i) => ({ start: Math.round(s.start + i * len), end: Math.round(s.start + (i + 1) * len) }));
    });
  const chunks: Span[] = [];
  for (const s of parts) {
    const last = chunks[chunks.length - 1];
    if (last && s.start - last.end <= gap && s.end - last.start <= maxUs) chunks[chunks.length - 1] = { start: last.start, end: s.end };
    else chunks.push(s);
  }
  const before = opts.padBefore ?? 150_000;
  const after = opts.padAfter ?? 250_000;
  const out: Span[] = [];
  chunks.forEach((c, i) => {
    const prevEnd = out.length ? out[out.length - 1]!.end : lo;
    const nextStart = i + 1 < chunks.length ? chunks[i + 1]!.start : hi;
    const start = Math.round(Math.max(prevEnd, lo, c.start - before));
    const end = Math.round(Math.min(nextStart, hi, c.end + after, start + maxUs));
    out.push({ start, end });
  });
  return out;
}

/** The quiet job that tells open windows the project's talking task changed. */
export const TALK_REQUEST_JOB = "照片说话待确认";
/** The job of a run; a project has one at a time. */
export const TALK_JOB = "照片说话";
/** On every talking video the platform made. */
export const TALK_TAG = "数字人";

export const isTalking = (a: Pick<Asset, "tags"> | undefined): boolean => Boolean(a?.tags.includes(TALK_TAG));

const Range = z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() });
/** "first": a cheap first try; "all": every piece of speech; or a part of the timeline (making one clip again) */
export const TalkScope = z.union([z.enum(["first", "all"]), Range]);
export type TalkScope = z.infer<typeof TalkScope>;

/**
 * A talking photo as one task of the project, on the 「AI 生成」 dock: it waits there until the person starts or cancels
 * it. The AI or the person fills in the choices; agreeing is never stored, only ticked in the window for a run.
 */
export const TalkTask = z.object({
  id: z.string(),
  projectId: z.string(),
  by: z.enum(["ai", "user"]),
  status: z.enum(["waiting", "running", "done", "failed"]),
  photo: z.object({ assetId: z.string() }).nullable(),
  model: z.string().optional(),
  resolution: z.string().optional(),
  scope: TalkScope,
  mode: z.enum(["corner", "full"]),
  /** what the AI found it costs, for the notice; the panel asks again */
  quote: z.object({ pieces: z.number(), seconds: z.number(), credits: z.number() }).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  jobId: z.string().optional(),
  result: z.object({ pieces: z.number(), cached: z.number(), seconds: z.number(), credits: z.number(), model: z.string(), assetIds: z.array(z.string()) }).optional(),
  error: z.string().optional(),
});
export type TalkTask = z.infer<typeof TalkTask>;

/** The talking clips over these spans: a new run takes their place (same speech, another photo or model). */
export function talkClipsOver(p: Project, spans: readonly Span[]): string[] {
  const talking = new Set(p.assets.filter(isTalking).map((a) => a.id));
  return p.tracks.filter((t) => !t.locked).flatMap((t) => t.clips)
    .filter((c) => c.assetId !== undefined && talking.has(c.assetId) && spans.some((s) => c.start < s.end && clipEnd(c) > s.start))
    .map((c) => c.id);
}

/** The photo avatar already in the project (the still circle the talking clips replace), if any. */
export function photoAvatarClip(p: Project): Clip | undefined {
  const pip = p.tracks.filter((t) => t.id.startsWith(PKG_TRACKS.pip.id));
  return pip.flatMap((t) => t.clips).find((c) => {
    const a = p.assets.find((x) => x.id === c.assetId);
    return a?.kind === "image" && c.mask?.shape === "circle";
  });
}

export interface TalkClip { assetId: string; start: number; duration: number }

export interface TalkLayout {
  mode: "corner" | "full";
  /** corner mode without a photo avatar to follow */
  corner?: Corner;
  size?: number;
  /** where the face is in the photo (0–1) */
  face?: { x: number; y: number };
  group: string;
}

/** A talking track above the photo avatar (or above the speaker-window layer when there is none). */
function talkTrack(b: OpsBuilder, start: number, end: number): string {
  const mine = b.p.tracks.filter((t) => t.id === TALK_TRACK || t.id.startsWith(`${TALK_TRACK}_`));
  const free = mine.find((t) => !t.locked && !t.clips.some((c) => c.start < end && clipEnd(c) > start));
  if (free) return free.id;
  const id = mine.length ? `${TALK_TRACK}_${mine.length + 1}` : TALK_TRACK;
  const above = b.p.tracks.findIndex((t) => t.id.startsWith(PKG_TRACKS.pip.id) || t.id.startsWith(PKG_TRACKS.broll.id) || t.kind === "video");
  b.add([{ type: "addTrack", kind: "overlay", name: "说话头像", id, index: Math.max(0, above) }]);
  return id;
}

/** Ops placing the generated talking clips: in the photo's circle (same place and size) or over the whole picture. */
export function talkingOps(b: OpsBuilder, clips: TalkClip[], o: TalkLayout): void {
  const canvas: Size = { width: b.p.settings.width, height: b.p.settings.height };
  const photo = photoAvatarClip(b.p);
  const photoAsset = photo ? b.p.assets.find((a) => a.id === photo.assetId) : undefined;
  for (const c of clips) {
    const asset = b.p.assets.find((a) => a.id === c.assetId);
    if (!asset) throw new Error(`找不到生成的视频 ${c.assetId}`);
    const duration = Math.min(c.duration, asset.duration);
    if (o.mode === "full") {
      footageOps(b, { assetId: c.assetId, start: c.start, duration, mode: "fill", group: o.group, label: "数字人" });
      continue;
    }
    // the same circle as the still photo, or a fresh one in the chosen corner
    const face = photo?.mask ? { x: photo.mask.cx, y: photo.mask.cy } : o.face ?? { x: 0.5, y: 0.4 };
    const box = photo && photoAsset ? clipGeometry(canvas, "overlay", photo, photoAsset).box : cornerBox(canvas, o.corner ?? "br", o.size ?? 0.24, 1, 0.05);
    const mask = Mask.parse({ shape: "circle", cx: face.x, cy: face.y, zoom: photo?.mask?.zoom ?? 1, border: photo?.mask?.border ?? 6, borderColor: photo?.mask?.borderColor ?? "#FFFFFF", shadow: photo?.mask?.shadow ?? 0.5 });
    const win = maskWindow(sourceSize(asset, canvas), mask);
    const base = baseSize("overlay", {}, asset, { width: win.w, height: win.h }, canvas);
    const track = talkTrack(b, c.start, c.start + duration);
    b.add([{ type: "addClip", trackId: track, clip: { assetId: c.assetId, start: c.start, duration, in: 0, volume: 0, mask, transform: transformFor(box, base, canvas), group: o.group, label: "说话头像" } }]);
  }
}
