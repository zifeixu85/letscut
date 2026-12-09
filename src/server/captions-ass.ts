import { captionPx, captionWords, isRtl, lineFont, scriptOf, secondLineScale, templateById, type CaptionFont, type CaptionTemplate } from "../core/captions.ts";
import { TextStyle, clipEnd, type CaptionWord, type Clip, type Project } from "../core/model.ts";

/**
 * ASS (libass) subtitles: the fallback when the HTML caption renderer is unavailable. Templates map onto
 * ASS tags as closely as libass allows: karaoke / spotlight / glow → \kf, typewriter → \ko with invisible
 * secondary fill, word pop / box → one event per spoken word, pop / spring / rise → \t / \move,
 * outer strokes and glow → under-layers. Gradients, 3D extrusion and decorations are not reproduced.
 */

/** the system's own Chinese fonts libass finds: macOS through CoreText, Windows through DirectWrite */
const CJK_FONT = process.platform === "win32" ? "Microsoft YaHei" : "Hiragino Sans GB";
const SERIF_FONT = process.platform === "win32" ? "SimSun" : "Songti SC";
const ARABIC_FONT = "Noto Sans Arabic";
/** Western lines: the bundled Western font of the template's kind (resources/fonts; the same as CaptionView's LATIN). */
const LATIN_FONT: Record<CaptionFont, string> = { sans: "Noto Sans", rounded: "Nunito", serif: "Playfair Display", hand: "Caveat" };
const fontFor = (lang: string, text = "") => (isRtl(lang, text) && !["he", "yi"].includes(lang) ? ARABIC_FONT : CJK_FONT);
/** A line's face: the font picked for its writing system (TTF names drop " Variable"), else Arabic, Western or the CJK default. */
const faceFor = (ctx: Ctx, lang: string, text = ""): string => {
  const picked = lineFont(ctx.st, lang);
  if (picked) return picked.replace(/ Variable$/, "");
  const font = fontFor(lang, text);
  if (font !== CJK_FONT) return font;
  if (scriptOf(lang) === "latin") return LATIN_FONT[ctx.tpl.look.font];
  return ctx.tpl.look.font === "serif" ? SERIF_FONT : font;
};

function assTime(us: number): string {
  const cs = Math.max(0, Math.round(us / 10_000));
  const h = Math.floor(cs / 360_000);
  const m = Math.floor((cs % 360_000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
}

/** style colour &HAABBGGRR */
function styleColor(hex: string, alpha = 0): string {
  const h = hex.replace("#", "").padEnd(6, "0");
  return `&H${alpha.toString(16).padStart(2, "0")}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
}
/** "#RRGGBB" or "rgb(r g b / a)" → hex + ASS alpha (00 opaque … FF transparent) */
function parseColor(css: string): { hex: string; alpha: number } {
  const m = /rgb\(\s*(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*([\d.]+))?\s*\)/.exec(css);
  if (!m) return { hex: css, alpha: 0 };
  const hex = `#${[m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, "0")).join("")}`;
  return { hex, alpha: Math.round((1 - Number(m[4] ?? 1)) * 255) };
}
const a = (alpha: number) => `&H${alpha.toString(16).padStart(2, "0").toUpperCase()}&`;

/** inline colour &HBBGGRR& */
const c = (hex: string) => { const h = hex.replace("#", "").padEnd(6, "0"); return `&H${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`.toUpperCase(); };
const esc = (t: string) => t.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}").replace(/\n/g, "\\N");
const cs = (us: number) => Math.max(1, Math.round(us / 10_000));

interface Ctx { W: number; H: number; px: number; st: TextStyle; tpl: CaptionTemplate; sourceLang: string; /** the second line against the first */ second: number }

function keywordFlags(words: CaptionWord[], keywords: string[] = []): boolean[] {
  const text = words.map((w) => w.text).join("");
  const mask = new Array<boolean>(text.length).fill(false);
  for (const k of keywords) {
    let i = text.indexOf(k);
    while (k && i >= 0) { for (let j = i; j < i + k.length; j++) mask[j] = true; i = text.indexOf(k, i + k.length); }
  }
  let o = 0;
  return words.map((w) => { const f = mask.slice(o, o + w.text.length).some(Boolean); o += w.text.length; return f; });
}

/** The source line of a caption, with the active word (index) highlighted for word-pop / word-box. */
function sourceLine(clip: Clip, ctx: Ctx, active: number | null): string {
  const { tpl, st } = ctx;
  const words = captionWords(clip);
  const kw = keywordFlags(words, clip.keywords);
  const reset = `{\\c${c(st.color)}\\fscx100\\fscy100\\3c${c(st.strokeColor)}\\bord${st.background ? 0 : st.strokeWidth}}`;
  const out: string[] = [];
  let cursor = 0;
  words.forEach((w, i) => {
    const isKw = kw[i];
    const kwTag = isKw ? `\\c${c(tpl.keyword.color)}\\fscx${Math.round(tpl.keyword.scale * 100)}\\fscy${Math.round(tpl.keyword.scale * 100)}` : "";
    const sweep = tpl.word === "karaoke" || tpl.word === "spotlight" || tpl.word === "glow";
    if (sweep || tpl.enter === "type") {
      // \kf / \ko durations run from the previous word start; fold leading silence into a blank \k
      const gap = w.t - cursor;
      if (i === 0 && gap > 0) out.push(`{\\k${cs(gap)}}`);
      const next = words[i + 1]?.t ?? clip.duration;
      const dur = Math.max(w.d, next - w.t);
      cursor = w.t + dur;
      const tag = sweep ? `\\kf${cs(dur)}` : `\\ko${cs(Math.min(dur, w.d))}`;
      const karaokeKw = isKw && sweep ? `\\1c${c(tpl.keyword.color)}\\2c${c(tpl.keyword.color)}` : kwTag;
      out.push(`{${tag}${karaokeKw}}${esc(w.text)}${isKw ? `{\\1c${c(tpl.accent)}\\2c${c(st.color)}\\fscx100\\fscy100}` : ""}`);
      return;
    }
    if (active === i && tpl.word === "pop") {
      out.push(`{\\c${c(isKw ? tpl.keyword.color : tpl.accent)}\\fscx${Math.round((isKw ? tpl.keyword.scale : 1) * 118)}\\fscy${Math.round((isKw ? tpl.keyword.scale : 1) * 118)}}${esc(w.text)}${reset}`);
    } else if (active === i && tpl.word === "box") {
      out.push(`{\\c${c(tpl.accentText ?? "#FFFFFF")}\\3c${c(tpl.accent)}\\bord${Math.round(ctx.px * 0.2)}\\shad0}${esc(w.text)}${reset}`);
    } else if (isKw) {
      out.push(`{${kwTag}}${esc(w.text)}${reset}`);
    } else out.push(esc(w.text));
  });
  return out.join("");
}

function translationLine(clip: Clip, lang: string, ctx: Ctx, secondary: boolean): string | null {
  const text = clip.translations?.[lang];
  if (!text) return null;
  const size = Math.round(ctx.px * (secondary ? ctx.second : 1));
  return `{\\fn${faceFor(ctx, lang, text)}\\fs${size}\\bord${secondary ? Math.max(1, Math.round(ctx.st.strokeWidth * 0.7)) : ctx.st.strokeWidth}}${esc(text)}`;
}

/** Full ASS text for the caption block (lines top to bottom) at a given active word. */
function blockText(clip: Clip, ctx: Ctx, lines: string[], active: number | null): string {
  const parts: string[] = [];
  lines.forEach((lang, i) => {
    const secondary = i > 0;
    if (lang === "src") {
      parts.push(`{\\fn${faceFor(ctx, ctx.sourceLang, clip.text)}\\fs${Math.round(ctx.px * (secondary ? ctx.second : 1))}}${sourceLine(clip, ctx, active)}`);
    } else {
      const t = translationLine(clip, lang, ctx, secondary);
      if (t) parts.push(t);
    }
  });
  return parts.join("\\N");
}

function captionEvents(clip: Clip, p: Project): string[] {
  const W = p.settings.width;
  const H = p.settings.height;
  const st = TextStyle.parse({ ...p.settings.captionStyle, ...clip.style });
  const tpl = templateById(p.settings.captionTemplate);
  const px = captionPx(st.size, p.settings) * (clip.transform?.scale ?? 1);
  const glow = tpl.look.glow;
  const outer = tpl.look.stroke2 && st.strokeWidth > 0 && !st.background ? tpl.look.stroke2 : null;
  const ctx: Ctx = { W, H, px, st, tpl, sourceLang: p.settings.sourceLang, second: secondLineScale(p.settings) };
  const x = Math.round(W * 0.5 + (clip.transform?.x ?? 0) * W);
  const y = Math.round(H * st.y + (clip.transform?.y ?? 0) * H);
  const lines = p.settings.captionLines.length ? p.settings.captionLines : ["src"];
  const style = st.background ? "CaptionBox" : "Caption";
  const start = clip.start;
  const end = clipEnd(clip);
  const base = `\\an2\\c${c(st.color)}\\3c${c(st.background ?? st.strokeColor)}\\bord${st.background ? Math.round(px * 0.14) : st.strokeWidth}${st.bold ? "\\b1" : "\\b0"}`;
  const events: string[] = [];
  const underLayers = (from: number, to: number, body: string, move: string) => {
    const plain = body.replace(/\\[kK][fo]?\d+/g, "");
    if (outer) events.push(`Dialogue: 8,${assTime(from)},${assTime(to)},${style},,0,0,0,,{${base}${move}\\3c${c(outer.color)}\\c${c(outer.color)}\\bord${(st.strokeWidth + outer.width * px).toFixed(1)}}${plain}`);
    if (glow) events.push(`Dialogue: 9,${assTime(from)},${assTime(to)},${style},,0,0,0,,{${base}${move}\\3c${c(glow)}\\c${c(glow)}\\1a&H60&\\bord${Math.round(px * 0.14)}\\blur${Math.round(px * 0.18)}}${plain}`);
  };

  if (tpl.word === "pop" || tpl.word === "box") {
    const words = captionWords(clip);
    const cuts = words.map((w) => w.t);
    cuts.push(clip.duration);
    if (cuts[0]! > 0) cuts.unshift(0);
    for (let i = 0; i < cuts.length - 1; i++) {
      const from = start + cuts[i]!;
      const to = start + cuts[i + 1]!;
      if (to <= from) continue;
      const active = words.findIndex((w) => w.t === cuts[i]);
      const fade = `\\fad(${i === 0 ? 100 : 0},${i === cuts.length - 2 ? 100 : 0})`;
      const body = blockText(clip, ctx, lines, active >= 0 ? active : null);
      underLayers(from, to, body, `\\pos(${x},${y})${fade}`);
      events.push(`Dialogue: 10,${assTime(from)},${assTime(to)},${style},,0,0,0,,{${base}\\pos(${x},${y})${fade}}${body}`);
    }
    return events;
  }

  let anim = "\\fad(120,120)";
  if (["pop", "spring", "slam", "burst"].includes(tpl.enter)) {
    const from = tpl.enter === "spring" ? 50 : tpl.enter === "pop" ? 80 : 150;
    const over = from < 100 ? 108 : 96;
    anim = `\\fscx${from}\\fscy${from}\\t(0,160,\\fscx${over}\\fscy${over})\\t(160,260,\\fscx100\\fscy100)\\fad(40,120)`;
  }
  if (tpl.enter === "type") anim = `\\2a&HFF&\\fad(0,120)`;
  if (tpl.word === "karaoke") anim = `\\1c${c(tpl.accent)}\\2c${c(st.color)}\\fad(100,120)`;
  if ((tpl.word === "spotlight" || tpl.word === "glow") && tpl.look.dim) {
    const dim = parseColor(tpl.look.dim);
    anim = `\\1c${c(tpl.word === "glow" ? tpl.accent : st.color)}\\2c${c(dim.hex)}\\2a${a(dim.alpha)}\\fad(100,120)`;
  }
  const lift = tpl.enter === "rise" ? 0.28 : tpl.enter === "drop" ? -0.8 : 0;
  const pos = lift ? `\\move(${x},${Math.round(y + px * lift)},${x},${y},0,${tpl.enter === "drop" ? 380 : 200})` : `\\pos(${x},${y})`;
  const body = blockText(clip, ctx, lines, null);
  underLayers(start, end, body, `${pos}\\fad(120,120)`);
  events.push(`Dialogue: 10,${assTime(start)},${assTime(end)},${style},,0,0,0,,{${base}${pos}${anim}}${body}`);
  return events;
}

/** ASS file for every caption and text clip of the project. */
export function buildAss(p: Project): string {
  const { width, height } = p.settings;
  const cap = p.settings.captionStyle;
  const size = Math.round(captionPx(cap.size, p.settings));
  const head = [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${width}`, `PlayResY: ${height}`, "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Caption,${CJK_FONT},${size},${styleColor(cap.color)},${styleColor(cap.color)},${styleColor(cap.strokeColor)},${styleColor("#000000", 0x90)},-1,0,0,0,100,100,0,0,1,${cap.strokeWidth},1,2,40,40,0,1`,
    `Style: CaptionBox,${CJK_FONT},${size},${styleColor(cap.color)},${styleColor(cap.color)},${styleColor(cap.background ?? "#111111", 0x30)},${styleColor(cap.background ?? "#111111", 0x30)},-1,0,0,0,100,100,0,0,3,${Math.round(size * 0.14)},0,2,40,40,0,1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const events: string[] = [];
  for (const t of p.tracks) {
    if (t.hidden) continue;
    if (t.kind === "caption") {
      for (const clip of t.clips) if (clip.text) events.push(...captionEvents(clip, p));
    } else if (t.kind === "text") {
      for (const clip of t.clips) {
        if (!clip.text) continue;
        const st = TextStyle.parse({ ...cap, size: 96, y: 0.45, ...clip.style });
        const x = Math.round(width * (st.align === "left" ? 0.08 : st.align === "right" ? 0.92 : 0.5) + (clip.transform?.x ?? 0) * width);
        const y = Math.round(height * st.y + (clip.transform?.y ?? 0) * height);
        const an = st.align === "left" ? 1 : st.align === "right" ? 3 : 2;
        const over = `{\\an${an}\\pos(${x},${y})\\fn${fontFor("", clip.text)}\\fs${Math.round(captionPx(st.size, p.settings) * (clip.transform?.scale ?? 1))}\\c${c(st.color)}\\3c${c(st.background ?? st.strokeColor)}\\bord${st.background ? 8 : st.strokeWidth}${st.bold ? "\\b1" : "\\b0"}${clip.fadeIn || clip.fadeOut ? `\\fad(${Math.round(clip.fadeIn / 1000)},${Math.round(clip.fadeOut / 1000)})` : ""}}`;
        events.push(`Dialogue: 5,${assTime(clip.start)},${assTime(clipEnd(clip))},${st.background ? "CaptionBox" : "Caption"},,0,0,0,,${over}${esc(clip.text)}`);
      }
    }
  }
  return `${[...head, ...events].join("\n")}\n`;
}
