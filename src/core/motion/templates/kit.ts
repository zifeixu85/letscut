import type { z } from "zod";
import { isTall, type Size } from "../../safe-area.ts";
import type { MotionLibId } from "../libs.ts";
import type { MotionTheme } from "../themes.ts";

/**
 * 知识讲解模板的公共部分：画布、安全区、字号、风格变量、页面外壳和页面里的小工具 K。
 *
 * 规矩（每个模板都照做）：
 * - 主要内容在安全区里、偏上（竖屏底部 22% 是平台文案区，右侧 12% 在 40%–85% 高度是按钮）。
 * - 字号有下限：手机竖屏上最小的字约 40px（1080 宽），正文 56px，标题 84px；大字也有上限，冲击力靠构图。
 * - 第一帧不能是空的或在淡入：标题从第 0 帧就完整显示，后面的内容按节拍（beats）出现。
 * - 所有动画都由 t 算出来（window.render(t)），不靠上一帧。
 */

export interface TemplateCtx {
  W: number;
  H: number;
  seconds: number;
  fps: number;
  tall: boolean;
  /** 1080 短边时的 1 */
  u: number;
  theme: MotionTheme;
  /** 安全区（画布 px） */
  safe: { x: number; y: number; w: number; h: number };
  type: { huge: number; title: number; body: number; label: number; small: number };
}

/** 一个时刻：自查小样里取一帧 */
export interface ShotMark {
  at: number;
  label: string;
  kind: "cover" | "beat" | "before" | "after" | "end";
  /** 这时必须看清什么 */
  mustSee?: string;
}

export interface BuiltShot {
  /** 页面源码（运行时和库由 buildMotionPage 加） */
  html: string;
  marks: ShotMark[];
}

export interface MotionTemplate<P = Record<string, unknown>> {
  id: string;
  name: string;
  /** 内容类型 */
  kind: string;
  hint: string;
  libs: MotionLibId[];
  params: z.ZodType<P>;
  /** 一份可直接用的参数（也是给 AI 看的写法） */
  example: P;
  /** 建议时长（秒） */
  seconds: number;
  build: (params: P, ctx: TemplateCtx) => BuiltShot;
}

/** 字号下限（1080 短边） */
export const MIN_TEXT_PX = 40;

export function makeCtx(size: Size, seconds: number, theme: MotionTheme, fps = 30): TemplateCtx {
  const { width: W, height: H } = size;
  const tall = isTall(size);
  const u = Math.min(W, H) / 1080;
  const safe = tall
    ? { x: Math.round(W * 0.075), y: Math.round(H * 0.085), w: Math.round(W * 0.8), h: Math.round(H * 0.69) }
    : { x: Math.round(W * 0.06), y: Math.round(H * 0.09), w: Math.round(W * 0.88), h: Math.round(H * 0.8) };
  const px = (v: number) => Math.round(v * u);
  return { W, H, seconds, fps, tall, u, theme, safe, type: { huge: px(128), title: px(84), body: px(56), label: px(46), small: px(MIN_TEXT_PX) } };
}

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** 放进 <script> 的 JSON（不会被 </script> 截断） */
const LINE_SEPS = new RegExp("[\\u2028\\u2029]", "g");
export const json = (v: unknown): string => JSON.stringify(v).replace(/</g, "\\u003c").replace(LINE_SEPS, (c) => (c.charCodeAt(0) === 0x2028 ? "\\u2028" : "\\u2029"));

/** [[ ]] 里的字用主色高亮 */
export const marked = (s: string): string => esc(s).replace(/\[\[(.+?)\]\]/g, '<em class="hl">$1</em>');

/**
 * n 个节拍的出现时间：给了就用给的，没给就在 lead 之后均匀排开，最后留 tail 秒停住让人看清。
 */
export function beatTimes(given: Array<number | undefined>, seconds: number, lead = 0.4, tail = 1.2): number[] {
  const n = given.length;
  const room = Math.max(0.5, seconds - lead - tail);
  return given.map((t, i) => (typeof t === "number" ? Math.max(0, Math.min(seconds - 0.3, t)) : +(lead + (n > 1 ? (room * i) / (n - 1) : 0)).toFixed(2)));
}

/** 封面、每个节拍站稳之后、最后一帧 */
export function standardMarks(ctx: TemplateCtx, beats: Array<{ at: number; label: string; settle?: number; mustSee?: string }>, coverNote = "第一帧"): ShotMark[] {
  const last = Math.max(0, ctx.seconds - 1 / ctx.fps);
  const marks: ShotMark[] = [{ at: 0, label: coverNote, kind: "cover" }];
  for (const b of beats) marks.push({ at: Math.min(last, +(b.at + (b.settle ?? 0.7)).toFixed(3)), label: b.label, kind: "beat", mustSee: b.mustSee });
  marks.push({ at: last, label: "最后一帧", kind: "end" });
  return marks;
}

function texture(t: MotionTheme, u: number): string {
  if (t.texture === "grid") {
    const s = Math.round(72 * u);
    return `background-image:linear-gradient(${t.line} 1px,transparent 1px),linear-gradient(90deg,${t.line} 1px,transparent 1px);background-size:${s}px ${s}px;opacity:.45;-webkit-mask-image:radial-gradient(ellipse at 50% 35%,#000 20%,transparent 75%)`;
  }
  if (t.texture === "dots") {
    const s = Math.round(36 * u);
    return `background-image:radial-gradient(${t.line} 1.6px,transparent 1.7px);background-size:${s}px ${s}px;opacity:.9;-webkit-mask-image:linear-gradient(#000 0%,transparent 85%)`;
  }
  // 纸面：固定种子的噪声（SVG feTurbulence 是确定的）
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='240' height='240'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='3' seed='7'/><feColorMatrix values='0 0 0 0 .35  0 0 0 0 .28  0 0 0 0 .2  0 0 0 .22 0'/></filter><rect width='240' height='240' filter='url(#n)'/></svg>`;
  return `background-image:url("data:image/svg+xml,${encodeURIComponent(svg)}");opacity:.55`;
}

/** 页面里的小工具：都按 t 算，不存状态（draw 只缓存路径长度） */
const KIT_JS = String.raw`
const K = (() => {
  const P = motion.progress, E = motion.ease;
  const lens = new WeakMap();
  const len = (el) => { let l = lens.get(el); if (l == null) { l = el.getTotalLength ? el.getTotalLength() : 0; lens.set(el, l); } return l; };
  return {
    P, E,
    enter(el, t, at, o) {
      o = o || {};
      const p = P(t, at, o.dur ?? 0.5, o.ease || "cubicOut");
      const d = 1 - p;
      const s = o.from != null ? o.from + (1 - o.from) * p : 1;
      el.style.opacity = String(o.opacity != null ? o.opacity * p : p);
      el.style.transform = "translate(" + ((o.dx || 0) * d) + "px," + ((o.dy ?? 30) * d) + "px) scale(" + s + ")";
      return p;
    },
    pop(el, t, at, dur) {
      const p = P(t, at, dur ?? 0.45, "backOut");
      el.style.opacity = String(Math.min(1, P(t, at, (dur ?? 0.45) * 0.5)));
      el.style.transform = "scale(" + Math.max(0, p) + ")";
      return p;
    },
    fade(el, t, at, dur, from, to) { const p = P(t, at, dur ?? 0.4, "quadInOut"); el.style.opacity = String(from + (to - from) * p); return p; },
    draw(el, t, at, dur, ease) {
      const l = len(el);
      const p = P(t, at, dur ?? 0.8, ease || "cubicInOut");
      el.style.strokeDasharray = l + " " + l;
      el.style.strokeDashoffset = String(l * (1 - p));
      return p;
    },
    along(el, p) { const l = len(el); return el.getPointAtLength(Math.max(0, Math.min(1, p)) * l); },
    count(el, t, at, dur, from, to, digits, pre, post) {
      const p = P(t, at, dur ?? 1.2, "expoOut");
      // 快到头就停在原数上（缓出永远差一点点，最后显示的必须是准确的数）
      const v = p >= 0.985 ? to : from + (to - from) * p;
      el.textContent = (pre || "") + v.toLocaleString("zh-CN", { minimumFractionDigits: digits || 0, maximumFractionDigits: digits || 0 }) + (post || "");
      return p;
    },
    type(el, text, t, at, cps) {
      const n = Math.max(0, Math.min(text.length, Math.floor((t - at) * (cps || 18))));
      el.textContent = text.slice(0, n);
      return n / Math.max(1, text.length);
    },
  };
})();
`;

/** 页面外壳：风格变量、底纹、标题区、内容、K 和模板脚本 */
export function shell(ctx: TemplateCtx, o: { libs: MotionLibId[]; kicker?: string; title?: string; body: string; css?: string; script: string; module?: boolean }): string {
  const t = ctx.theme;
  const { safe, type, u } = ctx;
  const head = o.title || o.kicker
    ? `<header class="mt-head">${o.kicker ? `<div class="mt-kicker">${esc(o.kicker)}</div>` : ""}${o.title ? `<h1 class="mt-title">${marked(o.title)}</h1>` : ""}</header>`
    : "";
  const css = `
:root{--bg:${t.bg};--panel:${t.panel};--ink:${t.ink};--ink2:${t.ink2};--line:${t.line};--main:${t.main};--on-main:${t.onMain};--accent:${t.accent};
--font:${t.font};--display:${t.display};--mono:${t.mono};--u:${u};
--t-huge:${type.huge}px;--t-title:${type.title}px;--t-body:${type.body}px;--t-label:${type.label}px;--t-small:${type.small}px;
--sx:${safe.x}px;--sy:${safe.y}px;--sw:${safe.w}px;--sh:${safe.h}px;--glow:${t.glow ? `0 0 ${Math.round(28 * u)}px color-mix(in srgb, ${t.main} 55%, transparent)` : "none"}}
*{box-sizing:border-box}
#stage{position:absolute;left:0;top:0;width:${ctx.W}px;height:${ctx.H}px;background:var(--bg);color:var(--ink);font-family:var(--font);overflow:hidden;-webkit-font-smoothing:antialiased}
#tex{position:absolute;inset:0;pointer-events:none;${texture(t, u)}}
.safe{position:absolute;left:var(--sx);top:var(--sy);width:var(--sw);height:var(--sh)}
.mt-head{position:absolute;left:var(--sx);top:var(--sy);width:var(--sw)}
.mt-kicker{font:600 var(--t-small)/1.2 var(--mono);color:var(--main);letter-spacing:.06em;margin-bottom:${Math.round(14 * u)}px}
.mt-title{margin:0;font:700 var(--t-title)/1.22 var(--display);color:var(--ink);letter-spacing:.01em;text-wrap:balance}
em.hl{font-style:normal;color:var(--main)}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:${Math.round(22 * u)}px}
.label{font-size:var(--t-label);line-height:1.3}
.small{font-size:var(--t-small);line-height:1.35;color:var(--ink2)}
.mono{font-family:var(--mono)}
${o.css ?? ""}`;
  const libs = o.libs.length ? `<!-- motion-libs: ${o.libs.join(",")} -->` : "";
  return `<!doctype html><html><head><meta charset="utf-8">${libs}<style>${css}</style></head><body>
<div id="stage"><div id="tex"></div>${head}${o.body}</div>
<script>${KIT_JS}</script>
<script${o.module ? ' type="module"' : ""}>${o.script}</script>
</body></html>`;
}

/** 内容区：标题下面的安全区（有标题时让出标题的高度） */
export function contentBox(ctx: TemplateCtx, hasTitle: boolean, titleLines = 2): { x: number; y: number; w: number; h: number } {
  const head = hasTitle ? Math.round(ctx.type.small * 1.6 + ctx.type.title * 1.22 * titleLines + 40 * ctx.u) : 0;
  return { x: ctx.safe.x, y: ctx.safe.y + head, w: ctx.safe.w, h: ctx.safe.h - head };
}

/** 一行字大约多宽（中文按 1 个字号，英文数字按 0.56） */
export function textWidth(s: string, px: number): number {
  let w = 0;
  for (const ch of s.replace(/\[\[|\]\]/g, "")) w += /[⺀-￿]/.test(ch) ? px : px * 0.56;
  return w;
}

/** 标题大约几行 */
export const titleLines = (ctx: TemplateCtx, title?: string): number => (title ? Math.min(3, Math.max(1, Math.ceil(textWidth(title, ctx.type.title) / ctx.safe.w))) : 0);
