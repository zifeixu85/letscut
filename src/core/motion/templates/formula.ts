import { z } from "zod";
import { TEX_CSS, texToHtml } from "../tex.ts";
import { beatTimes, contentBox, esc, json, shell, standardMarks, titleLines, type MotionTemplate } from "./kit.ts";

export const FormulaParams = z.object({
  kicker: z.string().max(24).optional(),
  title: z.string().max(36).optional(),
  steps: z.array(z.object({
    tex: z.string().min(1).max(80).describe("公式写法：\\frac{a}{b}、x^2、a_1、\\sqrt{x}、\\sigma、\\approx；[[ ]] 高亮"),
    note: z.string().max(24).optional().describe("这一步在做什么"),
    at: z.number().optional(),
  })).min(1).max(5),
  box: z.boolean().default(true).describe("最后一步画框"),
});
export type FormulaParams = z.infer<typeof FormulaParams>;

/** 公式推导：一行一行写出来，前面的变淡，最后一步画框（Vivus 一笔画出） */
export const formulaTemplate: MotionTemplate<FormulaParams> = {
  id: "formula",
  name: "公式推导",
  kind: "公式推导",
  hint: "一步步推出一个公式或结论：每行一个式子，旁边一句在做什么，最后一步框出来",
  libs: ["vivus"],
  params: FormulaParams,
  seconds: 8,
  example: { kicker: "推导", title: "钟形曲线长什么样", steps: [{ tex: "X = X_1 + X_2 + \\cdots + X_n", note: "n 次左右相加" }, { tex: "\\mu = \\frac{n}{2},\\quad \\sigma = \\frac{\\sqrt{n}}{2}", note: "平均在正中间" }, { tex: "f(x) \\approx \\frac{1}{\\sigma\\sqrt{2\\pi}}\\, e^{-(x-\\mu)^2 / 2\\sigma^2}", note: "n 越大越像[[钟形]]" }], box: true },
  build(p, ctx) {
    const { u } = ctx;
    const box = contentBox(ctx, Boolean(p.title || p.kicker), titleLines(ctx, p.title));
    const times = beatTimes(p.steps.map((s) => s.at), ctx.seconds, 0.4, 1.6);
    const fs = Math.round(Math.min(ctx.type.body * 1.25, (box.w / 15)));
    const gapY = Math.round(34 * u);
    // 一行一行按实际高度排（分式、上下标会更高），整体放在内容区偏上
    const rows = p.steps.map((s, i) => `
<div class="row" data-i="${i}" style="opacity:0;text-align:center">
  <div class="tx" style="display:inline-block;font-size:${fs}px;line-height:1.5;padding:${Math.round(10 * u)}px ${Math.round(24 * u)}px">${texToHtml(s.tex)}</div>
  ${s.note ? `<div class="small" style="margin-top:${Math.round(4 * u)}px">${esc(s.note).replace(/\[\[(.+?)\]\]/g, '<em class="hl">$1</em>')}</div>` : ""}
</div>`).join("");
    const css = `${TEX_CSS}\n.tx{max-width:${box.w}px}`;
    const body = `<div id="rows" style="position:absolute;left:${box.x}px;width:${box.w}px;top:${box.y}px;height:${Math.round(box.h * 0.8)}px;display:flex;flex-direction:column;justify-content:center;gap:${gapY}px">${rows}</div><svg id="frame" width="${ctx.W}" height="${ctx.H}" style="position:absolute;left:0;top:0;pointer-events:none"><rect id="fr" fill="none" stroke="var(--accent)" stroke-width="${Math.round(5 * u)}" rx="${Math.round(18 * u)}"/></svg>`;
    const script = `
const times = ${json(times)}, U = ${u}, BOX = ${json(p.box)};
const rows = [...document.querySelectorAll(".row")];
// 太长的式子缩到一行放得下
rows.forEach((r) => { const tx = r.querySelector(".tx"); const w = tx.scrollWidth; if (w > ${box.w}) tx.style.fontSize = (${fs} * ${box.w} / w * 0.96) + "px"; });
const last = rows[rows.length - 1].querySelector(".tx");
const fr = document.getElementById("fr");
if (BOX) {
  const r = last.getBoundingClientRect();
  fr.setAttribute("x", r.left - 8 * U); fr.setAttribute("y", r.top - 4 * U); fr.setAttribute("width", r.width + 16 * U); fr.setAttribute("height", r.height + 8 * U);
  motion.vivus(new Vivus("frame", { start: "manual", type: "oneByOne", duration: 60 }), { at: times[times.length - 1] + 0.7, duration: 0.8, ease: "cubicInOut" });
} else fr.style.display = "none";
window.render = (t) => {
  rows.forEach((el, i) => {
    const p = K.enter(el, t, times[i], { dur: 0.55, dy: 24 * U });
    // 下一行出来后，这一行退到次要
    if (i < rows.length - 1 && t >= times[i + 1]) el.style.opacity = String(1 - 0.55 * K.P(t, times[i + 1], 0.4));
  });
};`;
    return {
      html: shell(ctx, { libs: this.libs, kicker: p.kicker, title: p.title, body, css, script }),
      marks: standardMarks(ctx, p.steps.map((s, i) => ({ at: times[i]!, label: `第 ${i + 1} 行`, settle: i === p.steps.length - 1 && p.box ? 1.6 : 0.7, mustSee: "式子完整可读、没出框" }))),
    };
  },
};
