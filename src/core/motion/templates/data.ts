import { z } from "zod";
import { beatTimes, contentBox, esc, json, shell, standardMarks, titleLines, type MotionTemplate } from "./kit.ts";

export const DataParams = z.object({
  kicker: z.string().max(24).optional(),
  title: z.string().max(36).optional(),
  kind: z.enum(["bars", "line"]).default("bars"),
  data: z.array(z.object({ label: z.string().max(10), value: z.number() })).min(2).max(24).describe("数据：事实，只能照用"),
  unit: z.string().max(8).default("").describe("数值单位，如「%」「万」"),
  digits: z.number().int().min(0).max(2).default(0),
  source: z.string().max(40).optional().describe("数据来源（小字）"),
  growAt: z.number().optional().describe("开始长出来的秒数"),
  growSeconds: z.number().min(0.4).max(8).default(2.2),
  highlight: z.object({ index: z.number().int().min(0), text: z.string().max(24), at: z.number().optional() }).optional().describe("指出某一项"),
  curve: z.boolean().default(false).describe("在柱子上画一条平滑的包络线（如钟形）"),
  curveAt: z.number().optional(),
});
export type DataParams = z.infer<typeof DataParams>;

/** 数据变化：D3 的比例尺和插值，每一帧直接按 t 算出柱高 / 折线画到哪 */
export const dataTemplate: MotionTemplate<DataParams> = {
  id: "data",
  name: "数据变化",
  kind: "数据变化",
  hint: "一组真实数字长出来：柱状或折线，可以指出一项、画出包络线；数字是事实，只能照用",
  libs: ["d3", "vivus"],
  params: DataParams,
  seconds: 7,
  example: { kicker: "1000 次实验", title: "落进每个格子的球数", kind: "bars", data: [3, 10, 44, 117, 205, 246, 205, 117, 44, 10, 3].map((v, i) => ({ label: String(i), value: v })), unit: "", digits: 0, growSeconds: 2.4, highlight: { index: 5, text: "正中间最多" }, curve: true },
  build(p, ctx) {
    const { u } = ctx;
    const box = contentBox(ctx, Boolean(p.title || p.kicker), titleLines(ctx, p.title));
    const chartH = Math.round(Math.min(box.h, ctx.tall ? box.h * 0.92 : box.h));
    const [growAt, hlAt, curveAt] = beatTimes([p.growAt ?? 0.4, p.highlight?.at, p.curveAt], ctx.seconds, 0.4, 1.4);
    const hl = p.highlight && p.highlight.index < p.data.length ? { ...p.highlight, at: hlAt ?? growAt! + p.growSeconds } : null;
    const cAt = p.curve ? (p.curveAt !== undefined ? curveAt! : Math.min(ctx.seconds - 1.3, growAt! + p.growSeconds + 0.2)) : null;
    const body = `
<svg id="chart" width="${box.w}" height="${chartH}" style="position:absolute;left:${box.x}px;top:${box.y}px;overflow:visible"></svg>
<svg id="env" width="${box.w}" height="${chartH}" style="position:absolute;left:${box.x}px;top:${box.y}px;overflow:visible"><path id="envp" fill="none" stroke="var(--accent)" stroke-width="${Math.round(7 * u)}" stroke-linecap="round"/></svg>
${hl ? `<div id="callout" class="panel" style="position:absolute;padding:${Math.round(16 * u)}px ${Math.round(24 * u)}px;opacity:0;white-space:nowrap;font-size:var(--t-label);font-weight:600"><span id="cv"></span><span style="color:var(--ink2);font-weight:400;margin-left:.4em">${esc(hl.text)}</span></div>` : ""}
${p.source ? `<div class="small" style="position:absolute;left:${box.x}px;top:${box.y + chartH + Math.round(18 * u)}px">${esc(p.source)}</div>` : ""}`;
    const script = `
const data = ${json(p.data)}, KIND = ${json(p.kind)}, U = ${u}, W = ${box.w}, H = ${chartH};
const growAt = ${growAt}, grow = ${p.growSeconds}, unit = ${json(p.unit)}, digits = ${p.digits};
const fmt = (v) => v.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits }) + unit;
const m = { top: 70 * U, right: 10 * U, bottom: 70 * U, left: 10 * U };
const svg = d3.select("#chart");
const x = d3.scaleBand().domain(data.map((d, i) => i)).range([m.left, W - m.right]).padding(KIND === "bars" ? 0.18 : 0);
const xp = (i) => x(i) + x.bandwidth() / 2;
const max = d3.max(data, (d) => d.value) || 1;
const y = d3.scaleLinear().domain([Math.min(0, d3.min(data, (d) => d.value)), max * 1.08]).range([H - m.bottom, m.top]);
svg.append("line").attr("x1", m.left).attr("x2", W - m.right).attr("y1", y(0)).attr("y2", y(0)).attr("stroke", "var(--line)").attr("stroke-width", 3 * U);
const every = Math.ceil(data.length / (W / (90 * U)));
svg.selectAll("text.xl").data(data).join("text").attr("class", "xl").attr("x", (d, i) => xp(i)).attr("y", H - m.bottom + 52 * U)
  .attr("text-anchor", "middle").attr("fill", "var(--ink2)").style("font-size", "var(--t-small)").text((d, i) => i % every === 0 ? d.label : "");
const bars = KIND === "bars" ? svg.selectAll("rect.b").data(data).join("rect").attr("class", "b").attr("x", (d, i) => x(i)).attr("width", x.bandwidth()).attr("rx", Math.min(10 * U, x.bandwidth() / 4)).attr("fill", "var(--main)") : null;
// 柱子上写原数（事实，不随动画插值）：长完之后出现
const showValues = KIND === "bars" && data.length <= 12;
const valPx = data.length > 8 ? ${ctx.type.small} : ${ctx.type.label};
// 柱子够高、又画了包络线时，数字写在柱子里面（主色底白字），不和线叠在一起
const inside = (d) => ${p.curve ? "true" : "false"} && (y(0) - y(d.value)) > valPx * 1.9 && x.bandwidth() > valPx * 1.4;
const vals = showValues ? svg.selectAll("text.v").data(data).join("text").attr("class", "v").attr("text-anchor", "middle").attr("fill", (d) => inside(d) ? "var(--on-main)" : "var(--ink)").style("font-size", valPx + "px").style("font-weight", 700).text((d) => fmt(d.value)) : null;
const line = KIND === "line" ? svg.append("path").attr("fill", "none").attr("stroke", "var(--main)").attr("stroke-width", 8 * U).attr("stroke-linejoin", "round").attr("stroke-linecap", "round") : null;
const area = KIND === "line" ? svg.insert("path", "path").attr("fill", "color-mix(in srgb, var(--main) 16%, transparent)") : null;
const dot = KIND === "line" ? svg.append("circle").attr("r", 12 * U).attr("fill", "var(--main)") : null;
const curveAt = ${json(cAt)};
if (curveAt != null) {
  // 穿过每根柱顶的中点（数字写在线上方）
  const env = d3.line().curve(d3.curveMonotoneX)(data.map((d, i) => [xp(i), y(d.value)]));
  document.getElementById("envp").setAttribute("d", env);
  motion.vivus(new Vivus("env", { start: "manual", type: "oneByOne", duration: 60 }), { at: curveAt, duration: 1.1, ease: "cubicInOut" });
} else document.getElementById("env").style.display = "none";
const hl = ${json(hl)};
const callout = document.getElementById("callout"), cv = document.getElementById("cv");
const each = (i) => growAt + (grow * 0.55) * (i / Math.max(1, data.length - 1));
const hOf = (i, t) => d3.interpolateNumber(0, data[i].value)(motion.progress(t, each(i), grow * 0.45, "cubicOut"));
window.render = (t) => {
  if (bars) {
    bars.attr("y", (d, i) => Math.min(y(0), y(hOf(i, t)))).attr("height", (d, i) => Math.abs(y(hOf(i, t)) - y(0)))
      .attr("opacity", (d, i) => hl && t >= hl.at && i !== hl.index ? 1 - 0.55 * motion.progress(t, hl.at, 0.4) : 1);
    if (vals) vals.attr("x", (d, i) => xp(i)).attr("y", (d, i) => inside(d) ? y(d.value) + valPx * 1.15 : y(d.value) - 22 * U).attr("opacity", (d, i) => motion.progress(t, each(i) + grow * 0.35, 0.3));
  }
  if (line) {
    const p = motion.progress(t, growAt, grow, "cubicInOut") * (data.length - 1);
    const k = Math.floor(p), f = p - k;
    const pts = data.slice(0, k + 1).map((d, i) => [xp(i), y(d.value)]);
    if (k < data.length - 1) pts.push([d3.interpolateNumber(xp(k), xp(k + 1))(f), y(d3.interpolateNumber(data[k].value, data[k + 1].value)(f))]);
    const shape = d3.line().curve(d3.curveMonotoneX);
    line.attr("d", pts.length > 1 ? shape(pts) : null);
    area.attr("d", pts.length > 1 ? d3.area().curve(d3.curveMonotoneX).x((q) => q[0]).y0(y(0)).y1((q) => q[1])(pts) : null);
    const last = pts[pts.length - 1];
    dot.attr("cx", last[0]).attr("cy", last[1]).attr("opacity", t >= growAt ? 1 : 0);
  }
  if (hl && callout) {
    const i = hl.index, p = K.enter(callout, t, hl.at, { dur: 0.45, dy: 20 * U });
    cv.textContent = fmt(data[i].value);
    const bx = ${box.x} + xp(i), by = ${box.y} + y(data[i].value);
    const w = callout.offsetWidth;
    const left = Math.max(${box.x}, Math.min(${box.x + box.w} - w, bx - w / 2));
    callout.style.left = left + "px";
    callout.style.top = (by - callout.offsetHeight - (showValues ? 70 : 28) * U) + "px";
  }
};`;
    return {
      html: shell(ctx, { libs: this.libs, kicker: p.kicker, title: p.title, body, script }),
      marks: standardMarks(ctx, [
        { at: growAt! + p.growSeconds * 0.5, label: "数据长到一半", settle: 0, mustSee: "坐标和标签清楚" },
        { at: growAt! + p.growSeconds, label: "数据长完", settle: 0.1, mustSee: "每一项都看得清，数字是原数" },
        ...(hl ? [{ at: hl.at, label: "指出重点", mustSee: `${p.data[hl.index]!.label}：${hl.text}` }] : []),
        ...(cAt != null ? [{ at: cAt, label: "包络线", settle: 1.2, mustSee: "包络线贴着柱顶" }] : []),
      ]),
    };
  },
};
