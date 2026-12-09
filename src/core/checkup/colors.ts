import { hexDelta, nearestSwatch, normalizeHex, type Swatch } from "../brand/color.ts";
import type { FactColor } from "../brand/facts.ts";
import type { Project } from "../model.ts";
import { clockOf, findingOf, quote, type Finding, type Hit } from "./model.ts";

/**
 * 颜色: brand colours are facts, so they are measured. Before export the colours the edit asks for are compared
 * with the brand's (a colour a little off one is a typo of it); in the finished file the brand colours and the
 * caption colour are measured in the frames. Differences are CIEDE2000: under about 1.5 nobody sees it, video
 * encoding alone moves flat colours by up to about 3.
 */

const US = 1_000_000;
/** a colour the edit asks for this close to a brand colour is that colour; closer than INVISIBLE it does not matter */
const INVISIBLE = 1.5;
const MEANT = 10;
/** in the file: this close is the brand colour (encoding included) */
export const ON_COLOR = 5;
/** further than ON_COLOR and within this, a colour is a brand colour gone off */
const NEAR_COLOR = 15;
/** a swatch this big (share of the frame) is something on screen, not a few edge pixels */
const MIN_SHARE = 0.02;
/** caption letters measured further than this from their colour */
const CAPTION_OFF = 8;

export interface DeclaredColor { t: number; where: string; hex: string }

const HEX_IN = /#[0-9a-fA-F]{6}\b/g;

/** Colours the edit itself asks for: the caption style, titles, graphics' settings and pages. */
export function declaredColors(p: Project): DeclaredColor[] {
  const out: DeclaredColor[] = [];
  const add = (t: number, where: string, value: unknown) => {
    const hex = typeof value === "string" ? normalizeHex(value) : null;
    if (hex) out.push({ t, where, hex });
  };
  add(0, "字幕样式", p.settings.captionStyle.color);
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  for (const t of p.tracks) {
    if (t.hidden) continue;
    for (const c of t.clips) {
      const at = c.start / US;
      if (t.kind === "text") add(at, `标题${quote(c.text ?? "")}`, c.style?.color);
      if (t.kind === "caption" && c.style?.color) add(at, `字幕${quote(c.text ?? "")}`, c.style.color);
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      if (a?.role !== "graphic") continue;
      const name = `图形「${(c.label ?? a.name).slice(0, 14)}」`;
      for (const v of Object.values(a.visual?.params ?? {})) add(at, name, v);
      for (const m of new Set((a.html ?? "").match(HEX_IN) ?? [])) add(at, name, m);
    }
  }
  return out;
}

/** Colours a little off a brand colour: meant to be it, typed or picked wrong. */
export function declaredColorFindings(declared: readonly DeclaredColor[], brand: readonly FactColor[]): Finding[] {
  if (!brand.length) return [];
  const seen = new Set<string>();
  const hits: Hit[] = [];
  for (const d of declared) {
    const near = brand.map((b) => ({ b, d: hexDelta(b.hex, d.hex) })).sort((x, y) => x.d - y.d)[0]!;
    if (near.d <= INVISIBLE || near.d > MEANT) continue;
    const key = `${d.where}|${d.hex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ t: d.t, note: `${clockOf(d.t)} ${d.where}用的 ${d.hex}，品牌${near.b.name} ${near.b.hex}（色差 ${near.d.toFixed(1)}）` });
  }
  return findingOf("suggest", "color", "颜色和品牌色差一点", hits, { how: "换成品牌色的准确色值", basis: "inferred" });
}

/** Brand colours a declared colour already stands for (their drift in the file has that one cause). */
export function explainedBrandColors(declared: readonly DeclaredColor[], brand: readonly FactColor[]): Set<string> {
  return new Set(brand.filter((b) => declared.some((d) => { const x = hexDelta(b.hex, d.hex); return x > INVISIBLE && x <= MEANT; })).map((b) => b.hex));
}

export interface FrameColors { t: number; swatches: Swatch[] }
export interface CaptionLook { t: number; text: string; swatches: Swatch[] }

export interface ColorTargets {
  brand: readonly FactColor[];
  /** the caption letters' colour: the brand's caption colour, else the caption style's */
  caption?: { hex: string; from: "brand" | "style" };
  /** brand colours whose drift has another finding already */
  explained?: ReadonlySet<string>;
}

/** In the finished file: a brand colour that only shows up a little off, and caption letters in another colour. */
export function measuredColorFindings(frames: readonly FrameColors[], captions: readonly CaptionLook[], targets: ColorTargets): Finding[] {
  const out: Finding[] = [];
  const brandHits: Hit[] = [];
  for (const b of targets.brand.filter((x) => x.role === "main" || x.role === "accent")) {
    if (targets.explained?.has(b.hex)) continue;
    const on = frames.some((f) => f.swatches.some((s) => s.share >= MIN_SHARE / 4 && hexDelta(b.hex, s.hex) <= ON_COLOR));
    if (on) continue;
    const near = frames.flatMap((f) => f.swatches.filter((s) => s.share >= MIN_SHARE).map((s) => ({ f, s, d: hexDelta(b.hex, s.hex) })))
      .filter((x) => x.d > ON_COLOR && x.d <= NEAR_COLOR).sort((x, y) => x.d - y.d);
    if (near.length < 2) continue;
    const best = near[0]!;
    brandHits.push({ t: best.f.t, note: `${clockOf(best.f.t)} 品牌${b.name} ${b.hex} 在成片里量出来是 ${best.s.hex}（色差 ${best.d.toFixed(1)}，看得出来）` });
  }
  out.push(...findingOf("suggest", "color", "品牌色偏了", brandHits, { how: "检查这处用的色值、滤镜和调色，改回品牌色", basis: "inferred" }));
  const target = targets.caption;
  if (target && captions.length) {
    const looks = captions.map((c) => ({ c, n: nearestSwatch(target.hex, c.swatches) })).filter((x) => x.n);
    const off = looks.filter((x) => x.n!.delta > CAPTION_OFF);
    if (off.length && off.length * 2 >= looks.length) {
      const first = off[0]!;
      out.push(...findingOf("suggest", "color", "字幕颜色不对", [{
        t: first.c.t,
        note: `${clockOf(first.c.t)} 字幕${quote(first.c.text, 10)}量出来最接近的是 ${first.n!.swatch.hex}，${target.from === "brand" ? "品牌字幕色" : "字幕样式"}是 ${target.hex}（${off.length}/${looks.length} 处不对）`,
      }], { how: "看字幕模板、描边和调色有没有把字的颜色改掉", basis: "observed" }));
    }
  }
  return out;
}
