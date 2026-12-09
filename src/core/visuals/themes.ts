/**
 * Looks for parameterised graphics (charts, title cards, lower thirds…), one per visual style in
 * core/styles.ts. Only fonts that ship with macOS are used, so the preview and the offscreen export
 * renderer draw identical frames without any network access.
 */

export type Enter = "rise" | "wipe" | "pop" | "slide" | "fade" | "stamp" | "unroll" | "type" | "deblur";

export interface Theme {
  id: string;
  /** panel fill (any CSS background) */
  panel: string;
  /** panel border, CSS shorthand with {u} for the unit, or "none" */
  border: string;
  /** corner radius in units */
  radius: number;
  shadow: string;
  text: string;
  sub: string;
  accent: string;
  accent2: string;
  /** bars / slices that are not highlighted */
  muted: string;
  grid: string;
  font: string;
  display: string;
  num: string;
  titleWeight: number;
  upper?: boolean;
  enter: Enter;
  ease: string;
  /** dim layer under a full-frame card */
  backdrop: string;
  glow?: string;
  texture?: "grain" | "scan" | "grid" | "paper";
  tilt?: number;
  /**
   * a chart straight on the picture (no card): its text colours and how the title keeps the style's character;
   * a theme without it (a look built of cards) keeps the card unless asked otherwise
   */
  over?: Over;
}

export interface Over {
  /** text on a dark scrim or dark footage (#RRGGBB) */
  light?: string;
  /** text on light footage, with a light halo (#RRGGBB) */
  dark?: string;
  /** CSS rules for `.title` that carry what the card did (a tag, a rule, a marker stroke); {u12} = units */
  label?: string;
}

const SANS = '"PingFang SC", "Hiragino Sans GB", "Heiti SC", sans-serif';
const SERIF = '"Songti SC", "STSong", "Noto Serif SC Variable", serif';
const KAI = '"Kaiti SC", "STKaiti", "Songti SC", serif';
const HAND = '"Hannotate SC", "HanziPen SC", "Kaiti SC", sans-serif';
const MONO = '"SF Mono", Menlo, "PingFang SC", monospace';
const DIN = '"DIN Alternate", "DIN Condensed", "Avenir Next Condensed", "Helvetica Neue", "PingFang SC", sans-serif';
const DISPLAY = '"Helvetica Neue", "Avenir Next", "PingFang SC", sans-serif';
const EXPO = "cubic-bezier(0.16, 1, 0.3, 1)";
const BACK = "cubic-bezier(0.34, 1.56, 0.64, 1)";

const base: Omit<Theme, "id"> = {
  panel: "rgba(14, 14, 18, 0.86)", border: "none", radius: 22, shadow: "0 {u18} {u48} rgba(0,0,0,0.38)",
  text: "#F7F7F5", sub: "rgba(247,247,245,0.68)", accent: "#FF8A3D", accent2: "#7AA8FF", muted: "rgba(247,247,245,0.24)", grid: "rgba(247,247,245,0.14)",
  font: SANS, display: SANS, num: DIN, titleWeight: 700, enter: "rise", ease: EXPO, backdrop: "rgba(0,0,0,0.42)",
};

const t = (id: string, o: Partial<Theme>): Theme => ({ ...base, ...o, id });

export const THEMES: Theme[] = [
  t("keynote", { panel: "rgba(8, 8, 10, 0.88)", text: "#F5F5F7", accent: "#0A84FF", accent2: "#64D2FF", radius: 30, num: DISPLAY, display: DISPLAY, enter: "deblur", titleWeight: 650 , over: { light: "#F5F5F7", dark: "#1D1D1F" } }),
  t("dark-tech", { panel: "linear-gradient(150deg, rgba(22,18,44,0.92), rgba(8,10,20,0.92))", border: "{u1.5} solid rgba(150,130,255,0.45)", accent: "#8B7BFF", accent2: "#3DD6FF", muted: "rgba(160,170,255,0.22)", glow: "0 0 {u18} rgba(139,123,255,0.55)", texture: "grid", radius: 18, num: MONO , over: { light: "#F7F6FF", dark: "#1A1440", label: ".title { border-left: {u5} solid #8B7BFF; padding-left: 0.35em; }" } }),
  t("cyberpunk", { panel: "rgba(22, 6, 34, 0.9)", border: "{u2} solid #05D9E8", text: "#F8F0FF", sub: "rgba(5,217,232,0.85)", accent: "#FF2A6D", accent2: "#05D9E8", muted: "rgba(5,217,232,0.28)", glow: "0 0 {u14} rgba(255,42,109,0.75)", texture: "scan", radius: 4, enter: "slide", tilt: -2, num: MONO, upper: true , over: { light: "#F8F0FF", dark: "#1A0026", label: ".title { display: inline-block; background: #FF2A6D; color: #12001F; padding: 0.04em 0.35em; text-shadow: none; box-shadow: {u5} {u5} 0 #05D9E8; }" } }),
  t("swiss", { panel: "#FFFFFF", text: "#111111", sub: "#555555", accent: "#E30613", accent2: "#111111", muted: "#D8D8D8", grid: "#E6E6E6", radius: 0, shadow: "none", display: DISPLAY, num: DISPLAY, enter: "wipe", titleWeight: 800, backdrop: "rgba(0,0,0,0.25)" , over: { light: "#FFFFFF", dark: "#111111", label: ".title { display: inline-block; border-top: {u8} solid #E30613; padding-top: 0.22em; }" } }),
  t("editorial", { panel: "#F4EFE6", text: "#1D1B18", sub: "#6B645A", accent: "#B4442A", accent2: "#2F4858", muted: "#D9D0C1", grid: "#E2D9CA", radius: 4, display: SERIF, num: SERIF, enter: "rise", titleWeight: 700, shadow: "0 {u12} {u32} rgba(40,30,20,0.25)" , over: { light: "#FAF7F2", dark: "#1D1B18", label: ".title { display: inline-block; border-bottom: {u2} solid currentColor; padding-bottom: 0.14em; }" } }),
  t("brutal", { panel: "#FFE14D", border: "{u4} solid #111111", shadow: "{u10} {u10} 0 #111111", text: "#111111", sub: "#333333", accent: "#FF4FA3", accent2: "#2D6BFF", muted: "#FFFFFF", grid: "rgba(0,0,0,0.18)", radius: 8, enter: "stamp", ease: BACK, titleWeight: 900, tilt: -1.5 , over: { light: "#FFFFFF", dark: "#111111", label: ".title { display: inline-block; background: #FFE14D; color: #111111; border: {u4} solid #111111; box-shadow: {u7} {u7} 0 #111111; padding: 0.02em 0.3em; text-shadow: none; rotate: -1.5deg; }" } }),
  t("glass", { panel: "linear-gradient(140deg, rgba(255,255,255,0.30), rgba(255,255,255,0.10))", border: "{u1.5} solid rgba(255,255,255,0.45)", text: "#FFFFFF", sub: "rgba(255,255,255,0.78)", accent: "#7CF5FF", accent2: "#FF9BE1", muted: "rgba(255,255,255,0.3)", grid: "rgba(255,255,255,0.18)", radius: 30, enter: "rise", shadow: "0 {u20} {u60} rgba(20,10,60,0.35)" , over: { light: "#FFFFFF", dark: "#1A1830", label: ".title { display: inline-block; background: rgba(255,255,255,0.16); border: {u1.5} solid rgba(255,255,255,0.5); border-radius: {u16}; padding: 0.04em 0.45em; }" } }),
  t("isometric", { panel: "#FFF7EC", text: "#2B2D42", sub: "#6C6F86", accent: "#FF8C69", accent2: "#5FB49C", muted: "#E8DCCB", grid: "#EFE4D4", radius: 24, enter: "pop", ease: BACK, shadow: "0 {u14} 0 rgba(43,45,66,0.12), 0 {u24} {u40} rgba(43,45,66,0.18)" , over: { light: "#FFF7EC", dark: "#2B2D42", label: ".title { display: inline-block; background: #FF8C69; color: #FFFFFF; border-radius: {u12}; padding: 0.04em 0.4em; box-shadow: 0 {u6} 0 #C9664A; text-shadow: none; }" } }),
  t("data", { panel: "rgba(250, 250, 248, 0.97)", text: "#1F1F1F", sub: "#6E6E6A", accent: "#FF7A00", accent2: "#3B3B3B", muted: "#C9C9C4", grid: "#E4E4E0", radius: 10, enter: "rise", shadow: "0 {u14} {u40} rgba(0,0,0,0.22)" , over: { light: "#FFFFFF", dark: "#1F1F1F" } }),
  t("whiteboard", { panel: "#FFFFFF", border: "{u3} solid #222222", text: "#222222", sub: "#555555", accent: "#FF5A5F", accent2: "#2D9CDB", muted: "#D6D6D6", grid: "#EEEEEE", radius: 18, font: HAND, display: HAND, num: HAND, enter: "pop", tilt: -1, shadow: "{u6} {u8} 0 rgba(0,0,0,0.12)" , over: { light: "#FFFFFF", dark: "#222222", label: ".title { display: inline-block; background: linear-gradient(transparent 60%, rgba(255,90,95,0.6) 60%, rgba(255,90,95,0.6) 92%, transparent 92%); padding: 0 0.1em; }" } }),
  t("flat", { panel: "#FFFFFF", text: "#24324A", sub: "#6A7891", accent: "#3D7BFF", accent2: "#FFB020", muted: "#DCE4F2", grid: "#EEF2F8", radius: 26, enter: "pop", ease: BACK , over: { light: "#FFFFFF", dark: "#24324A", label: ".title { display: inline-block; background: #3D7BFF; color: #FFFFFF; border-radius: {u14}; padding: 0.04em 0.45em; text-shadow: none; }" } }),
  t("film", { panel: "rgba(30, 22, 16, 0.84)", text: "#F3E3C3", sub: "rgba(243,227,195,0.7)", accent: "#E8A44A", accent2: "#C8553D", muted: "rgba(243,227,195,0.22)", radius: 6, display: SERIF, num: SERIF, texture: "grain", enter: "fade" , over: { light: "#FAF0DC", dark: "#2A1E14" } }),
  t("variety", { panel: "#FFFFFF", border: "{u6} solid #FFD60A", shadow: "0 0 0 {u6} #FF3B30, 0 {u16} {u30} rgba(0,0,0,0.3)", text: "#1A1A1A", sub: "#444444", accent: "#FF3B30", accent2: "#FFB800", muted: "#FFE7A3", radius: 24, enter: "stamp", ease: BACK, titleWeight: 900, tilt: -2 , over: { light: "#FFFFFF", dark: "#1A1A1A", label: ".title { display: inline-block; background: #FFD60A; color: #1A1A1A; border: {u5} solid #FF3B30; border-radius: {u16}; padding: 0.02em 0.4em; text-shadow: none; rotate: -2deg; }" } }),
  t("guochao", { panel: "linear-gradient(160deg, #A3101F, #6E0A15)", border: "{u3} solid #D4AF37", text: "#FBE9C5", sub: "rgba(251,233,197,0.78)", accent: "#F2C45A", accent2: "#FFFFFF", muted: "rgba(212,175,55,0.35)", grid: "rgba(212,175,55,0.25)", radius: 6, display: SERIF, num: SERIF, enter: "unroll" , over: { light: "#FFF3DC", dark: "#6E0A15", label: ".title { display: inline-block; border-top: {u3} solid #D4AF37; border-bottom: {u3} solid #D4AF37; padding: 0.08em 0.2em; }" } }),
  t("ink", { panel: "#F3EFE6", text: "#1A1A1A", sub: "#5A5550", accent: "#B22222", accent2: "#3C3C3C", muted: "#CFC8BB", grid: "#E3DDD1", radius: 2, display: KAI, num: SERIF, font: SERIF, texture: "paper", enter: "deblur" , over: { light: "#FAF7F2", dark: "#1A1A1A", label: ".title { display: inline-block; background: linear-gradient(transparent 72%, rgba(178,34,34,0.55) 72%, rgba(178,34,34,0.55) 90%, transparent 90%); padding: 0 0.1em; }" } }),
  t("japan", { panel: "rgba(255, 255, 255, 0.92)", text: "#4A5560", sub: "#8A96A3", accent: "#6FA8DC", accent2: "#F4A6B8", muted: "#E3EAF1", grid: "#EEF2F6", radius: 32, enter: "fade", titleWeight: 500, shadow: "0 {u12} {u40} rgba(74,85,96,0.16)" , over: { light: "#FFFFFF", dark: "#36414B" } }),
  t("terminal", { panel: "rgba(4, 10, 6, 0.92)", border: "{u1.5} solid rgba(51,255,102,0.45)", text: "#33FF66", sub: "rgba(51,255,102,0.7)", accent: "#33FF66", accent2: "#FFB000", muted: "rgba(51,255,102,0.22)", grid: "rgba(51,255,102,0.12)", radius: 6, font: MONO, display: MONO, num: MONO, texture: "scan", enter: "type", glow: "0 0 {u10} rgba(51,255,102,0.6)" , over: { light: "#A8FFBE", dark: "#0B3D14", label: ".title::before { content: \"> \"; color: #FFB000; }" } }),
  t("blueprint", { panel: "#0B3D91", border: "{u1.5} solid rgba(255,255,255,0.7)", text: "#FFFFFF", sub: "rgba(255,255,255,0.75)", accent: "#8FD3FF", accent2: "#FFD166", muted: "rgba(255,255,255,0.28)", grid: "rgba(255,255,255,0.16)", radius: 0, num: MONO, texture: "grid", enter: "wipe" , over: { light: "#FFFFFF", dark: "#0B3D91", label: ".title { display: inline-block; border: {u1.5} solid currentColor; padding: 0.04em 0.35em; }" } }),
  t("pixel", { panel: "#1D1F33", border: "{u4} solid #FFFFFF", text: "#FFFFFF", sub: "#B8BCE0", accent: "#FFCC00", accent2: "#00E0A4", muted: "#3C4170", grid: "#2C2F4D", radius: 0, font: MONO, display: MONO, num: MONO, enter: "pop", ease: "steps(6, end)", shadow: "{u8} {u8} 0 #000000" , over: { light: "#FFFFFF", dark: "#1D1F33", label: ".title { display: inline-block; background: #1D1F33; color: #FFFFFF; border: {u4} solid #FFFFFF; box-shadow: {u6} {u6} 0 #000000; padding: 0.04em 0.35em; text-shadow: none; }" } }),
  t("papercut", { panel: "#FFF4E0", text: "#3B2F2F", sub: "#7A6A5E", accent: "#E85D4A", accent2: "#3E8E7E", muted: "#EAD8BC", grid: "#F1E4CC", radius: 18, enter: "unroll", shadow: "{u6} {u6} 0 #E8C99B, {u12} {u12} 0 #D9A86C, 0 {u20} {u40} rgba(60,40,20,0.25)" , over: { light: "#FFF4E0", dark: "#3B2F2F", label: ".title { display: inline-block; background: #FFF4E0; color: #3B2F2F; border-radius: {u10}; padding: 0.04em 0.4em; box-shadow: {u4} {u4} 0 #E8C99B, {u8} {u8} 0 #D9A86C; text-shadow: none; }" } }),
];

export const themeById = (id?: string): Theme => THEMES.find((x) => x.id === id) ?? THEMES.find((x) => x.id === "data")!;

/** Replace {u12} with 12 units in px. */
export const units = (css: string, u: number) => css.replace(/\{u([\d.]+)\}/g, (_m, n: string) => `${(Number(n) * u).toFixed(1)}px`);
