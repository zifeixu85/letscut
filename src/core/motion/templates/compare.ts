import { z } from "zod";
import { beatTimes, contentBox, esc, json, marked, shell, standardMarks, titleLines, type MotionTemplate } from "./kit.ts";

const Side = z.object({ name: z.string().max(10), points: z.array(z.string().max(14)).min(1).max(4) });

export const CompareParams = z.object({
  kicker: z.string().max(24).optional(),
  title: z.string().max(36).optional(),
  left: Side,
  right: Side,
  at: z.array(z.number()).optional().describe("每一行出现的秒数"),
  verdict: z.object({ text: z.string().max(24), side: z.enum(["left", "right", "none"]).default("none"), at: z.number().optional() }).optional(),
});
export type CompareParams = z.infer<typeof CompareParams>;

/** 对比：左右两栏，一行一行对照着出来（anime.js 时间线定位），最后点出结论 */
export const compareTemplate: MotionTemplate<CompareParams> = {
  id: "compare",
  name: "对比",
  kind: "对比",
  hint: "两样东西逐条对照：A 和 B 的区别、以前和现在、误解和真相",
  libs: ["anime"],
  params: CompareParams,
  seconds: 7,
  example: { kicker: "误解", title: "一颗球 vs 一千颗球", left: { name: "一颗球", points: ["落点没法猜", "每次都不一样", "全看运气"] }, right: { name: "一千颗球", points: ["形状能预测", "每次都差不多", "全看规律"] }, verdict: { text: "个体随机，整体有规律", side: "right" } },
  build(p, ctx) {
    const { u } = ctx;
    const box = contentBox(ctx, Boolean(p.title || p.kicker), titleLines(ctx, p.title));
    const n = Math.max(p.left.points.length, p.right.points.length);
    const times = beatTimes(Array.from({ length: n }, (_, i) => p.at?.[i]), ctx.seconds, 0.6, 1.8);
    const [vAt] = beatTimes([p.verdict?.at ?? Math.min(ctx.seconds - 1.1, times[times.length - 1]! + 1)], ctx.seconds);
    const gap = Math.round(36 * u);
    const colW = Math.floor((box.w - gap) / 2);
    const headH = Math.round(ctx.type.body * 2.1);
    const rowH = Math.round(Math.min(ctx.type.body * 2.5, (box.h * 0.72 - headH) / n));
    const top = box.y + Math.round(24 * u);
    const col = (side: "left" | "right", s: z.infer<typeof Side>) => {
      const x = side === "left" ? box.x : box.x + colW + gap;
      const head = `<div class="head" id="h-${side}" style="left:${x}px;top:${top}px;width:${colW}px;height:${headH}px">${esc(s.name)}</div>`;
      const rows = Array.from({ length: n }, (_, i) => s.points[i]
        ? `<div class="pt r${i}" style="left:${x}px;top:${top + headH + Math.round(18 * u) + i * rowH}px;width:${colW}px;height:${rowH - Math.round(14 * u)}px;opacity:0">${marked(s.points[i]!)}</div>`
        : "").join("");
      return head + rows;
    };
    const body = `${col("left", p.left)}${col("right", p.right)}
<div id="vs" class="mono" style="position:absolute;left:${box.x + colW + gap / 2}px;top:${top + headH / 2}px;transform:translate(-50%,-50%);width:${Math.round(84 * u)}px;height:${Math.round(84 * u)}px;border-radius:50%;background:var(--bg);border:${Math.round(3 * u)}px solid var(--line);display:grid;place-items:center;font-size:var(--t-small);font-weight:700;color:var(--ink2)">VS</div>
${p.verdict ? `<div id="verdict" style="position:absolute;left:${box.x}px;width:${box.w}px;top:${top + headH + Math.round(18 * u) + n * rowH + Math.round(30 * u)}px;text-align:center;opacity:0"><span style="display:inline-block;padding:${Math.round(18 * u)}px ${Math.round(36 * u)}px;border-radius:${Math.round(18 * u)}px;background:var(--main);color:var(--on-main);font-size:var(--t-body);font-weight:700;box-shadow:var(--glow)">${marked(p.verdict.text).replace(/class="hl"/g, 'style="font-style:normal"')}</span></div>` : ""}`;
    const css = `.head,.pt{position:absolute;display:flex;align-items:center;justify-content:center;text-align:center;border-radius:${Math.round(18 * u)}px}
.head{background:var(--panel);border:1px solid var(--line);font-size:var(--t-body);font-weight:700}
.pt{font-size:var(--t-body);line-height:1.25;padding:0 ${Math.round(16 * u)}px;border-bottom:1px dashed var(--line);border-radius:0}
.head.win{background:var(--main);border-color:var(--main);color:var(--on-main)}`;
    const script = `
const { createTimeline } = anime;
const U = ${u}, times = ${json(times)}, vAt = ${vAt}, side = ${json(p.verdict?.side ?? "none")};
const tl = createTimeline({ autoplay: false });
times.forEach((at, i) => {
  tl.add(".pt.r" + i, { opacity: [0, 1], x: (el) => [el.offsetLeft < ${box.x + colW} ? -40 * U : 40 * U, 0], duration: 500, ease: "outCubic" }, Math.round(at * 1000));
});
if (document.getElementById("verdict")) tl.add("#verdict", { opacity: [0, 1], scale: [0.9, 1], duration: 550, ease: "outBack" }, Math.round(vAt * 1000));
motion.anime(tl);
const win = side === "none" ? null : document.getElementById("h-" + side);
window.render = (t) => {
  if (win) win.classList.toggle("win", t >= vAt);
};`;
    return {
      html: shell(ctx, { libs: this.libs, kicker: p.kicker, title: p.title, body, css, script }),
      marks: standardMarks(ctx, [
        ...times.map((at, i) => ({ at, label: `第 ${i + 1} 行`, mustSee: `${p.left.points[i] ?? ""} / ${p.right.points[i] ?? ""}` })),
        ...(p.verdict ? [{ at: vAt!, label: "结论", mustSee: p.verdict.text }] : []),
      ], "第一帧（两栏标题）"),
    };
  },
};
