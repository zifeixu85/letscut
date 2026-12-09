import { z } from "zod";
import { beatTimes, contentBox, esc, json, marked, shell, standardMarks, titleLines, type MotionTemplate } from "./kit.ts";

export const FlowParams = z.object({
  kicker: z.string().max(24).optional(),
  title: z.string().max(36).optional(),
  steps: z.array(z.object({ text: z.string().max(18).describe("这一步，[[ ]] 高亮"), sub: z.string().max(28).optional(), at: z.number().optional() })).min(2).max(5),
  conclusion: z.object({ text: z.string().max(20), at: z.number().optional() }).optional().describe("最后的结论（主色底白字）"),
});
export type FlowParams = z.infer<typeof FlowParams>;

/** 因果链与流程：一步接一步出现，箭头画过去，落地时一圈 mo.js 迸发 */
export const flowTemplate: MotionTemplate<FlowParams> = {
  id: "flow",
  name: "因果链",
  kind: "因果链与流程",
  hint: "A 导致 B 导致 C，或做一件事的几个步骤；每一步按节拍出现，最后落到一个结论",
  libs: ["mojs"],
  params: FlowParams,
  seconds: 7,
  example: { kicker: "为什么", title: "随机为什么会变成[[有规律]]", steps: [{ text: "每次碰钉：左右随机", sub: "一颗球的路线没法预测" }, { text: "一路碰 10 次", sub: "落点 = 10 次左右相加" }, { text: "左右[[相互抵消]]", sub: "全偏一边的路线极少" }], conclusion: { text: "中间最多 → 钟形曲线" } },
  build(p, ctx) {
    const { u, theme } = ctx;
    const box = contentBox(ctx, Boolean(p.title || p.kicker), titleLines(ctx, p.title));
    const n = p.steps.length + (p.conclusion ? 1 : 0);
    const times = beatTimes([...p.steps.map((s) => s.at), ...(p.conclusion ? [p.conclusion.at] : [])], ctx.seconds, 0.35, 1.3);
    const gap = Math.round((ctx.tall ? 74 : 60) * u);
    const vertical = ctx.tall || n > 4;
    // 竖排：每格同高；横排：步骤一行，结论在下面
    const cell = vertical ? Math.min(Math.round(250 * u), Math.floor((box.h - gap * (n - 1)) / n)) : Math.round(260 * u);
    const cols = vertical ? 1 : p.steps.length;
    const cw = vertical ? box.w : Math.floor((box.w - gap * (cols - 1)) / cols);
    const totalH = vertical ? n * cell + (n - 1) * gap : cell * 2 + gap;
    const top = box.y + Math.max(0, Math.round((box.h - totalH) * 0.4));
    const rect = (i: number) => vertical
      ? { x: box.x, y: top + i * (cell + gap), w: cw, h: cell }
      : i < p.steps.length ? { x: box.x + i * (cw + gap), y: top, w: cw, h: cell } : { x: box.x + box.w * 0.15, y: top + cell + gap, w: box.w * 0.7, h: cell };
    const items = [...p.steps.map((s, i) => ({ ...s, kind: "step" as const, i })), ...(p.conclusion ? [{ text: p.conclusion.text, sub: undefined, kind: "end" as const, i: p.steps.length }] : [])];
    const boxes = items.map((it, k) => {
      const r = rect(k);
      const end = it.kind === "end";
      const badge = end ? "" : `<div class="mono" style="flex:none;width:${Math.round(76 * u)}px;height:${Math.round(76 * u)}px;border-radius:50%;background:var(--main);color:var(--on-main);display:grid;place-items:center;font-size:var(--t-label);font-weight:700">${k + 1}</div>`;
      return `<div class="step${end ? " end" : ""}" data-k="${k}" style="position:absolute;left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;opacity:0;display:flex;align-items:center;gap:${Math.round(28 * u)}px;padding:0 ${Math.round(36 * u)}px;${end ? "background:var(--main);color:var(--on-main);border-radius:" + Math.round(22 * u) + "px;justify-content:center;box-shadow:var(--glow)" : ""}"${end ? "" : " data-panel"}>${badge}<div><div style="font-size:var(--t-body);font-weight:700;line-height:1.25">${marked(it.text)}</div>${it.sub ? `<div class="small" style="margin-top:${Math.round(8 * u)}px">${esc(it.sub)}</div>` : ""}</div></div>`;
    }).join("");
    const arrows = items.slice(1).map((_, k) => {
      const a = rect(k);
      const b = rect(k + 1);
      const [x1, y1, x2, y2] = vertical || k + 1 >= p.steps.length && !vertical
        ? vertical ? [a.x + Math.round(74 * u), a.y + a.h, a.x + Math.round(74 * u), b.y] : [a.x + a.w / 2, a.y + a.h, b.x + b.w / 2, b.y]
        : [a.x + a.w, a.y + a.h / 2, b.x, b.y + b.h / 2];
      return `<path class="arrow" d="M${x1},${y1 + 6 * u} L${x2},${y2 - 6 * u}" stroke="var(--ink2)" stroke-width="${Math.round(5 * u)}" fill="none" marker-end="url(#head)"/>`;
    }).join("");
    const body = `
<svg width="${ctx.W}" height="${ctx.H}" style="position:absolute;left:0;top:0">
  <defs><marker id="head" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--ink2)"/></marker></defs>
  ${arrows}
</svg>
${boxes}`;
    // 每个框落地时在编号（结论框的中心）迸发一圈
    const bursts = items.map((it, k) => {
      const r = rect(k);
      return it.kind === "end" ? { x: r.x + r.w / 2, y: r.y + r.h / 2, big: true } : { x: r.x + Math.round(74 * u), y: r.y + r.h / 2, big: false };
    });
    const css = `.step[data-panel]{background:var(--panel);border:1px solid var(--line);border-radius:${Math.round(22 * u)}px}`;
    const script = `
const U = ${u}, times = ${json(times)}, bursts = ${json(bursts)};
const stage = document.getElementById("stage");
const steps = [...document.querySelectorAll(".step")];
const arrows = [...document.querySelectorAll(".arrow")];
bursts.forEach((b, k) => {
  const burst = new mojs.Burst({
    parent: stage, left: b.x, top: b.y, radius: { [ (b.big ? 60 : 40) * U ]: (b.big ? 260 : 120) * U }, count: b.big ? 14 : 9, isShowStart: false, isShowEnd: false,
    children: { shape: "line", stroke: ${json(theme.main)}, strokeWidth: { [7 * U]: 0 }, radius: (b.big ? 26 : 16) * U, scale: { 1: 0.2 }, duration: b.big ? 900 : 650, easing: "cubic.out" },
  });
  motion.mojs(burst, { at: times[k] + 0.12 });
});
window.render = (t) => {
  // 带光晕的结论框不缩放：浏览器会沿用上一帧缩放时算好的模糊阴影，同一帧随渲染历史变
  steps.forEach((el, k) => K.enter(el, t, times[k], { dur: 0.5, dy: 34 * U, from: el.classList.contains("end") ? undefined : 0.94 }));
  arrows.forEach((el, k) => {
    K.draw(el, t, times[k + 1] - 0.35, 0.35, "cubicIn");
    el.style.opacity = t < times[k + 1] - 0.35 ? "0" : "1";
  });
};`;
    return {
      html: shell(ctx, { libs: this.libs, kicker: p.kicker, title: p.title, body, css, script }),
      marks: standardMarks(ctx, items.map((it, k) => ({ at: times[k]!, label: it.kind === "end" ? "结论" : `第 ${k + 1} 步`, settle: 0.75, mustSee: it.text.replace(/\[\[|\]\]/g, "") }))),
    };
  },
};
