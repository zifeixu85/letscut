import { useEffect, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { Cover, CoverSide } from "../../core/cover.ts";
import { clipEnd, findClip, type Project } from "../../core/model.ts";
import { I } from "../components/icons.tsx";
import { useEditor } from "../lib/store.ts";
import { ColourInput } from "./ColourInput.tsx";
import { startCoverDrag, type CoverHandle } from "./coverDrag.ts";
import { t } from "../../core/i18n/index.ts";

/** How a cover is filled: one colour, or the colour along one of its sides (read from the picture, frame by frame). */
export function CoverFillControls({ clipId, cover }: { clipId: string; cover: Cover }) {
  const edit = useEditor((s) => s.edit);
  const set = (fill: Cover["fill"], label: string) => void edit([{ type: "updateClip", clipId, patch: { cover: { ...cover, fill } } }], label);
  const solid = cover.fill.mode === "solid" ? cover.fill.color : "#000000";
  return (
    <div className="cv-fill">
      <div className="seg sm" role="radiogroup" aria-label={t("editor.cover.colorGroup")}>
        <button type="button" role="radio" aria-checked={cover.fill.mode === "solid"} className={cover.fill.mode === "solid" ? "on" : ""} title={t("editor.cover.solidTip")} onClick={() => cover.fill.mode !== "solid" && set({ mode: "solid", color: solid }, t("editor.cover.solidUndo"))}>{t("editor.cover.solid")}</button>
        <button type="button" role="radio" aria-checked={cover.fill.mode === "edge"} className={cover.fill.mode === "edge" ? "on" : ""} title={t("editor.cover.edgeTip")} onClick={() => cover.fill.mode !== "edge" && set({ mode: "edge", side: "top" }, t("editor.cover.edgeUndo"))}>{t("editor.cover.edge")}</button>
        <button type="button" role="radio" aria-checked={cover.fill.mode === "blur"} className={cover.fill.mode === "blur" ? "on" : ""} title={t("editor.cover.blurTip")} onClick={() => cover.fill.mode !== "blur" && set({ mode: "blur" }, t("editor.cover.blurUndo"))}>{t("editor.cover.blur")}</button>
      </div>
      {cover.fill.mode === "blur" ? null : cover.fill.mode === "solid" ? (
        <ColourInput label={t("editor.cover.color")} value={solid} onCommit={(v) => set({ mode: "solid", color: v }, t("editor.cover.color"))} />
      ) : (
        <div className="seg sm" role="radiogroup" aria-label={t("editor.cover.sideGroup")}>
          {(["top", "bottom", "left", "right"] as CoverSide[]).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={cover.fill.mode === "edge" && cover.fill.side === s} className={cover.fill.mode === "edge" && cover.fill.side === s ? "on" : ""}
              title={t("editor.cover.sideTip", { side: t(`editor.cover.side.${s}`) })} onClick={() => set({ mode: "edge", side: s }, t("editor.cover.sideUndo", { side: t(`editor.cover.side.${s}`) }))}>{t(`editor.cover.sideInitial.${s}`)}</button>
          ))}
        </div>
      )}
    </div>
  );
}

const HANDLES: Array<Exclude<CoverHandle, "move">> = ["tl", "t", "tr", "r", "br", "b", "bl", "l"];

interface Props { view: Project; frameRef: RefObject<HTMLDivElement | null>; k: number }

/** The selected cover's frame in the preview: drag to move, the handles to resize; ⋯ or a right-click for its colour. */
export function CoverSelection({ view, frameRef, k }: Props) {
  const selection = useEditor((s) => s.selection);
  const playhead = useEditor((s) => s.playhead);
  const edit = useEditor((s) => s.edit);
  const [tools, setTools] = useState(false);
  const [dragging, setDragging] = useState(false);
  const id = selection.length === 1 ? selection[0]! : null;
  useEffect(() => setTools(false), [id]);
  const hit = id ? findClip(view, id) : null;
  const cover = hit?.clip.cover;
  if (!hit || !cover || hit.track.hidden || playhead < hit.clip.start || playhead >= clipEnd(hit.clip)) return null;
  const { width: W, height: H } = view.settings;
  const begin = (e: ReactPointerEvent, handle: CoverHandle) => {
    if (e.button !== 0) return;
    setDragging(true);
    startCoverDrag(e, { view, clipId: hit.clip.id, cover, frame: frameRef.current, k, handle, onEnd: () => setDragging(false) });
  };
  const below = (cover.y + cover.h) * H * k + 50 < H * k;
  return (
    <div className="pv-overlay">
      <div className={`pv-sel cover ${dragging ? "dragging" : ""}`} style={{ left: cover.x * W * k, top: cover.y * H * k, width: cover.w * W * k, height: cover.h * H * k }}
        onPointerDown={(e) => begin(e, "move")} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); setTools(true); }}
        title={t("editor.cover.dragTip")}>
        {HANDLES.map((h) => <i key={h} className={`pv-handle cv-${h}`} onPointerDown={(e) => begin(e, h)} />)}
        <span className="pv-sel-tag">{hit.clip.label ?? t("editor.cover.tag")}</span>
        <button type="button" className="pv-sel-more" aria-label={t("editor.cover.colorGroup")} aria-expanded={tools} title={t("editor.cover.colorTip")} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); setTools(!tools); }}><I.more size={13} /></button>
      </div>
      {tools && !dragging && (
        <div className="pv-toolbar cv-toolbar" style={{ left: Math.max(4, cover.x * W * k), top: below ? (cover.y + cover.h) * H * k + 8 : Math.max(4, cover.y * H * k - 46) }} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} role="toolbar" aria-label={t("editor.cover.name")}>
          <CoverFillControls clipId={hit.clip.id} cover={cover} />
          <div className="pv-tb-group">
            <button title={t("editor.cover.deleteTip")} aria-label={t("editor.cover.delete")} onClick={() => void edit([{ type: "removeClips", clipIds: [hit.clip.id] }], t("editor.cover.delete"))}><I.trash size={15} /></button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The cover panel in the inspector: colour, and where it sits in numbers. */
export function CoverPanel({ clipId, cover }: { clipId: string; cover: Cover }) {
  const edit = useEditor((s) => s.edit);
  const pct = (v: number) => Math.round(v * 1000) / 10;
  const set = (key: "x" | "y" | "w" | "h", v: number) => {
    const next = { ...cover, [key]: Math.max(0, Math.min(1, v / 100)) };
    next.w = Math.max(0.002, Math.min(1 - next.x, next.w));
    next.h = Math.max(0.002, Math.min(1 - next.y, next.h));
    void edit([{ type: "updateClip", clipId, patch: { cover: next } }], t("editor.cover.moveUndo"));
  };
  return (
    <section className="cv-panel" aria-label={t("editor.cover.name")}>
      <CoverFillControls clipId={clipId} cover={cover} />
      <div className="cv-nums">
        {(["x", "y", "w", "h"] as const).map((key) => (
          <label key={key}><span>{{ x: t("editor.cover.left"), y: t("editor.cover.top"), w: t("editor.cover.width"), h: t("editor.cover.height") }[key]}</span>
            <input type="number" min={0} max={100} step={0.1} defaultValue={pct(cover[key])} key={`${key}${cover[key]}`} onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v !== pct(cover[key])) set(key, v); }} />%
          </label>
        ))}
      </div>
    </section>
  );
}
