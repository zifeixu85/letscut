import { captionPx } from "../captions.ts";
import { TextStyle, type Asset, type Clip, type OutputFormat, type Project, type Settings, type Track } from "../model.ts";
import { DEFAULT_FOCUS, baseSize, clipGeometry, maskWindow, sourceSize, transformFor, type Rect, type Size } from "./layout.ts";
import { Mask } from "../model.ts";
import { buildVisualHtml } from "./templates.ts";
import { SAFE_CAPTION_Y } from "../safe-area.ts";

/**
 * Size versions: one edit, several output formats. The project's own size is the main version; every other
 * format is derived on demand by `projectForFormat` (main footage re-cropped around its subject or shown
 * over a blurred fill, corner pictures re-anchored, captions moved, parameterised graphics rebuilt for
 * the new size). Per-clip overrides live in `clip.formats[id]`.
 */

export interface FormatInfo { id: string; name: string; w: number; h: number; platforms: string; hint: string }

/** The task kind of 导出全部尺寸 (server/visuals/exports.ts runs it; pages follow it on the project's topic). */
export const FORMATS_TASK = "visuals.formats";

export const FORMATS: FormatInfo[] = [
  { id: "16:9", name: "横屏", w: 16, h: 9, platforms: "B站、YouTube、西瓜视频、电脑端", hint: "横屏长视频、教程、课程" },
  { id: "9:16", name: "竖屏", w: 9, h: 16, platforms: "抖音、快手、视频号、小红书、TikTok、Reels、Shorts", hint: "手机全屏短视频" },
  { id: "1:1", name: "方屏", w: 1, h: 1, platforms: "朋友圈、微博、Instagram 帖子", hint: "信息流里横竖都不吃亏" },
  { id: "4:5", name: "4:5", w: 4, h: 5, platforms: "Instagram / Facebook 信息流、小红书", hint: "信息流里占屏更大" },
  { id: "3:4", name: "3:4", w: 3, h: 4, platforms: "小红书、视频号信息流", hint: "小红书默认比例" },
];

export const formatById = (id: string) => FORMATS.find((f) => f.id === id);
const aspectOf = (f: FormatInfo) => f.w / f.h;

/** Pixel size of a format with the given short side (even numbers). */
export function formatSize(id: string, shortSide = 1080): Size {
  const f = formatById(id);
  if (!f) throw new Error(`没有这个尺寸：${id}`);
  const even = (v: number) => Math.round(v / 2) * 2;
  return f.w >= f.h ? { width: even((shortSide * f.w) / f.h), height: even(shortSide) } : { width: even(shortSide), height: even((shortSide * f.h) / f.w) };
}

/** The format closest to a canvas size (the project's main version). */
export function masterFormatId(s: Pick<Settings, "width" | "height">): string {
  const ar = s.width / s.height;
  let best = FORMATS[0]!;
  for (const f of FORMATS) if (Math.abs(Math.log(aspectOf(f) / ar)) < Math.abs(Math.log(aspectOf(best) / ar))) best = f;
  return best.id;
}

/** Formats this project produces: the main version first, then the extra sizes. */
export function projectFormats(s: Pick<Settings, "width" | "height" | "formats">): string[] {
  const master = masterFormatId(s);
  return [master, ...(s.formats ?? []).map((f) => f.id).filter((id, i, a) => id !== master && formatById(id) && a.indexOf(id) === i)];
}

/** Caption position that suits a format (core/safe-area.ts): tall formats keep captions clear of the platform's text at the bottom. */
export function defaultCaptionY(id: string, masterY: number, masterId: string): number {
  if (id === masterId) return masterY;
  return SAFE_CAPTION_Y[id] ?? masterY;
}

/** How main footage should fill a format by default: crop when that keeps enough, otherwise blur-fill. */
export function defaultFit(sourceAspect: number, canvasAspect: number): "cover" | "blur" {
  return sourceAspect < canvasAspect && canvasAspect / sourceAspect > 2 ? "blur" : "cover";
}

const short = (s: Size) => Math.min(s.width, s.height);

/** Re-place a corner / free picture: same anchor (edge or centre), size and margins relative to the short side. */
export function reanchor(box: Rect, from: Size, to: Size): Rect {
  const k = short(to) / short(from);
  let w = box.w * k;
  let h = box.h * k;
  const fit = Math.min(1, (to.width * 0.96) / w, (to.height * 0.96) / h);
  w *= fit;
  h *= fit;
  const axis = (pos: number, len: number, total: number, newLen: number, newTotal: number) => {
    const before = pos;
    const after = total - (pos + len);
    const centre = pos + len / 2;
    if (Math.abs(centre - total / 2) < total * 0.08) return newTotal / 2 + ((centre - total / 2) / total) * newTotal - newLen / 2;
    return before <= after ? Math.max(0, before) * k : newTotal - Math.max(0, after) * k - newLen;
  };
  return { x: axis(box.x, box.w, from.width, w, to.width), y: axis(box.y, box.h, from.height, h, to.height), w, h };
}

/** Estimated width of a single-line text in px (CJK ≈ 1 em, Latin ≈ 0.56 em). */
function textWidth(text: string, px: number): number {
  let em = 0;
  for (const ch of text) em += /[⺀-￯]/.test(ch) ? 1 : ch === " " ? 0.3 : 0.56;
  return em * px;
}

function variantClip(p: Project, t: Track, c: Clip, asset: Asset | undefined, id: string, fmt: OutputFormat, from: Size, to: Size): Clip | null {
  const o = c.formats?.[id];
  if (o?.hidden) return null;
  const withOverride = (clip: Clip): Clip => (o?.transform ? { ...clip, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ...clip.transform, ...o.transform } } : clip);
  if (t.kind === "text" && c.text) {
    const st = TextStyle.parse({ ...p.settings.captionStyle, size: 96, y: 0.45, ...c.style });
    const scale = c.transform?.scale ?? 1;
    const px = captionPx(st.size, to) * scale;
    const longest = Math.max(...c.text.split("\n").map((line) => textWidth(line, px)));
    const fitScale = longest > to.width * 0.86 ? (to.width * 0.86) / longest : 1;
    return withOverride(fitScale < 1 ? { ...c, transform: { x: 0, y: 0, rotation: 0, opacity: 1, ...c.transform, scale: Math.round(scale * fitScale * 1000) / 1000 } } : c);
  }
  if ((t.kind !== "video" && t.kind !== "overlay") || !asset || asset.kind === "audio") return c;
  const focus = o?.focus ?? c.focus;
  if (asset.role === "graphic") return withOverride(c); // full-frame graphics: rebuilt (parameterised) or fitted
  if (c.fit === "cover") return withOverride({ ...c, ...(focus ? { focus } : {}) });
  if (t.kind === "video" && !c.mask) {
    const src = sourceSize(asset, from);
    const fit = fmt.fit ?? defaultFit(src.width / src.height, to.width / to.height);
    const sameShape = Math.abs(Math.log((src.width / src.height) / (to.width / to.height))) < 0.02;
    if (sameShape) return withOverride(c);
    // a punch-in on footage that already filled the main version carries over as extra zoom
    const masterBase = baseSize("video", c, asset, src, from);
    const filled = masterBase.width >= from.width - 1 && masterBase.height >= from.height - 1;
    const zoom = filled ? Math.max(1, c.transform?.scale ?? 1) : 1;
    if (fit === "blur") return withOverride({ ...c, fit: "contain", backdrop: "blur", transform: { x: 0, y: 0, rotation: 0, opacity: 1, ...c.transform, scale: 1 } });
    return withOverride({ ...c, fit: "cover", focus: focus ?? DEFAULT_FOCUS, transform: { x: 0, y: 0, rotation: c.transform?.rotation ?? 0, opacity: c.transform?.opacity ?? 1, scale: zoom } });
  }
  if (o?.transform) return withOverride(c);
  // corner pictures and free overlays keep their anchor, size and margins relative to the short side
  const g = clipGeometry(from, t.kind, c, asset);
  const target = reanchor(g.box, from, to);
  const content = c.mask ? (() => { const w = maskWindow(sourceSize(asset, from), Mask.parse(c.mask)); return { width: w.w, height: w.h }; })() : sourceSize(asset, from);
  const base = baseSize(t.kind, c, asset, content, to);
  return { ...c, transform: transformFor(target, base, to, { rotation: c.transform?.rotation ?? 0, opacity: c.transform?.opacity ?? 1 }) };
}

/** The project laid out in another output size. The main version (the project's own size) is returned as is. */
export function projectForFormat(p: Project, id: string): Project {
  const master = masterFormatId(p.settings);
  if (id === master || !formatById(id)) return p;
  const from: Size = { width: p.settings.width, height: p.settings.height };
  const to = formatSize(id, Math.min(from.width, from.height));
  const fmt: OutputFormat = p.settings.formats?.find((f) => f.id === id) ?? { id };
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const captionStyle = {
    ...p.settings.captionStyle,
    y: fmt.captionY ?? defaultCaptionY(id, p.settings.captionStyle.y, master),
    size: Math.round(p.settings.captionStyle.size * (fmt.captionScale ?? 1)),
  };
  const tracks = p.tracks.map((t) => ({
    ...t,
    clips: t.clips.flatMap((c) => {
      const v = variantClip(p, t, c, c.assetId ? assets.get(c.assetId) : undefined, id, fmt, from, to);
      return v ? [v] : [];
    }),
  }));
  const used = new Set(tracks.flatMap((t) => t.clips.map((c) => c.assetId)));
  const variantAssets = p.assets.map((a) => {
    if (!a.visual || !used.has(a.id)) return a;
    const seconds = a.duration / 1e6;
    // the file still has the main version's size until renderVariantGraphics renders this HTML
    return { ...a, html: buildVisualHtml(a.visual, to, seconds) };
  });
  return { ...p, settings: { ...p.settings, width: to.width, height: to.height, captionStyle }, tracks, assets: variantAssets };
}

/** File-name tag of a format, e.g. "9x16". */
export const formatTag = (id: string) => id.replace(":", "x");
