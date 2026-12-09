import { z } from "zod";
import { beatTimes, contentBox, esc, json, marked, shell, standardMarks, titleLines, type MotionTemplate } from "./kit.ts";

export const AnnotateParams = z.object({
  kicker: z.string().max(24).optional(),
  title: z.string().max(36).optional(),
  image: z.string().regex(/^[\w.-]+$/).describe("要讲解的图（项目里的图片素材，事实，不画替身）：渲染时给的名字"),
  notes: z.array(z.object({
    x: z.number().min(0).max(1).describe("在图上的位置 0–1"),
    y: z.number().min(0).max(1),
    r: z.number().min(0.02).max(0.4).default(0.08).describe("圈的半径（占图宽）"),
    text: z.string().max(22),
    at: z.number().optional(),
  })).min(1).max(5),
  zoom: z.boolean().default(true).describe("讲到哪里，镜头就推到哪里"),
});
export type AnnotateParams = z.infer<typeof AnnotateParams>;

/** 标注讲解：在一张真实的图上一处处圈出来（Vivus 一笔画圈），下面按编号写说明，镜头跟着推过去 */
export const annotateTemplate: MotionTemplate<AnnotateParams> = {
  id: "annotate",
  name: "标注讲解",
  kind: "标注讲解",
  hint: "一张真实的图（产品截图、结构图、照片）上逐处圈出来讲；没有图就不用这个模板",
  libs: ["vivus"],
  params: AnnotateParams,
  seconds: 8,
  example: { kicker: "看图", title: "这张图里有三处关键", image: "example.png", notes: [{ x: 0.3, y: 0.3, r: 0.1, text: "这里是输入" }, { x: 0.7, y: 0.5, r: 0.1, text: "这里做了转换" }, { x: 0.5, y: 0.8, r: 0.1, text: "这里是结果" }], zoom: true },
  build(p, ctx) {
    const { u } = ctx;
    const box = contentBox(ctx, Boolean(p.title || p.kicker), titleLines(ctx, p.title));
    const times = beatTimes(p.notes.map((n) => n.at), ctx.seconds, 0.6, 1.4);
    const listH = Math.round(p.notes.length * ctx.type.label * 1.55 + 20 * u);
    const imgH = Math.round(Math.max(box.h * 0.45, box.h - listH - 40 * u));
    const body = `
<div id="frame" style="position:absolute;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${imgH}px;overflow:hidden;border-radius:${Math.round(20 * u)}px;background:var(--panel)">
  <div id="cam" style="position:absolute;inset:0;transform-origin:0 0">
    <img id="img" src="aicut://motion/assets/${esc(p.image)}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain">
    ${p.notes.map((_, i) => `<svg class="ring" id="rg${i}" width="${box.w}" height="${imgH}" style="position:absolute;left:0;top:0;overflow:visible"><circle fill="none" stroke="var(--accent)" stroke-width="${Math.round(7 * u)}"/></svg><div class="badge mono" style="opacity:0">${i + 1}</div>`).join("")}
  </div>
</div>
<div id="list" style="position:absolute;left:${box.x}px;width:${box.w}px;top:${box.y + imgH + Math.round(34 * u)}px">
  ${p.notes.map((n, i) => `<div class="item" style="opacity:0"><span class="mono num">${i + 1}</span>${marked(n.text)}</div>`).join("")}
</div>`;
    const css = `.badge{position:absolute;width:${Math.round(56 * u)}px;height:${Math.round(56 * u)}px;margin:${Math.round(-28 * u)}px 0 0 ${Math.round(-28 * u)}px;border-radius:50%;background:var(--accent);color:#fff;display:grid;place-items:center;font-size:var(--t-small);font-weight:700}
.item{display:flex;align-items:center;gap:${Math.round(18 * u)}px;font-size:var(--t-label);line-height:1.3;margin-bottom:${Math.round(16 * u)}px}
.item .num{flex:none;width:${Math.round(56 * u)}px;height:${Math.round(56 * u)}px;border-radius:50%;border:${Math.round(3 * u)}px solid var(--accent);color:var(--accent);display:grid;place-items:center;font-size:var(--t-small);font-weight:700}`;
    const script = `
const U = ${u}, times = ${json(times)}, notes = ${json(p.notes)}, ZOOM = ${json(p.zoom)}, FW = ${box.w}, FH = ${imgH};
const img = document.getElementById("img"), cam = document.getElementById("cam");
const rings = [...document.querySelectorAll(".ring")], badges = [...document.querySelectorAll(".badge")], items = [...document.querySelectorAll(".item")];
let shown = { x: 0, y: 0, w: FW, h: FH };
motion.ready(img.decode().then(() => {
  // 图按比例放进框里，实际显示的位置
  const k = Math.min(FW / img.naturalWidth, FH / img.naturalHeight);
  shown = { w: img.naturalWidth * k, h: img.naturalHeight * k, x: (FW - img.naturalWidth * k) / 2, y: (FH - img.naturalHeight * k) / 2 };
  notes.forEach((n, i) => {
    const c = rings[i].querySelector("circle");
    const cx = shown.x + n.x * shown.w, cy = shown.y + n.y * shown.h, r = n.r * shown.w;
    c.setAttribute("cx", cx); c.setAttribute("cy", cy); c.setAttribute("r", r);
    badges[i].style.left = (cx + r * 0.72) + "px"; badges[i].style.top = (cy - r * 0.72) + "px";
    motion.vivus(new Vivus("rg" + i, { start: "manual", type: "oneByOne", duration: 40 }), { at: times[i] + 0.25, duration: 0.6, ease: "cubicInOut" });
  });
}, () => { throw new Error("图打不开：${esc(p.image)}"); }));
const focus = (i) => i < 0 ? { x: FW / 2, y: FH / 2, s: 1 } : { x: shown.x + notes[i].x * shown.w, y: shown.y + notes[i].y * shown.h, s: Math.min(1.6, Math.max(1.15, 0.35 / (notes[i].r * 2))) };
window.render = (t) => {
  rings.forEach((el, i) => { el.style.opacity = t >= times[i] + 0.25 ? "1" : "0"; });
  badges.forEach((el, i) => K.pop(el, t, times[i] + 0.7, 0.35));
  items.forEach((el, i) => { K.enter(el, t, times[i], { dur: 0.45, dx: -24 * U, dy: 0 }); if (i < items.length - 1 && t >= times[i + 1]) el.style.opacity = String(1 - 0.5 * K.P(t, times[i + 1], 0.3)); });
  if (!ZOOM) return;
  // 镜头：从上一处推到这一处，最后退回全图
  let a = focus(-1), b = focus(-1), p = 0;
  for (let i = 0; i < times.length; i++) if (t >= times[i] - 0.1) { a = focus(i - 1); b = focus(i); p = K.P(t, times[i] - 0.1, 0.8, "cubicInOut"); }
  if (t >= ${ctx.seconds} - 1.1) { a = focus(times.length - 1); b = focus(-1); p = K.P(t, ${ctx.seconds} - 1.1, 0.8, "cubicInOut"); }
  const s = a.s + (b.s - a.s) * p, fx = a.x + (b.x - a.x) * p, fy = a.y + (b.y - a.y) * p;
  const tx = Math.min(0, Math.max(FW - FW * s, FW / 2 - fx * s)), ty = Math.min(0, Math.max(FH - FH * s, FH / 2 - fy * s));
  cam.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + s + ")";
};`;
    return {
      html: shell(ctx, { libs: this.libs, kicker: p.kicker, title: p.title, body, css, script }),
      marks: standardMarks(ctx, p.notes.map((n, i) => ({ at: times[i]!, label: `标注 ${i + 1}`, settle: 1.0, mustSee: `圈住的位置对：${n.text}` })), "第一帧（整张图）"),
    };
  },
};
