import type { BarAnchor, ProgressBar } from "./model.ts";

/** What the user chooses from. New styles and palettes are added here; the panel and the toolbar list whatever is here. */

export interface BarStyle {
  id: string;
  name: string;
  hint: string;
  /** shows the segment titles */
  texts: boolean;
}

export const BAR_STYLES: BarStyle[] = [
  { id: "band", name: "分段带字", hint: "一条色带，段落标题写在条上，进度走过时换色", texts: true },
  { id: "line", name: "无字细线", hint: "一条细线，段与段之间留缝，不挡画面", texts: false },
  { id: "beads", name: "动画", hint: "进度头沿线走，过分界时亮一下，当前段的标题跟着换", texts: true },
];

export const barStyle = (id: string): BarStyle => BAR_STYLES.find((s) => s.id === id) ?? BAR_STYLES[0]!;

export interface BarPalette {
  id: string;
  name: string;
  /** the progress */
  fill: string;
  /** the bar behind it */
  track: string;
  /** text on the track */
  label: string;
  /** text on the progress */
  ink: string;
}

const DARK = "#1A1A1A";
const LIGHT = "#F7F7F5";
const SMOKE = "rgba(14,14,18,0.82)";

export const BAR_PALETTES: BarPalette[] = [
  // the look of a reference video (它用黄色底，而不是橙色底)
  { id: "yellow", name: "明黄", fill: "#FEEF66", track: "#808080", label: DARK, ink: DARK },
  { id: "orange", name: "暖橙", fill: "#FF8A3D", track: SMOKE, label: LIGHT, ink: DARK },
  { id: "white", name: "素白", fill: LIGHT, track: SMOKE, label: LIGHT, ink: DARK },
  { id: "blue", name: "湖蓝", fill: "#4DA3FF", track: SMOKE, label: LIGHT, ink: DARK },
  { id: "green", name: "青绿", fill: "#34D399", track: SMOKE, label: LIGHT, ink: DARK },
  { id: "red", name: "朱红", fill: "#E5484D", track: SMOKE, label: LIGHT, ink: "#FFFFFF" },
  { id: "pink", name: "桃粉", fill: "#FF8FB8", track: SMOKE, label: LIGHT, ink: DARK },
  { id: "ink", name: "墨黑", fill: "#17171A", track: "rgba(255,255,255,0.88)", label: DARK, ink: "#FFFFFF" },
];

/** Perceived lightness of #RRGGBB, 0–1. */
function lightness(hex: string): number {
  const v = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return 0.2126 * v(1) + 0.7152 * v(3) + 0.0722 * v(5);
}

/** The colours of a bar: its palette, with the user's own progress colour and a text colour that reads on it. */
export function barPalette(spec: Pick<ProgressBar, "palette" | "fill"> & Partial<Pick<ProgressBar, "colors">>): BarPalette {
  const base = BAR_PALETTES.find((p) => p.id === spec.palette) ?? BAR_PALETTES[0]!;
  const filled = spec.fill ? { ...base, fill: spec.fill, ink: lightness(spec.fill) > 0.55 ? DARK : "#FFFFFF" } : base;
  return { ...filled, ...spec.colors };
}

export const ANCHORS: Array<{ id: BarAnchor; name: string; hint: string }> = [
  { id: "auto", name: "自动", hint: "按平台规范放：竖屏在顶部，横屏贴底边" },
  { id: "top", name: "顶部", hint: "状态栏下面，整条都在安全区" },
  { id: "caption", name: "字幕上方", hint: "贴着字幕，右端让开平台按钮" },
  { id: "wide", name: "字幕上方通栏", hint: "贴着字幕铺满整宽，右端会进平台按钮区" },
  { id: "bottom", name: "贴底边", hint: "贴着画面下沿" },
  { id: "cover", name: "盖住原条", hint: "盖在画面里原有的进度条上，跟着画面走" },
];
