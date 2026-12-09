import { z } from "zod";
import { decimalsOf, esc, formatNumber, keepTail, makeCtx, minText, page, panelRect, px, resolvePlacement, speakerSpot, txt, type Counter, type Ctx, type Placement } from "./html.ts";
import type { Rect, Size } from "./layout.ts";
import { Behind, Surface, chooseLook, sizeKey, type Look } from "./surface.ts";
import { themeById } from "./themes.ts";

/**
 * Data charts as animated HTML: bars grow, lines draw, numbers count up, then everything leaves together.
 * Layout is computed for the canvas size, so the same chart is rebuilt for every output format. Text never goes
 * below the size a phone shows comfortably (minText); what does not fit is said, not squeezed.
 */

export const ChartItem = z.object({
  label: z.string().max(40),
  value: z.number(),
  /** timeline: the event text under the date */
  note: z.string().max(60).optional(),
});
export type ChartItem = z.infer<typeof ChartItem>;

/** A round speaker window shown at the same time: its corner and size (short side fraction), kept free. */
export const SpeakerSpot = z.object({ corner: z.enum(["tl", "tr", "bl", "br"]), size: z.number().min(0.1).max(0.5) });

export const ChartParams = z.object({
  title: z.string().max(40).default(""),
  subtitle: z.string().max(80).optional(),
  items: z.array(ChartItem).min(1).max(8),
  /** shown after numbers: "%", "万", "元", "倍"… */
  unit: z.string().max(6).default(""),
  /** shown before numbers: "¥", "$", "+" */
  prefix: z.string().max(4).default(""),
  decimals: z.number().int().min(0).max(3).optional(),
  /** index of the item to emphasise (default: the largest / the last) */
  highlight: z.number().int().min(0).optional(),
  /** bars: order by value (a ranking is "desc"); unset = high to low when the title says it is a ranking */
  sort: z.enum(["none", "desc", "asc"]).optional(),
  /** bars: show ranks 1, 2, 3… and emphasise the first (default: when sorted high to low) */
  rank: z.boolean().optional(),
  placement: z.enum(["auto", "full", "left", "right", "top", "bottom", "center"]).default("auto"),
  /** full-frame placement: dim the video or cover it ("solid", for a speaker window in the corner) */
  bg: z.enum(["dim", "solid"]).default("dim"),
  /** a speaker window in a corner meanwhile: the panel leaves it free, in every output size */
  speakerWindow: SpeakerSpot.optional(),
  /** what the chart sits on: auto = no scrim where the picture was measured clean, else a gradient scrim */
  surface: Surface.default("auto"),
  /** the picture behind the panel, measured per canvas size when the chart was added ("1920x1080") */
  behind: z.record(z.string(), Behind).optional(),
});
export type ChartParams = z.infer<typeof ChartParams>;

const fullBg = (p: { bg?: "dim" | "solid" }, place: string): boolean | "solid" => (place === "full" ? (p.bg === "solid" ? "solid" : true) : false);

const mix = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, transparent)`;
/** Bars below zero: a warm red, toned to the theme */
const negative = (theme: Ctx["theme"]) => `color-mix(in srgb, #E5484D 82%, ${theme.text})`;

interface Built { html: string }

interface Setup { p: ChartParams; ctx: Ctx; place: Exclude<Placement, "auto">; rect: Rect; look: Look }

/** Params, placement, panel and what the chart sits on; `ctx` comes back with the colours for that surface. */
function setup(params: ChartParams, base: Ctx, preferred: Exclude<Placement, "auto"> = "right"): Setup {
  const p = ChartParams.parse(params);
  const place = resolvePlacement(p.placement, base, preferred);
  const rect = panelRect(place, base, speakerSpot(base, p.speakerWindow));
  const { look, theme } = chooseLook({ surface: p.surface, place, rect, W: base.W, H: base.H, theme: base.theme, bg: p.bg, behind: p.behind?.[sizeKey({ width: base.W, height: base.H })] });
  return { p, ctx: { ...base, theme }, place, rect, look };
}

/** Where a chart's panel goes on a canvas (fractions), as its builder lays it out: what the picture is measured under. */
export function chartPanel(params: unknown, size: Size): { place: Exclude<Placement, "auto">; rect: Rect } {
  const p = ChartParams.parse(params);
  const ctx = makeCtx(size, 5, themeById());
  const place = resolvePlacement(p.placement, ctx);
  const r = panelRect(place, ctx, speakerSpot(ctx, p.speakerWindow));
  return { place, rect: { x: r.x / size.width, y: r.y / size.height, w: r.w / size.width, h: r.h / size.height } };
}

/** Height the title block takes (px), for layouts that must fit their rows. */
function headerHeight(p: ChartParams, ctx: Ctx, size = 1): number {
  if (!p.title && !p.subtitle) return 0;
  const { u } = ctx;
  return 22 * u + (p.title ? 46 * u * size * 1.18 : 0) + (p.subtitle ? txt(ctx, 25 * size) * 1.4 + 8 * u : 0);
}

function header(p: ChartParams, ctx: Ctx, size = 1): string {
  const { u } = ctx;
  if (!p.title && !p.subtitle) return "";
  return `<div class="head" style="margin-bottom:${px(22 * u)}">
${p.title ? `<div class="title fade-in" style="font-size:${px(46 * u * size)};animation-delay:0.15s">${esc(p.title)}</div>` : ""}
${p.subtitle ? `<div class="sub fade-in" style="font-size:${px(txt(ctx, 25 * size))};margin-top:${px(8 * u)};animation-delay:0.25s">${esc(p.subtitle)}</div>` : ""}
</div>`;
}

/** The unit after every number, unless the subtitle already says it (「单位：分钟」). */
const unitShown = (p: ChartParams) => (p.unit && p.subtitle?.includes(p.unit) ? "" : p.unit);

const valueText = (p: ChartParams, id: string, v: number, d: number) =>
  `<span class="pre">${esc(p.prefix)}</span><span id="${id}">${formatNumber(v, d)}</span><span class="unit">${esc(unitShown(p))}</span>`;

/** Decimals that show every value as given (46 and 21.5 → one decimal for all). */
const decimalsFor = (p: ChartParams, items = p.items) => p.decimals ?? Math.max(...items.map((i) => decimalsOf(i.value)));

function highlightIndex(p: ChartParams, fallback: "max" | "last", items = p.items): number {
  if (p.highlight !== undefined && p.highlight < items.length) return p.highlight;
  if (fallback === "last") return items.length - 1;
  let best = 0;
  items.forEach((it, i) => { if (it.value > items[best]!.value) best = i; });
  return best;
}

/** A title that announces a ranking: 「门店销售额 TOP 8」「排行」「排名」「榜单」. */
const RANKING = /\bTOP\s*\d*|排行|排名|榜/i;

/** Order and ranks a bar chart uses: what the params say, else a ranking title means high to low with ranks. */
export function rankingOf(p: Pick<ChartParams, "title" | "sort" | "rank">): { sort: "none" | "desc" | "asc"; rank: boolean } {
  const sort = p.sort ?? (RANKING.test(p.title ?? "") ? "desc" : "none");
  return { sort, rank: p.rank ?? sort === "desc" };
}

/** Items in the order the chart shows them. */
function ordered(p: ChartParams): ChartItem[] {
  const { sort } = rankingOf(p);
  if (sort === "none") return p.items;
  const k = sort === "desc" ? -1 : 1;
  return [...p.items].sort((a, b) => k * (a.value - b.value));
}

export function barChart(params: ChartParams, base: Ctx): Built {
  const { p, ctx, place, rect, look } = setup(params, base);
  const { u, theme } = ctx;
  const all = ordered(p);
  const ranked = rankingOf(p).rank;
  const dec = decimalsFor(p, all);
  const innerW = rect.w - 92 * u;
  const longLabels = all.some((i) => [...i.label].length > 6);
  // a low panel (the band above a portrait speaker) cannot hold columns: rows read better there
  const horizontal = longLabels || ranked || innerW / all.length < 110 * u || all.length > 6 || rect.h < rect.w * 0.62;
  const posMax = Math.max(0, ...all.map((i) => i.value));
  const negMax = Math.max(0, ...all.map((i) => -i.value));
  const span = posMax + negMax || 1e-9;
  /** where zero sits along the value axis (0–1) */
  const zero = negMax / span;
  const counters: Counter[] = [];
  const colour = (it: ChartItem, strong: boolean) => (it.value < 0 ? negative(theme) : strong ? theme.accent : mix(theme.accent2, 55));
  const labelPx = txt(ctx, 25);
  const valuePx = Math.max(30 * u, minText(ctx) * 1.05);
  let body: string;
  let note = "";
  let tight = false;
  let labelW = 0;
  if (!horizontal) {
    const hi = highlightIndex(p, "max", all);
    const barW = Math.min(132 * u, (innerW / all.length) * 0.56);
    body = `<div class="plot">${zero > 0 ? `<i class="zero" style="bottom:${(zero * 100).toFixed(1)}%"></i>` : ""}${all.map((it, i) => {
      const down = it.value < 0;
      // each side scales to its own largest value, so a gain and a loss of the same size are equally long
      const h = Math.max(1.2, (Math.abs(it.value) / (down ? negMax : posMax)) * (zero > 0 ? 82 : 100));
      const delay = 0.4 + i * 0.09;
      counters.push({ id: `v${i}`, from: 0, to: it.value, delay, dur: 0.9, decimals: dec, group: true });
      const val = `<div class="val num fade-in" style="animation-delay:${(delay + 0.1).toFixed(2)}s;${i === hi ? `color:${theme.accent}` : down ? `color:${negative(theme)}` : ""}">${valueText(p, `v${i}`, 0, dec)}</div>`;
      const bar = `<div class="bar${down ? " down" : ""}" style="height:${h.toFixed(1)}%;width:${px(barW)};background:${colour(it, i === hi)};animation:grow-y 0.85s ${theme.ease} ${delay.toFixed(2)}s both"></div>`;
      // the bar starts at zero: above it for gains, hanging below it for losses
      return `<div class="col"><div class="up" style="height:${((1 - zero) * 100).toFixed(1)}%">${down ? "" : val + bar}</div><div class="dn" style="height:${(zero * 100).toFixed(1)}%">${down ? bar + val : ""}</div>
<div class="lab" style="${i === hi ? `color:${theme.text};font-weight:700` : ""}">${keepTail(it.label)}</div></div>`;
    }).join("")}</div>`;
  } else {
    const minRow = Math.max(labelPx, valuePx) * 1.18;
    const fits = (avail: number, gap: number) => Math.max(1, Math.floor((avail + gap) / (minRow + gap)));
    let gap = 10 * u;
    let avail = rect.h - 80 * u - headerHeight(p, ctx);
    // a low panel: tighter padding and title before dropping rows (up to 6 should show)
    if (fits(avail, gap) < Math.min(all.length, 6)) {
      tight = true;
      gap = 6 * u;
      avail = rect.h - 44 * u - headerHeight(p, ctx, 0.82) + 8 * u;
    }
    // as many rows as fit at a readable size; the rest is said in a line at the bottom
    const fit = fits(avail, gap);
    const shown = all.length > fit ? all.slice(0, Math.max(1, fit - 1)) : all;
    if (shown.length < all.length) note = `另有 ${all.length - shown.length} 项未显示`;
    const rows = shown.length + (note ? 1 : 0);
    const rowH = Math.min(64 * u, (avail - gap * (rows - 1)) / rows);
    const hi = ranked && p.highlight === undefined ? 0 : highlightIndex(p, "max", shown);
    const rankPx = Math.min(rowH * 0.78, valuePx * 1.05);
    // the label column as wide as the longest name needs (within reason), so names are not cut
    labelW = Math.min(rect.w * 0.4, Math.max(...shown.map((it) => [...it.label].reduce((w, ch) => w + (/[⺀-￯]/.test(ch) ? 1.02 : 0.58), 0))) * labelPx + 6 * u);
    body = `<div class="rows">${shown.map((it, i) => {
      const down = it.value < 0;
      // 78 % of the side at most: the number after the longest bar still fits
      const w = Math.max(1.2, (Math.abs(it.value) / (down ? negMax : posMax)) * 78);
      const delay = 0.4 + i * 0.08;
      counters.push({ id: `v${i}`, from: 0, to: it.value, delay, dur: 0.9, decimals: dec, group: true });
      const strong = i === hi;
      const rank = ranked ? `<b class="rk num" style="width:${px(rankPx)};height:${px(rankPx)};font-size:${px(rankPx * 0.62)};${i < 3 ? `background:${i === 0 ? theme.accent : mix(theme.accent, 45)};color:${theme.panel.startsWith("#") ? theme.panel : "#111"}` : `color:${theme.sub}`}">${i + 1}</b>` : "";
      const bar = `<div class="hbar" style="width:${w.toFixed(1)}%;background:${colour(it, strong)};transform-origin:${down ? "100%" : "0"} 50%;animation:grow-x 0.85s ${theme.ease} ${delay.toFixed(2)}s both"></div>`;
      const val = `<div class="hval num fade-in" style="animation-delay:${(delay + 0.2).toFixed(2)}s;${strong ? `color:${theme.accent}` : down ? `color:${negative(theme)}` : ""}">${valueText(p, `v${i}`, 0, dec)}</div>`;
      // a loss hangs left of the axis, its number just right of it (clear of the label)
      return `<div class="row" style="height:${px(rowH)}">${rank}<div class="rlab" style="${strong ? `color:${theme.text};font-weight:700` : ""}">${esc(it.label)}</div>
<div class="track"><div class="neg" style="width:${(zero * 100).toFixed(1)}%">${down ? bar : ""}</div><div class="pos">${down ? val : bar + val}</div></div></div>`;
    }).join("")}${note ? `<div class="more" style="height:${px(rowH)}">${esc(note)}</div>` : ""}</div>`;
  }
  const css = `
.plot { position: relative; flex: 1; display: flex; justify-content: space-around; gap: ${px(14 * u)}; border-bottom: ${zero > 0 ? "0" : `${px(2 * u)} solid ${theme.grid}`}; padding-top: ${px(56 * u)}; min-height: 0; }
.zero { position: absolute; left: 0; right: 0; height: ${px(2 * u)}; background: ${theme.sub}; opacity: 0.6; }
.col { height: 100%; display: flex; flex-direction: column; align-items: center; position: relative; flex: 1; }
.col .up { display: flex; flex-direction: column; align-items: center; justify-content: flex-end; width: 100%; }
.col .dn { display: flex; flex-direction: column; align-items: center; justify-content: flex-start; width: 100%; }
.col .val { position: relative; font-size: ${px(Math.max(34 * u, valuePx))}; margin: ${px(10 * u)} 0; white-space: nowrap; }
.col .bar { border-radius: ${px(Math.min(theme.radius, 10) * u)} ${px(Math.min(theme.radius, 10) * u)} 0 0; transform-origin: 50% 100%; }
.col .bar.down { border-radius: 0 0 ${px(Math.min(theme.radius, 10) * u)} ${px(Math.min(theme.radius, 10) * u)}; transform-origin: 50% 0; }
.col .lab { position: absolute; bottom: ${px(-labelPx * 1.9)}; font-size: ${px(labelPx)}; color: ${theme.sub}; white-space: nowrap; }
.content { padding-bottom: ${horizontal ? 0 : px(labelPx * 1.9)}; }
.rows { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: ${px(10 * u)}; min-height: 0; }
.row { display: flex; align-items: center; gap: ${px(14 * u)}; }
.rk { flex: none; display: grid; place-items: center; border-radius: ${theme.radius ? "50%" : "0"}; }
.rlab { width: ${labelW ? px(labelW) : "30%"}; flex: none; font-size: ${px(labelPx)}; color: ${theme.sub}; text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.track { flex: 1; display: flex; align-items: center; height: 62%; min-width: 0; }
.track .neg { height: 100%; display: flex; align-items: center; justify-content: flex-end; ${zero > 0 ? `border-right: ${px(2 * u)} solid ${theme.sub};` : ""} }
.track .pos { flex: 1; height: 100%; display: flex; align-items: center; gap: ${px(10 * u)}; min-width: 0; }
.hbar { height: 100%; border-radius: ${px(Math.min(theme.radius, 8) * u)}; flex: none; }
.hval { font-size: ${px(valuePx)}; white-space: nowrap; }
.more { display: flex; align-items: center; justify-content: center; font-size: ${px(minText(ctx))}; color: ${theme.sub}; }
.unit { font-size: 0.62em; margin-left: 0.08em; opacity: 0.85; } .pre { font-size: 0.7em; margin-right: 0.04em; }
${tight ? `.panel { padding: ${px(22 * u)} ${px(34 * u)} !important; }` : ""}`;
  return { html: page({ ctx, rect, look, backdrop: fullBg(p, place), css, body: header(p, ctx, tight ? 0.82 : 1) + body }, counters) };
}

/**
 * Where a trend's value axis starts. Zero, unless every value is positive and close together (3210…3341
 * drawn from 0 is a flat line): then a round number below the lowest, leaving it a quarter of the way up.
 */
export function lineBaseline(values: number[]): number {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (lo <= 0 || hi === lo || (hi - lo) / hi >= 0.35) return 0;
  const raw = lo - (hi - lo) / 3;
  const rough = (hi - raw) / 4;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((k) => k * mag).find((s) => s >= rough) ?? 10 * mag;
  return Math.max(0, Math.floor(raw / step) * step);
}

export function lineChart(params: ChartParams, base: Ctx): Built {
  const { p, ctx, place, rect, look } = setup(params, base);
  const { u, theme } = ctx;
  const dec = decimalsFor(p);
  const labelPx = txt(ctx, 26);
  const W = rect.w - 92 * u;
  const headH = headerHeight(p, ctx);
  const H = rect.h - 80 * u - headH - labelPx * 1.6 - 14 * u;
  const vals = p.items.map((i) => i.value);
  const floor = lineBaseline(vals);
  const lo = Math.min(floor, ...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || 1;
  const n = p.items.length;
  const pad = 30 * u;
  const pts = p.items.map((it, i) => ({ x: pad + (n === 1 ? (W - 2 * pad) / 2 : (i * (W - 2 * pad)) / (n - 1)), y: H - ((it.value - lo) / span) * (H - 50 * u) - 6 * u }));
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  const d = pts.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join(" ");
  const area = `${d} L${pts.at(-1)!.x.toFixed(1)} ${H} L${pts[0]!.x.toFixed(1)} ${H} Z`;
  const drawDur = 1.3;
  const hiIdx = highlightIndex(p, "last");
  const counters: Counter[] = [];
  const dots = pts.map((q, i) => {
    const at = 0.45 + (n === 1 ? 0 : (i / (n - 1)) * drawDur);
    const strong = i === hiIdx;
    if (strong) counters.push({ id: "lv", from: p.items[0]!.value === p.items[i]!.value ? 0 : p.items[0]!.value, to: p.items[i]!.value, delay: 0.45, dur: drawDur + 0.2, decimals: dec, group: true });
    return `<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="${(strong ? 11 : 7) * u}" fill="${strong ? theme.accent : theme.panel.startsWith("#") ? theme.panel : "#FFFFFF"}" stroke="${theme.accent}" stroke-width="${3 * u}" style="transform-origin:${q.x.toFixed(1)}px ${q.y.toFixed(1)}px;animation:popin 0.4s ${theme.ease} ${at.toFixed(2)}s both"/>`;
  }).join("");
  // an axis that does not start at zero says where it starts
  const baseLine = floor ? `<line x1="0" x2="${W}" y1="${H - 6 * u}" y2="${H - 6 * u}" stroke="${theme.sub}" stroke-opacity="0.55" stroke-width="${1.4 * u}" stroke-dasharray="${6 * u} ${6 * u}"/>` : "";
  const baseLabel = floor ? `<span class="base num">${esc(p.prefix)}${formatNumber(floor, decimalsOf(floor))}${esc(unitShown(p))}</span>` : "";
  const grid = baseLine + [0.25, 0.5, 0.75, 1].map((k) => `<line x1="0" x2="${W}" y1="${(H - k * (H - 50 * u)).toFixed(1)}" y2="${(H - k * (H - 50 * u)).toFixed(1)}" stroke="${theme.grid}" stroke-width="${1.2 * u}"/>`).join("");
  const q = pts[hiIdx]!;
  const callout = `<div class="callout num" style="left:${px(q.x)};top:${px(headH + q.y - 66 * u)};animation:fadeup 0.5s ${theme.ease} ${(0.45 + drawDur * 0.8).toFixed(2)}s both">${valueText(p, "lv", p.items[hiIdx]!.value, dec)}</div>`;
  const labels = pts.map((pt, i) => `<span style="left:${px(pt.x)}">${esc(p.items[i]!.label)}</span>`).join("");
  const svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="overflow:visible">
<defs><linearGradient id="ga" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${theme.accent}" stop-opacity="0.32"/><stop offset="1" stop-color="${theme.accent}" stop-opacity="0"/></linearGradient></defs>
${grid}<path d="${area}" fill="url(#ga)" style="animation:dim 0.8s ease ${(0.45 + drawDur * 0.6).toFixed(2)}s both"/>
<path d="${d}" fill="none" stroke="${theme.accent}" stroke-width="${6 * u}" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${len.toFixed(1)}" stroke-dashoffset="${len.toFixed(1)}" style="animation:draw ${drawDur}s cubic-bezier(0.45,0,0.2,1) 0.45s forwards;${theme.glow ? "filter:drop-shadow(0 0 6px " + theme.accent + ")" : ""}"/>${dots}</svg>`;
  const css = `.chart { position: relative; flex: 1; }
.xl { position: relative; height: ${px(labelPx * 1.6)}; margin-top: ${px(14 * u)}; } .xl span { position: absolute; transform: translateX(-50%); font-size: ${px(labelPx)}; color: ${theme.sub}; white-space: nowrap; }
.callout { position: absolute; transform: translateX(-50%); font-size: ${px(Math.max(40 * u, minText(ctx) * 1.2))}; color: ${theme.accent}; white-space: nowrap; }
.base { position: absolute; left: 0; top: ${px(H - 6 * u - txt(ctx, 22) * 1.35)}; font-size: ${px(txt(ctx, 22))}; line-height: 1.2; color: ${theme.sub}; white-space: nowrap; animation: dim 0.6s ease 0.3s both; }
.unit { font-size: 0.6em; margin-left: 0.06em; } .pre { font-size: 0.7em; }`;
  return { html: page({ ctx, rect, look, backdrop: fullBg(p, place), css, body: `${header(p, ctx)}<div class="chart">${svg}${baseLabel}<div class="xl">${labels}</div></div>${callout}` }, counters) };
}

export function counterCard(params: ChartParams, base: Ctx): Built {
  const { p, ctx, place, rect, look } = setup(params, base);
  const { u, theme } = ctx;
  const it = p.items[0]!;
  const from = p.items[1] ? p.items[1].value : 0;
  const dec = p.decimals ?? decimalsOf(it.value);
  const digits = formatNumber(it.value, dec).length + [...unitShown(p)].length * 0.6 + [...p.prefix].length * 0.7;
  const big = Math.min(rect.h * 0.42, (rect.w - 100 * u) / Math.max(2.2, digits * 0.6));
  const counters: Counter[] = [{ id: "c0", from, to: it.value, delay: 0.35, dur: 1.4, decimals: dec, group: true }];
  const body = `<div class="wrap">
${p.title ? `<div class="title fade-in" style="font-size:${px(44 * u)};animation-delay:0.15s">${keepTail(p.title)}</div>` : ""}
<div class="big num" style="font-size:${px(big)};color:${theme.accent}">${valueText(p, "c0", from, dec)}</div>
<div class="rule" style="animation:grow-x 0.7s ${theme.ease} 0.6s both"></div>
${it.label || p.subtitle ? `<div class="sub fade-in" style="font-size:${px(txt(ctx, 27))};animation-delay:0.8s">${esc(p.subtitle ?? it.label)}</div>` : ""}
${p.items[1] ? `<div class="from sub fade-in" style="font-size:${px(txt(ctx, 24))};animation-delay:1s">${esc(p.items[1].label || "此前")}：${esc(p.prefix)}${formatNumber(p.items[1].value, dec)}${esc(p.unit)}</div>` : ""}
</div>`;
  const css = `.wrap { height: 100%; display: flex; flex-direction: column; justify-content: center; align-items: ${place === "full" || place === "center" ? "center" : "flex-start"}; text-align: ${place === "full" || place === "center" ? "center" : "left"}; gap: ${px(10 * u)}; }
.big { line-height: 1; white-space: nowrap; margin: ${px(8 * u)} 0 ${px(4 * u)}; }
.unit { font-size: 0.42em; margin-left: 0.06em; } .pre { font-size: 0.55em; margin-right: 0.04em; }
.rule { width: ${px(120 * u)}; height: ${px(6 * u)}; border-radius: ${px(3 * u)}; background: ${theme.accent}; transform-origin: ${place === "full" || place === "center" ? "50%" : "0%"} 50%; }`;
  return { html: page({ ctx, rect, look, backdrop: fullBg(p, place), css, body }, counters) };
}

/** Percentages that do not add up to about 100 are not shares of a whole (a multiple-choice question). */
export function notShares(p: Pick<ChartParams, "items" | "unit">): boolean {
  if (p.unit !== "%" || p.items.length < 2) return false;
  const sum = p.items.reduce((s, i) => s + i.value, 0);
  return Math.abs(sum - 100) > 2;
}

export function donutChart(params: ChartParams, base: Ctx): Built {
  // percentages of different questions are compared, not stacked: bars say that honestly
  if (notShares(ChartParams.parse(params))) return barChart(params, base);
  const { p, ctx, place, rect, look } = setup(params, base);
  const { u, theme } = ctx;
  const single = p.items.length === 1;
  const total = single ? Math.max(100, p.items[0]!.value) : p.items.reduce((s, i) => s + Math.max(0, i.value), 0) || 1;
  const headH = headerHeight(p, ctx);
  const legendPx = txt(ctx, 26);
  const side = !single && rect.w > rect.h * 1.15;
  const legendRows = single || side ? 0 : Math.ceil(p.items.length / 2);
  const avail = Math.min(side ? rect.w * 0.44 : rect.w - 100 * u, rect.h - 90 * u - headH - legendRows * (legendPx * 1.5));
  const D = Math.max(120 * u, avail);
  const sw = D * 0.15;
  const r = (D - sw) / 2;
  const C = 2 * Math.PI * r;
  const palette = [theme.accent, theme.accent2, mix(theme.accent, 55), mix(theme.accent2, 50), theme.muted, mix(theme.text, 30), mix(theme.accent, 30), mix(theme.accent2, 30)];
  let acc = 0;
  const arcs = p.items.map((it, i) => {
    const len = (Math.max(0, it.value) / total) * C;
    const rot = (acc / C) * 360 - 90;
    acc += len;
    const delay = 0.4 + i * 0.22;
    return `<circle cx="${D / 2}" cy="${D / 2}" r="${r.toFixed(1)}" fill="none" stroke="${single ? theme.accent : palette[i % palette.length]}" stroke-width="${sw.toFixed(1)}" stroke-linecap="${single ? "round" : "butt"}"
 style="transform-origin:50% 50%;transform:rotate(${rot.toFixed(2)}deg);stroke-dasharray:0 ${C.toFixed(1)};animation:arc${i} ${single ? 1.4 : 0.8}s cubic-bezier(0.45,0,0.2,1) ${delay.toFixed(2)}s forwards"/>
<style>@keyframes arc${i} { to { stroke-dasharray: ${Math.max(0.01, len - (single ? 0 : 2 * u)).toFixed(1)} ${C.toFixed(1)}; } }</style>`;
  }).join("");
  const dec = decimalsFor(p);
  const counters: Counter[] = [];
  const hi = highlightIndex(p, "max");
  const centerVal = single ? p.items[0]!.value : p.items[hi]!.value;
  counters.push({ id: "dc", from: 0, to: centerVal, delay: 0.4, dur: single ? 1.4 : 0.9, decimals: dec, group: true });
  const centre = `<div class="centre"><div class="num cv" style="font-size:${px(D * 0.2)};color:${theme.accent}">${valueText(p, "dc", 0, dec)}</div>
<div class="sub cl" style="font-size:${px(Math.max(minText(ctx), D * 0.07))}">${esc(single ? p.items[0]!.label : p.items[hi]!.label)}</div></div>`;
  const legend = single ? "" : `<div class="legend">${p.items.map((it, i) => `<div class="lg fade-in" style="animation-delay:${(0.5 + i * 0.22).toFixed(2)}s"><i style="background:${palette[i % palette.length]}"></i><span>${esc(it.label)}</span><b class="num">${esc(p.prefix)}${formatNumber(it.value, dec)}${esc(p.unit)}</b></div>`).join("")}</div>`;
  const css = `.dz { flex: 1; display: flex; ${side ? "flex-direction: row; gap: " + px(36 * u) : "flex-direction: column; gap: " + px(16 * u)}; align-items: center; justify-content: center; min-height: 0; }
.ring { position: relative; width: ${px(D)}; height: ${px(D)}; flex: none; }
.ring svg { position: absolute; inset: 0; }
.centre { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; animation: fadeup 0.5s ${theme.ease} 0.5s both; }
.cv { line-height: 1; } .unit { font-size: 0.5em; } .pre { font-size: 0.6em; }
.legend { display: grid; grid-template-columns: ${side ? "auto" : "1fr 1fr"}; gap: ${px(12 * u)} ${px(26 * u)}; font-size: ${px(legendPx)}; }
.lg { display: flex; align-items: center; gap: ${px(12 * u)}; white-space: nowrap; } .lg i { width: ${px(legendPx * 0.72)}; height: ${px(legendPx * 0.72)}; border-radius: ${px(5 * u)}; flex: none; } .lg span { color: ${theme.sub}; } .lg b { margin-left: auto; padding-left: ${px(14 * u)}; font-size: 1.12em; }`;
  const track = `<circle cx="${D / 2}" cy="${D / 2}" r="${r.toFixed(1)}" fill="none" stroke="${theme.muted}" stroke-width="${sw.toFixed(1)}"/>`;
  return { html: page({ ctx, rect, look, backdrop: fullBg(p, place), css, body: `${header(p, ctx)}<div class="dz"><div class="ring"><svg width="${D}" height="${D}">${track}${arcs}</svg>${centre}</div>${legend}</div>` }, counters) };
}

/** The change from a to b in words: "+3.5 个百分点", "×3", "-88%". */
export function changeText(a: number, b: number, unit: string, dec: number): string {
  if (a === 0) return "";
  if (unit === "%") return `${b - a >= 0 ? "+" : ""}${formatNumber(b - a, dec)} 个百分点`;
  const ratio = b / a;
  if (Math.abs(ratio) >= 2) {
    // ×3, not ×3.0; ×2.5 keeps its decimal
    const d = Math.abs(ratio) >= 10 || Number.isInteger(Math.round(ratio * 10) / 10) ? 0 : 1;
    return `×${formatNumber(ratio, d)}`;
  }
  return `${b >= a ? "+" : ""}${formatNumber(((b - a) / Math.abs(a)) * 100, 0)}%`;
}

export function compareChart(params: ChartParams, base: Ctx): Built {
  const { p, ctx, place, rect, look } = setup(params, base);
  const { u, theme } = ctx;
  const items = p.items.slice(0, 3);
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 1e-9);
  const dec = decimalsFor(p, items);
  const hi = highlightIndex({ ...p, items }, "last", items);
  const counters: Counter[] = [];
  const a = items[0]!.value;
  const b = items[items.length - 1]!.value;
  const delta = items.length >= 2 ? changeText(a, b, p.unit, dec) : "";
  const labelPx = txt(ctx, 25);
  const colW = (rect.w - 92 * u) / items.length;
  const big = Math.min(rect.h * 0.16, colW / Math.max(3, formatNumber(max, dec).length * 0.62 + 1));
  const cols = items.map((it, i) => {
    const delay = 0.4 + i * 0.35;
    // later numbers count from the first: a drop counts down, a rise counts up
    counters.push({ id: `k${i}`, from: i === 0 ? 0 : a, to: it.value, delay, dur: 1, decimals: dec, group: true });
    const strong = i === hi;
    return `<div class="cc"><div class="cn num" style="font-size:${px(big)};color:${strong ? theme.accent : theme.text};animation:fadeup 0.5s ${theme.ease} ${delay.toFixed(2)}s both">${valueText(p, `k${i}`, i === 0 ? 0 : a, dec)}</div>
<div class="cb" style="height:${Math.max(3, (Math.abs(it.value) / max) * 100).toFixed(1)}%;background:${strong ? theme.accent : mix(theme.accent2, 55)};animation:grow-y 0.9s ${theme.ease} ${delay.toFixed(2)}s both"></div>
<div class="cl" style="${strong ? `color:${theme.text};font-weight:700` : ""}">${keepTail(it.label)}</div></div>`;
  });
  const badgeAt = (0.4 + items.length * 0.35 + 0.3).toFixed(2);
  const arrow = `<div class="arrow" style="animation:popin 0.45s ${theme.ease} 0.75s both">→</div>`;
  // two items: the change sits between them above the arrow; three: in the corner
  const mid = (i: number) => (items.length === 2 && delta ? `<div class="mid"><div class="delta num" style="animation:popin 0.5s ${theme.ease} ${badgeAt}s both">${esc(delta)}</div>${arrow}</div>` : i >= 0 ? arrow : "");
  const colsHtml = cols.map((c, i) => (i ? mid(i) : "") + c).join("");
  const css = `.cmp { position: relative; flex: 1; display: flex; align-items: flex-end; justify-content: space-around; min-height: 0; padding-top: ${px(30 * u)}; }
.cc { flex: 1; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: ${px(10 * u)}; }
.cn { line-height: 1; white-space: nowrap; } .cb { width: 46%; border-radius: ${px(Math.min(theme.radius, 12) * u)} ${px(Math.min(theme.radius, 12) * u)} 0 0; transform-origin: 50% 100%; }
.cl { font-size: ${px(labelPx)}; color: ${theme.sub}; text-align: center; text-wrap: balance; }
.arrow { align-self: center; font-size: ${px(54 * u)}; color: ${theme.sub}; font-family: ${theme.num}; padding: 0 ${px(8 * u)}; }
.mid { align-self: center; display: flex; flex-direction: column; align-items: center; gap: ${px(6 * u)}; }
.mid .delta { position: static; transform: none; }
.delta { position: absolute; top: 0; right: 0; padding: ${px(6 * u)} ${px(18 * u)}; border-radius: 999px; background: ${theme.accent}; color: ${theme.panel.startsWith("#") ? theme.panel : "#111"}; font-size: ${px(Math.max(30 * u, minText(ctx)))}; white-space: nowrap; }
.unit { font-size: 0.5em; margin-left: 0.05em; } .pre { font-size: 0.6em; }`;
  const badge = delta && items.length !== 2 ? `<div class="delta num" style="animation:popin 0.5s ${theme.ease} ${badgeAt}s both">${esc(delta)}</div>` : "";
  return { html: page({ ctx, rect, look, backdrop: fullBg(p, place), css, body: `${header(p, ctx)}<div class="cmp">${badge}${colsHtml}</div>` }, counters) };
}

export function timelineChart(params: ChartParams, base: Ctx): Built {
  const { p, ctx, place, rect, look } = setup(params, base);
  const { theme } = ctx;
  const n = p.items.length;
  // a tall panel of a portrait or square frame reads top to bottom (large type); landscape frames always across
  const vertical = ctx.shape !== "wide" && rect.h > rect.w * 0.8 && n > 2;
  // a few dates on a big panel: larger type so the panel does not look empty
  const room = vertical ? rect.h / n / (120 * ctx.u) : Math.min(rect.h / (480 * ctx.u), (rect.w / n) / (260 * ctx.u));
  const u = ctx.u * Math.max(1, Math.min(1.5, room));
  const hi = highlightIndex(p, "last");
  const whenPx = Math.max((vertical ? 38 : 46) * u, minText(ctx) * 1.15);
  const whatPx = txt({ ...ctx, u }, vertical ? 30 : 32);
  const nodes = p.items.map((it, i) => {
    const at = 0.45 + (n === 1 ? 0 : (i / (n - 1)) * 1.2);
    const strong = i === hi;
    const label = it.label || (it.value ? String(it.value) : "");
    return `<div class="node" style="${vertical ? `top:${((i + 0.5) / n) * 100}%` : `left:${((i + 0.5) / n) * 100}%`}">
<i class="dot" style="background:${strong ? theme.accent : theme.panel.startsWith("#") ? theme.panel : "#fff"};border-color:${theme.accent};animation:popin 0.4s ${theme.ease} ${at.toFixed(2)}s both"></i>
<div class="when num" style="color:${strong ? theme.accent : theme.text};animation:fadeup 0.45s ${theme.ease} ${(at + 0.08).toFixed(2)}s both">${esc(label)}</div>
${it.note ? `<div class="what" style="animation:fadeup 0.45s ${theme.ease} ${(at + 0.16).toFixed(2)}s both">${keepTail(it.note)}</div>` : ""}</div>`;
  }).join("");
  const colW = ((rect.w - 92 * u) / n) * 0.94;
  const css = vertical ? `.tl { position: relative; flex: 1; margin-left: ${px(40 * u)}; }
.tl::before { content: ""; position: absolute; left: 0; top: 4%; bottom: 4%; width: ${px(4 * u)}; background: ${theme.grid}; }
.tl .line { position: absolute; left: 0; top: 4%; bottom: 4%; width: ${px(4 * u)}; background: ${theme.accent}; transform-origin: 50% 0; animation: grow-y 1.4s cubic-bezier(0.45,0,0.2,1) 0.4s both; }
.node { position: absolute; left: 0; right: 0; transform: translateY(-50%); display: flex; align-items: baseline; gap: ${px(20 * u)}; padding-left: ${px(36 * u)}; }
.dot { position: absolute; left: ${px(-11 * u)}; top: 50%; margin-top: ${px(-13 * u)}; width: ${px(26 * u)}; height: ${px(26 * u)}; border-radius: 50%; border: ${px(5 * u)} solid; }
.when { font-size: ${px(whenPx)}; white-space: nowrap; } .what { font-size: ${px(whatPx)}; color: ${theme.sub}; text-wrap: balance; }` : `.tl { position: relative; flex: 1; }
.tl::before { content: ""; position: absolute; left: 3%; right: 3%; top: 46%; height: ${px(4 * u)}; background: ${theme.grid}; }
.tl .line { position: absolute; left: 3%; right: 3%; top: 46%; height: ${px(4 * u)}; background: ${theme.accent}; transform-origin: 0 50%; animation: grow-x 1.4s cubic-bezier(0.45,0,0.2,1) 0.4s both; }
.node { position: absolute; top: 46%; transform: translateX(-50%); width: ${px(colW)}; text-align: center; }
.dot { position: absolute; left: 50%; top: 0; margin: ${px(-13 * u)} 0 0 ${px(-13 * u)}; width: ${px(26 * u)}; height: ${px(26 * u)}; border-radius: 50%; border: ${px(5 * u)} solid; }
.when { position: absolute; bottom: ${px(30 * u)}; left: 0; right: 0; font-size: ${px(Math.min(whenPx, colW / 2.6))}; white-space: nowrap; }
.what { position: absolute; top: ${px(32 * u)}; left: 0; right: 0; font-size: ${px(Math.max(minText(ctx), Math.min(whatPx, colW / 4)))}; color: ${theme.sub}; line-height: 1.3; text-wrap: balance; }`;
  return { html: page({ ctx, rect, look, backdrop: fullBg(p, place), css, body: `${header(p, ctx)}<div class="tl"><div class="line"></div>${nodes}</div>` }) };
}

export type ChartKind = "bar" | "line" | "counter" | "donut" | "compare" | "timeline";
export const CHART_BUILDERS: Record<ChartKind, (p: ChartParams, ctx: Ctx) => Built> = {
  bar: barChart, line: lineChart, counter: counterCard, donut: donutChart, compare: compareChart, timeline: timelineChart,
};

export type { Placement };
