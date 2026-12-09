import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Box, TextSample } from "../../core/checkup/model.ts";
import { US, type Asset, type Clip, type Project, type Track } from "../../core/model.ts";
import { COMPOSITION_TEMPLATE } from "../../core/composition/bundle.ts";
import { clipGeometry, type ClipGeometry } from "../../core/visuals/layout.ts";
import { buildVisualHtml } from "../../core/visuals/templates.ts";
import { usesThree, usesWebGL } from "../../core/visuals/three.ts";
import { PORT, WEB_DIST } from "../config.ts";
import { dropSnapshot, putSnapshot, snapshotsServed } from "../visuals/snapshots.ts";
import { measureText, type MeasuredText, type MeasurePage } from "./measure.ts";

/** Everything that puts text on screen, measured: captions and titles once they have settled, graphics at several moments. */

/** A composition can run for minutes: look this often, at most this many times. */
const COMPOSITION_STEP = 0.5;
const COMPOSITION_LOOKS = 600;
/** Short graphics enter and leave; the middle of the clip shows them standing. */
const GRAPHIC_LOOKS = [0.35, 0.5, 0.7];
const MAX_PAGES = 300;
/** text within this many canvas px of height is on the same row of a graphic */
const ROW = 24;

interface PagePlan { page: MeasurePage; clip: Clip; track: Track; depth: number; asset: Asset; from: number; /** a look at the very first frame of the video (第一帧就是封面), kept apart from the layout looks */ opening?: boolean }

/** a graphic starting this close to 0:00 is on the first frame */
const OPENING_US = 40_000;

function pageHtml(p: Project, a: Asset): string | null {
  if (a.html) return a.html;
  if (!a.visual) return null;
  return buildVisualHtml(a.visual, { width: a.width ?? p.settings.width, height: a.height ?? p.settings.height }, a.duration / US);
}

function looks(a: Asset, from: number, to: number): number[] {
  if (a.visual?.template !== COMPOSITION_TEMPLATE) return GRAPHIC_LOOKS.map((k) => from + k * (to - from));
  const step = Math.max(COMPOSITION_STEP, (to - from) / COMPOSITION_LOOKS);
  return Array.from({ length: Math.max(1, Math.floor((to - from) / step)) }, (_, i) => from + (i + 0.5) * step);
}

function planPages(p: Project): { plans: PagePlan[]; left: string[] } {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const plans: PagePlan[] = [];
  const left: string[] = [];
  for (const [depth, track] of p.tracks.entries()) {
    if ((track.kind !== "video" && track.kind !== "overlay") || track.hidden) continue;
    for (const clip of track.clips) {
      const asset = clip.assetId ? assets.get(clip.assetId) : undefined;
      const html = asset ? pageHtml(p, asset) : null;
      if (!asset || !html) continue;
      const name = clip.label ?? asset.name;
      if (usesThree(html) || usesWebGL(html)) { left.push(`${name}（3D，文字画在画布里量不到）`); continue; }
      if (plans.length >= MAX_PAGES) { left.push(name); continue; }
      const from = clip.in / US;
      const to = from + (clip.duration * clip.speed) / US;
      const size = { width: asset.width ?? p.settings.width, height: asset.height ?? p.settings.height };
      plans.push({ clip, track, depth, asset, from, page: { name, html, ...size, times: looks(asset, from, to) } });
      // what text the first frame shows: a look of its own, so text still flying in there is no layout problem
      if (clip.start <= OPENING_US) plans.push({ clip, track, depth, asset, from, opening: true, page: { name: `${name}（第一帧）`, html, ...size, times: [from + (OPENING_US - clip.start) / US / 2] } });
    }
  }
  return { plans, left };
}

/** Page px to canvas px through the clip's layout (rotation ignored). */
function toCanvas(g: ClipGeometry, r: Box): Box {
  const full = g.crop ?? { x: 0, y: 0, w: g.source.width, h: g.source.height };
  const x = (v: number) => g.box.x + ((v - full.x) * g.box.w) / full.w;
  const y = (v: number) => g.box.y + ((v - full.y) * g.box.h) / full.h;
  return [x(r[0]), y(r[1]), x(r[2]), y(r[3])];
}

const beyond = (r: Box, w: number, h: number) => r[0] < -1 || r[1] < -1 || r[2] > w + 1 || r[3] > h + 1;
const offPage = (r: Box, w: number, h: number) => r[2] <= 0 || r[0] >= w || r[3] <= 0 || r[1] >= h;

function graphicSamples(p: Project, plan: PagePlan, look: number, t: number, texts: MeasuredText[]): TextSample[] {
  const { clip, track, depth, asset, from, page } = plan;
  const g = clipGeometry({ width: p.settings.width, height: p.settings.height }, track.kind, clip, asset);
  const at = clip.start / US + (t - from) / clip.speed;
  // a page that does not fill the canvas cuts its own text at its edge, whatever is around it on the canvas
  const smaller = g.box.w < p.settings.width || g.box.h < p.settings.height;
  return texts.filter((x) => !offPage(x.rect, page.width, page.height)).map((x) => {
    const rect = toCanvas(g, x.rect);
    return { t: at, from: "graphic", key: `${clip.id}:${Math.round(rect[1] / ROW)}`, look, depth, text: x.text, rect, clipped: x.clipped || (smaller && beyond(x.rect, page.width, page.height)), cut: x.cut };
  });
}

/** One sample for a whole caption, however many pieces its template draws it in. */
function clipSample(c: Clip, from: "caption" | "text", at: number, drawn: MeasuredText[]): TextSample[] {
  // the page draws every clip showing at that moment: only this clip's pieces are about this clip
  const texts = drawn.filter((x) => x.clip === c.id);
  if (!texts.length) return [];
  const rect: Box = [Math.min(...texts.map((x) => x.rect[0])), Math.min(...texts.map((x) => x.rect[1])), Math.max(...texts.map((x) => x.rect[2])), Math.max(...texts.map((x) => x.rect[3]))];
  return [{ t: at / US, from, key: c.id, text: c.text ?? texts[0]!.text, rect, clipped: texts.some((x) => x.clipped), cut: texts.some((x) => x.cut) }];
}

const settled = (c: Clip) => c.start + Math.min(c.duration / 2, 900_000);

/**
 * left: text that cannot be measured by nature; broken: text that should have been and was not; opening: text visible
 * on the first frame (faded-out text does not count; null: could not be looked at), apart from what the layout checks read.
 */
export interface Onscreen { samples: TextSample[]; left: string[]; broken: string[]; opening: TextSample[] | null }

export async function onscreenText(p: Project, opts: { signal?: AbortSignal; onProgress?: (x: number) => void } = {}): Promise<Onscreen> {
  const { plans, left } = planPages(p);
  const lines = p.tracks.filter((t) => (t.kind === "caption" || t.kind === "text") && !t.hidden).flatMap((t) => t.clips.filter((c) => c.text).map((c) => ({ c, kind: t.kind as "caption" | "text" })));
  const canDraw = existsSync(join(WEB_DIST, "index.html"));
  if (lines.length && !canDraw) left.push("字幕和标题（这台电脑上没有界面文件）");
  const origin = `http://127.0.0.1:${PORT}/`;
  // the caption page reads the project from the server: point it at exactly this project
  const token = snapshotsServed() ? putSnapshot(p) : null;
  try {
    const { captions, pages, captionError } = await measureText({
      width: p.settings.width, height: p.settings.height,
      ...(canDraw && lines.length ? {
        url: `${origin}?surface=captions&project=${encodeURIComponent(p.id)}`, allow: origin,
        redirect: token ? { from: `${origin}api/projects/${encodeURIComponent(p.id)}`, to: `${origin}api/visuals/snapshot/${token}` } : undefined,
        captions: lines.map(({ c, kind }) => ({ id: c.id, kind, us: settled(c) })),
      } : {}),
      pages: plans.map((x) => x.page),
    }, opts);
    const byId = new Map(lines.map((l) => [l.c.id, l]));
    const drawn = pages.map((m, i) => (m.seen ?? []).flatMap((s, look) => graphicSamples(p, plans[i]!, look, s.t, s.texts)));
    const samples = [
      ...captions.flatMap((m) => { const l = byId.get(m.id)!; return clipSample(l.c, l.kind, settled(l.c), m.texts); }),
      ...drawn.filter((_, i) => !plans[i]!.opening).flat(),
    ];
    // captions and titles on at 0:00, looked at on the first frame itself (a template may still be bringing them in)
    const first = canDraw ? lines.filter(({ c }) => c.start <= OPENING_US) : [];
    const firstSeen = first.length ? await measureText({
      width: p.settings.width, height: p.settings.height,
      url: `${origin}?surface=captions&project=${encodeURIComponent(p.id)}`, allow: origin,
      redirect: token ? { from: `${origin}api/projects/${encodeURIComponent(p.id)}`, to: `${origin}api/visuals/snapshot/${token}` } : undefined,
      captions: first.map(({ c, kind }) => ({ id: c.id, kind, us: OPENING_US / 2 })),
    }, { signal: opts.signal }).catch(() => null) : null; // not looked at: the first-frame check says nothing rather than guess
    const opening = firstSeen && !firstSeen.captionError
      ? [...drawn.filter((_, i) => plans[i]!.opening).flat(), ...firstSeen.captions.flatMap((m) => { const l = byId.get(m.id)!; return clipSample(l.c, l.kind, OPENING_US / 2, m.texts); })]
      : first.length ? null : drawn.filter((_, i) => plans[i]!.opening).flat();
    return { samples, opening, left, broken: [...(captionError ? [`字幕和标题（${captionError}）`] : []), ...pages.filter((m) => m.error).map((m) => `${m.name}（打不开：${m.error}）`)] };
  } finally {
    if (token) dropSnapshot(token);
  }
}
