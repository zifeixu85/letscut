import { z } from "zod";
import { luminance, type MotionTheme } from "./themes.ts";

/**
 * 风格写成数字（第二轮方向）：不写「高级感」，写色值、字号、缓动、时长、图形母题和禁用的套路。每个题目由创意方向推出
 * 自己的一套，不套固定的几套风格。这里只管它是不是合格的数字：颜色能读、字够大、颜色不超过一个主色加一个点缀。
 */

const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "颜色写成 #RRGGBB");
const Bezier = z.string().regex(/^cubic-bezier\(\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\)$|^(linear|steps\(\d+(,\s*(start|end|jump-none|jump-both))?\))$/, "缓动写成 cubic-bezier(x1, y1, x2, y2)、linear 或 steps(n)");

export const StyleSpec = z.object({
  name: z.string().max(16).describe("风格的名字"),
  world: z.string().max(60).describe("一句话：这套画面来自哪个世界（如「1970 年代物理实验室的示波器屏幕」）"),
  colors: z.object({
    bg: Hex, surface: Hex, ink: Hex, ink2: Hex,
    main: Hex.describe("唯一的主色"),
    accent: Hex.optional().describe("最多一个小面积点缀色"),
  }),
  fonts: z.object({
    display: z.string().max(120).describe("标题字体（CSS font-family，只用本机有的字体，后面接 PingFang SC 等兜底）"),
    body: z.string().max(120),
    mono: z.string().max(120).optional(),
  }),
  sizes: z.object({
    hero: z.number().min(60).max(160), title: z.number().min(48).max(120), body: z.number().min(40).max(80), label: z.number().min(36).max(64), caption: z.number().min(40).max(72),
  }).describe("字号（px，按画面短边 1080 算）"),
  easing: z.object({ enter: Bezier, move: Bezier, exit: Bezier }),
  durations: z.object({ enter: z.number().min(0.1).max(2), move: z.number().min(0.1).max(4), exit: z.number().min(0.1).max(2) }).describe("秒"),
  motifs: z.array(z.string().max(40)).min(1).max(5).describe("反复出现的图形母题"),
  banned: z.array(z.string().max(40)).min(3).max(10).describe("这套风格里禁用的套路"),
  texture: z.string().max(60).optional().describe("底纹：如「细网格 72px，线色 ink2 8% 透明度」"),
});
export type StyleSpec = z.infer<typeof StyleSpec>;

/**
 * 所有风格都禁用的套路。大部分来自 HyperFrames（Apache-2.0，HeyGen）的 references/spec.md 与 motion-doctrine 禁用清单，
 * 改成我们的话；也有 m4lkxx 检查方法里的几条。
 */
export const BANNED_EVERYWHERE = [
  "所有东西都同时淡入，或一个接一个淡入上滑",
  "元素一直呼吸、闪烁、漂浮、脉冲来凑动静；标题落定后还在漂",
  "深色底上漂浮小光点、发光、霓虹、镜头光斑、装饰粒子",
  "紫蓝渐变、玻璃卡片、三张卡并排、数字指标网格",
  "米色纸 + 衬线标题 + 斜体强调词 + 01/02 编号 + 小号等宽大写标签",
  "角标、边框、HUD 一类装饰",
  "弹跳、弹性缓动；全片只用一种缓动",
  "观众要读的字还在动",
  "同一个画面停住超过 3 秒",
];

/** 动效的硬规矩（HyperFrames motion-doctrine 的数字） */
export const MOTION_RULES = [
  "每一镜只有一个主动作；次要动作行程是主动作的 50–70%，晚 0.1–0.2 秒",
  "每 2–4 秒出现一个新东西，跟着旁白往前推",
  "单个入场不超过 0.8 秒；一组元素总错开不超过 0.5 秒；退场比入场短 40–50%",
  "高潮之前停 0.3–0.75 秒",
  "主体至少占画面高或宽的 40%",
];

/** 两种颜色的对比度（WCAG） */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

export interface StyleProblem { what: string; fix: string }

/** 风格数字自己有没有毛病（字和底的对比度、主色上的字、颜色太近） */
export function styleProblems(s: StyleSpec): StyleProblem[] {
  const out: StyleProblem[] = [];
  const c = s.colors;
  if (contrast(c.ink, c.bg) < 7) out.push({ what: `正文色 ${c.ink} 和底色 ${c.bg} 对比度只有 ${contrast(c.ink, c.bg).toFixed(1)}`, fix: "正文和底色的对比度至少 7" });
  if (contrast(c.ink2, c.bg) < 4.5) out.push({ what: `次要文字色 ${c.ink2} 和底色对比度只有 ${contrast(c.ink2, c.bg).toFixed(1)}`, fix: "次要文字至少 4.5" });
  if (contrast(c.ink, c.surface) < 7) out.push({ what: `正文色在卡片底 ${c.surface} 上对比度只有 ${contrast(c.ink, c.surface).toFixed(1)}`, fix: "卡片底色和正文拉开" });
  // 主色上放的多是大字、粗字：按大字的标准（WCAG 3:1）
  if (contrast(onMain(s), c.main) < 3) out.push({ what: `主色 ${c.main} 上放 ${onMain(s)} 的字读不清（对比度 ${contrast(onMain(s), c.main).toFixed(1)}）`, fix: "主色加深到白字对比度至少 3，或主色上不放字" });
  if (c.accent && colorDistance(c.accent, c.main) < 15) out.push({ what: "点缀色和主色几乎一样", fix: "点缀色换一个色相，或者不用点缀色" });
  return out;
}

/** 主色上的字：深底白字，很亮的主色才用深色字 */
export const onMain = (s: StyleSpec): string => (luminance(s.colors.main) > 0.6 ? "#111111" : "#FFFFFF");

/** 页面里用的 CSS 变量（字号按画布短边换算） */
export function styleVars(s: StyleSpec, size: { width: number; height: number }): string {
  const u = Math.min(size.width, size.height) / 1080;
  const px = (v: number) => `${Math.round(v * u)}px`;
  const c = s.colors;
  return `:root{--bg:${c.bg};--surface:${c.surface};--ink:${c.ink};--ink2:${c.ink2};--main:${c.main};--on-main:${onMain(s)};--accent:${c.accent ?? c.main};
--font-display:${s.fonts.display};--font-body:${s.fonts.body};--font-mono:${s.fonts.mono ?? '"SF Mono", Menlo, monospace'};
--size-hero:${px(s.sizes.hero)};--size-title:${px(s.sizes.title)};--size-body:${px(s.sizes.body)};--size-label:${px(s.sizes.label)};--size-caption:${px(s.sizes.caption)};
--ease-enter:${s.easing.enter};--ease-move:${s.easing.move};--ease-exit:${s.easing.exit};--dur-enter:${s.durations.enter}s;--dur-move:${s.durations.move}s;--dur-exit:${s.durations.exit}s}`;
}

/** 给写页面的 AI 看的风格说明（数字原样给出） */
export function styleBrief(s: StyleSpec): string {
  return [
    `风格「${s.name}」：${s.world}`,
    `颜色：底 ${s.colors.bg}，卡片 ${s.colors.surface}，正文 ${s.colors.ink}，次要 ${s.colors.ink2}，主色 ${s.colors.main}（主色上的字 ${onMain(s)}）${s.colors.accent ? `，点缀 ${s.colors.accent}（只用在很小的面积）` : ""}`,
    `字体：标题 ${s.fonts.display}；正文 ${s.fonts.body}${s.fonts.mono ? `；等宽 ${s.fonts.mono}` : ""}`,
    `字号（1080 短边）：大字 ${s.sizes.hero}，标题 ${s.sizes.title}，正文 ${s.sizes.body}，标签 ${s.sizes.label}，字幕 ${s.sizes.caption}`,
    `缓动：出场 ${s.easing.enter}（${s.durations.enter}s），移动 ${s.easing.move}（${s.durations.move}s），离场 ${s.easing.exit}（${s.durations.exit}s）`,
    `图形母题：${s.motifs.join("；")}`,
    s.texture ? `底纹：${s.texture}` : "",
    `禁用：${[...s.banned, ...BANNED_EVERYWHERE].join("；")}`,
  ].filter(Boolean).join("\n");
}

/**
 * 没有创意方向时的兜底：把一套现成风格（themes.ts）换成数字。分镜台给了风格数字就不用它。
 */
export function styleFromTheme(t: MotionTheme): StyleSpec {
  return StyleSpec.parse({
    name: t.name, world: t.hint.slice(0, 60),
    colors: { bg: t.bg, surface: t.panel, ink: t.ink, ink2: t.ink2, main: t.main, accent: t.accent },
    fonts: { display: t.display, body: t.font, mono: t.mono },
    sizes: { hero: 112, title: 84, body: 56, label: 44, caption: 52 },
    easing: { enter: "cubic-bezier(0.16, 1, 0.3, 1)", move: "cubic-bezier(0.65, 0, 0.35, 1)", exit: "cubic-bezier(0.7, 0, 0.84, 0)" },
    durations: { enter: 0.6, move: 1, exit: 0.35 },
    motifs: [t.texture === "grid" ? "细网格" : t.texture === "dots" ? "点阵" : "纸面颗粒"],
    banned: ["所有东西都同时淡入", "一直呼吸的循环", "装饰粒子"],
  });
}

/** 把颜色按比例压暗，直到白字在上面的对比度达到 min（AI 自己挑的主色用；品牌色是事实，不动） */
export function darkenForWhite(hex: string, min = 3): string {
  let [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  for (let k = 0; k < 40 && contrast("#FFFFFF", toHex(r, g, b)) < min; k++) [r, g, b] = [r * 0.94, g * 0.94, b * 0.94];
  return toHex(r, g, b);
}
const toHex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase()}`;

/** 两种颜色看起来差多少（CIE Lab 的 ΔE76；小于 10 基本看不出差别） */
export function colorDistance(a: string, b: string): number {
  const lab = (hex: string): [number, number, number] => {
    const [R, G, B] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
    const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const X = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047), Y = f(R * 0.2126 + G * 0.7152 + B * 0.0722), Z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
    return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
  };
  const [x, y] = [lab(a), lab(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}
