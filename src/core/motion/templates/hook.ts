import { z } from "zod";
import { LOTTIE_ICONS, lottieIcon, type LottieIcon } from "../lottie.ts";
import { beatTimes, esc, json, marked, shell, standardMarks, type MotionTemplate } from "./kit.ts";

const Icon = z.enum(Object.keys(LOTTIE_ICONS) as [LottieIcon, ...LottieIcon[]]);

export const HookParams = z.object({
  kicker: z.string().max(24).optional().describe("顶上的小标签，如「物理 · 30 秒」"),
  question: z.string().min(2).max(40).describe("一句话的问题或反常识结论，[[ ]] 里的字高亮"),
  sub: z.string().max(40).optional().describe("问题下面的一句补充"),
  icon: Icon.optional().describe("问题上方的小图标（Lottie）"),
  tag: z.string().max(16).optional().describe("底部小标签，如「看完就懂」"),
  subAt: z.number().optional(),
});
export type HookParams = z.infer<typeof HookParams>;

/** 开场 / 封面：第一帧就是完整的问题，后面只加点题的小动作 */
export const hookTemplate: MotionTemplate<HookParams> = {
  id: "hook",
  name: "开场提问",
  kind: "开场与封面",
  hint: "第一镜：一句问题或反常识的结论，第一帧就完整可读，能直接当封面",
  libs: ["anime", "lottie"],
  params: HookParams,
  seconds: 5,
  example: { kicker: "概率 · 30 秒", question: "一颗球往哪落全凭运气，一千颗球却总排成[[同一个形状]]", sub: "这背后是统计学里最重要的一条定理", icon: "spark", tag: "看完就懂" },
  build(p, ctx) {
    const { W, H, u, safe, theme } = ctx;
    const hero = Math.round(Math.min(104 * u, (safe.w / Math.max(6, Math.min(9, p.question.replace(/\[\[|\]\]/g, "").length / 2))) * 1));
    const cy = Math.round(ctx.tall ? H * 0.4 : H * 0.48);
    const ringR = Math.round(Math.min(W, H) * (ctx.tall ? 0.42 : 0.36));
    const [subAt] = beatTimes([p.subAt], ctx.seconds, 0.6);
    const icon = p.icon ? lottieIcon(p.icon, theme.main, theme.ink) : null;
    const body = `
<svg id="ring" width="${W}" height="${H}" style="position:absolute;left:0;top:0">
  <circle cx="${W / 2}" cy="${cy}" r="${ringR}" fill="none" stroke="var(--line)" stroke-width="${2 * u}"/>
  <circle cx="${W / 2}" cy="${cy}" r="${Math.round(ringR * 0.72)}" fill="none" stroke="var(--line)" stroke-width="${1.5 * u}" stroke-dasharray="${4 * u} ${10 * u}"/>
  <g id="orbit"></g>
</svg>
<div id="block" style="position:absolute;left:${safe.x}px;width:${safe.w}px;top:${cy}px;transform:translateY(-50%);text-align:center">
  ${icon ? `<div id="icon" style="width:${Math.round(170 * u)}px;height:${Math.round(170 * u)}px;margin:0 auto ${Math.round(24 * u)}px"></div>` : ""}
  ${p.kicker ? `<div class="mt-kicker" style="margin-bottom:${Math.round(22 * u)}px">${esc(p.kicker)}</div>` : ""}
  <div id="q" style="font:800 ${hero}px/1.28 var(--display);letter-spacing:.01em;text-wrap:balance">${marked(p.question)}</div>
  ${p.sub ? `<div id="sub" class="label" style="margin-top:${Math.round(34 * u)}px;color:var(--ink2);opacity:0">${esc(p.sub)}</div>` : ""}
</div>
${p.tag ? `<div id="tag" style="position:absolute;left:0;right:0;top:${safe.y + safe.h - Math.round(90 * u)}px;text-align:center;opacity:0"><span class="mono" style="display:inline-block;padding:${Math.round(14 * u)}px ${Math.round(30 * u)}px;border-radius:999px;background:var(--main);color:var(--on-main);font-size:var(--t-small);font-weight:600;letter-spacing:.06em">${esc(p.tag)}</span></div>` : ""}`;
    const css = `#q em.hl{background:linear-gradient(color-mix(in srgb,var(--main) 32%,transparent),color-mix(in srgb,var(--main) 32%,transparent)) no-repeat 0 88%/0% 22%}`;
    const script = `
const { createTimeline, stagger } = anime;
const tl = createTimeline({ autoplay: false });
tl.add("#q em.hl", { backgroundSize: ["0% 22%", "100% 22%"], duration: 700, ease: "outExpo" }, 250);
if (document.querySelector("#sub")) tl.add("#sub", { opacity: [0, 1], y: [${Math.round(26 * u)}, 0], duration: 600, ease: "outCubic" }, ${Math.round(subAt! * 1000)});
if (document.querySelector("#tag")) tl.add("#tag", { opacity: [0, 1], scale: [0.85, 1], duration: 500, ease: "outBack" }, ${Math.round((subAt! + 0.5) * 1000)});
motion.anime(tl);
const icon = ${json(icon)};
if (icon) motion.lottie(lottie.loadAnimation({ container: document.getElementById("icon"), renderer: "svg", autoplay: false, loop: false, animationData: icon }), { at: 0.1 });
const orbit = document.getElementById("orbit");
const N = 7, R = ${ringR}, cx = ${W / 2}, cy = ${cy};
const dots = Array.from({ length: N }, (_, k) => { const c = document.createElementNS("http://www.w3.org/2000/svg", "circle"); c.setAttribute("r", String((k === 0 ? 11 : 6) * ${u})); c.setAttribute("fill", k === 0 ? "var(--main)" : "var(--ink2)"); orbit.appendChild(c); return c; });
window.render = (t) => {
  dots.forEach((d, k) => {
    const a = -Math.PI / 2 + k * (Math.PI * 2 / N) + t * (k === 0 ? 0.55 : 0.22);
    const r = k === 0 ? R : R * 0.72;
    d.setAttribute("cx", (cx + Math.cos(a) * r).toFixed(2));
    d.setAttribute("cy", (cy + Math.sin(a) * r).toFixed(2));
  });
};`;
    const html = shell(ctx, { libs: this.libs, body, css, script });
    return {
      html,
      marks: standardMarks(ctx, [
        { at: 0.25, label: "问题高亮", settle: 0.8, mustSee: "问题完整可读，高亮的词有底色" },
        ...(p.sub ? [{ at: subAt!, label: "补充一句", mustSee: "补充句出现" }] : []),
      ], "封面（第一帧）"),
    };
  },
};
