import { z } from "zod";
import { beatTimes, contentBox, esc, json, marked, shell, standardMarks, titleLines, type MotionTemplate } from "./kit.ts";

export const TimelineParams = z.object({
  kicker: z.string().max(24).optional(),
  title: z.string().max(36).optional(),
  events: z.array(z.object({ when: z.string().max(10).describe("年份或阶段：事实，照用"), text: z.string().max(22), at: z.number().optional() })).min(2).max(6),
  focus: z.number().int().min(0).optional().describe("最重要的那一个（主色）"),
});
export type TimelineParams = z.infer<typeof TimelineParams>;

/** 时间线：线一段段画下去，每到一个节点 mo.js 迸一圈，年份和事件出来 */
export const timelineTemplate: MotionTemplate<TimelineParams> = {
  id: "timeline",
  name: "时间线",
  kind: "时间线",
  hint: "按时间先后讲：发现史、发展阶段、一件事的经过；年份是事实，照用",
  libs: ["mojs"],
  params: TimelineParams,
  seconds: 8,
  example: { kicker: "历史", title: "钟形曲线是怎么被发现的", events: [{ when: "1733", text: "棣莫弗：抛硬币的近似" }, { when: "1809", text: "高斯：测量误差的分布" }, { when: "1873", text: "高尔顿：用钉板演示" }, { when: "今天", text: "身高、考试分数都在用" }], focus: 2 },
  build(p, ctx) {
    const { u, theme } = ctx;
    const box = contentBox(ctx, Boolean(p.title || p.kicker), titleLines(ctx, p.title));
    const n = p.events.length;
    const times = beatTimes(p.events.map((e) => e.at), ctx.seconds, 0.5, 1.4);
    const vertical = ctx.tall;
    const lineX = box.x + Math.round(70 * u);
    const span = vertical ? box.h * 0.86 : box.w * 0.9;
    const step = span / Math.max(1, n - 1 + 0.6);
    const pos = (i: number) => vertical ? { x: lineX, y: box.y + Math.round(40 * u + i * step) } : { x: box.x + Math.round(60 * u + i * step), y: box.y + box.h * 0.45 };
    const items = p.events.map((e, i) => {
      const c = pos(i);
      const focus = p.focus === i;
      const style = vertical
        ? `left:${c.x + Math.round(60 * u)}px;top:${c.y}px;transform-origin:0 50%;width:${box.w - Math.round(130 * u)}px`
        : `left:${c.x - step / 2}px;top:${c.y + Math.round(50 * u)}px;width:${step}px;text-align:center`;
      return `<div class="ev${focus ? " focus" : ""}" style="position:absolute;${style};opacity:0"><div class="when mono">${esc(e.when)}</div><div class="what">${marked(e.text)}</div></div>
<div class="dot${focus ? " focus" : ""}" style="left:${c.x}px;top:${c.y}px;opacity:0"></div>`;
    }).join("");
    const a = pos(0), b = pos(n - 1);
    const line = vertical ? `M${a.x},${a.y} L${b.x},${b.y + step * 0.4}` : `M${a.x},${a.y} L${b.x + step * 0.4},${b.y}`;
    const body = `<svg width="${ctx.W}" height="${ctx.H}" style="position:absolute;left:0;top:0"><path id="ln" d="${line}" stroke="var(--line)" stroke-width="${Math.round(6 * u)}" stroke-linecap="round" fill="none"/><path id="lp" d="${line}" stroke="var(--main)" stroke-width="${Math.round(6 * u)}" stroke-linecap="round" fill="none"/></svg>${items}`;
    const css = `.ev{transform:translateY(-50%)}
.when{font-size:var(--t-label);font-weight:700;color:var(--ink2);margin-bottom:${Math.round(4 * u)}px}
.what{font-size:var(--t-body);line-height:1.25;font-weight:600}
.ev.focus .when{color:var(--main)}
.dot{position:absolute;width:${Math.round(34 * u)}px;height:${Math.round(34 * u)}px;margin:${Math.round(-17 * u)}px 0 0 ${Math.round(-17 * u)}px;border-radius:50%;background:var(--bg);border:${Math.round(6 * u)}px solid var(--ink2)}
.dot.focus{border-color:var(--main);background:var(--main);box-shadow:var(--glow)}`;
    const script = `
const U = ${u}, times = ${json(times)}, V = ${vertical};
const evs = [...document.querySelectorAll(".ev")], dots = [...document.querySelectorAll(".dot")];
const lp = document.getElementById("lp"), L = lp.getTotalLength();
const stage = document.getElementById("stage");
const pts = ${json(p.events.map((_, i) => pos(i)))};
pts.forEach((c, i) => motion.mojs(new mojs.Burst({
  parent: stage, left: c.x, top: c.y, radius: { [20 * U]: 70 * U }, count: 8, isShowStart: false, isShowEnd: false,
  children: { shape: "circle", fill: ${json(theme.main)}, radius: { [7 * U]: 0 }, duration: 600, easing: "cubic.out" },
}), { at: times[i] }));
const frac = (i) => i / Math.max(1, ${n - 1} + 0.4);
window.render = (t) => {
  // 线画到当前这一个节点
  let f = 0;
  for (let i = 1; i < times.length; i++) { const p = K.P(t, times[i] - 0.35, 0.35, "cubicInOut"); if (p > 0) f = frac(i - 1) + (frac(i) - frac(i - 1)) * p; }
  const last = times.length - 1, pt = K.P(t, times[last] + 0.4, 0.6);
  if (pt > 0) f = frac(last) + (1 - frac(last)) * pt;
  lp.style.strokeDasharray = L + " " + L;
  lp.style.strokeDashoffset = String(L * (1 - f));
  dots.forEach((el, i) => { const p = K.P(t, times[i], 0.35, "backOut"); el.style.opacity = String(Math.min(1, p * 2)); el.style.transform = "scale(" + Math.max(0, p) + ")"; });
  evs.forEach((el, i) => {
    const p = K.P(t, times[i] + 0.08, 0.5, "cubicOut");
    el.style.opacity = String(p);
    el.style.transform = V ? "translate(" + (30 * U * (1 - p)) + "px,-50%)" : "translateY(" + (-50 + 0) + "%) translateY(" + (24 * U * (1 - p)) + "px)";
  });
};`;
    return {
      html: shell(ctx, { libs: this.libs, kicker: p.kicker, title: p.title, body, css, script }),
      marks: standardMarks(ctx, p.events.map((e, i) => ({ at: times[i]!, label: e.when, mustSee: `${e.when} ${e.text}` }))),
    };
  },
};
