import { z } from "zod";
import { esc, keepTail, page, panelRect, px, resolvePlacement, txt, type Ctx } from "./html.ts";

/** Packaging cards: opening title, name strip, chapter card, key-sentence emphasis, bullet list. */

const Place = z.enum(["auto", "full", "left", "right", "top", "bottom", "center"]).default("auto");
const Bg = z.enum(["dim", "solid"]).default("dim");
const fullBg = (bg: "dim" | "solid", place: string): boolean | "solid" => (place === "full" ? (bg === "solid" ? "solid" : true) : false);

export const TitleParams = z.object({ title: z.string().min(1).max(40), subtitle: z.string().max(60).optional(), kicker: z.string().max(20).optional(), placement: Place, bg: Bg });
export const LowerThirdParams = z.object({ name: z.string().min(1).max(24), role: z.string().max(40).optional(), side: z.enum(["left", "right"]).default("left") });
export const ChapterParams = z.object({ index: z.string().max(6).default("01"), title: z.string().min(1).max(30), subtitle: z.string().max(60).optional() });
export const EmphasisParams = z.object({ text: z.string().min(1).max(40), highlight: z.string().max(20).optional(), placement: Place, bg: Bg });
export const ListParams = z.object({ title: z.string().max(30).default(""), items: z.array(z.string().min(1).max(36)).min(1).max(6), placement: Place, bg: Bg });

interface Built { html: string }

/**
 * Fit a line of text: font size so the text fits in `width`. Bold, display and hand fonts run wider than one em
 * per Chinese character, so there is a margin; when it still wraps, lines are balanced and the last character is
 * never alone (keepTail).
 */
function fitSize(text: string, width: number, max: number): number {
  let em = 0;
  for (const ch of text) em += /[⺀-￯]/.test(ch) ? 1.08 : ch === " " ? 0.34 : 0.62;
  return Math.max(12, Math.min(max, width / Math.max(1, em + 0.3)));
}

export function titleCard(params: z.input<typeof TitleParams>, ctx: Ctx): Built {
  const p = TitleParams.parse(params);
  const { u, theme } = ctx;
  // a portrait frame: the upper third, above the speaker's face
  const place = resolvePlacement(p.placement, ctx, ctx.shape === "tall" ? "top" : "center");
  const rect = panelRect(place === "full" ? "center" : place, ctx);
  const size = fitSize(p.title, rect.w - 110 * u, (ctx.shape === "wide" ? 104 : 92) * u);
  const body = `<div class="tc">
${p.kicker ? `<div class="kick" style="animation:fadeup 0.5s ${theme.ease} 0.2s both">${esc(p.kicker)}</div>` : ""}
<div class="title tt" style="font-size:${px(size)};animation:fadeup 0.6s ${theme.ease} 0.3s both">${keepTail(p.title)}</div>
<div class="bar" style="animation:grow-x 0.7s ${theme.ease} 0.55s both"></div>
${p.subtitle ? `<div class="sub" style="font-size:${px(Math.max(txt(ctx, 30), Math.min(36 * u, size * 0.42)))};animation:fadeup 0.5s ${theme.ease} 0.7s both">${keepTail(p.subtitle)}</div>` : ""}
</div>`;
  const css = `.slot { height: auto !important; top: ${rect.y + rect.h / 2}px !important; translate: 0 -50%; } .panel { position: relative !important; }
.tc { display: flex; flex-direction: column; align-items: center; text-align: center; gap: ${px(14 * u)}; padding: ${px(14 * u)} 0; }
.kick { font-size: ${px(24 * u)}; font-weight: 700; letter-spacing: 0.18em; padding: ${px(6 * u)} ${px(16 * u)}; border-radius: 999px; background: ${theme.accent}; color: ${theme.panel.startsWith("#") ? theme.panel : "#111"}; }
.tt { line-height: 1.12; text-wrap: balance; } .sub { text-wrap: balance; } .bar { width: ${px(140 * u)}; height: ${px(6 * u)}; border-radius: ${px(3 * u)}; background: ${theme.accent}; }`;
  return { html: page({ ctx, rect, backdrop: fullBg(p.bg, place), css, body }) };
}

export function lowerThird(params: z.input<typeof LowerThirdParams>, ctx: Ctx): Built {
  const p = LowerThirdParams.parse(params);
  const { u, theme, W, H } = ctx;
  const w = Math.min(W * (ctx.shape === "wide" ? 0.4 : 0.8), Math.max(360 * u, ([...p.name].length * 56 + 120) * u, ([...(p.role ?? "")].length * 30 + 120) * u));
  const h = (p.role ? 150 : 108) * u;
  const bottom = ctx.shape === "tall" ? H * 0.64 : ctx.shape === "square" ? H * 0.76 : H * 0.74;
  const x = p.side === "left" ? W * 0.05 : W * 0.95 - w;
  const rect = { x: Math.round(x), y: Math.round(bottom - h), w: Math.round(w), h: Math.round(h) };
  const body = `<div class="lt"><i class="acc" style="animation:grow-y 0.45s ${theme.ease} 0.1s both"></i>
<div class="txt"><div class="title nm" style="animation:fadeup 0.5s ${theme.ease} 0.25s both">${esc(p.name)}</div>
${p.role ? `<div class="sub rl" style="animation:fadeup 0.5s ${theme.ease} 0.38s both">${esc(p.role)}</div>` : ""}</div></div>`;
  const css = `.panel { padding: ${px(22 * u)} ${px(30 * u)} !important; animation-name: lt !important; transform-origin: ${p.side === "left" ? "0" : "100%"} 50% !important; }
@keyframes lt { from { clip-path: inset(0 ${p.side === "left" ? "100% 0 0" : "0 0 100%"}); } to { clip-path: inset(0 0 0 0); } }
.lt { height: 100%; display: flex; align-items: center; gap: ${px(20 * u)}; }
.acc { width: ${px(8 * u)}; align-self: stretch; border-radius: ${px(4 * u)}; background: ${theme.accent}; transform-origin: 50% 100%; }
.nm { font-size: ${px(50 * u)}; line-height: 1.1; white-space: nowrap; } .rl { font-size: ${px(txt(ctx, 26))}; margin-top: ${px(6 * u)}; white-space: nowrap; }`;
  return { html: page({ ctx, rect, css, body }) };
}

export function chapterCard(params: z.input<typeof ChapterParams>, ctx: Ctx): Built {
  const p = ChapterParams.parse(params);
  const { u, theme, W, H } = ctx;
  const w = ctx.shape === "wide" ? W * 0.62 : W * 0.88;
  const subPx = txt(ctx, 34);
  const h = (p.subtitle ? 216 : 200) * u + (p.subtitle ? subPx * 1.3 : 0);
  const rect = { x: Math.round((W - w) / 2), y: Math.round(H * (ctx.shape === "tall" ? 0.36 : 0.36) - h / 2), w: Math.round(w), h: Math.round(h) };
  const size = fitSize(p.title, w - 330 * u, 78 * u);
  const body = `<div class="ch"><div class="idx num" style="animation:popin 0.5s ${theme.ease} 0.2s both">${esc(p.index)}</div><i class="sep" style="animation:grow-y 0.5s ${theme.ease} 0.3s both"></i>
<div class="txt"><div class="title" style="font-size:${px(size)};animation:fadeup 0.55s ${theme.ease} 0.38s both">${keepTail(p.title)}</div>
${p.subtitle ? `<div class="sub" style="font-size:${px(subPx)};margin-top:${px(10 * u)};animation:fadeup 0.5s ${theme.ease} 0.5s both">${keepTail(p.subtitle)}</div>` : ""}</div></div>`;
  const css = `.ch { height: 100%; display: flex; align-items: center; gap: ${px(30 * u)}; }
.txt { min-width: 0; } .txt .title, .txt .sub { text-wrap: balance; }
.idx { font-size: ${px(120 * u)}; line-height: 1; color: ${theme.accent}; } .sep { width: ${px(4 * u)}; height: 70%; background: ${theme.grid}; transform-origin: 50% 0; }`;
  return { html: page({ ctx, rect, css, body }) };
}

export function emphasisCard(params: z.input<typeof EmphasisParams>, ctx: Ctx): Built {
  const p = EmphasisParams.parse(params);
  const { u, theme } = ctx;
  const place = resolvePlacement(p.placement, ctx, "bottom");
  const rect = panelRect(place, ctx);
  const size = fitSize(p.text, rect.w - 110 * u, (place === "full" || place === "center" ? 92 : 70) * u);
  // a short highlight stays on one line; plain text keeps its last two characters together
  const text = p.highlight && p.text.includes(p.highlight)
    ? p.text.split(p.highlight).map((part, i, all) => (i === all.length - 1 ? keepTail(part) : esc(part))).join(`<mark style="animation:mark 0.55s ${theme.ease} 0.75s both;${[...p.highlight].length <= 8 ? "white-space:nowrap" : ""}">${esc(p.highlight)}</mark>`)
    : keepTail(p.text);
  const css = `.slot { height: auto !important; top: ${rect.y + rect.h / 2}px !important; translate: 0 -50%; } .panel { position: relative !important; }
.em { text-align: center; font-size: ${px(size)}; line-height: 1.3; padding: ${px(6 * u)} 0; text-wrap: balance; }
mark { color: ${theme.accent}; background: linear-gradient(transparent 62%, color-mix(in srgb, ${theme.accent} 28%, transparent) 62%); background-size: 100% 100%; background-repeat: no-repeat; padding: 0 0.08em; }
@keyframes mark { from { background-size: 0% 100%; } to { background-size: 100% 100%; } }`;
  return { html: page({ ctx, rect, backdrop: fullBg(p.bg, place), css, body: `<div class="title em" style="animation:fadeup 0.55s ${theme.ease} 0.2s both">${text}</div>` }) };
}

export function listCard(params: z.input<typeof ListParams>, ctx: Ctx): Built {
  const p = ListParams.parse(params);
  const { u, theme } = ctx;
  const place = resolvePlacement(p.placement, ctx, "right");
  const rect = panelRect(place, ctx);
  const rows = p.items.map((it, i) => {
    const at = 0.45 + i * 0.4;
    return `<div class="li" style="animation:fadeup 0.5s ${theme.ease} ${at.toFixed(2)}s both"><b class="num" style="animation:popin 0.4s ${theme.ease} ${at.toFixed(2)}s both">${i + 1}</b><span>${keepTail(it)}</span></div>`;
  }).join("");
  const longest = Math.max(...p.items.map((s) => [...s].length), 4);
  // as large as the panel allows (up to 60 units), never below the readable minimum
  const size = Math.max(txt(ctx, 28), Math.min(60 * u, (rect.w - 190 * u) / (longest * 1.05), (rect.h - 150 * u) / (p.items.length * 1.75)));
  const css = `.ls { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: ${px(size * 0.55)}; }
.li { display: flex; align-items: center; gap: ${px(18 * u)}; font-size: ${px(size)}; line-height: 1.3; } .li span { text-wrap: balance; }
.li b { flex: none; width: ${px(size * 1.45)}; height: ${px(size * 1.45)}; border-radius: ${theme.radius ? "50%" : "0"}; display: grid; place-items: center; background: ${theme.accent}; color: ${theme.panel.startsWith("#") ? theme.panel : "#111"}; font-size: ${px(size * 0.8)}; }`;
  const head = p.title ? `<div class="title fade-in" style="font-size:${px(44 * u)};margin-bottom:${px(18 * u)};animation-delay:0.15s">${esc(p.title)}</div>` : "";
  return { html: page({ ctx, rect, backdrop: fullBg(p.bg, place), css, body: `${head}<div class="ls">${rows}</div>` }) };
}
