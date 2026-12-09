import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { captionPx, captionState, followsTemplateFont, isRtl, lineFont, scriptOf, secondLineScale, SECOND_LINE_SCALE, templateById, type CaptionFont, type CaptionTemplate, type LineState, type WordState } from "../../core/captions.ts";
import { TextStyle, type Clip, type Project, type Track } from "../../core/model.ts";
import { followAt } from "../../core/follow.ts";
import { t as tr } from "../../core/i18n/index.ts";
import "./fonts.ts";

/**
 * Caption rendering shared by the preview, the template gallery and the export renderer (an offscreen
 * Chromium page), so the exported video looks exactly like the preview.
 *
 * Each line is drawn as stacked layers with identical layout: a back layer (outer stroke, shadows, glow,
 * word boxes, highlighter marks), an optional stroke layer (inner stroke under a second outer stroke) and
 * a fill layer (colour, gradient or karaoke wipe). Sizes in a template's look are em of the caption font.
 */

const FONTS: Record<CaptionFont, string> = {
  sans: '"Noto Sans SC Variable", "PingFang SC", "Apple Color Emoji", sans-serif',
  rounded: '"Yuanti SC", "Noto Sans SC Variable", "PingFang SC", "Apple Color Emoji", sans-serif',
  serif: '"Noto Serif SC Variable", "Songti SC", "Apple Color Emoji", serif',
  hand: '"Hannotate SC", "HanziPen SC", "Kaiti SC", "Noto Serif SC Variable", "Apple Color Emoji", serif',
};
/**
 * A line's font: the one picked for its writing system (core/captions.ts lineFont), over the template's. The template's
 * stack is the Chinese one; its Latin letters also draw Western lines until Western fonts are bundled.
 */
/** Western lines: the bundled Western font in the template's spirit, so a video looks the same on any computer. */
const LATIN: Record<CaptionFont, string> = {
  sans: `"Noto Sans Variable", ${FONTS.sans}`,
  rounded: `"Nunito Variable", "Noto Sans Variable", ${FONTS.sans}`,
  serif: `"Playfair Display Variable", "Noto Serif SC Variable", serif`,
  hand: `"Caveat Variable", "Noto Sans Variable", ${FONTS.sans}`,
};
const fontFor = (font: CaptionFont, lang: string, style: { font?: string; fonts?: Record<string, string> }) => {
  const script = scriptOf(lang);
  const base = script === "arabic" ? `"Noto Sans Arabic", ${FONTS.sans}` : script === "han" ? FONTS[font] : LATIN[font];
  const picked = lineFont(style, lang);
  return picked ? `"${picked}", ${base}` : base;
};

/** #RRGGBB with alpha → rgb() */
function withAlpha(hex: string, a = 1): string {
  if (a >= 1 || !/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16} ${(n >> 8) & 255} ${n & 255} / ${a})`;
}

const sameColor = (a?: string | null, b?: string | null) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

interface LookCtx {
  tpl: CaptionTemplate;
  /** visible outer stroke width, em */
  stroke: number;
  strokeColor: string;
  /** solid colour or CSS gradient of the fill */
  fill: string;
  gradient: string | null;
  backShadow: string | undefined;
  rtl: boolean;
}

function extrudeShadow(e: NonNullable<CaptionTemplate["look"]["extrude"]>, diagonal: boolean): string[] {
  const steps = 8;
  return Array.from({ length: steps }, (_, i) => {
    const k = (i + 1) / steps;
    const d = (e.depth * k).toFixed(3);
    const color = e.to ? `color-mix(in oklab, ${e.color}, ${e.to} ${Math.round(k * 100)}%)` : e.color;
    return `${diagonal ? d : 0}em ${d}em 0 ${color}`;
  });
}

const glowShadow = (color: string, k: number) => `0 0 ${0.12 * k}em ${color}, 0 0 ${0.4 * k}em ${color}, 0 0 ${1 * k}em ${color}`;

function lookCtx(tpl: CaptionTemplate, style: TextStyle, rtl: boolean): LookCtx {
  const look = tpl.look;
  const own = sameColor(style.color, tpl.style.color);
  const stroke = style.background ? 0 : style.strokeWidth / Math.max(1, style.size);
  const shadows = [...(look.extrude ? extrudeShadow(look.extrude, Boolean(look.skew)) : []), ...(look.shadow ? [look.shadow] : [])];
  return {
    tpl, stroke, strokeColor: style.strokeColor, fill: style.color, rtl,
    gradient: own && look.fill ? `linear-gradient(180deg, ${look.fill.join(", ")})` : null,
    backShadow: shadows.length ? shadows.join(", ") : undefined,
  };
}

type Layer = "back" | "stroke" | "fill";

function layerStyle(layer: Layer, c: LookCtx): CSSProperties {
  const s2 = c.tpl.look.stroke2;
  if (layer === "back") {
    const total = c.stroke + (s2 && c.stroke ? s2.width : 0);
    const color = s2 && c.stroke ? s2.color : c.strokeColor;
    return { color: total ? color : "transparent", WebkitTextStroke: total ? `${(total * 2).toFixed(3)}em ${color}` : undefined, textShadow: c.backShadow };
  }
  if (layer === "stroke") return { color: c.strokeColor, WebkitTextStroke: `${(c.stroke * 2).toFixed(3)}em ${c.strokeColor}` };
  return { color: c.fill };
}

/** Per-word style; layout-affecting properties are identical on every layer. */
function wordStyle(w: WordState, layer: Layer, c: LookCtx): CSSProperties {
  const serif = w.keyword && c.tpl.keyword.serif;
  const s: CSSProperties = {
    fontSize: w.size !== 1 ? `${w.size}em` : undefined,
    transform: w.pop !== 1 || w.dy || w.rot ? `translateY(${w.dy.toFixed(3)}em) scale(${w.pop.toFixed(3)})${w.rot ? ` rotate(${w.rot.toFixed(2)}deg)` : ""}` : undefined,
    opacity: w.opacity !== 1 ? w.opacity : undefined,
    visibility: w.visible ? undefined : "hidden",
    fontFamily: serif ? FONTS.serif : undefined,
    fontStyle: serif ? "italic" : undefined,
    fontWeight: serif ? 700 : undefined,
  };
  const glow = w.glowColor ?? c.tpl.look.glow;
  if (layer === "back" && w.glow && glow) s.textShadow = [c.backShadow, glowShadow(glow, w.glow)].filter(Boolean).join(", ");
  // a word on a highlight box or marker reads as clean ink on colour: no outline or shadow over the highlight
  const highlighted = (w.box && w.box.p > 0.4) || (w.mark && !w.mark.thin && w.mark.p > 0.35);
  if (highlighted && layer !== "fill") Object.assign(s, { color: "transparent", WebkitTextStroke: "0", textShadow: "none" });
  if (layer === "fill") {
    const paint = (bg: string): CSSProperties => ({ backgroundImage: bg, WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" });
    if (w.sweep) {
      const base = w.fill ?? c.fill;
      const p = (w.sweep.p * 100).toFixed(1);
      Object.assign(s, paint(`linear-gradient(${c.rtl ? 270 : 90}deg, ${w.sweep.color} ${p}%, ${base} ${p}%)`));
    } else if (w.fill) s.color = w.fill;
    else if (c.gradient) Object.assign(s, paint(c.gradient));
  }
  return s;
}

function Word({ w, layer, c }: { w: WordState; layer: Layer; c: LookCtx }) {
  return (
    <span className="cv-word" style={wordStyle(w, layer, c)}>
      {layer === "back" && w.box && <i className={`cv-wbox ${w.box.kw ? "kw" : ""}`} style={{ background: w.box.fill, transform: `scaleX(${w.box.p.toFixed(3)})`, transformOrigin: c.rtl ? "right" : "left" }} />}
      {layer === "back" && w.mark && <i className={`cv-mark ${w.mark.thin ? "thin" : ""}`} style={{ background: w.mark.color, transform: `scaleX(${w.mark.p.toFixed(3)})${w.mark.thin ? "" : " rotate(-1deg)"}`, transformOrigin: c.rtl ? "right" : "left" }} />}
      {w.text}
      {layer === "fill" && w.caret && <i className="cv-caret" />}
    </span>
  );
}

function layers(c: LookCtx): Layer[] {
  return c.stroke && c.tpl.look.stroke2 ? ["back", "stroke", "fill"] : ["back", "fill"];
}

function SourceLine({ state, c, emoji }: { state: LineState; c: LookCtx; emoji?: string }) {
  return (
    <>
      {layers(c).map((layer) => (
        <div key={layer} className={`cv-layer ${layer}`} style={layerStyle(layer, c)} aria-hidden={layer !== "fill"}>
          {state.words.map((w, i) => <Word key={i} w={w} layer={layer} c={c} />)}
          {emoji && <span className="cv-emoji" style={layer === "fill" ? undefined : { color: "transparent", WebkitTextStroke: "0", textShadow: "none" }}>{emoji}</span>}
        </div>
      ))}
    </>
  );
}

function TextLine({ text, c }: { text: string; c: LookCtx }) {
  return (
    <>
      {layers(c).map((layer) => (
        <div key={layer} className={`cv-layer ${layer}`} style={{ ...layerStyle(layer, c), ...(layer === "fill" && c.gradient ? { backgroundImage: c.gradient, WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" } : {}) }} aria-hidden={layer !== "fill"}>
          {text}
        </div>
      ))}
    </>
  );
}

export interface CaptionViewProps {
  clip: Clip;
  tpl: CaptionTemplate;
  style: TextStyle;
  /** displayed languages, top first ("src" = original) */
  lines: string[];
  sourceLang: string;
  /** µs since the caption started */
  t: number;
  /** primary line font size in CSS px */
  px: number;
  /** the second line's size against the first (project settings); unset = SECOND_LINE_SCALE */
  secondScale?: number;
  className?: string;
  /** makes the caption block grabbable (preview: click to edit, drag to move) */
  onGrab?: (e: ReactPointerEvent) => void;
}

/** A caption block (all its language lines) at time `t`, unpositioned. */
export function CaptionView({ clip, tpl, style, lines, sourceLang, t, px, secondScale = SECOND_LINE_SCALE, className, onGrab }: CaptionViewProps) {
  const look = tpl.look;
  const state = captionState(clip, tpl, t, style.color);
  const box = style.background ? look.box ?? { radius: 0.18, padX: 0.4, padY: 0.14 } : null;
  const shown = lines.length ? lines : ["src"];
  const rendered: ReactNode[] = [];
  shown.forEach((lang, i) => {
    const secondary = i > 0;
    const text = lang === "src" ? clip.text ?? "" : clip.translations?.[lang];
    if (!text) return;
    const code = lang === "src" ? sourceLang : lang;
    const rtl = isRtl(code, text);
    const c = lookCtx(tpl, style, rtl);
    rendered.push(
      <div key={lang} className="cv-line" dir={rtl ? "rtl" : "ltr"} lang={lang === "src" ? undefined : lang} style={{
        fontSize: secondary ? `${secondScale}em` : undefined,
        fontFamily: fontFor(look.font, code, style),
        letterSpacing: look.tracking || state.tracking ? `${((look.tracking ?? 0) + state.tracking).toFixed(3)}em` : undefined,
        textTransform: look.upper ? "uppercase" : undefined,
      }}>
        {lang === "src" ? <SourceLine state={state} c={c} emoji={secondary ? undefined : look.emoji} /> : <TextLine text={text} c={c} />}
      </div>,
    );
  });
  if (!rendered.length) return null;
  const clip01 = state.clip < 1 ? `inset(-0.5em ${((1 - state.clip) * 100).toFixed(1)}% -0.5em -0.5em${box ? ` round ${box.radius}em` : ""})` : undefined;
  const body = box ? (
    <div className="cv-box" style={{
      background: withAlpha(style.background!, box.opacity),
      color: style.color,
      padding: `${box.padY}em ${box.padX}em`,
      borderRadius: `${box.radius}em`,
      boxShadow: box.shadow,
      transform: box.rotate ? `rotate(${box.rotate}deg)` : undefined,
      clipPath: clip01,
    }}>
      {box.tape && <i className="cv-tape" />}
      {box.label && <b className="cv-label" style={{ background: box.labelColor ?? tpl.accent }}>{box.label}</b>}
      <div className="cv-lines">{rendered}</div>
      {box.tail && <i className="cv-tail" style={{ background: withAlpha(style.background!, box.opacity) }} />}
    </div>
  ) : <div className="cv-lines" style={{ clipPath: clip01 }}>{rendered}</div>;
  return (
    <div className={`cv ${onGrab ? "grab" : ""} ${className ?? ""}`} onPointerDown={onGrab} onClick={onGrab && ((e) => e.stopPropagation())} title={onGrab ? tr("editor.captions.grabTip") : undefined} style={{
      fontSize: px,
      fontWeight: look.weight,
      opacity: state.opacity,
      transformOrigin: box?.tail ? "14% 100%" : "50% 100%",
      transform: `translate(${state.dx.toFixed(3)}em, ${state.dy.toFixed(3)}em) rotate(${((look.rotate ?? 0) + state.rotate).toFixed(2)}deg)${look.skew ? ` skewX(${look.skew}deg)` : ""} scale(${state.scale.toFixed(3)})`,
      filter: state.blur ? `blur(${(state.blur * px).toFixed(2)}px)` : undefined,
    }}>
      {body}
    </div>
  );
}

/** A caption clip placed on the canvas (preview and export). `scale` is CSS px per canvas px. */
export function CaptionLayer({ clip, project, t, scale, zIndex, flash, onGrab }: { clip: Clip; project: Project; t: number; scale: number; zIndex: number; flash?: boolean; onGrab?: (e: ReactPointerEvent) => void }) {
  const style = TextStyle.parse({ ...project.settings.captionStyle, ...clip.style });
  const tpl = templateById(project.settings.captionTemplate);
  const px = captionPx(style.size, project.settings) * scale;
  return (
    <div
      className={`pv-caption ${flash ? "flash" : ""}`}
      data-clip={clip.id}
      style={{
        zIndex,
        top: `${(style.y + (clip.transform?.y ?? 0)) * 100}%`,
        left: `${6 + (clip.transform?.x ?? 0) * 100}%`,
        transform: `translateY(-100%) scale(${clip.transform?.scale ?? 1})`,
      }}
    >
      <CaptionView clip={clip} tpl={tpl} style={style} lines={project.settings.captionLines} sourceLang={project.settings.sourceLang} secondScale={secondLineScale(project.settings)} t={t} px={px} onGrab={onGrab} />
    </div>
  );
}

/** A free text clip (titles on the text track). */
export function TextLayer({ clip, track, project, t = 0, scale, zIndex, flash, onGrab }: { clip: Clip; track: Track; project: Project; t?: number; scale: number; zIndex: number; flash?: boolean; onGrab?: (e: ReactPointerEvent) => void }) {
  const st = TextStyle.parse({ ...project.settings.captionStyle, ...(track.kind === "text" ? { size: 96, y: 0.45 } : {}), ...clip.style });
  // text stuck to something moving in the picture (follow_object)
  const moved = followAt(clip, t);
  const px = captionPx(st.size, project.settings) * scale * (clip.transform?.scale ?? 1);
  const stroke = st.strokeWidth * (px / Math.max(1, st.size));
  return (
    <div
      className={`pv-text ${flash ? "flash" : ""} ${onGrab ? "grab" : ""}`}
      data-clip={clip.id}
      onPointerDown={onGrab}
      onClick={onGrab && ((e) => e.stopPropagation())}
      title={onGrab ? tr("editor.captions.dragTip") : undefined}
      style={{
        zIndex,
        top: `${(st.y + (clip.transform?.y ?? 0) + moved.y) * 100}%`,
        left: st.align === "left" ? `${8 + moved.x * 100}%` : st.align === "right" ? "auto" : `${50 + ((clip.transform?.x ?? 0) + moved.x) * 100}%`,
        right: st.align === "right" ? `${8 - moved.x * 100}%` : "auto",
        transform: `translate(${st.align === "center" ? "-50%" : "0"}, -100%)`,
        fontSize: px,
        fontFamily: followsTemplateFont(st.font) ? undefined : `"${st.font}", var(--font-ui)`,
        color: st.color,
        fontWeight: st.bold ? 800 : 500,
        WebkitTextStroke: st.background || !stroke ? undefined : `${(stroke * 2).toFixed(2)}px ${st.strokeColor}`,
        background: st.background ?? undefined,
        padding: st.background ? `${px * 0.12}px ${px * 0.35}px` : undefined,
        borderRadius: st.background ? px * 0.18 : undefined,
        textAlign: st.align,
        ...textLayout(st, clip.transform?.x ?? 0, moved.x, px),
      }}
    >
      {clip.text}
    </div>
  );
}

/**
 * What the 文字 panel lays out beyond the above (and what 剪映 imports bring): a box of its own width, centred where the
 * text stands, its lines wrapped and aligned inside it; line height, letter spacing, a shadow or a glow. A text with none
 * of these is drawn as it always was.
 */
function textLayout(st: TextStyle, x: number, movedX: number, px: number): CSSProperties {
  const e = st.effect;
  return {
    ...(st.width ? { left: `${50 + (x + movedX) * 100}%`, right: "auto", transform: "translate(-50%, -100%)", width: `${st.width * 100}%`, maxWidth: "none", whiteSpace: "pre-wrap" } : {}),
    ...(st.lineHeight ? { lineHeight: st.lineHeight } : {}),
    ...(st.letterSpacing != null ? { letterSpacing: `${st.letterSpacing}em` } : {}),
    ...(e?.kind === "glow" ? { textShadow: `0 0 ${(px * 0.12).toFixed(1)}px ${e.color}, 0 0 ${(px * 0.3).toFixed(1)}px ${e.color}` } : {}),
    ...(e?.kind === "shadow" ? { textShadow: `${(px * 0.04).toFixed(1)}px ${(px * 0.06).toFixed(1)}px ${(px * 0.08).toFixed(1)}px ${e.color}` } : {}),
  };
}

export type OverlayKind = "caption" | "text";

/** Everything that decides how captions (or text clips) look at `us`; equal signatures render identical frames. */
export function captionSignature(p: Project, us: number, kind?: OverlayKind): string {
  const tpl = templateById(p.settings.captionTemplate);
  const parts: string[] = [];
  for (const tr of p.tracks) {
    if (tr.hidden || (tr.kind !== "caption" && tr.kind !== "text") || (kind && tr.kind !== kind)) continue;
    for (const c of tr.clips) {
      if (!c.text || us < c.start || us >= c.start + c.duration) continue;
      if (tr.kind === "text") {
        // a following text is a new picture whenever it has moved (to the nearest canvas pixel)
        const m = c.follow ? followAt(c, us - c.start) : null;
        parts.push(m ? `t:${c.id}:${Math.round(m.x * p.settings.width)}:${Math.round(m.y * p.settings.height)}` : `t:${c.id}`);
        continue;
      }
      const st = captionState(c, tpl, us - c.start, p.settings.captionStyle.color);
      parts.push(`${c.id}:${JSON.stringify(st, (_k, v: unknown) => (typeof v === "number" ? Math.round(v * 500) / 500 : v))}`);
    }
  }
  return parts.join("|");
}
