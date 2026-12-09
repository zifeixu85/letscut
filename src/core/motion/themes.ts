/**
 * 知识讲解的三套风格。每套只有一个主色加中性色，最多一个小面积点缀色（少用色块）；
 * 深色或饱和色底上的字一律白色（onMain）。字体只用 macOS 自带的，渲染结果在同一台电脑上可复现。
 *
 * 参考的是小红书 / 抖音上「vibe 知识大赏」一类视频的共同做法，做成我们自己的版本：
 * - 夜空讲堂：深蓝黑底、一种天蓝、少量金色点题，像夜里在黑板上推演（公式、原理）。
 * - 纸上推演：米白纸面、墨色、朱红主色、蓝铅笔点缀，像手写笔记一笔一笔画出来（流程、类比、标注）。
 * - 信号：近黑底、信号绿、等宽字标签和细网格，像终端和仪表（数据、科技、AI 话题）。
 */

export interface MotionTheme {
  id: string;
  name: string;
  hint: string;
  dark: boolean;
  bg: string;
  /** 面板、卡片底 */
  panel: string;
  ink: string;
  ink2: string;
  line: string;
  /** 唯一的主色 */
  main: string;
  /** 主色上的字 */
  onMain: string;
  /** 小面积点缀（高亮一个词、一个点） */
  accent: string;
  font: string;
  /** 标题字体 */
  display: string;
  mono: string;
  /** 底纹 */
  texture: "grid" | "paper" | "dots";
  /** 主色发光（深色主题） */
  glow: boolean;
}

const SANS = `"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif`;
const MONO = `"SF Mono", Menlo, "JetBrains Mono", monospace`;

export const MOTION_THEMES: MotionTheme[] = [
  {
    id: "night", name: "夜空讲堂", hint: "深色底一种天蓝，少量金色点题；原理、公式、物理", dark: true,
    bg: "#0E1117", panel: "#161B24", ink: "#F3F5F8", ink2: "#9BA4B4", line: "#2A3140", main: "#3A9AD9", onMain: "#FFFFFF", accent: "#FFC94A",
    font: SANS, display: SANS, mono: MONO, texture: "grid", glow: true,
  },
  {
    id: "paper", name: "纸上推演", hint: "米白纸面、墨色和朱红，像手写笔记一步步画出来；流程、类比、标注", dark: false,
    bg: "#F3EEE4", panel: "#FBF8F2", ink: "#1E1B17", ink2: "#6B645A", line: "#D8CFBF", main: "#C8472D", onMain: "#FFFFFF", accent: "#2F6FB5",
    font: SANS, display: `"Songti SC", "STSong", ${SANS}`, mono: MONO, texture: "paper", glow: false,
  },
  {
    id: "signal", name: "信号", hint: "近黑底、信号绿、等宽字标签和细网格；数据、科技、AI", dark: true,
    bg: "#07080C", panel: "#10131A", ink: "#EDF0F5", ink2: "#8A91A5", line: "#1D2230", main: "#1FA968", onMain: "#FFFFFF", accent: "#FF5D73",
    font: SANS, display: SANS, mono: MONO, texture: "dots", glow: true,
  },
];

export const DEFAULT_THEME = "night";

/** 按 id 或名字找风格；找不到用默认 */
export function motionTheme(idOrName?: string): MotionTheme {
  const s = (idOrName ?? "").trim();
  return MOTION_THEMES.find((t) => t.id === s || t.name === s) ?? MOTION_THEMES.find((t) => s && (s.includes(t.name) || s.includes(t.id))) ?? MOTION_THEMES[0]!;
}

/** 品牌色（事实）优先：有品牌色时把它当主色，字色按亮度选 */
export function withBrand(theme: MotionTheme, colors?: string[]): MotionTheme {
  const c = colors?.find((x) => /^#[0-9a-f]{6}$/i.test(x));
  if (!c) return theme;
  return { ...theme, main: c.toUpperCase(), onMain: luminance(c) > 0.6 ? "#111111" : "#FFFFFF" };
}

/** 相对亮度 0..1（sRGB） */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
