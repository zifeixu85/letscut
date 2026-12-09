import { z } from "zod";
import { beatTimes, contentBox, esc, json, shell, standardMarks, titleLines, type MotionTemplate } from "./kit.ts";

export const PhysicsParams = z.object({
  kicker: z.string().max(24).optional(),
  title: z.string().max(36).optional(),
  balls: z.number().int().min(10).max(220).default(140).describe("落下的小球数"),
  rows: z.number().int().min(4).max(14).default(10).describe("钉子的行数（格子数 = 行数 + 1）"),
  dropSeconds: z.number().min(1).max(20).optional().describe("几秒内把球放完（默认镜头长度的一半多）"),
  counter: z.string().max(12).default("已落下").describe("计数前的字"),
  curve: z.boolean().default(true).describe("球落定后画出钟形曲线"),
  curveAt: z.number().optional(),
  notes: z.array(z.object({ text: z.string().max(30), at: z.number().optional() })).max(3).default([]).describe("板子下面依次出现的说明"),
});
export type PhysicsParams = z.infer<typeof PhysicsParams>;

/** 高尔顿板：小球一颗颗落下，碰钉子左右随机，最后在格子里堆成钟形（Matter.js 从 0 按固定步长算到 t） */
export const physicsTemplate: MotionTemplate<PhysicsParams> = {
  id: "physics",
  name: "物理模拟",
  kind: "原理示意",
  hint: "用真实的物理模拟讲原理：高尔顿板（随机 → 正态分布）、碰撞、堆积",
  libs: ["matter", "vivus"],
  params: PhysicsParams,
  seconds: 9,
  example: { kicker: "实验", title: "每颗球碰到钉子，[[左右各一半]]的机会", balls: 160, rows: 8, counter: "已落下", curve: true, notes: [{ text: "单看一颗：完全没法预测" }, { text: "看一千颗：中间多、两边少" }] },
  build(p, ctx) {
    const { u } = ctx;
    const box = contentBox(ctx, Boolean(p.title || p.kicker), titleLines(ctx, p.title));
    const noteH = p.notes.length ? Math.round(ctx.type.label * 1.5 + 24 * u) : 0;
    const bw = box.w;
    const bh = box.h - noteH;
    // 球要在镜头后半段之前落定，留时间看清球堆
    const dropSeconds = p.dropSeconds ?? Math.max(1.5, ctx.seconds * 0.38);
    const [curveAt] = beatTimes([p.curveAt ?? Math.min(ctx.seconds - 1.2, dropSeconds + 1.6)], ctx.seconds);
    const notes = p.notes.map((n, i) => ({ text: n.text, at: beatTimes(p.notes.map((x) => x.at), ctx.seconds, 0.3, 1.4)[i]! }));
    const body = `
<div id="board" style="position:absolute;left:${box.x}px;top:${box.y}px;width:${bw}px;height:${bh}px">
  <canvas id="cv" width="${bw}" height="${bh}" style="position:absolute;inset:0"></canvas>
  <svg id="curve" width="${bw}" height="${bh}" style="position:absolute;inset:0;overflow:visible"><path id="bell" fill="none" stroke="var(--accent)" stroke-width="${Math.round(7 * u)}" stroke-linecap="round"/></svg>
  <div id="count" class="mono" style="position:absolute;right:0;top:0;font-size:var(--t-small);color:var(--ink2)">${esc(p.counter)} <b id="n" style="color:var(--ink);font-weight:700">0</b> / ${p.balls}</div>
</div>
<div id="notes" style="position:absolute;left:${box.x}px;width:${box.w}px;top:${box.y + bh + Math.round(16 * u)}px;height:${noteH}px">
  ${notes.map((n, i) => `<div class="note label" data-i="${i}" style="position:absolute;inset:0;opacity:0">${esc(n.text)}</div>`).join("")}
</div>`;
    const script = `
const W = ${bw}, H = ${bh}, ROWS = ${p.rows}, BALLS = ${p.balls}, U = ${u};
const { Engine, Bodies, Composite } = Matter;
const engine = Engine.create({ gravity: { x: 0, y: 1, scale: 0.0012 } });
engine.positionIterations = 8; engine.velocityIterations = 6;
const dx = W / (ROWS + 2);
const dy = dx * 0.82;
const top0 = dx * 1.1;
const binTop = top0 + dy * (ROWS - 0.2);
const binH = H - binTop - 6 * U;
const pegR = dx * 0.1, ballR = dx * 0.13, wall = Math.max(4, dx * 0.07);
const bins = ROWS + 1;
const binX0 = W / 2 - (bins / 2) * dx;
const statics = [];
// 交错的钉子铺满整块板（两边有墙），每碰一次往左或往右偏半格
for (let r = 0; r < ROWS; r++) {
  const odd = r % 2 === 1;
  const count = odd ? bins : bins + 1;
  for (let k = 0; k < count; k++) {
    const x = binX0 + (odd ? k + 0.5 : k) * dx;
    if (x < binX0 + 1 || x > binX0 + bins * dx - 1) continue;
    statics.push(Bodies.circle(x, top0 + r * dy, pegR, { isStatic: true, label: "peg", restitution: 0, friction: 0 }));
  }
}
for (let i = 0; i <= bins; i++) statics.push(Bodies.rectangle(binX0 + i * dx, binTop + binH / 2, wall, binH, { isStatic: true, label: "wall", friction: 0.02 }));
statics.push(Bodies.rectangle(W / 2, H + 20, W * 2, 40 + 12 * U, { isStatic: true, label: "floor" }));
statics.push(Bodies.rectangle(binX0 - wall * 3, H / 2, wall * 6, H * 2, { isStatic: true, label: "side" }));
statics.push(Bodies.rectangle(binX0 + bins * dx + wall * 3, H / 2, wall * 6, H * 2, { isStatic: true, label: "side" }));
Composite.add(engine.world, statics);
const rng = motion.rng(7);
const step = 1000 / 60;
// 先一颗一颗慢慢放（看得清单颗球怎么弹），再把剩下的密集放完
const SLOW = Math.min(5, BALLS), slowGap = Math.round(380 / step);
const restSteps = Math.max(1, Math.round(${dropSeconds} * 1000 / step) - SLOW * slowGap);
// 每一步放几颗（同一步里放多颗时左右错开，不叠在一起）
const spawnAt = new Map();
for (let i = 0; i < BALLS; i++) {
  const k = i < SLOW ? 1 + i * slowGap : 1 + SLOW * slowGap + Math.floor((i - SLOW) * restSteps / Math.max(1, BALLS - SLOW));
  spawnAt.set(k, (spawnAt.get(k) || 0) + 1);
}
const sim = motion.matter(engine, { step, before(k) {
  const n = spawnAt.get(k) || 0;
  for (let j = 0; j < n; j++) {
    const off = (j - (n - 1) / 2) * ballR * 2.3;
    Composite.add(engine.world, Bodies.circle(W / 2 + off + (rng() - 0.5) * dx * 0.2, top0 - dy * 0.9, ballR, { label: "ball", restitution: 0, friction: 0, frictionAir: 0.035, density: 0.002 }));
  }
} });
// 钟形曲线按球最后真正落在哪里来画（模拟是确定的，先算到镜头结尾），高度对准最高的那一堆
const last = sim.at(${ctx.seconds});
const counts = Array.from({ length: bins }, () => 0);
for (const b of last) if (b.label === "ball" && b.y > binTop) counts[Math.max(0, Math.min(bins - 1, Math.floor((b.x - binX0) / dx)))]++;
const total = counts.reduce((a, b) => a + b, 0) || 1;
const mu = counts.reduce((a, c, i) => a + c * i, 0) / total;
const sd = Math.max(0.6, Math.sqrt(counts.reduce((a, c, i) => a + c * (i - mu) * (i - mu), 0) / total));
// 每一格球堆真正的高度（最上面那颗球的顶），曲线按最高那堆定比例，贴着球堆顶
const floorY = binTop + binH;
const heights = Array.from({ length: bins }, () => 0);
for (const b of last) if (b.label === "ball" && b.y > binTop) {
  const i = Math.max(0, Math.min(bins - 1, Math.floor((b.x - binX0) / dx)));
  heights[i] = Math.max(heights[i], floorY - (b.y - ballR));
}
const gauss = (x) => Math.exp(-0.5 * Math.pow((x - mu) / sd, 2));
// 高度按所有格子一起拟合（最小二乘），曲线整体贴着球堆，而不是只对准最高那一堆
const gs = heights.map((_, i) => gauss(i));
const peak = Math.min(binH * 0.98, heights.reduce((a, h, i) => a + h * gs[i], 0) / Math.max(1e-6, gs.reduce((a, g) => a + g * g, 0)));
const pts = [];
for (let s = 0; s <= 80; s++) {
  const x = -0.5 + bins * s / 80;
  pts.push([binX0 + (x + 0.5) * dx, floorY - 2 * U - gauss(x) * peak]);
}
const bell = document.getElementById("bell");
bell.setAttribute("d", "M" + pts.map((q) => q[0].toFixed(1) + "," + q[1].toFixed(1)).join(" L"));
${p.curve ? `motion.vivus(new Vivus("curve", { start: "manual", type: "oneByOne", duration: 60 }), { at: ${curveAt}, duration: 1.1, ease: "cubicInOut" });` : `bell.style.display = "none";`}
const cv = document.getElementById("cv"), g = cv.getContext("2d");
const css = getComputedStyle(document.documentElement);
const C = { main: css.getPropertyValue("--main").trim(), ink2: css.getPropertyValue("--ink2").trim(), line: css.getPropertyValue("--line").trim() };
const n = document.getElementById("n");
const notes = ${json(notes)};
const noteEls = [...document.querySelectorAll(".note")];
// 先放的几颗球带一小段拖尾（读前几步的位置），看得清碰钉后往哪边偏。是哪几颗由模拟决定（最先放的，id 最小），不由渲过哪些帧决定
const firstIds = new Set(last.filter((b) => b.label === "ball").map((b) => b.id).sort((a, b) => a - b).slice(0, SLOW));
const trailOf = (t, id) => {
  const pts = [];
  for (let k = 1; k <= 8; k++) {
    const s = sim.at(Math.max(0, t - k * step / 1000)).find((b) => b.id === id);
    if (s) pts.push(s);
  }
  return pts;
};
window.render = (t) => {
  const bodies = sim.at(t);
  g.clearRect(0, 0, W, H);
  let landed = 0, balls = 0;
  for (const b of bodies) {
    if (b.label === "peg") { g.fillStyle = C.ink2; g.beginPath(); g.arc(b.x, b.y, pegR, 0, Math.PI * 2); g.fill(); }
    else if (b.label === "wall") { g.fillStyle = C.line; g.fillRect(b.x - wall / 2, binTop, wall, binH); }
    else if (b.label === "ball") {
      balls++;
      if (b.y > binTop) landed++;
      if (firstIds.has(b.id) && b.y < binTop) {
        trailOf(t, b.id).forEach((q, k) => { g.globalAlpha = 0.35 * (1 - k / 8); g.fillStyle = C.main; g.beginPath(); g.arc(q.x, q.y, ballR * (1 - k / 12), 0, Math.PI * 2); g.fill(); });
        g.globalAlpha = 1;
      }
      g.fillStyle = C.main; g.beginPath(); g.arc(b.x, b.y, ballR, 0, Math.PI * 2); g.fill();
    }
  }
  g.fillStyle = C.line; g.fillRect(binX0, binTop + binH - 2, bins * dx, 3 * U);
  n.textContent = String(landed);
  noteEls.forEach((el, i) => {
    const a = notes[i].at, b = i + 1 < notes.length ? notes[i + 1].at : 1e9;
    const pin = K.P(t, a, 0.45, "cubicOut"), pout = K.P(t, b - 0.3, 0.3);
    el.style.opacity = String(pin * (1 - pout));
    el.style.transform = "translateY(" + (20 * U * (1 - pin)) + "px)";
  });
};`;
    return {
      html: shell(ctx, { libs: this.libs, kicker: p.kicker, title: p.title, body, script }),
      marks: standardMarks(ctx, [
        { at: 0.75, label: "第一颗球碰到钉子", settle: 0, mustSee: "单颗小球碰钉后偏向一边" },
        { at: Math.min(dropSeconds * 0.8, ctx.seconds - 1), label: "大批小球落下", settle: 0, mustSee: "小球在钉子间弹开" },
        ...notes.map((nt, i) => ({ at: nt.at, label: `说明 ${i + 1}`, mustSee: nt.text })),
        ...(p.curve ? [{ at: curveAt!, label: "钟形曲线", settle: 1.2, mustSee: "曲线和格子里的球堆形状对得上" }] : []),
      ]),
    };
  },
};
