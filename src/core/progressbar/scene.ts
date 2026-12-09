import type { Project } from "../model.ts";
import { barPalette, barStyle, type BarPalette } from "./catalog.ts";
import { barRect, labelPx, textEm, type BarRect } from "./layout.ts";
import { barSpec, barTimeline, type BarSegment, type BarTimeline } from "./timeline.ts";

/**
 * The bar as layers, the way it is made by hand in an editor: what lies under, the progress revealed by a soft-edged
 * mask moving left to right, a head that moves with it, and pieces shown for a stretch of time. The preview plays these
 * layers in a page; the export draws the same layers once and moves them with FFmpeg (graph.ts). One description, so the
 * two cannot drift apart.
 */

export interface TimedLayer {
  html: string;
  /** seconds from the start of the bar */
  from: number;
  to: number;
  fadeIn: number;
  fadeOut: number;
  /** px it rises while fading in */
  rise: number;
  /** moves with the head, staying inside the bar */
  follow: boolean;
  /** half its width in px, for staying inside the bar */
  half: number;
}

export interface BarScene {
  style: string;
  width: number;
  height: number;
  /** seconds on screen */
  duration: number;
  /** how far the progress had run when the bar appears, and how long it takes from left to right (seconds; see BarTiming) */
  lead: number;
  axis: number;
  /** width of the mask's soft edge in px */
  soft: number;
  under: string;
  wipe: string;
  head?: string;
  timed: TimedLayer[];
}

/** Single quotes: this goes inside style="…". */
const FONT = "'PingFang SC','Hiragino Sans GB','Heiti SC',sans-serif";
/** The soft edge of a band, as a fraction of its width: what the reference video has. */
const BAND_SOFT = 0.04;
const FADE = 0.22;
const PULSE = 0.5;

const px = (v: number) => `${v.toFixed(1)}px`;
const seconds = (us: number) => Math.round(us / 1000) / 1000;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const box = (x: number, y: number, w: number, h: number, css = "") => `position:absolute;left:${px(x)};top:${px(y)};width:${px(w)};height:${px(h)};${css}`;

function bandLabels(segments: BarSegment[], r: BarRect, size: number, color: string): string {
  return segments.filter((s) => s.title).map((s) => {
    const left = s.from * r.w;
    const width = (s.to - s.from) * r.w;
    // too narrow for even one character: a clipped title says nothing
    if (width < size * 2) return "";
    return `<div style="${box(left, 0, width, r.h, `padding:0 ${px(size * 0.4)};box-sizing:border-box;color:${color};font:700 ${px(size)}/${px(r.h)} ${FONT};text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`)}">${escapeHtml(s.title)}</div>`;
  }).join("");
}

function bandTicks(segments: BarSegment[], r: BarRect, color: string): string {
  const w = Math.max(1.5, r.h * 0.04);
  return segments.slice(1).map((s) => `<div style="${box(s.from * r.w, r.h * 0.22, w, r.h * 0.56, `background:${color};opacity:0.5;transform:translateX(-50%);`)}"></div>`).join("");
}

function band(t: BarTimeline, r: BarRect, c: BarPalette): Partial<BarScene> {
  const size = labelPx(t.segments, r.w, r.h);
  const layer = (fill: string, text: string) => `<div style="${box(0, 0, r.w, r.h, `background:${fill};`)}"></div>${bandLabels(t.segments, r, size, text)}${bandTicks(t.segments, r, text)}`;
  return { under: layer(c.track, c.label), wipe: layer(c.fill, c.ink), soft: Math.round(r.w * BAND_SOFT), timed: [] };
}

function line(t: BarTimeline, r: BarRect, c: BarPalette): Partial<BarScene> {
  const gap = t.segments.length > 1 ? Math.max(3, r.h * 0.6) : 0;
  const cells = (color: string) => t.segments.map((s, i) => {
    const left = s.from * r.w + (i ? gap / 2 : 0);
    const right = s.to * r.w - (i + 1 < t.segments.length ? gap / 2 : 0);
    return `<div style="${box(left, 0, right - left, r.h, `background:${color};border-radius:${px(r.h / 2)};`)}"></div>`;
  }).join("");
  return { under: cells(c.track), wipe: cells(c.fill), soft: 2, timed: [] };
}

function beads(t: BarTimeline, r: BarRect, c: BarPalette, below: boolean): Partial<BarScene> {
  const unit = r.h / 10;
  const thick = unit * 1.1;
  const dot = unit * 3.4;
  const lineY = below ? dot / 2 : r.h - dot / 2;
  const inset = dot / 2;
  const rail = (color: string) => `<div style="${box(0, lineY - thick / 2, r.w, thick, `background:${color};border-radius:${px(thick)};`)}"></div>`;
  const nodes = (color: string) => t.segments.slice(1).map((s) => `<div style="${box(s.from * r.w - unit * 1.1, lineY - unit * 1.1, unit * 2.2, unit * 2.2, `background:${color};border-radius:50%;`)}"></div>`).join("");
  const size = unit * 3.2;
  const tagH = unit * 4.8;
  const tagY = below ? r.h - tagH : 0;
  const tag = (s: BarSegment): TimedLayer => {
    const width = Math.min(r.w, textEm(s.title) * size + unit * 4);
    return {
      html: `<div style="${box((r.w - width) / 2, tagY, width, tagH, `box-sizing:border-box;background:${c.fill};color:${c.ink};border-radius:${px(unit * 1.4)};font:700 ${px(size)}/${px(tagH)} ${FONT};text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`)}">${escapeHtml(s.title)}</div>`,
      from: seconds(s.start - t.start), to: seconds(s.end - t.start), fadeIn: FADE, fadeOut: 0, rise: unit * (below ? -1.2 : 1.2), follow: true, half: width / 2,
    };
  };
  const pulse = (s: BarSegment): TimedLayer => {
    const from = seconds(s.start - t.start);
    return {
      html: `<div style="${box(s.from * r.w - unit * 2.4, lineY - unit * 2.4, unit * 4.8, unit * 4.8, `border-radius:50%;background:${c.fill};opacity:0.55;`)}"></div>`,
      from, to: from + PULSE, fadeIn: 0.1, fadeOut: PULSE - 0.1, rise: 0, follow: false, half: 0,
    };
  };
  return {
    under: rail(c.track) + nodes(c.track),
    wipe: rail(c.fill) + nodes(c.fill),
    head: `<div style="${box(r.w / 2 - dot / 2, lineY - dot / 2, dot, dot, `background:#FFFFFF;border-radius:50%;box-shadow:0 0 0 ${px(unit * 0.7)} ${c.fill};`)}"></div>`,
    soft: Math.round(inset),
    timed: [...t.segments.filter((s) => s.title).map(tag), ...t.segments.slice(1).map(pulse)],
  };
}

/** The layers of this project's bar in its size; null when it has none. */
export function barScene(p: Project): BarScene | null {
  const t = barTimeline(p);
  if (!t) return null;
  const spec = barSpec(p);
  const style = barStyle(spec.style);
  const r = barRect(p);
  const colours = barPalette(spec);
  // the title of the animated style sits on the side with more room
  const below = r.y + r.h / 2 < p.settings.height / 2;
  const parts = style.id === "line" ? line(t, r, colours) : style.id === "beads" ? beads(t, r, colours, below) : band(t, r, colours);
  return {
    style: style.id, width: r.w, height: r.h, duration: seconds(t.duration), lead: seconds(t.start - t.axisStart), axis: seconds(t.axisEnd - t.axisStart),
    soft: 1, under: "", wipe: "", timed: [], ...parts,
  };
}

/** How far the progress has come `t` seconds after the bar appears, 0–1. */
export const progressAt = (s: Pick<BarScene, "lead" | "axis">, t: number): number => Math.min(1, Math.max(0, (t + s.lead) / s.axis));

const page = (body: string, script: string) => `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">${body}<script>${script}</script></body></html>`;

const safeJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

/** A page that plays the bar: the graphic bridge seeks it through window.render(t). */
export function barPreviewPage(s: BarScene): string {
  const layer = (id: string, html: string) => `<div id="${id}" style="position:absolute;left:0;top:0;width:${s.width}px;height:${s.height}px;overflow:hidden;">${html}</div>`;
  const body = [
    layer("under", s.under),
    layer("wipe", s.wipe),
    s.head ? layer("head", s.head) : "",
    ...s.timed.map((l, i) => layer(`t${i}`, l.html)),
  ].join("");
  const data = safeJson({ w: s.width, lead: s.lead, axis: s.axis, soft: s.soft, timed: s.timed.map(({ html: _html, ...l }) => l) });
  const script = `(function(){
var S=${data},wipe=document.getElementById("wipe"),head=document.getElementById("head");
var tags=S.timed.map(function(l,i){return document.getElementById("t"+i);});
function clamp(v,a,b){return Math.min(b,Math.max(a,v));}
window.render=function(t){
  var p=clamp((t+S.lead)/S.axis,0,1),edge=p*(S.w+S.soft),m="linear-gradient(90deg,#000 "+(edge-S.soft)+"px,transparent "+edge+"px)";
  wipe.style.webkitMaskImage=m;wipe.style.maskImage=m;
  if(head)head.style.transform="translateX("+(p*S.w-S.w/2)+"px)";
  S.timed.forEach(function(l,i){
    var on=t>=l.from&&t<l.to,el=tags[i];
    el.style.display=on?"block":"none";
    if(!on)return;
    var a=l.fadeIn?clamp((t-l.from)/l.fadeIn,0,1):1,z=l.fadeOut?clamp((l.to-t)/l.fadeOut,0,1):1;
    var x=l.follow?clamp(p*S.w-S.w/2,l.half-S.w/2,S.w/2-l.half):0;
    el.style.opacity=Math.min(a,z);
    el.style.transform="translate("+x+"px,"+(l.rise*(1-a))+"px)";
  });
};
window.render(0);
})();`;
  return page(body, script);
}

/** A page showing one layer per second, for the renderer to draw each to a transparent picture. `names` says which is which. */
export function barLayerPage(s: BarScene): { page: string; names: string[] } {
  const layers: Array<[string, string]> = [["under", s.under], ["wipe", s.wipe], ...(s.head ? [["head", s.head] as [string, string]] : []), ...s.timed.map((l, i) => [`t${i}`, l.html] as [string, string])];
  const body = layers.map(([name, html]) => `<div data-layer="${name}" style="display:none;position:absolute;left:0;top:0;width:${s.width}px;height:${s.height}px;overflow:hidden;">${html}</div>`).join("");
  const script = `(function(){var L=document.querySelectorAll("[data-layer]");window.render=function(t){var n=Math.round(t);L.forEach(function(el,i){el.style.display=i===n?"block":"none";});};window.render(0);})();`;
  return { page: page(body, script), names: layers.map(([name]) => name) };
}
