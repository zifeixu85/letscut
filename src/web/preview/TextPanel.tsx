import { useState } from "react";
import { CAPTION_FONTS } from "../../core/captions.ts";
import { t } from "../../core/i18n/index.ts";
import { followAt } from "../../core/follow.ts";
import type { Clip, TextEffect, TextStylePatch, Track } from "../../core/model.ts";
import { useEditor } from "../lib/store.ts";
import { ColourInput } from "./ColourInput.tsx";
import { textBox, textStyleOf } from "./textDrag.ts";
import { previewFormat, useVisual } from "./visualState.ts";

/**
 * The 文字 panel in the inspector for a text layer (design 文字排版、画布背景、一键抠像): font, colour,
 * size, box width, background, stroke, shadow or glow; alignment, line height and letter spacing under ⋯. Every change
 * is one edit (undo), and the preview, the export and the 剪映 draft draw it the same. Subtitles keep their own panel.
 */
interface SlideProps { label: string; value: number; min: number; max: number; step: number; show: (v: number) => string; onCommit: (v: number) => void }

/** A slider that follows the hand and saves one edit on release. */
function Slide({ label, value, min, max, step, show, onCommit }: SlideProps) {
  const [draft, setDraft] = useState<number | null>(null);
  const v = draft ?? value;
  const done = () => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); };
  return (
    <label className="tp-row tp-slide">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => setDraft(Number(e.target.value))} onPointerUp={done} onKeyUp={done} onBlur={done} />
      <b>{show(v)}</b>
    </label>
  );
}

function Seg<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: Array<{ id: T; name: string; tip: string }>; onPick: (id: T) => void }) {
  return (
    <div className="seg sm tp-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={value === o.id ? "on" : ""} title={o.tip} onClick={() => { if (value !== o.id) onPick(o.id); }}>{o.name}</button>)}
    </div>
  );
}

/** Light or dark, for keeping text readable on its background. */
const light = (hex: string) => {
  const n = Number.parseInt(hex.replace("#", "").slice(0, 6), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.6;
};

const backs = () => [
  { id: "none", name: t("editor.text.none"), tip: t("editor.text.noneBackTip") },
  { id: "#FFFFFF", name: t("editor.text.backWhite"), tip: t("editor.text.backWhiteTip") },
  { id: "#000000", name: t("editor.text.backBlack"), tip: t("editor.text.backBlackTip") },
] as const;

export function TextPanel({ clip, track }: { clip: Clip; track: Track }) {
  const project = useEditor((s) => s.project)!;
  const edit = useEditor((s) => s.edit);
  const [more, setMore] = useState(false);
  const st = textStyleOf(project, track, clip);
  const set = (patch: TextStylePatch, label: string, extra?: Partial<Clip>) => void edit([{ type: "updateClip", clipId: clip.id, patch: { ...extra, style: { ...clip.style, ...patch } } }], label);
  const W = project.settings.width;
  // the box is the main version's: in a size version the preview shows another layout, so it is set there
  const format = useVisual((s) => previewFormat(s, project.id));

  /** where the text's box stands on screen now (what following something in the picture adds left out) */
  const onScreen = () => {
    const frame = [...document.querySelectorAll<HTMLElement>(".pv-frame")].find((f) => f.clientWidth > 0);
    const k = frame ? frame.clientWidth / W : 0;
    const box = frame && k ? textBox(frame, clip.id, k) : null;
    if (!box) return null;
    const follow = followAt(clip, useEditor.getState().playhead - clip.start).x;
    return { width: (box.w + 1) / W, x: Math.round(((box.x + box.w / 2) / W - 0.5 - follow) * 10_000) / 10_000 };
  };
  const at = (x: number) => ({ transform: { y: 0, scale: 1, rotation: 0, opacity: 1, ...clip.transform, x } });
  /** a fixed box as wide as the text is drawn now, centred where it stands (it looks the same) */
  const fixWidth = () => {
    const now = onScreen();
    set({ width: Math.round(Math.min(1, Math.max(0.05, now?.width ?? 0.7)) * 1000) / 1000 }, t("editor.text.undoFixWidth"), now ? at(now.x) : undefined);
  };
  /** back to as wide as the words; a text that is not centred is centred where it stands (it would jump to the margin) */
  const autoWidth = () => {
    const now = st.align === "center" ? null : onScreen();
    set({ width: null, ...(now ? { align: "center" as const } : {}) }, t("editor.text.undoAutoWidth"), now ? at(now.x) : undefined);
  };
  const BACKS = backs();
  const back = st.background ? (BACKS.some((b) => b.id === st.background) ? st.background : "custom") : "none";
  /** a background, with the text turned dark on a light one and white on a dark one */
  const setBack = (fill: string | null, label: string) => {
    const readable = fill && light(fill) === light(st.color) ? { color: light(fill) ? "#151515" : "#FFFFFF" } : {};
    set({ background: fill, ...readable }, label);
  };
  const effect: TextEffect["kind"] | "none" = st.effect?.kind ?? "none";
  const effectColour = st.effect?.color ?? (effect === "shadow" ? "#000000" : "#F5C34B");

  return (
    <section className="text-panel" aria-label={t("editor.text.title")}>
      <label className="tp-row">
        <span>{t("editor.text.font")}</span>
        <select value={st.font} onChange={(e) => set({ font: e.target.value }, t("editor.text.undoFont"))}>
          {[...new Set(CAPTION_FONTS.map((f) => f.group))].map((g) => (
            <optgroup key={g} label={g}>{CAPTION_FONTS.filter((f) => f.group === g).map((f) => <option key={f.family} value={f.family}>{f.name}</option>)}</optgroup>
          ))}
          {!CAPTION_FONTS.some((f) => f.family === st.font) && <option value={st.font}>{st.font}</option>}
        </select>
      </label>
      <div className="tp-row"><span>{t("editor.text.color")}</span><ColourInput label={t("editor.text.colorLabel")} value={st.color} onCommit={(v) => set({ color: v }, t("editor.text.undoColor"))} /></div>
      <Slide label={t("editor.text.size")} value={st.size} min={24} max={200} step={2} show={(v) => String(Math.round(v))} onCommit={(v) => set({ size: v }, t("editor.text.undoSize"))} />
      <div className="tp-row">
        <span>{t("editor.text.box")}</span>
        {format ? <span className="muted small" title={t("editor.text.boxMainOnlyTip")}>{t("editor.text.boxMainOnly")}</span> : (
          <Seg label={t("editor.text.boxWidthLabel")} value={st.width ? "fixed" : "auto"} options={[{ id: "auto", name: t("editor.text.boxAuto"), tip: t("editor.text.boxAutoTip") }, { id: "fixed", name: t("editor.text.boxFixed"), tip: t("editor.text.boxFixedTip") }]}
            onPick={(id) => (id === "fixed" ? fixWidth() : autoWidth())} />
        )}
      </div>
      {st.width && !format ? <Slide label={t("editor.text.width")} value={Math.round(st.width * 100)} min={10} max={100} step={1} show={(v) => `${v}%`} onCommit={(v) => set({ width: v / 100 }, t("editor.text.undoWidth"))} /> : null}
      <div className="tp-row">
        <span>{t("editor.text.background")}</span>
        <div className="tp-swatches" role="radiogroup" aria-label={t("editor.text.backgroundLabel")}>
          {BACKS.map((b) => (
            <button key={b.id} type="button" role="radio" aria-checked={back === b.id} className={`tp-swatch ${back === b.id ? "on" : ""} ${b.id === "none" ? "none" : ""}`} title={b.tip} style={b.id === "none" ? undefined : { background: b.id }}
              onClick={() => setBack(b.id === "none" ? null : b.id, b.id === "none" ? t("editor.text.undoBackNone") : t("editor.text.undoBack", { name: b.name }))}>{b.id === "none" ? t("editor.text.none") : ""}</button>
          ))}
          <span className={`tp-swatch custom ${back === "custom" ? "on" : ""}`} title={t("editor.text.backCustom")} style={back === "custom" ? { background: st.background! } : undefined}>
            {back === "custom" ? null : "+"}
            <ColourInput label={t("editor.text.backCustom")} value={back === "custom" ? st.background!.slice(0, 7) : "#F0913F"} onCommit={(v) => setBack(v, t("editor.text.undoBackCustom"))} />
          </span>
        </div>
      </div>
      <div className="tp-row">
        <span>{t("editor.text.stroke")}</span>
        <input type="checkbox" role="switch" className="switch" aria-label={t("editor.text.stroke")} checked={st.strokeWidth > 0} disabled={Boolean(st.background)} title={st.background ? t("editor.text.strokeBackTip") : t("editor.text.strokeOnTip")}
          onChange={(e) => set({ strokeWidth: e.target.checked ? 4 : 0 }, e.target.checked ? t("editor.text.undoStrokeOn") : t("editor.text.undoStrokeOff"))} />
        {st.strokeWidth > 0 && !st.background && <ColourInput label={t("editor.text.strokeColor")} value={st.strokeColor} onCommit={(v) => set({ strokeColor: v }, t("editor.text.undoStrokeColor"))} />}
      </div>
      <div className="tp-row">
        <span>{t("editor.text.effect")}</span>
        <Seg label={t("editor.text.effectLabel")} value={effect} options={[{ id: "none", name: t("editor.text.none"), tip: t("editor.text.noneEffectTip") }, { id: "shadow", name: t("editor.text.shadow"), tip: t("editor.text.shadowTip") }, { id: "glow", name: t("editor.text.glow"), tip: t("editor.text.glowTip") }]}
          onPick={(id) => set({ effect: id === "none" ? null : { kind: id, color: id === "shadow" ? "#000000" : "#F5C34B" } }, id === "none" ? t("editor.text.undoEffectNone") : id === "shadow" ? t("editor.text.undoShadowOn") : t("editor.text.undoGlowOn"))} />
        {effect !== "none" && <ColourInput label={effect === "shadow" ? t("editor.text.shadowColor") : t("editor.text.glowColor")} value={effectColour.slice(0, 7)} onCommit={(v) => set({ effect: { kind: effect, color: v } }, effect === "shadow" ? t("editor.text.undoShadowColor") : t("editor.text.undoGlowColor"))} />}
      </div>
      <button type="button" className="btn sm ghost tp-more" aria-expanded={more} onClick={() => setMore(!more)}>{t("editor.text.more")}</button>
      {more && (
        <div className="tp-more-body">
          <div className="tp-row">
            <span>{t("editor.text.align")}</span>
            <Seg label={t("editor.text.align")} value={st.align} options={[{ id: "left", name: t("editor.text.alignLeft"), tip: t("editor.text.alignLeftTip") }, { id: "center", name: t("editor.text.alignCenter"), tip: t("editor.text.alignCenterTip") }, { id: "right", name: t("editor.text.alignRight"), tip: t("editor.text.alignRightTip") }]} onPick={(id) => set({ align: id }, t("editor.text.undoAlign"))} />
          </div>
          <Slide label={t("editor.text.lineHeight")} value={st.lineHeight ?? 1.25} min={0.8} max={2.4} step={0.05} show={(v) => v.toFixed(2)} onCommit={(v) => set({ lineHeight: v }, t("editor.text.undoLineHeight"))} />
          <Slide label={t("editor.text.letterSpacing")} value={st.letterSpacing ?? 0.02} min={-0.1} max={0.5} step={0.01} show={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => set({ letterSpacing: v }, t("editor.text.undoLetterSpacing"))} />
        </div>
      )}
    </section>
  );
}
