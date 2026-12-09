import { units, type Enter, type Theme } from "./themes.ts";
import type { Rect, Size } from "./layout.ts";
import { STAGE_DIM, type Look } from "./surface.ts";

/**
 * Shared page shell for parameterised graphics. Every animation is a CSS animation with explicit delays
 * (the renderer pauses and seeks them per frame) or is driven by `window.render(t)` (number counters), so a
 * frame at time t is identical in the live preview and in the exported video.
 */

export type Placement = "auto" | "full" | "left" | "right" | "top" | "bottom" | "center";
export const PLACEMENTS: Array<{ id: Placement; name: string }> = [
  { id: "auto", name: "自动（避开人脸）" }, { id: "full", name: "占满画面" }, { id: "right", name: "右侧" }, { id: "left", name: "左侧" },
  { id: "top", name: "上方" }, { id: "bottom", name: "下方" }, { id: "center", name: "居中" },
];

export interface Ctx {
  W: number;
  H: number;
  /** canvas px per design unit (short side / 1080) */
  u: number;
  /** seconds */
  duration: number;
  theme: Theme;
  shape: "wide" | "tall" | "square";
}

export function makeCtx(size: Size, duration: number, theme: Theme): Ctx {
  const ar = size.width / size.height;
  const shape = ar >= 1.2 ? "wide" : ar <= 0.85 ? "tall" : "square";
  // phones show a portrait frame full width: graphics read larger there
  const boost = shape === "tall" ? 1.28 : shape === "square" ? 1.1 : 1;
  return { W: size.width, H: size.height, u: (Math.min(size.width, size.height) / 1080) * boost, duration, theme, shape };
}

const F = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
/**
 * Panel rectangle (fractions of the canvas) for a placement. Every panel ends above the caption band (a line of
 * captions sits at about 72–86 % of the height). Portrait and square frames have no room at the sides: their
 * side placements are the band above the speaker's head, where a chart reads like 「上图下人」.
 */
const PANELS: Record<Ctx["shape"], Record<Exclude<Placement, "auto">, Rect>> = {
  wide: { full: F(0.18, 0.08, 0.64, 0.63), right: F(0.535, 0.1, 0.42, 0.62), left: F(0.045, 0.1, 0.42, 0.62), top: F(0.15, 0.05, 0.7, 0.33), bottom: F(0.15, 0.39, 0.7, 0.32), center: F(0.22, 0.18, 0.56, 0.52) },
  tall: { full: F(0.05, 0.14, 0.9, 0.48), right: F(0.04, 0.05, 0.92, 0.3), left: F(0.04, 0.05, 0.92, 0.3), top: F(0.04, 0.05, 0.92, 0.3), bottom: F(0.04, 0.36, 0.92, 0.26), center: F(0.06, 0.22, 0.88, 0.36) },
  square: { full: F(0.07, 0.1, 0.86, 0.62), right: F(0.07, 0.05, 0.86, 0.33), left: F(0.07, 0.05, 0.86, 0.33), top: F(0.07, 0.05, 0.86, 0.33), bottom: F(0.07, 0.42, 0.86, 0.32), center: F(0.12, 0.2, 0.76, 0.46) },
};

/** Placement on this canvas: "auto" is the template's own choice; portrait and square frames use the top band. */
export function resolvePlacement(p: Placement | undefined, ctx: Ctx, preferred: Exclude<Placement, "auto"> = "right"): Exclude<Placement, "auto"> {
  if (!p || p === "auto") return ctx.shape === "wide" ? preferred : preferred === "full" || preferred === "center" ? preferred : "top";
  return p;
}

/**
 * Smallest text a phone shows comfortably: about 13 pt for a portrait video on a phone (36 px of a 1080-wide
 * frame), 30 px of a landscape frame.
 */
export const minText = (ctx: Pick<Ctx, "shape" | "u">): number => (ctx.shape === "tall" ? 36 : ctx.shape === "square" ? 33 : 30) * (ctx.u / unitBoost(ctx.shape));
const unitBoost = (shape: Ctx["shape"]) => (shape === "tall" ? 1.28 : shape === "square" ? 1.1 : 1);
/** A text size given in design units, never below the readable minimum. */
export const txt = (ctx: Pick<Ctx, "shape" | "u">, units: number): number => Math.max(units * ctx.u, minText(ctx));

const WORDS = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("zh", { granularity: "word" }) : undefined;
const HAN = /^\p{Script=Han}$/u;

/**
 * Pieces a line may break between: words (百万, 订单), a lone Chinese character joined to the word after it
 * (门店, 小程序: the dictionary splits these), a number or letter joined to the character after it (100万, A轮).
 */
export function wordGroups(s: string): string[] {
  const segs = WORDS ? [...WORDS.segment(s)].map((x) => x.segment) : [...s];
  const out: string[] = [];
  let lone = "";
  for (const seg of segs) {
    const last = out.at(-1);
    if (!lone && last && /[\dA-Za-z]$/.test(last) && HAN.test(seg)) out[out.length - 1] = last + seg;
    else if (lone && /^[\p{Script=Han}\p{L}\d]/u.test(seg)) { out.push(lone + seg); lone = ""; }
    else {
      if (lone) out.push(lone);
      lone = HAN.test(seg) ? seg : "";
      if (!lone) out.push(seg);
    }
  }
  if (lone) {
    const last = out.at(-1);
    if (last && /[\p{Script=Han}\p{L}\d]$/u.test(last)) out[out.length - 1] = last + lone;
    else out.push(lone);
  }
  return out;
}

/**
 * Text that wraps between words only, never leaving one character alone on the last line (Chinese titles and
 * notes: 「第一个百 / 万订单」 is not a line break). Lines are balanced by the page's text-wrap.
 */
export function keepTail(s: string): string {
  if ([...s].length < 3) return esc(s);
  return wordGroups(s).map((g) => {
    const n = [...g].length;
    // only Chinese needs it: a Latin word or a number never breaks inside anyway
    return n >= 2 && n <= 8 && /\p{Script=Han}/u.test(g) && !/\s/.test(g) ? `<span style="white-space:nowrap">${esc(g)}</span>` : esc(g);
  }).join("");
}

/** Panel rectangle of a placement as fractions of the canvas (for checking what it would cover). */
export function panelFraction(shape: Ctx["shape"], p: Exclude<Placement, "auto">): Rect {
  return PANELS[shape][p];
}

export const shapeOf = (size: { width: number; height: number }): Ctx["shape"] => {
  const ar = size.width / size.height;
  return ar >= 1.2 ? "wide" : ar <= 0.85 ? "tall" : "square";
};

export function panelRect(p: Exclude<Placement, "auto">, ctx: Ctx, clear?: Rect): Rect {
  const f = clear ? keepClear(PANELS[ctx.shape][p], clear) : PANELS[ctx.shape][p];
  return { x: Math.round(f.x * ctx.W), y: Math.round(f.y * ctx.H), w: Math.round(f.w * ctx.W), h: Math.round(f.h * ctx.H) };
}

/**
 * Where a round speaker window sits on this canvas (fractions, border and shadow included), the way
 * speakerWindowOps places it: a size version computes its own.
 */
export function speakerSpot(ctx: Pick<Ctx, "W" | "H">, spot?: { corner: "tl" | "tr" | "bl" | "br"; size: number }): Rect | undefined {
  if (!spot) return undefined;
  const short = Math.min(ctx.W, ctx.H);
  const w = short * spot.size;
  const m = short * 0.045;
  const pad = short * 0.012;
  const x = spot.corner.endsWith("l") ? m : ctx.W - m - w;
  const y = spot.corner.startsWith("t") ? m : ctx.H - m - w;
  return { x: (x - pad) / ctx.W, y: (y - pad) / ctx.H, w: (w + 2 * pad) / ctx.W, h: (w + 2 * pad) / ctx.H };
}

/**
 * A panel that leaves `clear` free (fractions of the canvas, e.g. the speaker window's corner): cut away on
 * the side that keeps the most of it, with a small gap.
 */
export function keepClear(panel: Rect, clear: Rect, gap = 0.015): Rect {
  const overlaps = panel.x < clear.x + clear.w && clear.x < panel.x + panel.w && panel.y < clear.y + clear.h && clear.y < panel.y + panel.h;
  if (!overlaps) return panel;
  const right = panel.x + panel.w;
  const bottom = panel.y + panel.h;
  const cuts: Rect[] = [
    { ...panel, w: clear.x - gap - panel.x }, // keep the part left of it
    { ...panel, x: clear.x + clear.w + gap, w: right - (clear.x + clear.w + gap) }, // right of it
    { ...panel, h: clear.y - gap - panel.y }, // above it
    { ...panel, y: clear.y + clear.h + gap, h: bottom - (clear.y + clear.h + gap) }, // below it
  ].filter((r) => r.w > panel.w * 0.55 && r.h > panel.h * 0.55);
  return cuts.sort((a, b) => b.w * b.h - a.w * a.h)[0] ?? panel;
}

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const px = (n: number) => `${n.toFixed(1)}px`;

/** Luminance of a #RRGGBB colour (0–1); other formats count as light. */
function lightness(c: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return 1;
  const n = Number.parseInt(m[1]!, 16);
  return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}

/**
 * Opaque full-frame stage behind a card that takes over the picture. Always dark: the captions (white text) stay
 * readable over it, and a light theme's panel reads as a card on it.
 */
export function stageOf(theme: Theme): string {
  return lightness(theme.text) > 0.6
    ? `radial-gradient(120% 90% at 30% 20%, color-mix(in srgb, ${theme.accent} 16%, #1b1b22), #0b0b0f)`
    : `radial-gradient(120% 90% at 30% 20%, color-mix(in srgb, ${theme.accent} 14%, #2a2c33), #121318)`;
}

const ENTER: Record<Enter, (u: number) => string> = {
  rise: (u) => `from { opacity: 0; transform: translateY(${px(46 * u)}); } to { opacity: 1; transform: none; }`,
  wipe: () => "from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); }",
  pop: () => "0% { opacity: 0; transform: scale(0.62); } 60% { opacity: 1; } 100% { opacity: 1; transform: scale(1); }",
  slide: (u) => `from { opacity: 0; transform: translateX(${px(90 * u)}) skewX(-10deg); } to { opacity: 1; transform: none; }`,
  fade: () => "from { opacity: 0; transform: scale(1.03); } to { opacity: 1; transform: none; }",
  stamp: () => "0% { opacity: 0; transform: scale(1.7) rotate(-7deg); } 55% { opacity: 1; transform: scale(0.94) rotate(1deg); } 100% { opacity: 1; transform: none; }",
  unroll: () => "from { transform: scaleX(0); } to { transform: none; }",
  type: () => "0% { clip-path: inset(0 0 100% 0); } 100% { clip-path: inset(0 0 0 0); }",
  deblur: (u) => `from { opacity: 0; filter: blur(${px(22 * u)}); transform: scale(1.05); } to { opacity: 1; filter: none; transform: none; }`,
};

const ENTER_DUR: Record<Enter, number> = { rise: 0.7, wipe: 0.6, pop: 0.55, slide: 0.55, fade: 0.8, stamp: 0.5, unroll: 0.7, type: 0.5, deblur: 0.9 };

function texture(theme: Theme, u: number): string {
  switch (theme.texture) {
    case "grain": return `background-image: url("data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.5 0"/></filter><rect width="160" height="160" filter="url(#n)" opacity="0.35"/></svg>')}"); mix-blend-mode: overlay;`;
    case "scan": return `background: repeating-linear-gradient(0deg, rgba(255,255,255,0.05) 0 ${px(2 * u)}, transparent ${px(2 * u)} ${px(5 * u)});`;
    case "grid": return `background-image: linear-gradient(${theme.grid} ${px(u)}, transparent ${px(u)}), linear-gradient(90deg, ${theme.grid} ${px(u)}, transparent ${px(u)}); background-size: ${px(48 * u)} ${px(48 * u)}; opacity: 0.6;`;
    case "paper": return "background: radial-gradient(circle at 20% 15%, rgba(120,90,40,0.08), transparent 45%), radial-gradient(circle at 85% 80%, rgba(120,90,40,0.07), transparent 40%);";
    default: return "";
  }
}

export interface ShellOptions {
  ctx: Ctx;
  /** the panel; omit for graphics that draw their own layout */
  rect?: Rect;
  /** under a full-frame card: dim the video, or cover it with a solid stage */
  backdrop?: boolean | "solid";
  /** extra CSS */
  css: string;
  /** body HTML inside the panel (or the stage when there is no panel) */
  body: string;
  /** panel without fill (text-only cards) */
  bare?: boolean;
  /** transform-origin of the panel entrance */
  origin?: string;
  /** what the panel sits on (charts): a card when omitted */
  look?: Look;
}

export interface Counter { id: string; from: number; to: number; delay: number; dur: number; decimals: number; group?: boolean }

/** Seconds until the exit animation starts. */
export const exitAt = (ctx: Ctx) => Math.max(ENTER_DUR[ctx.theme.enter] + 0.4, ctx.duration - 0.5);

export function counterScript(counters: Counter[]): string {
  if (!counters.length) return "";
  return `<script>(function(){var C=${JSON.stringify(counters)};
function fmt(v,d,g){var s=v.toFixed(d);if(!g||Math.abs(v)<10000)return s;var p=s.split(".");p[0]=p[0].replace(/\\B(?=(\\d{3})+(?!\\d))/g,",");return p.join(".");}
function ease(x){return x>=1?1:1-Math.pow(2,-10*x);}
window.render=function(t){for(var i=0;i<C.length;i++){var c=C[i],el=document.getElementById(c.id);if(!el)continue;var k=ease(Math.max(0,Math.min(1,(t-c.delay)/c.dur)));el.textContent=fmt(c.from+(c.to-c.from)*k,c.decimals,c.group);}};
window.render(0);})();</script>`;
}

/**
 * The layer under a chart that sits on the picture: a gradient from the frame edge (its texture, if the style
 * has one, follows the same gradient) or a soft dark box around the panel.
 */
function scrimLayer(look: Extract<Look, { kind: "scrim" }>, theme: Theme, u: number, exit: number): { css: string; html: string } {
  const fade = `animation: dim 0.5s ease 0s both, out 0.45s ease ${exit.toFixed(2)}s forwards;`;
  if (look.halo) {
    const h = look.halo;
    return { css: `.scrim { position: absolute; left: ${px(h.x)}; top: ${px(h.y)}; width: ${px(h.w)}; height: ${px(h.h)}; border-radius: ${px(h.blur)}; background: rgba(0,0,0,0.66); filter: blur(${px(h.blur * 0.5)}); ${fade} }`, html: '<div class="scrim"></div>' };
  }
  const tex = texture(theme, u);
  const layers = look.layers ?? [];
  const mask = (m: string) => `-webkit-mask-image: ${m}; mask-image: ${m};`;
  return {
    css: `.scrim { position: absolute; inset: 0; ${fade} }${layers.map((l, i) => `
.scrim.s${i} { background: ${l.background}; ${l.mask ? mask(l.mask) : ""} }${tex ? `
.scrim.s${i} > .tex { position: absolute; inset: 0; ${tex} ${mask(l.background)} }` : ""}`).join("")}`,
    html: layers.map((_, i) => `<div class="scrim s${i}">${tex ? '<div class="tex"></div>' : ""}</div>`).join(""),
  };
}

/** Shadow that keeps text readable on the picture: a light halo around dark text, a soft shadow under light text. */
function textShadow(look: Look): string {
  if (look.kind === "card") return "";
  if (look.kind === "clear") return look.ink === "dark" ? "0 0 0.12em rgba(255,255,255,0.92), 0 0 0.42em rgba(255,255,255,0.6)" : "0 0.04em 0.22em rgba(0,0,0,0.78), 0 0 0.6em rgba(0,0,0,0.4)";
  return "0 0.05em 0.28em rgba(0,0,0,0.62)";
}

export function page(o: ShellOptions, counters: Counter[] = []): string {
  const { ctx } = o;
  const { theme, u } = ctx;
  const enter = theme.enter;
  const exit = exitAt(ctx);
  const r = o.rect;
  const look: Look = o.look ?? { kind: "card" };
  const card = look.kind === "card";
  const shadow = textShadow(look);
  const glowed = [theme.glow ? units(theme.glow, u) : "", shadow].filter(Boolean).join(", ");
  const scrim = look.kind === "scrim" ? scrimLayer(look, theme, u, exit) : null;
  const panelCss = r ? `
.slot { position: absolute; left: ${r.x}px; top: ${r.y}px; width: ${r.w}px; height: ${r.h}px; animation: out 0.45s cubic-bezier(0.55, 0, 1, 0.45) ${exit.toFixed(2)}s forwards; }
.panel { position: absolute; inset: 0; box-sizing: border-box; padding: ${px(40 * u)} ${px(46 * u)}; overflow: hidden;
  ${o.bare || !card ? "" : `background: ${theme.panel}; border: ${units(theme.border, u)}; border-radius: ${px(theme.radius * u)}; box-shadow: ${units(theme.shadow, u)};`}
  ${theme.tilt && !o.bare && card ? `rotate: ${theme.tilt}deg;` : ""}
  transform-origin: ${o.origin ?? (enter === "unroll" ? "0% 50%" : "50% 60%")}; animation: in ${ENTER_DUR[enter]}s ${theme.ease} 0s both; }
.panel > .tex { position: absolute; inset: 0; pointer-events: none; border-radius: inherit; ${card ? texture(theme, u) : ""} }${shadow ? `
.content { text-shadow: ${shadow}; }` : ""}
.content { position: relative; height: 100%; display: flex; flex-direction: column; }` : `
.slot { position: absolute; inset: 0; animation: out 0.45s cubic-bezier(0.55, 0, 1, 0.45) ${exit.toFixed(2)}s forwards; }`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">
<style>
html, body { margin: 0; padding: 0; width: ${ctx.W}px; height: ${ctx.H}px; overflow: hidden; background: transparent; }
* { box-sizing: border-box; }
body { font-family: ${theme.font}; color: ${theme.text}; -webkit-font-smoothing: antialiased; font-kerning: normal; }
.backdrop { position: absolute; inset: 0; background: ${o.backdrop === "solid" ? stageOf(theme) : card ? theme.backdrop : `rgba(0,0,0,${STAGE_DIM})`}; animation: dim 0.5s ease 0s both, out 0.45s ease ${exit.toFixed(2)}s forwards; }
${scrim?.css ?? ""}
${panelCss}
.title { font-family: ${theme.display}; font-weight: ${theme.titleWeight}; color: ${theme.text}; line-height: 1.18; letter-spacing: 0.01em; ${theme.upper ? "text-transform: uppercase;" : ""} ${glowed ? `text-shadow: ${glowed};` : ""} }
.sub { color: ${theme.sub}; line-height: 1.4; }
.num { font-family: ${theme.num}; font-variant-numeric: tabular-nums; font-weight: 700; letter-spacing: -0.01em; ${glowed ? `text-shadow: ${glowed};` : ""} }
.fade-in { animation: fadeup 0.5s ${theme.ease} both; }
@keyframes in { ${ENTER[enter](u)} }
@keyframes out { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateY(${px(24 * u)}) scale(0.98); } }
@keyframes dim { from { opacity: 0; } to { opacity: 1; } }
@keyframes fadeup { from { opacity: 0; transform: translateY(${px(18 * u)}); } to { opacity: 1; transform: none; } }
@keyframes grow-y { from { transform: scaleY(0); } to { transform: none; } }
@keyframes grow-x { from { transform: scaleX(0); } to { transform: none; } }
@keyframes popin { 0% { opacity: 0; transform: scale(0.3); } 70% { opacity: 1; transform: scale(1.12); } 100% { opacity: 1; transform: none; } }
@keyframes draw { to { stroke-dashoffset: 0; } }
${o.css}${!card && theme.over?.label ? `
.title { width: fit-content; max-width: 100%; }
${units(theme.over.label, u)}` : ""}
</style></head><body>
${o.backdrop ? '<div class="backdrop"></div>' : ""}${scrim?.html ?? ""}
<div class="slot">${r ? `<div class="panel"><div class="tex"></div><div class="content">${o.body}</div></div>` : o.body}</div>
${counterScript(counters)}
</body></html>`;
}

/** Number shown with the decimals the value needs (up to 2). */
export function decimalsOf(v: number, wanted?: number): number {
  if (wanted !== undefined) return Math.max(0, Math.min(3, wanted));
  const s = String(Math.abs(v));
  const d = s.includes(".") ? s.split(".")[1]!.length : 0;
  return Math.min(2, d);
}

/** "1,234.5" (grouping for ≥ 10 000, like the counting numbers: 5678 stays 5678). */
export function formatNumber(v: number, decimals: number): string {
  const s = v.toFixed(decimals);
  if (Math.abs(v) < 10_000) return s;
  const [i, f] = s.split(".");
  return `${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${f ? `.${f}` : ""}`;
}

export { px };
