import { z } from "zod";
import { LOTTIE_ICONS, lottieIcon, type LottieIcon } from "../lottie.ts";
import { beatTimes, contentBox, esc, json, marked, shell, standardMarks, titleLines, type MotionTemplate } from "./kit.ts";

const Icon = z.enum(Object.keys(LOTTIE_ICONS) as [LottieIcon, ...LottieIcon[]]);
const Card = z.object({ name: z.string().max(10), desc: z.string().max(18).optional() });

export const AnalogyParams = z.object({
  kicker: z.string().max(24).optional(),
  title: z.string().max(36).optional(),
  concept: Card.describe("难懂的概念"),
  like: Card.describe("日常里的东西"),
  pairs: z.array(z.object({ a: z.string().max(12), b: z.string().max(12), at: z.number().optional() })).min(1).max(4).describe("一一对应：概念里的 a 就像日常里的 b"),
  conclusion: z.object({ text: z.string().max(24), at: z.number().optional() }).optional(),
  icon: Icon.default("bulb"),
});
export type AnalogyParams = z.infer<typeof AnalogyParams>;

/** 比喻类比：概念 ≈ 日常事物，下面一对一对连起来（anime.js），最后灯泡亮起点出结论（Lottie） */
export const analogyTemplate: MotionTemplate<AnalogyParams> = {
  id: "analogy",
  name: "比喻类比",
  kind: "比喻类比",
  hint: "用一个日常的东西讲一个难懂的概念：哪一部分对应哪一部分",
  libs: ["anime", "lottie"],
  params: AnalogyParams,
  seconds: 8,
  example: { kicker: "打个比方", title: "中心极限定理就像[[排队打饭]]", concept: { name: "中心极限定理", desc: "很多随机量相加" }, like: { name: "食堂排队", desc: "每个人快慢不一" }, pairs: [{ a: "每一次随机", b: "每个人的快慢" }, { a: "相加的总和", b: "整队花的时间" }, { a: "钟形分布", b: "总时间很稳定" }], conclusion: { text: "个别人快慢，整队差不多" }, icon: "bulb" },
  build(p, ctx) {
    const { u, theme } = ctx;
    const box = contentBox(ctx, Boolean(p.title || p.kicker), titleLines(ctx, p.title));
    const times = beatTimes(p.pairs.map((x) => x.at), ctx.seconds, 1.0, 2.0);
    const [cAt] = beatTimes([p.conclusion?.at ?? Math.min(ctx.seconds - 1.2, times[times.length - 1]! + 1.1)], ctx.seconds);
    const gap = Math.round(90 * u);
    const colW = Math.floor((box.w - gap) / 2);
    const cardH = Math.round(ctx.type.body * 1.4 + ctx.type.small * 1.5 + 50 * u);
    const rowH = Math.round(ctx.type.label * 2.4);
    const rowsTop = box.y + cardH + Math.round(56 * u);
    const card = (c: z.infer<typeof Card>, x: number, id: string, main: boolean) => `<div id="${id}" class="card${main ? " main" : ""}" style="left:${x}px;top:${box.y}px;width:${colW}px;height:${cardH}px"><b>${esc(c.name)}</b>${c.desc ? `<span>${esc(c.desc)}</span>` : ""}</div>`;
    const rows = p.pairs.map((pr, i) => {
      const y = rowsTop + i * rowH;
      return `<div class="pa r${i}" style="left:${box.x}px;top:${y}px;width:${colW}px;height:${rowH - Math.round(18 * u)}px;opacity:0">${marked(pr.a)}</div>
<div class="pb r${i}" style="left:${box.x + colW + gap}px;top:${y}px;width:${colW}px;height:${rowH - Math.round(18 * u)}px;opacity:0">${marked(pr.b)}</div>
<div class="eq r${i} mono" style="left:${box.x + colW}px;top:${y}px;width:${gap}px;height:${rowH - Math.round(18 * u)}px;opacity:0">≈</div>`;
    }).join("");
    const iconSize = Math.round(150 * u);
    const endTop = rowsTop + p.pairs.length * rowH + Math.round(30 * u);
    const body = `${card(p.concept, box.x, "c1", true)}${card(p.like, box.x + colW + gap, "c2", false)}
<div class="mono" style="position:absolute;left:${box.x + colW}px;width:${gap}px;top:${box.y}px;height:${cardH}px;display:grid;place-items:center;font-size:var(--t-title);color:var(--ink2)">≈</div>
${rows}
${p.conclusion ? `<div id="end" style="position:absolute;left:${box.x}px;width:${box.w}px;top:${endTop}px;display:flex;align-items:center;justify-content:center;gap:${Math.round(20 * u)}px;opacity:0"><div id="icon" style="width:${iconSize}px;height:${iconSize}px;flex:none"></div><div style="font-size:var(--t-body);font-weight:700">${marked(p.conclusion.text)}</div></div>` : ""}`;
    const css = `.card,.pa,.pb,.eq{position:absolute;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
.card{background:var(--panel);border:1px solid var(--line);border-radius:${Math.round(22 * u)}px;gap:${Math.round(6 * u)}px}
.card b{font-size:var(--t-body);line-height:1.2}.card span{font-size:var(--t-small);color:var(--ink2)}
.card.main{background:var(--main);border-color:var(--main);color:var(--on-main)}.card.main span{color:var(--on-main);opacity:.85}
.pa,.pb{font-size:var(--t-label);line-height:1.25;border-bottom:${Math.round(3 * u)}px solid var(--line)}
.pa{color:var(--main);font-weight:600}
.eq{font-size:var(--t-label);color:var(--ink2)}`;
    const icon = lottieIcon(p.icon, theme.accent, theme.ink);
    const script = `
const { createTimeline } = anime;
const U = ${u}, times = ${json(times)}, cAt = ${cAt};
const tl = createTimeline({ autoplay: false });
times.forEach((at, i) => {
  tl.add(".pa.r" + i, { opacity: [0, 1], x: [-36 * U, 0], duration: 450, ease: "outCubic" }, Math.round(at * 1000));
  tl.add(".eq.r" + i, { opacity: [0, 1], scale: [0.4, 1], duration: 350, ease: "outBack" }, Math.round(at * 1000) + 200);
  tl.add(".pb.r" + i, { opacity: [0, 1], x: [36 * U, 0], duration: 450, ease: "outCubic" }, Math.round(at * 1000) + 320);
});
if (document.getElementById("end")) tl.add("#end", { opacity: [0, 1], y: [24 * U, 0], duration: 500, ease: "outCubic" }, Math.round(cAt * 1000));
motion.anime(tl);
const el = document.getElementById("icon");
if (el) motion.lottie(lottie.loadAnimation({ container: el, renderer: "svg", autoplay: false, loop: false, animationData: ${json(icon)} }), { at: cAt + 0.15 });
window.render = () => {};`;
    return {
      html: shell(ctx, { libs: this.libs, kicker: p.kicker, title: p.title, body, css, script }),
      marks: standardMarks(ctx, [
        ...p.pairs.map((pr, i) => ({ at: times[i]!, label: `对应 ${i + 1}`, settle: 0.9, mustSee: `${pr.a} ≈ ${pr.b}` })),
        ...(p.conclusion ? [{ at: cAt!, label: "结论", settle: 1.3, mustSee: p.conclusion.text }] : []),
      ], "第一帧（两张卡）"),
    };
  },
};
