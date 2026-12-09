import type { CaptionWord, Clip, TextStylePatch } from "./model.ts";

/**
 * Caption templates shared by the preview, the FFmpeg/ASS renderer and the 剪映 exporter.
 * Every animation is a pure function of (clip, time) so preview and export stay identical.
 */

/** How a caption line enters. */
export type EnterAnim = "fade" | "rise" | "pop" | "spring" | "slam" | "drop" | "wipe" | "burst" | "blur" | "wave" | "glitch" | "type";
/** What happens to words as they are spoken. */
export type WordFx = "none" | "karaoke" | "pop" | "box" | "spotlight" | "glow" | "marker" | "underline" | "jump" | "emphasis";
export type CaptionFont = "sans" | "rounded" | "serif" | "hand";
/** How an emphasised (key) word reacts once it is spoken. */
export type KeywordFx = "color" | "pop" | "box" | "marker" | "underline" | "glow" | "stamp";

export interface CaptionBox {
  /** em units of the caption font size */
  radius: number; padX: number; padY: number;
  opacity?: number; shadow?: string; rotate?: number;
  /** speech-bubble tail, sticky-note tape, news label */
  tail?: boolean; tape?: boolean; label?: string; labelColor?: string; edge?: string;
}

/** The look beyond the user-tunable flat style: layered strokes, gradients, shadows, boxes. Sizes are in em. */
export interface CaptionLook {
  font: CaptionFont;
  weight: number;
  tracking?: number;
  /** vertical gradient fill (CSS colour stops), used while the text colour is the template's own */
  fill?: string[];
  /** second, outer stroke drawn behind the main stroke */
  stroke2?: { color: string; width: number };
  /** CSS text-shadow in em */
  shadow?: string;
  /** stacked hard shadow for a 3D look */
  extrude?: { color: string; to?: string; depth: number };
  glow?: string;
  /** line background (its colour is the style's background) */
  box?: CaptionBox;
  rotate?: number;
  skew?: number;
  /** colour of words not spoken yet */
  dim?: string;
  upper?: boolean;
  emoji?: string;
}

export interface CaptionTemplate {
  id: string;
  name: string;
  category: "基础" | "逐词" | "综艺" | "知识" | "电影";
  hint: string;
  /** flat, user-tunable style; also what 剪映 and the ASS fallback get */
  style: TextStylePatch;
  look: CaptionLook;
  enter: EnterAnim;
  word: WordFx;
  /** active / sung / box / marker colour */
  accent: string;
  /** CSS background for the word box (defaults to the accent) */
  accentFill?: string;
  /** text colour on top of the word box */
  accentText?: string;
  /**
   * Emphasised words: colour and layout size, plus how they react when spoken (`fx`). `boxFill` / `boxText` colour
   * the highlight box or marker, `glow` the halo. Without `fx` the template's own word effect handles them.
   */
  keyword: { color: string; scale: number; serif?: boolean; fx?: KeywordFx; boxFill?: string; boxText?: string; glow?: string };
}

const SOFT = "0 0.05em 0.14em rgb(0 0 0 / 0.45)";

export const CAPTION_TEMPLATES: CaptionTemplate[] = [
  // 基础
  { id: "classic", name: "经典白字", category: "基础", hint: "白字黑边带柔影，最稳妥", style: { color: "#FFFFFF", strokeColor: "#0B0B0B", strokeWidth: 4, background: null, bold: true, size: 60 },
    look: { font: "sans", weight: 800, shadow: SOFT }, enter: "rise", word: "none", accent: "#FFE14D", keyword: { color: "#FFE14D", scale: 1.12, fx: "pop" } },
  { id: "quiet", name: "极简细字", category: "基础", hint: "无描边细字，不抢画面", style: { color: "#F6F2EA", strokeColor: "#000000", strokeWidth: 0, background: null, bold: false, size: 50 },
    look: { font: "sans", weight: 500, tracking: 0.03, shadow: "0 0.04em 0.12em rgb(0 0 0 / 0.7), 0 0 0.35em rgb(0 0 0 / 0.3)" }, enter: "fade", word: "none", accent: "#FFE7A3", keyword: { color: "#FFE7A3", scale: 1.04, fx: "underline", boxFill: "#FFE7A3" } },
  { id: "bar", name: "半透明底条", category: "基础", hint: "深色圆角底，念到的字更亮", style: { color: "#FFFFFF", strokeColor: "#000000", strokeWidth: 0, background: "#0E0E10", bold: true, size: 52 },
    look: { font: "sans", weight: 700, box: { radius: 0.24, padX: 0.5, padY: 0.2, opacity: 0.74 }, dim: "rgb(255 255 255 / 0.6)" }, enter: "rise", word: "spotlight", accent: "#FFFFFF", keyword: { color: "#FFD84D", scale: 1.04, fx: "box", boxFill: "#FFD84D", boxText: "#141414" } },
  { id: "pill", name: "浅色胶囊", category: "基础", hint: "浅色胶囊，灰字跟着语音变深", style: { color: "#1C1D1F", strokeColor: "#000000", strokeWidth: 0, background: "#F3F1ED", bold: true, size: 50 },
    look: { font: "sans", weight: 700, box: { radius: 9, padX: 0.75, padY: 0.24, shadow: "0 0.22em 0.6em rgb(0 0 0 / 0.28)" }, dim: "#A8A6A2" }, enter: "pop", word: "spotlight", accent: "#1C1D1F", keyword: { color: "#E8451E", scale: 1.04, fx: "underline", boxFill: "#E8451E" } },
  // 逐词
  { id: "karaoke", name: "卡拉OK扫光", category: "逐词", hint: "颜色跟着语音一个字一个字扫过去", style: { color: "#FFFFFF", strokeColor: "#141414", strokeWidth: 5, background: null, bold: true, size: 62 },
    look: { font: "sans", weight: 900, shadow: "0 0.06em 0.12em rgb(0 0 0 / 0.4)" }, enter: "rise", word: "karaoke", accent: "#FFE14D", keyword: { color: "#FF7A45", scale: 1.14, fx: "pop" } },
  { id: "wordpop", name: "逐词跳字", category: "逐词", hint: "当前词变绿放大回弹，节奏感强", style: { color: "#FFFFFF", strokeColor: "#000000", strokeWidth: 8, background: null, bold: true, size: 74 },
    look: { font: "sans", weight: 900, upper: true, shadow: "0 0.07em 0 rgb(0 0 0 / 0.85)" }, enter: "pop", word: "pop", accent: "#4CF25C", keyword: { color: "#FFE14D", scale: 1.12, fx: "box", boxFill: "#FFE14D", boxText: "#0B0B0B" } },
  { id: "wordbox", name: "色块跟随", category: "逐词", hint: "当前词背后滑出红色色块", style: { color: "#FFFFFF", strokeColor: "#000000", strokeWidth: 0, background: null, bold: true, size: 68 },
    look: { font: "sans", weight: 850, shadow: "0 0.08em 0.25em rgb(0 0 0 / 0.5)" }, enter: "fade", word: "box", accent: "#FF2D55", accentFill: "linear-gradient(135deg, #FF4766, #E0123E)", accentText: "#FFFFFF", keyword: { color: "#FFE14D", scale: 1.1, fx: "pop" } },
  { id: "spotlight", name: "逐词点亮", category: "逐词", hint: "整句先暗，说到哪亮到哪", style: { color: "#FFFFFF", strokeColor: "#000000", strokeWidth: 0, background: null, bold: true, size: 64 },
    look: { font: "sans", weight: 800, dim: "rgb(255 255 255 / 0.32)", shadow: "0 0.04em 0.2em rgb(0 0 0 / 0.55)" }, enter: "fade", word: "spotlight", accent: "#FFFFFF", keyword: { color: "#FFD84D", scale: 1.08, fx: "glow", glow: "#FFB800" } },
  { id: "neon", name: "霓虹", category: "逐词", hint: "青色辉光，当前词最亮，科技感", style: { color: "#EFFFFE", strokeColor: "#04333B", strokeWidth: 2, background: null, bold: true, size: 66 },
    look: { font: "sans", weight: 900, dim: "rgb(0 255 240 / 0.24)", glow: "#00F0E0" }, enter: "glitch", word: "glow", accent: "#00FFF0", keyword: { color: "#FF2DA6", scale: 1.22, fx: "glow", glow: "#FF2DA6" } },
  // 综艺
  { id: "variety", name: "黄字综艺", category: "综艺", hint: "渐变黄字、黑白双描边、硬投影", style: { color: "#FFE03A", strokeColor: "#111111", strokeWidth: 6, background: null, bold: true, size: 76 },
    look: { font: "rounded", weight: 900, fill: ["#FFF8B0", "#FFE03A 55%", "#FFB300"], stroke2: { color: "#FFFFFF", width: 0.075 }, extrude: { color: "#111111", depth: 0.07 }, rotate: -3 }, enter: "spring", word: "jump", accent: "#FFE03A", keyword: { color: "#FF4D2E", scale: 1.25, fx: "stamp" } },
  { id: "cute", name: "粉色可爱", category: "综艺", hint: "白字粉描边，逐字波浪弹入", style: { color: "#FFFFFF", strokeColor: "#FF6FA8", strokeWidth: 6, background: null, bold: true, size: 68 },
    look: { font: "rounded", weight: 900, extrude: { color: "#E0457B", depth: 0.06 }, emoji: "✨" }, enter: "wave", word: "jump", accent: "#FFFFFF", keyword: { color: "#FFE14D", scale: 1.15, fx: "box", boxFill: "#FF6FA8", boxText: "#FFFFFF" } },
  { id: "comic", name: "立体漫画", category: "综艺", hint: "黄字黑边，橙色立体厚度", style: { color: "#FFD400", strokeColor: "#000000", strokeWidth: 5, background: null, bold: true, size: 76 },
    look: { font: "sans", weight: 900, extrude: { color: "#C2410C", to: "#7C2D12", depth: 0.12 }, shadow: "0.1em 0.18em 0.22em rgb(0 0 0 / 0.35)", skew: -6 }, enter: "slam", word: "none", accent: "#FFD400", keyword: { color: "#FFFFFF", scale: 1.22, fx: "stamp" } },
  { id: "burst", name: "渐变爆字", category: "综艺", hint: "白黄红渐变，放大模糊冲入", style: { color: "#FFFFFF", strokeColor: "#1A0A00", strokeWidth: 6, background: null, bold: true, size: 74 },
    look: { font: "sans", weight: 900, fill: ["#FFFFFF", "#FFE53B 48%", "#FF3B30"], shadow: "0 0.06em 0.16em rgb(0 0 0 / 0.45)" }, enter: "burst", word: "none", accent: "#FFE53B", keyword: { color: "#FFE14D", scale: 1.2, fx: "pop" } },
  // 知识
  { id: "marker", name: "荧光笔重点", category: "知识", hint: "说到重点词时荧光笔划过", style: { color: "#FFFFFF", strokeColor: "#000000", strokeWidth: 3, background: null, bold: true, size: 60 },
    look: { font: "sans", weight: 800, shadow: "0 0.04em 0.14em rgb(0 0 0 / 0.5)" }, enter: "rise", word: "marker", accent: "#FFE14D", keyword: { color: "#141414", scale: 1.04 } },
  { id: "note", name: "便签纸", category: "知识", hint: "黄色便签，微斜带胶带，重点红线", style: { color: "#3B2F1E", strokeColor: "#000000", strokeWidth: 0, background: "#FFF3A3", bold: true, size: 54 },
    look: { font: "hand", weight: 700, box: { radius: 0.08, padX: 0.6, padY: 0.32, shadow: "0 0.28em 0.5em rgb(0 0 0 / 0.3)", rotate: -2, tape: true } }, enter: "drop", word: "underline", accent: "#D62F2F", keyword: { color: "#C42424", scale: 1.04 } },
  { id: "news", name: "新闻条", category: "知识", hint: "红色标签加白条，擦入", style: { color: "#111111", strokeColor: "#000000", strokeWidth: 0, background: "#FFFFFF", bold: true, size: 50 },
    look: { font: "sans", weight: 800, box: { radius: 0.04, padX: 0.5, padY: 0.22, label: "重点", labelColor: "#E60012", edge: "#E60012", shadow: "0 0.2em 0.5em rgb(0 0 0 / 0.3)" } }, enter: "wipe", word: "none", accent: "#E60012", keyword: { color: "#E60012", scale: 1.04, fx: "box", boxFill: "#E60012", boxText: "#FFFFFF" } },
  { id: "bubble", name: "气泡对话", category: "知识", hint: "白色对话气泡，从尾巴处弹出", style: { color: "#111111", strokeColor: "#000000", strokeWidth: 0, background: "#FFFFFF", bold: true, size: 54 },
    look: { font: "rounded", weight: 800, box: { radius: 0.9, padX: 0.65, padY: 0.3, tail: true, shadow: "0 0.14em 0 rgb(0 0 0 / 0.16)" }, dim: "#9C9C9C" }, enter: "spring", word: "spotlight", accent: "#111111", keyword: { color: "#0A63C9", scale: 1.06, fx: "marker", boxFill: "#BFE0FF" } },
  { id: "typewriter", name: "打字机", category: "知识", hint: "跟着语速逐字打出，带光标", style: { color: "#FFFFFF", strokeColor: "#111111", strokeWidth: 3, background: null, bold: true, size: 56 },
    look: { font: "sans", weight: 700, shadow: SOFT }, enter: "type", word: "none", accent: "#FFD84D", keyword: { color: "#FFD84D", scale: 1.04, fx: "box", boxFill: "#FFD84D", boxText: "#141414" } },
  // 电影
  { id: "cinema", name: "电影细字", category: "电影", hint: "衬线细字宽字距，晕开入场", style: { color: "#F2EFE6", strokeColor: "#000000", strokeWidth: 0, background: null, bold: false, size: 44 },
    look: { font: "serif", weight: 400, tracking: 0.16, shadow: "0 0.04em 0.1em rgb(0 0 0 / 0.75)" }, enter: "blur", word: "none", accent: "#F2D49B", keyword: { color: "#F2D49B", scale: 1.06, fx: "glow", glow: "#C9A25E" } },
  { id: "editorial", name: "衬线强调", category: "电影", hint: "正文细黑体，重点词大号衬线斜体", style: { color: "#F5F0D9", strokeColor: "#000000", strokeWidth: 0, background: null, bold: false, size: 54 },
    look: { font: "sans", weight: 500, shadow: "0 0.05em 0.16em rgb(0 0 0 / 0.6)" }, enter: "rise", word: "emphasis", accent: "#FFE7A0", keyword: { color: "#FFE7A0", scale: 1.7, serif: true } },
];

/** Earlier template ids → their closest current template. */
const LEGACY: Record<string, string> = { hormozi: "wordpop", punch: "variety", bounce: "cute", amber: "marker", paper: "note" };

export const findTemplate = (id: string | undefined): CaptionTemplate | undefined => {
  const key = id && (LEGACY[id] ?? id);
  return CAPTION_TEMPLATES.find((t) => t.id === key);
};
export const templateById = (id: string | undefined): CaptionTemplate => findTemplate(id) ?? CAPTION_TEMPLATES[0]!;

/** A writing system: the caption lines in one share a font (a Chinese line and an English one each have their own). */
export const SCRIPTS = ["han", "latin", "arabic", "hebrew", "japanese", "korean", "thai", "devanagari"] as const;
export type Script = (typeof SCRIPTS)[number];

export const SCRIPT_NAMES: Record<Script, string> = { han: "中文", latin: "西文", arabic: "阿拉伯文", hebrew: "希伯来文", japanese: "日文", korean: "韩文", thai: "泰文", devanagari: "印地文" };

const SCRIPT_OF: Record<string, Script> = { zh: "han", ja: "japanese", ko: "korean", th: "thai", hi: "devanagari", mr: "devanagari", ne: "devanagari", ar: "arabic", fa: "arabic", ur: "arabic", ps: "arabic", he: "hebrew", yi: "hebrew" };

/** Latin, Cyrillic, Greek and Vietnamese all come under 西文: the Western fonts cover them together. */
export const scriptOf = (lang: string): Script => SCRIPT_OF[lang.split("-")[0]!.toLowerCase()] ?? "latin";

/** Letter sets inside 西文 that some Western fonts do not have. */
export type LetterSet = "cyrillic" | "greek" | "vietnamese";
const NEEDS: Record<string, LetterSet> = { ru: "cyrillic", uk: "cyrillic", bg: "cyrillic", sr: "cyrillic", be: "cyrillic", kk: "cyrillic", mk: "cyrillic", el: "greek", vi: "vietnamese" };

/** `scripts`: the writing systems it has real letters for (unset = Chinese only); `lacks`: letter sets it has none of. */
export interface CaptionFontOption { family: string; name: string; group: "黑体" | "宋楷" | "圆润手写" | "书法"; bundled?: boolean; scripts?: Script[]; lacks?: LetterSet[] }

/** The languages among `langs` a font has no letters for: their lines are drawn in the template's font instead. */
export const fontGaps = (f: CaptionFontOption, langs: readonly string[]): string[] =>
  langs.filter((l) => { const need = NEEDS[l.split("-")[0]!.toLowerCase()]; return Boolean(need && f.lacks?.includes(need)); });

/**
 * Fonts offered for captions: bundled (OFL) ones plus macOS fonts, shown only when installed. Outside Chinese only
 * bundled fonts are offered, so a video looks the same on any computer.
 */
export const CAPTION_FONTS: CaptionFontOption[] = [
  { family: "Noto Sans SC Variable", name: "思源黑体", group: "黑体", bundled: true, scripts: ["han", "latin"] },
  { family: "PingFang SC", name: "苹方", group: "黑体" },
  { family: "Alibaba PuHuiTi 3.0", name: "阿里巴巴普惠体", group: "黑体" },
  { family: "Lantinghei SC", name: "兰亭黑", group: "黑体" },
  { family: "Hiragino Sans GB", name: "冬青黑体", group: "黑体" },
  { family: "Noto Serif SC Variable", name: "思源宋体", group: "宋楷", bundled: true, scripts: ["han", "latin"] },
  { family: "Songti SC", name: "宋体", group: "宋楷" },
  { family: "Kaiti SC", name: "楷体", group: "宋楷" },
  { family: "Yuanti SC", name: "圆体", group: "圆润手写" },
  { family: "Hannotate SC", name: "手札体", group: "圆润手写" },
  { family: "HanziPen SC", name: "翩翩体", group: "圆润手写" },
  { family: "Wawati SC", name: "娃娃体", group: "圆润手写" },
  { family: "Yuppy SC", name: "雅痞", group: "圆润手写" },
  { family: "Weibei SC", name: "魏碑", group: "书法" },
  { family: "Xingkai SC", name: "行楷", group: "书法" },
  { family: "Libian SC", name: "隶变", group: "书法" },
  { family: "Baoli SC", name: "报隶", group: "书法" },
  // Western fonts that come with the app (resources/fonts, OFL; web pages load @fontsource, src/web/captions/fonts.ts)
  { family: "Noto Sans Variable", name: "Noto Sans", group: "黑体", bundled: true, scripts: ["latin"] },
  { family: "Inter Variable", name: "Inter", group: "黑体", bundled: true, scripts: ["latin"] },
  { family: "Montserrat Variable", name: "Montserrat", group: "黑体", bundled: true, scripts: ["latin"], lacks: ["greek"] },
  { family: "Anton", name: "Anton", group: "黑体", bundled: true, scripts: ["latin"], lacks: ["cyrillic", "greek"] },
  { family: "Bebas Neue", name: "Bebas Neue", group: "黑体", bundled: true, scripts: ["latin"], lacks: ["cyrillic", "greek", "vietnamese"] },
  { family: "Nunito Variable", name: "Nunito", group: "圆润手写", bundled: true, scripts: ["latin"], lacks: ["greek"] },
  { family: "Playfair Display Variable", name: "Playfair Display", group: "宋楷", bundled: true, scripts: ["latin"], lacks: ["greek"] },
  { family: "EB Garamond Variable", name: "EB Garamond", group: "宋楷", bundled: true, scripts: ["latin"] },
  { family: "Caveat Variable", name: "Caveat", group: "圆润手写", bundled: true, scripts: ["latin"], lacks: ["greek", "vietnamese"] },
];

/** The style's font defers to the template's ("" / "auto", and the old default name). */
export const followsTemplateFont = (font?: string | null) => !font || font === "auto" || font === "Noto Sans SC";
export const fontName = (family: string) => CAPTION_FONTS.find((f) => f.family === family)?.name ?? family;

/** The fonts that can draw a writing system. */
export const fontsFor = (script: Script): CaptionFontOption[] => CAPTION_FONTS.filter((f) => (f.scripts ?? ["han"]).includes(script) && (script === "han" || f.bundled));

/** The family a caption line in `lang` is drawn in: a Chinese line the style's `font`, others their writing system's pick; null = the template's. */
export function lineFont(style: { font?: string; fonts?: Record<string, string> }, lang: string): string | null {
  const script = scriptOf(lang);
  const picked = script === "han" ? style.font : style.fonts?.[script];
  return followsTemplateFont(picked) ? null : picked!;
}

/** How big the second caption line is against the first, unless the project says. */
export const SECOND_LINE_SCALE = 0.62;
export const secondLineScale = (settings: { captionSecondScale?: number }): number => settings.captionSecondScale ?? SECOND_LINE_SCALE;

/** Caption font size in canvas pixels: sizes are authored for the short side of a 1080p frame. */
export const captionPx = (size: number, settings: { width: number; height: number }) => size * (Math.min(settings.width, settings.height) / 1080);

/** Right-to-left scripts. */
export const RTL_LANGS = new Set(["ar", "he", "fa", "ur", "ps", "yi"]);
export const isRtl = (lang: string, text = "") => RTL_LANGS.has(lang) || RTL_LANGS.has(lang.split("-")[0]!) || /[֐-ࣿיִ-﷿ﹰ-﻿]/.test(text.slice(0, 12));

export const LANGUAGES: Array<{ code: string; name: string }> = [
  { code: "en", name: "英语" }, { code: "ja", name: "日语" }, { code: "ko", name: "韩语" }, { code: "ar", name: "阿拉伯语" },
  { code: "es", name: "西班牙语" }, { code: "fr", name: "法语" }, { code: "de", name: "德语" }, { code: "ru", name: "俄语" },
  { code: "pt", name: "葡萄牙语" }, { code: "id", name: "印尼语" }, { code: "vi", name: "越南语" }, { code: "th", name: "泰语" },
  { code: "he", name: "希伯来语" }, { code: "fa", name: "波斯语" }, { code: "tr", name: "土耳其语" }, { code: "zh-Hant", name: "繁体中文" },
];
export const langName = (code: string) => (code === "src" ? "原文" : LANGUAGES.find((l) => l.code === code)?.name ?? code);

/** Words of a caption line: real timings when available, otherwise characters spread evenly. */
export function captionWords(clip: Clip): CaptionWord[] {
  const text = clip.text ?? "";
  // word timings only apply while the caption text still matches them (a hand edit falls back to even timing)
  if (clip.words?.length && clip.words.map((w) => w.text).join("") === text) return clip.words;
  const units = splitUnits(text);
  const per = clip.duration / Math.max(1, units.length);
  return units.map((u, i) => ({ t: Math.round(i * per), d: Math.round(per), text: u }));
}

/** CJK characters one by one; Latin/other scripts by word (keeping the following space). */
export function splitUnits(text: string): string[] {
  return text.match(/[　-鿿豈-﫿]|[^\s　-鿿豈-﫿]+\s*|\s+/g) ?? [text];
}

/** Which characters of `text` belong to a keyword. */
function keywordMask(text: string, keywords: string[] = []): boolean[] {
  const mask = new Array<boolean>(text.length).fill(false);
  for (const k of keywords) {
    let i = text.indexOf(k);
    while (k && i >= 0) {
      for (let j = i; j < i + k.length; j++) mask[j] = true;
      i = text.indexOf(k, i + k.length);
    }
  }
  return mask;
}

export interface WordState {
  text: string;
  keyword: boolean;
  /** solid colour override; null = the line fill (colour or gradient) */
  fill: string | null;
  /** karaoke wipe: `p` of the word is painted in `color` */
  sweep: { color: string; p: number } | null;
  /** layout size (em), for keywords */
  size: number;
  /** transient transform scale */
  pop: number;
  /** vertical offset in em */
  dy: number;
  opacity: number;
  visible: boolean;
  caret: boolean;
  /** `kw` = the highlight box of an emphasised word (a little larger than the active-word box) */
  box: { fill: string; p: number; kw?: boolean } | null;
  mark: { color: string; p: number; thin: boolean } | null;
  /** extra glow strength 0..1 */
  glow: number;
  /** glow colour when it is not the template's own (emphasised words) */
  glowColor?: string;
  /** rotation in degrees (stamped key words) */
  rot?: number;
}
export interface LineState { opacity: number; scale: number; dx: number; dy: number; rotate: number; blur: number; clip: number; tracking: number; words: WordState[] }

const easeOutBack = (x: number, c1 = 1.70158) => { const c3 = c1 + 1; return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2; };
const easeOutCubic = (x: number) => 1 - (1 - x) ** 3;
const easeOutExpo = (x: number) => (x >= 1 ? 1 : 1 - 2 ** (-10 * x));
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const ms = (x: number) => x * 1000;

/** Line-level entrance (and exit) at `t` µs into a line of `dur` µs. */
function lineMotion(enter: EnterAnim, t: number, dur: number): Omit<LineState, "words"> {
  const out = clamp01((dur - t) / ms(120));
  const m = { opacity: Math.min(clamp01(t / ms(120)), out), scale: 1, dx: 0, dy: 0, rotate: 0, blur: 0, clip: 1, tracking: 0 };
  const k = (d: number) => clamp01(t / ms(d));
  switch (enter) {
    case "rise": m.dy = (1 - easeOutCubic(k(200))) * 0.28; break;
    case "pop": m.scale = 0.8 + 0.2 * easeOutBack(k(220)); m.opacity = Math.min(clamp01(t / ms(60)), out); break;
    case "spring": m.scale = 0.5 + 0.5 * easeOutBack(k(340), 2.6); m.opacity = Math.min(clamp01(t / ms(60)), out); break;
    case "slam": m.scale = 1.5 - 0.5 * easeOutExpo(k(200)); m.dy = -(1 - easeOutExpo(k(200))) * 0.3; m.opacity = Math.min(clamp01(t / ms(80)), out); break;
    case "drop": m.dy = -(1 - easeOutBack(k(380))) * 0.9; m.rotate = (1 - easeOutCubic(k(420))) * 10; break;
    case "wipe": m.clip = easeOutCubic(k(320)); m.opacity = out; break;
    case "burst": m.scale = 1.6 - 0.6 * easeOutCubic(k(260)); m.blur = (1 - easeOutCubic(k(260))) * 0.16; break;
    case "blur": m.blur = (1 - easeOutCubic(k(600))) * 0.14; m.tracking = (1 - easeOutCubic(k(600))) * 0.14; m.opacity = Math.min(easeOutCubic(k(500)), out); break;
    case "glitch": {
      const f = Math.floor(t / ms(40));
      if (t < ms(240)) { m.opacity = [0, 1, 0.25, 1, 0.6, 1][f] ?? 1; m.dx = [0.08, -0.06, 0.05, -0.03, 0.02, 0][f] ?? 0; }
      m.opacity = Math.min(m.opacity, out);
      break;
    }
    case "wave": case "type": m.opacity = out; break;
    default: break;
  }
  if (enter === "pop" || enter === "spring") m.scale *= 0.94 + 0.06 * out;
  return m;
}

/** Emphasis of a key word: coloured from the start of the line, then it reacts when it is spoken. */
function keywordFx(s: WordState, tpl: CaptionTemplate, since: number): void {
  const kw = tpl.keyword;
  const spoken = since >= 0;
  const k = (d: number) => (spoken ? clamp01(since / ms(d)) : 0);
  switch (kw.fx) {
    case "pop": if (spoken) s.pop *= 1 + 0.22 * Math.sin(Math.PI * k(300)); break;
    case "stamp":
      if (spoken) { const p = k(260); s.pop *= 1 + 0.5 * (1 - easeOutBack(p, 2.2)); s.rot = -3 * easeOutCubic(p); }
      break;
    case "box": {
      const p = easeOutCubic(k(200));
      if (p > 0) s.box = { fill: kw.boxFill ?? kw.color, p, kw: true };
      if (p > 0.4) { s.fill = kw.boxText ?? "#111111"; s.sweep = null; }
      if (spoken) s.pop *= 1 + 0.08 * Math.sin(Math.PI * k(260));
      break;
    }
    case "marker": {
      const p = easeOutCubic(k(240));
      if (p > 0) s.mark = { color: kw.boxFill ?? tpl.accent, p, thin: false };
      break;
    }
    case "underline": {
      const p = easeOutCubic(k(280));
      if (p > 0) s.mark = { color: kw.boxFill ?? kw.color, p, thin: true };
      break;
    }
    case "glow": s.glow = Math.max(s.glow, spoken ? 0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, k(500))) : 0.3); s.glowColor = kw.glow ?? kw.color; break;
    default: break;
  }
}

/** Animation state of a caption line `t` µs after it starts. */
export function captionState(clip: Clip, tpl: CaptionTemplate, t: number, baseColor: string): LineState {
  const words = captionWords(clip);
  const text = words.map((w) => w.text).join("");
  const mask = keywordMask(text, clip.keywords);
  const motion = lineMotion(tpl.enter, t, clip.duration);
  const dim = tpl.look.dim;
  let offset = 0;
  let lastVisible = -1;
  const states = words.map((w, i): WordState => {
    const isKw = mask.slice(offset, offset + w.text.length).some(Boolean);
    offset += w.text.length;
    const active = t >= w.t && t < w.t + w.d;
    const spoken = t >= w.t;
    const since = t - w.t;
    const s: WordState = { text: w.text, keyword: isKw, fill: isKw ? tpl.keyword.color : null, sweep: null, size: isKw ? tpl.keyword.scale : 1, pop: 1, dy: 0, opacity: 1, visible: true, caret: false, box: null, mark: null, glow: 0 };
    switch (tpl.word) {
      case "karaoke": s.sweep = { color: isKw ? tpl.keyword.color : tpl.accent, p: clamp01(since / Math.max(1, w.d)) }; s.fill = isKw ? baseColor : null; break;
      case "pop":
        if (active) { s.fill = isKw ? tpl.keyword.color : tpl.accent; s.pop = 0.86 + 0.26 * easeOutBack(clamp01(since / ms(160)), 2.2); }
        break;
      case "box": if (active) { s.box = { fill: tpl.accentFill ?? tpl.accent, p: easeOutCubic(clamp01(since / ms(150))) }; s.fill = tpl.accentText ?? "#FFFFFF"; } break;
      case "spotlight": if (!spoken && dim) s.fill = dim; else if (active && !isKw) s.fill = tpl.accent; break;
      case "glow":
        if (!spoken && dim) s.fill = dim;
        else if (active) { s.fill = isKw ? tpl.keyword.color : tpl.accent; s.glow = 1; }
        else s.glow = 0.45;
        break;
      case "marker": if (isKw) { const p = easeOutCubic(clamp01(since / ms(200))); s.mark = { color: tpl.accent, p, thin: false }; s.fill = p > 0.35 ? tpl.keyword.color : null; } break;
      case "underline": if (isKw) s.mark = { color: tpl.accent, p: easeOutCubic(clamp01(since / ms(260))), thin: true }; break;
      case "jump": if (active) s.dy = -0.14 * Math.sin(Math.PI * clamp01(since / ms(240))); break;
      case "emphasis": if (isKw) { const p = easeOutCubic(clamp01(since / ms(320))); s.opacity = spoken ? 0.3 + 0.7 * p : 0.3; s.pop = spoken ? 1.12 - 0.12 * p : 1; } break;
      default: break;
    }
    if (isKw && tpl.keyword.fx) keywordFx(s, tpl, since);
    if (tpl.enter === "wave") {
      const p = clamp01((t - i * ms(45)) / ms(240));
      s.dy += -(1 - easeOutBack(p, 2.4)) * 0.4;
      s.opacity *= clamp01(p * 3);
    }
    if (tpl.enter === "type") s.visible = spoken || i === 0;
    if (s.visible) lastVisible = i;
    return s;
  });
  // blinking caret after the last typed word, only while typing
  if (tpl.enter === "type" && lastVisible >= 0 && lastVisible < states.length - 1 && Math.floor(t / ms(400)) % 2 === 0) states[lastVisible]!.caret = true;
  return { ...motion, words: states };
}

// ───────── automatic emphasis ─────────

const UNIT = "%|％|‰|倍|万|亿|千|百|k|K|w|W|元|块|岁|年|月|天|周|小时|分钟|秒|个|种|步|招|点|次|条|件|斤|公斤|克|米|公里|分|期|集|页|人|家|台|部|层|级|名|位|课|讲|章|节|关|轮|遍|张|篇|本|句";
const NUM = new RegExp(`(?:第|前|近|超|约|仅|只要)?[0-9０-９]+(?:[.,][0-9]+)?\\s?(?:${UNIT})?`, "g");
const CN_NUM = /第?[一二两三四五六七八九十百千万亿半]+(?:倍|成|个|种|步|招|点|件|条|年|天|次|分钟|小时|周|个月|岁|本|句|层|名|课|讲|章|节|关|轮|遍)/g;
const QUOTED = /[「“"《『]([^」”"》』]{1,10})[」”"》』]/g;
const STRONG = /最[一-龥]{1,2}|一定要|千万别|千万不要|必须|绝对|根本|完全|免费|省钱|翻倍|爆款|秘诀|真相|误区|陷阱|避坑|底层逻辑|干货|神器|立刻|马上|唯一/g;
const MILD = /关键|核心|本质|重点|原理|技巧|结论|答案|区别/g;
const LATIN = /[A-Za-z][A-Za-z0-9+#.-]{1,15}/g;
const NOT_STRONG = /^最(?:后|近|初|早|开始|终于)/;
const LATIN_SKIP = new Set(["ok", "okay", "hi", "hello", "bye", "yes", "no", "the", "and", "um", "uh"]);
const FUNCTION_CHARS = new Set("的了是在和也就都而及与着过吗呢吧啊呀哦嗯把被给对向从到让很太又还再才只要我你他她它这那有不没会能说个".split(""));
const STOP_TERMS = new Set(["我们", "你们", "他们", "这个", "那个", "就是", "然后", "因为", "所以", "但是", "如果", "可以", "一个", "没有", "什么", "自己", "大家", "时候", "今天", "现在", "其实", "还是", "这样", "那么", "觉得", "知道", "一下", "这些", "那些", "已经", "不是", "怎么", "一些", "非常", "真的", "比较", "应该", "需要", "可能", "东西", "事情", "的话", "起来", "出来", "一样", "还有", "只是", "很多", "这种", "那种", "一点", "看到", "来说", "而且", "或者", "不过", "这里", "那里", "时间", "问题", "感觉", "所有", "之后", "之前", "以后", "以前", "里面", "上面", "下面", "开始", "一直", "一定", "之类", "使用", "进行", "通过", "这个", "大家", "同学", "我们的", "一个", "然后", "比如", "包括", "等等", "部分", "能力", "工作", "东西"]);

interface Candidate { text: string; at: number; score: number }
const REPEAT_GAP = 6;

/** Strong emphasis candidates in one caption line: numbers, quotes, absolutes, key terms, Latin terms. */
export function keywordCandidates(text: string): Candidate[] {
  const out: Candidate[] = [];
  const push = (raw: string, at: number, score: number) => {
    const k = raw.trim();
    if (!k || k.length > 8 || out.some((c) => c.at < at + raw.length && at < c.at + c.text.length)) return;
    out.push({ text: k, at: at + raw.indexOf(k), score });
  };
  for (const m of text.matchAll(QUOTED)) push(m[1]!, m.index! + 1, 5);
  for (const m of text.matchAll(NUM)) {
    const plain = /^[0-9０-９]$/.test(m[0]);
    push(m[0], m.index!, plain ? 3 : 5);
  }
  for (const m of text.matchAll(CN_NUM)) {
    const head = m[0].replace(/^第/, "");
    if (!m[0].startsWith("第") && /^[一半](?!倍|成)/.test(head)) continue; // 一个 / 一种 / 半天: too common to stress
    push(m[0], m.index!, 4.5);
  }
  for (const m of text.matchAll(STRONG)) if (!NOT_STRONG.test(m[0])) push(m[0], m.index!, 4);
  for (const m of text.matchAll(LATIN)) if (!LATIN_SKIP.has(m[0].toLowerCase())) push(m[0], m.index!, 3);
  for (const m of text.matchAll(MILD)) push(m[0], m.index!, 2.5);
  return out.sort((a, b) => b.score - a.score || a.at - b.at);
}

/** Terms (2–4 Chinese characters) repeated across the whole script: the topic of the video. */
function topicTerms(lines: string[]): string[] {
  const count = new Map<string, number>();
  for (const line of lines) {
    const seen = new Set<string>();
    for (const run of line.match(/[一-龥]{2,}/g) ?? []) {
      for (let n = 2; n <= 4; n++) for (let i = 0; i + n <= run.length; i++) {
        const g = run.slice(i, i + n);
        if (FUNCTION_CHARS.has(g[0]!) || FUNCTION_CHARS.has(g[g.length - 1]!) || STOP_TERMS.has(g)) continue;
        seen.add(g);
      }
    }
    for (const g of seen) count.set(g, (count.get(g) ?? 0) + 1);
  }
  const min = Math.max(3, Math.round(lines.length / 25));
  const terms = [...count].filter(([, n]) => n >= min);
  // a longer term that occurs as often as its parts wins over them
  const keep = terms.filter(([g, n]) => !terms.some(([h, m]) => h.length > g.length && h.includes(g) && m >= n * 0.8));
  return keep.sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, 8).map(([g]) => g);
}

/**
 * Default emphasis for caption lines (no AI needed): numbers and data, quoted names, absolutes and key terms,
 * then the video's topic words on lines that have nothing else. A quarter to a half of the lines get one
 * emphasis (long lines with two strong candidates get two), the same word is not stressed again within a few
 * lines, and every keyword is an exact substring of its line.
 */
export function autoKeywords(lines: Array<{ id: string; text: string }>, context: string[] = []): Map<string, string[]> {
  const result = new Map<string, string[]>();
  // topic words come from the whole script (`context`), not just the lines being marked
  const topics = topicTerms([...context, ...lines.map((l) => l.text)]);
  /** a word stressed on every other line stops meaning anything: keep repeats apart */
  const lastUsed = new Map<string, number>();
  const fresh = (k: string, i: number) => i - (lastUsed.get(k.toLowerCase()) ?? -99) > REPEAT_GAP;
  let sinceTopic = 2;
  lines.forEach((line, index) => {
    const text = line.text.trim();
    if (text.length < 3) { result.set(line.id, []); return; }
    const cands = keywordCandidates(text).filter((c) => fresh(c.text, index));
    const picks: string[] = [];
    if (cands[0] && cands[0].score >= 2.5) {
      picks.push(cands[0].text);
      const second = cands.slice(1).find((c) => c.score >= 4);
      if (second && text.length >= 10 && !picks[0]!.includes(second.text) && !second.text.includes(picks[0]!)) picks.push(second.text);
      sinceTopic++;
    } else {
      const topic = topics.find((t) => text.includes(t) && fresh(t, index));
      if (topic && sinceTopic >= 2) { picks.push(topic); sinceTopic = 0; } else sinceTopic++;
    }
    for (const k of picks) lastUsed.set(k.toLowerCase(), index);
    result.set(line.id, picks);
  });
  return result;
}
