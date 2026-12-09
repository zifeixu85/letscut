import { nanoid } from "nanoid";
import { applyOps, type OpInput } from "../ops.ts";
import { Mask, clipEnd, type Asset, type Focus, type Project, type Track } from "../model.ts";
import { DEFAULT_FOCUS, OVERLAY_WIDTH, baseSize, cornerBox, maskWindow, sourceSize, transformFor, type Corner, type Size } from "./layout.ts";

/**
 * Edit operations for packaging: graphics, footage that takes over the frame, and the speaker shrunk into a
 * circle in a corner. Packaging lives on its own overlay tracks right above the main picture, top to
 * bottom: graphics, speaker window, footage. The main edit is never changed.
 */

export const PKG_TRACKS = {
  gfx: { id: "trk_pkg_gfx", name: "包装图形" },
  pip: { id: "trk_pkg_pip", name: "人物小窗" },
  broll: { id: "trk_pkg_broll", name: "素材画面" },
} as const;
export type PkgLayer = keyof typeof PKG_TRACKS;
const ORDER: PkgLayer[] = ["gfx", "pip", "broll"];

/** Collects ops while keeping a working copy, so later items see earlier ones (free tracks, ids). */
export class OpsBuilder {
  readonly ops: OpInput[] = [];
  constructor(public p: Project) {}
  add(ops: OpInput[]): this {
    if (!ops.length) return this;
    this.p = applyOps(this.p, ops);
    this.ops.push(...ops);
    return this;
  }
}

const free = (t: Track, start: number, end: number) => !t.clips.some((c) => c.start < end && clipEnd(c) > start);

/**
 * A packaging track of `layer` that is free over [start, end), adding one (with a stable id) when all are
 * busy. New tracks go right above the first overlay track below them in the stacking order.
 */
export function packagingTrack(b: OpsBuilder, layer: PkgLayer, start: number, end: number): string {
  const { id, name } = PKG_TRACKS[layer];
  const mine = b.p.tracks.filter((t) => t.id === id || t.id.startsWith(`${id}_`));
  const hit = mine.find((t) => !t.locked && free(t, start, end));
  if (hit) return hit.id;
  const newId = mine.length ? `${id}_${mine.length + 1}` : id;
  // stack position: above the packaging layers that come after this one, else above every overlay / main track
  const below = ORDER.slice(ORDER.indexOf(layer) + 1).map((l) => PKG_TRACKS[l].id);
  let index = b.p.tracks.findIndex((t) => below.some((bid) => t.id === bid || t.id.startsWith(`${bid}_`)));
  if (mine.length) index = b.p.tracks.indexOf(mine[mine.length - 1]!) + 1;
  // otherwise right above the main picture (the user's own overlay tracks stay on top)
  if (index < 0) index = b.p.tracks.findIndex((t) => t.kind === "video");
  if (index < 0) index = b.p.tracks.length;
  b.add([{ type: "addTrack", kind: "overlay", name: mine.length ? `${name} ${mine.length + 1}` : name, id: newId, index }]);
  return newId;
}

const mainTrack = (p: Project) => p.tracks.find((t) => t.kind === "video");

/** Whether a person is on screen in the main picture at `at` (older projects: any known subject counts). */
export function personAt(p: Project, at: number): boolean {
  const c = mainTrack(p)?.clips.find((x) => x.start <= at && clipEnd(x) > at);
  return Boolean(c?.focus) && c!.focus!.person !== false;
}

/** Where the speaker is, from the main clip playing at `at` (set by AI subject detection), or a centre default. */
export function subjectAt(p: Project, at: number): Focus {
  const c = mainTrack(p)?.clips.find((x) => x.start <= at && clipEnd(x) > at);
  return c?.focus ?? DEFAULT_FOCUS;
}

export interface SpeakerWindow {
  start: number;
  end: number;
  corner: Corner;
  shape: "circle" | "rounded";
  /** width as a fraction of the canvas short side */
  size: number;
  border: number;
  borderColor: string;
  shadow: number;
  /** tighter framing of the face (1 = the whole height of the shot) */
  zoom: number;
  group: string;
}

export const DEFAULT_WINDOW: Omit<SpeakerWindow, "start" | "end" | "group"> = { corner: "tr", shape: "circle", size: 0.3, border: 6, borderColor: "#FFFFFF", shadow: 0.55, zoom: 1.35 };

/** Size of the speaker window that goes with a full-frame chart or card (short side fraction). */
export const SPEAKER_SIZE = 0.26;

/** Muted, synced copies of the main picture over [start, end), cut to a shape and placed in a corner. */
export function speakerWindowOps(b: OpsBuilder, w: SpeakerWindow): void {
  const canvas: Size = { width: b.p.settings.width, height: b.p.settings.height };
  const pieces = (mainTrack(b.p)?.clips ?? []).filter((c) => c.assetId && c.start < w.end && clipEnd(c) > w.start);
  if (!pieces.length) throw new Error("这段时间没有主画面，无法做人物小窗");
  const track = packagingTrack(b, "pip", w.start, w.end);
  const ops: OpInput[] = [];
  for (const c of pieces) {
    const asset = b.p.assets.find((a) => a.id === c.assetId);
    if (!asset || asset.kind === "audio") continue;
    const from = Math.max(w.start, c.start);
    const to = Math.min(w.end, clipEnd(c));
    if (to - from < 40_000) continue;
    const f = c.focus ?? DEFAULT_FOCUS;
    // head and shoulders: about 2.4 face heights; a small face (a camera inset in a screen recording) is framed
    // closer, so the inset's own frame and rounded border stay outside the window
    const zoom = f.size ? Math.max(1, Math.min(6, 1 / ((f.size < 0.18 ? 1.75 : 2.4) * f.size))) : w.zoom;
    const mask = Mask.parse({ shape: w.shape, cx: f.x, cy: f.y, zoom, border: w.border, borderColor: w.borderColor, shadow: w.shadow, ...(w.shape === "rounded" ? { aspect: 0.82, radius: 0.16 } : {}) });
    const win = maskWindow(sourceSize(asset, canvas), mask);
    const aspect = win.w / win.h;
    const box = cornerBox(canvas, w.corner, w.size, aspect);
    const base = baseSize("overlay", {}, asset, { width: win.w, height: win.h }, canvas);
    ops.push({
      type: "addClip", trackId: track,
      clip: { assetId: c.assetId, start: from, duration: to - from, in: c.in + Math.round((from - c.start) * c.speed), speed: c.speed, volume: 0, sync: true, group: w.group, mask, transform: transformFor(box, base, canvas), label: "人物小窗" },
    });
  }
  b.add(ops);
}

export interface PhotoAvatar {
  /** image asset of the person's photo */
  assetId: string;
  start: number;
  end: number;
  corner: Corner;
  /** width as a fraction of the canvas short side */
  size: number;
  /** where the face is in the photo (0–1); the circle centres on it */
  face?: { x: number; y: number };
  group: string;
  /** "speaking" ripple: a seamless loop asset and the spoken segments it plays over */
  ring?: { assetId: string; loop: number; segments: Array<{ start: number; end: number }> };
}

/** Spoken stretches of the timeline (sentences closer than `gap` merged). */
export function speechSegments(list: Array<{ start: number; end: number }>, gap = 800_000): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  for (const s of [...list].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && s.start - last.end <= gap) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/** The "speaking" ripple sits on its own track right under the photo. */
export const RING_TRACK = "trk_pkg_ring";

/** Ripple ring around the photo, as a box picture slightly larger than the photo circle. */
export const RING_SCALE = 1.5;

/**
 * A video without a visible speaker gets the speaker's photo: a circle in a corner (border, shadow) for the
 * whole span, and a "speaking" ripple behind it while words are spoken.
 */
export function photoAvatarOps(b: OpsBuilder, a: PhotoAvatar): void {
  const photo = b.p.assets.find((x) => x.id === a.assetId);
  if (!photo || photo.kind !== "image") throw new Error("头像需要一张图片");
  const canvas: Size = { width: b.p.settings.width, height: b.p.settings.height };
  const box = cornerBox(canvas, a.corner, a.size, 1, 0.05);
  const f = a.face ?? { x: 0.5, y: 0.4 };
  const mask = Mask.parse({ shape: "circle", cx: f.x, cy: f.y, zoom: 1, border: 6, borderColor: "#FFFFFF", shadow: 0.5 });
  const win = maskWindow(sourceSize(photo, canvas), mask);
  const base = baseSize("overlay", {}, photo, { width: win.w, height: win.h }, canvas);
  const track = packagingTrack(b, "pip", a.start, a.end);
  b.add([{ type: "addClip", trackId: track, clip: { assetId: a.assetId, start: a.start, duration: a.end - a.start, mask, transform: transformFor(box, base, canvas), group: a.group, label: "头像" } }]);
  if (!a.ring) return;
  const ring = b.p.assets.find((x) => x.id === a.ring!.assetId);
  if (!ring) return;
  // the ripple box shares the circle's centre and sits under it
  const rw = box.w * RING_SCALE;
  const ringBox = { x: box.x + box.w / 2 - rw / 2, y: box.y + box.h / 2 - rw / 2, w: rw, h: rw };
  const ringBase = baseSize("overlay", {}, ring, { width: ring.width ?? rw, height: ring.height ?? rw }, canvas);
  const ringTransform = transformFor(ringBox, ringBase, canvas);
  const ops: OpInput[] = [];
  let ringTrack: string | null = null;
  for (const seg of a.ring.segments) {
    const from = Math.max(a.start, seg.start);
    const to = Math.min(a.end, seg.end);
    // a seamless loop: long stretches are several clips of the same loop back to back
    for (let t = from; to - t > 200_000; t += a.ring.loop) {
      const d = Math.min(a.ring.loop, to - t);
      if (!ringTrack) {
        // a free ripple track, else a new one right under the photo circle
        const mine = b.p.tracks.filter((x) => x.id === RING_TRACK || x.id.startsWith(`${RING_TRACK}_`));
        const hit = mine.find((x) => !x.locked && free(x, a.start, a.end));
        if (hit) ringTrack = hit.id;
        else {
          const id = mine.length ? `${RING_TRACK}_${mine.length + 1}` : RING_TRACK;
          b.add([{ type: "addTrack", kind: "overlay", name: "头像光圈", id, index: b.p.tracks.findIndex((x) => x.id === track) + 1 }]);
          ringTrack = id;
        }
      }
      ops.push({ type: "addClip", trackId: ringTrack, clip: { assetId: ring.id, start: t, duration: d, transform: ringTransform, group: a.group, volume: 0, label: "说话光圈" } });
    }
  }
  b.add(ops);
}

/** A photo avatar ready to place: the photo imported, the ripple rendered, the corner and speech found. */
export interface PreparedAvatar { spec: Omit<PhotoAvatar, "group">; ring?: Asset }

/** Ops placing a prepared avatar (adds the ripple asset when the project does not have it yet). */
export function preparedAvatarOps(b: OpsBuilder, a: PreparedAvatar, group = newGroup()): void {
  if (a.ring && !b.p.assets.some((x) => x.id === a.ring!.id)) b.add([{ type: "addAssets", assets: [a.ring] }]);
  photoAvatarOps(b, { ...a.spec, group });
}

export interface FootageSpec {
  assetId: string;
  start: number;
  duration: number;
  /** source in-point */
  in?: number;
  /** "fill": takes over the frame; "window": a rounded window beside the speaker */
  mode: "fill" | "window";
  volume?: number;
  group: string;
  label?: string;
  focus?: Focus;
}

/** Footage over the speech: full frame (cropped around its subject) or a rounded window on the free side. */
export function footageOps(b: OpsBuilder, f: FootageSpec): void {
  const asset = b.p.assets.find((a) => a.id === f.assetId);
  if (!asset) throw new Error(`找不到素材 ${f.assetId}`);
  const canvas: Size = { width: b.p.settings.width, height: b.p.settings.height };
  const duration = asset.kind === "image" ? f.duration : Math.min(f.duration, Math.max(40_000, asset.duration - (f.in ?? 0)));
  const track = packagingTrack(b, "broll", f.start, f.start + duration);
  const base = { assetId: f.assetId, start: f.start, duration, in: asset.kind === "image" ? 0 : f.in ?? 0, volume: f.volume ?? 0, group: f.group, label: f.label ?? asset.name, fadeIn: 0, fadeOut: 0 };
  if (f.mode === "fill") {
    b.add([{ type: "addClip", trackId: track, clip: { ...base, fit: "cover", ...(f.focus ? { focus: f.focus } : {}) } }]);
    return;
  }
  // window on the side away from the speaker
  const subject = subjectAt(b.p, f.start);
  const right = subject.x < 0.5;
  const wide = canvas.width >= canvas.height;
  const src = sourceSize(asset, canvas);
  const w = wide ? canvas.width * 0.42 : canvas.width * 0.84;
  const h = w / (src.width / src.height);
  const box = wide
    ? { x: right ? canvas.width * 0.54 : canvas.width * 0.04, y: canvas.height * 0.4 - h / 2, w, h }
    : { x: canvas.width * 0.08, y: canvas.height * 0.36, w, h };
  const mask = Mask.parse({ shape: "rounded", radius: 0.06, border: 4, shadow: 0.5 });
  const mbase = baseSize("overlay", {}, asset, { width: src.width, height: src.height }, canvas);
  b.add([{ type: "addClip", trackId: track, clip: { ...base, mask, transform: transformFor(box, mbase, canvas) } }]);
}

/** Graphics that cover the whole picture (full placement on a solid stage) take the place of the main picture. */
export function takesMainPicture(asset: Pick<Asset, "visual">): boolean {
  const p = asset.visual?.params as { placement?: string; bg?: string } | undefined;
  return p?.placement === "full" && p.bg === "solid";
}

/**
 * A rendered graphic (chart, card): on the graphics layer, or on the footage layer when it takes over the
 * picture, so a speaker window stays on top of it.
 */
export function graphicOps(b: OpsBuilder, asset: Asset, start: number, label: string, group?: string): string {
  const track = packagingTrack(b, takesMainPicture(asset) ? "broll" : "gfx", start, start + asset.duration);
  const id = `clp_${nanoid(8)}`;
  // the same rendered file already in the project (added earlier under another id): addAssets would skip this
  // one by its path, so the clip must point at that asset
  const known = b.p.assets.find((a) => a.id === asset.id) ?? b.p.assets.find((a) => a.path === asset.path);
  b.add([
    ...(known ? [] : [{ type: "addAssets" as const, assets: [asset] }]),
    { type: "addClip", trackId: track, clip: { id, assetId: known?.id ?? asset.id, start, duration: asset.duration, label, ...(group ? { group } : {}) } },
  ]);
  return id;
}

export const newGroup = () => `grp_${nanoid(6)}`;

/** All clips of the packaging layers (to clear a previous packaging before applying a new one). */
export function packagingClipIds(p: Project): string[] {
  return p.tracks.filter((t) => t.id.startsWith("trk_pkg_")).flatMap((t) => t.clips.map((c) => c.id));
}

export { OVERLAY_WIDTH };
