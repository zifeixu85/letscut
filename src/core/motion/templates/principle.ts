import { z } from "zod";
import { beatTimes, contentBox, esc, json, marked, shell, standardMarks, titleLines, type MotionTemplate } from "./kit.ts";

export const PrincipleParams = z.object({
  kicker: z.string().max(24).optional(),
  title: z.string().max(36).optional(),
  nodes: z.array(z.object({
    id: z.string().max(12),
    text: z.string().max(10),
    sub: z.string().max(16).optional(),
    x: z.number().min(0).max(1).describe("在内容区里的横向位置 0–1"),
    y: z.number().min(0).max(1).describe("纵向位置 0–1"),
    main: z.boolean().optional().describe("核心部件（主色）"),
    at: z.number().optional(),
  })).min(2).max(6),
  links: z.array(z.object({
    from: z.string(), to: z.string(),
    text: z.string().max(10).optional(),
    flow: z.boolean().default(true).describe("画好后有小点沿着线流动（能量、信号、物质的流向）"),
    bend: z.number().min(-0.5).max(0.5).default(0).describe("弯曲程度"),
    at: z.number().optional(),
  })).max(8).default([]),
  caption: z.object({ text: z.string().max(30), at: z.number().optional() }).optional(),
});
export type PrincipleParams = z.infer<typeof PrincipleParams>;

/** 原理示意：几个部件 + 连线，连线按节拍一笔画出（Vivus），画好后有小点沿线流动表示流向 */
export const principleTemplate: MotionTemplate<PrincipleParams> = {
  id: "principle",
  name: "原理示意",
  kind: "原理示意",
  hint: "把一个机制画成几个部件和它们之间的流向：谁把什么交给谁（能量、信号、物质、信息）",
  libs: ["vivus"],
  params: PrincipleParams,
  seconds: 8,
  example: {
    kicker: "原理", title: "手机为什么能[[无线充电]]",
    nodes: [
      { id: "plug", text: "充电板线圈", sub: "通交流电", x: 0.5, y: 0.08, main: true },
      { id: "field", text: "变化的磁场", sub: "穿过空气", x: 0.5, y: 0.45 },
      { id: "coil", text: "手机线圈", sub: "感应出电流", x: 0.5, y: 0.82, main: true },
    ],
    links: [{ from: "plug", to: "field", text: "产生", flow: true, bend: 0 }, { from: "field", to: "coil", text: "切割", flow: true, bend: 0 }],
    caption: { text: "电 → 磁 → 电：中间不需要导线" },
  },
  build(p, ctx) {
    const { u } = ctx;
    const box = contentBox(ctx, Boolean(p.title || p.kicker), titleLines(ctx, p.title));
    const capH = p.caption ? Math.round(ctx.type.label * 2) : 0;
    const area = { x: box.x, y: box.y, w: box.w, h: box.h - capH };
    const nodeW = Math.round(Math.min(area.w * 0.62, 520 * u));
    const nodeH = Math.round(ctx.type.body * 1.3 + ctx.type.small * 1.5 + 36 * u);
    // 先出部件，再一条条画连线，最后结论（给了 at 就用给的）
    const nodeTimes = beatTimes(p.nodes.map((n) => n.at), ctx.seconds * 0.55, 0.3, 0);
    const linkTimes = beatTimes(p.links.map((l) => l.at), ctx.seconds, Math.max(...nodeTimes) + 0.6, 1.6);
    const [capAt] = beatTimes([p.caption?.at ?? Math.min(ctx.seconds - 1.2, (linkTimes.length ? Math.max(...linkTimes) : Math.max(...nodeTimes)) + 1)], ctx.seconds);
    const pos = new Map(p.nodes.map((n) => [n.id, { cx: area.x + nodeW / 2 + n.x * (area.w - nodeW), cy: area.y + nodeH / 2 + n.y * (area.h - nodeH) }]));
    const nodes = p.nodes.map((n, i) => {
      const c = pos.get(n.id)!;
      return `<div class="node${n.main ? " main" : ""}" style="position:absolute;left:${Math.round(c.cx - nodeW / 2)}px;top:${Math.round(c.cy - nodeH / 2)}px;width:${nodeW}px;height:${nodeH}px;opacity:0" data-i="${i}"><b>${marked(n.text)}</b>${n.sub ? `<span>${esc(n.sub)}</span>` : ""}</div>`;
    }).join("");
    const links = p.links.map((l, i) => {
      const a = pos.get(l.from);
      const b = pos.get(l.to);
      if (!a || !b) throw new Error(`连线 ${l.from} → ${l.to} 找不到节点`);
      // 从节点边缘出发：按方向缩进半个节点
      const dx = b.cx - a.cx, dy = b.cy - a.cy, len = Math.hypot(dx, dy) || 1;
      // 中心到节点边缘的距离（沿连线方向），再空出一点
      const ka = Math.min(Math.abs(nodeW / 2 / (dx / len || 1e-6)), Math.abs(nodeH / 2 / (dy / len || 1e-6))) + 14 * u;
      const kb = ka;
      const x1 = a.cx + (dx / len) * ka, y1 = a.cy + (dy / len) * ka, x2 = b.cx - (dx / len) * kb, y2 = b.cy - (dy / len) * kb;
      const mx = (x1 + x2) / 2 - (dy / len) * l.bend * len, my = (y1 + y2) / 2 + (dx / len) * l.bend * len;
      const d = `M${x1.toFixed(1)},${y1.toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
      const label = l.text ? `<div class="ltext small mono" style="position:absolute;left:${Math.round((x1 + 2 * mx + x2) / 4 + 24 * u)}px;top:${Math.round((y1 + 2 * my + y2) / 4)}px;transform:translateY(-50%);opacity:0">${esc(l.text)}</div>` : "";
      return `<svg class="link" id="lk${i}" width="${ctx.W}" height="${ctx.H}" style="position:absolute;left:0;top:0;overflow:visible"><path d="${d}" fill="none" stroke="var(--ink2)" stroke-width="${Math.round(5 * u)}" stroke-linecap="round" marker-end="url(#ah)"/></svg>${label}`;
    }).join("");
    const body = `<svg width="0" height="0" style="position:absolute"><defs><marker id="ah" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--ink2)"/></marker></defs></svg>
${links}${nodes}<canvas id="dots" width="${ctx.W}" height="${ctx.H}" style="position:absolute;left:0;top:0"></canvas>
${p.caption ? `<div id="cap" class="label" style="position:absolute;left:${box.x}px;width:${box.w}px;top:${area.y + area.h + Math.round(20 * u)}px;text-align:center;opacity:0;font-weight:600">${marked(p.caption.text)}</div>` : ""}`;
    const css = `.node{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:${Math.round(6 * u)}px;background:var(--panel);border:${Math.round(3 * u)}px solid var(--line);border-radius:${Math.round(nodeH / 2)}px;text-align:center}
.node b{font-size:var(--t-body);line-height:1.2}.node span{font-size:var(--t-small);color:var(--ink2)}
.node.main{border-color:var(--main);box-shadow:var(--glow)}`;
    const script = `
const U = ${u}, nodeTimes = ${json(nodeTimes)}, linkTimes = ${json(linkTimes)}, flows = ${json(p.links.map((l) => l.flow))}, capAt = ${capAt};
const nodes = [...document.querySelectorAll(".node")];
const paths = [...document.querySelectorAll(".link path")];
const labels = [...document.querySelectorAll(".ltext")];
paths.forEach((pth, i) => motion.vivus(new Vivus("lk" + i, { start: "manual", type: "oneByOne", duration: 40 }), { at: linkTimes[i], duration: 0.7, ease: "cubicInOut" }));
const cv = document.getElementById("dots"), g = cv.getContext("2d");
const main = getComputedStyle(document.documentElement).getPropertyValue("--main").trim();
const lens = paths.map((p) => p.getTotalLength());
const cap = document.getElementById("cap");
window.render = (t) => {
  nodes.forEach((el, i) => K.enter(el, t, nodeTimes[i], { dur: 0.5, dy: 0, from: 0.85 }));
  labels.forEach((el, i) => K.fade(el, t, linkTimes[i] + 0.5, 0.35, 0, 1));
  paths.forEach((pth, i) => { pth.parentNode.style.opacity = t >= linkTimes[i] ? "1" : "0"; });
  g.clearRect(0, 0, cv.width, cv.height);
  g.fillStyle = main;
  paths.forEach((pth, i) => {
    if (!flows[i]) return;
    const on = K.P(t, linkTimes[i] + 0.7, 0.3);
    if (on <= 0) return;
    for (let k = 0; k < 4; k++) {
      const f = ((t - linkTimes[i]) * 0.55 + k / 4) % 1;
      const q = pth.getPointAtLength(f * lens[i]);
      g.globalAlpha = on * Math.sin(Math.PI * f);
      g.beginPath(); g.arc(q.x, q.y, 11 * U, 0, Math.PI * 2); g.fill();
    }
  });
  g.globalAlpha = 1;
  if (cap) K.enter(cap, t, capAt, { dur: 0.5, dy: 20 * U });
};`;
    return {
      html: shell(ctx, { libs: this.libs, kicker: p.kicker, title: p.title, body, css, script }),
      marks: standardMarks(ctx, [
        { at: Math.max(...nodeTimes), label: "部件都出来了", mustSee: p.nodes.map((n) => n.text).join("、") },
        ...p.links.map((l, i) => ({ at: linkTimes[i]!, label: `${l.from} → ${l.to}`, settle: 1.1, mustSee: "连线方向看得出" })),
        ...(p.caption ? [{ at: capAt!, label: "结论", mustSee: p.caption.text.replace(/\[\[|\]\]/g, "") }] : []),
      ]),
    };
  },
};
