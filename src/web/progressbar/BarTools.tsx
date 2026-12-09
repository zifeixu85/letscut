import { useEffect, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ANCHORS, barStyle } from "../../core/progressbar/catalog.ts";
import { barRect, barSnaps } from "../../core/progressbar/layout.ts";
import type { BarAnchor, ProgressBar } from "../../core/progressbar/model.ts";
import { removeBarOps, setBarSpecOps, splitSegmentOps } from "../../core/progressbar/ops.ts";
import { barSpec, barTimeline } from "../../core/progressbar/timeline.ts";
import type { Project } from "../../core/model.ts";
import { isTall } from "../../core/safe-area.ts";
import { masterFormatId } from "../../core/visuals/formats.ts";
import { I } from "../components/icons.tsx";
import { useEditor } from "../lib/store.ts";
import { useVisual } from "../preview/visualState.ts";
import { anchorSpec, startBarDrag, useBarDrag, type BarDragMode } from "./drag.ts";
import { PalettePick, SegmentList, StylePick } from "./pickers.tsx";
import { useBar } from "./state.ts";

const pct = (v: number) => `${(v * 100).toFixed(4)}%`;
const TOOLS_W = 268;
const TOOLS_H = 40;

type Page = "style" | "color" | "place" | "segments";
const PAGES: Array<{ id: Page; name: string; hint: string }> = [
  { id: "style", name: "样式", hint: "换进度条的样式" },
  { id: "color", name: "配色", hint: "换进度条的配色" },
  { id: "place", name: "位置", hint: "放到规范的位置，也可以直接拖" },
  { id: "segments", name: "分段", hint: "改标题、分段" },
];

function PlaceList({ view, spec, onPick }: { view: Project; spec: ProgressBar; onPick: (a: BarAnchor) => void }) {
  const own = spec.places?.[masterFormatId(view.settings)];
  const offered = new Set<BarAnchor>(["auto", ...barSnaps(view).map((s) => s.anchor)]);
  return (
    <div className="pb-places" role="radiogroup" aria-label="进度条位置">
      {ANCHORS.filter((a) => offered.has(a.id)).map((a) => (
        <button key={a.id} type="button" role="radio" aria-checked={!own && spec.anchor === a.id} className={!own && spec.anchor === a.id ? "on" : ""} onClick={() => onPick(a.id)}>
          <b>{a.name}</b><small>{a.id === "wide" && !isTall(view.settings) ? "贴着字幕铺满整宽" : a.hint}</small>
        </button>
      ))}
      {own && <p className="vz-hint">现在是拖到的位置，选一项就回到规范位置。</p>}
    </div>
  );
}

interface Props {
  view: Project;
  /** CSS px per canvas px */
  k: number;
  frameW: number;
  frameH: number;
}

/** The bar's frame and control area on the picture: it comes with a click on the bar and goes with a click elsewhere or Esc. */
export function BarTools({ view, k, frameW, frameH }: Props) {
  const active = useBar((s) => s.active);
  const setActive = useBar((s) => s.setActive);
  const project = useEditor((s) => s.project)!;
  const edit = useEditor((s) => s.edit);
  const playhead = useEditor((s) => s.playhead);
  const note = useBarDrag((s) => s.note);
  const [page, setPage] = useState<Page | null>(null);
  const timeline = barTimeline(view);
  const onScreen = Boolean(timeline) && playhead >= timeline!.start && playhead < timeline!.end;

  useEffect(() => { if (!active) setPage(null); }, [active]);
  // the frame goes with the bar, and Delete must not remove something no longer in view
  useEffect(() => { if (active && !onScreen) setActive(false); }, [active, onScreen, setActive]);
  useEffect(() => {
    if (!active) return;
    const down = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest(".pb-tools, .pb-sel, .pb-hit")) return;
      useVisual.setState({ eatClick: Boolean(t?.closest(".preview-stage")) });
      // a title being typed saves on blur, which has to happen before the list goes
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      setActive(false);
    };
    const key = (e: KeyboardEvent) => {
      const t = e.target instanceof HTMLElement ? e.target : null;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
      if (e.key === "Escape") { e.stopPropagation(); setActive(false); return; }
      if ((e.key === "Delete" || e.key === "Backspace") && !typing) {
        e.preventDefault();
        e.stopPropagation();
        setActive(false);
        void useEditor.getState().edit(removeBarOps(), "移除进度条");
      }
    };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key, true);
    return () => { removeEventListener("pointerdown", down, true); removeEventListener("keydown", key, true); };
  }, [active, setActive]);

  if (!timeline || !k || !onScreen || (!active && !note)) return null;
  const r = barRect(view);
  const { width: W, height: H } = view.settings;
  const spec = barSpec(project);
  const look = (patch: Partial<ProgressBar>, label: string) => void edit(setBarSpecOps(project, patch), label);
  const begin = (e: ReactPointerEvent, mode: BarDragMode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    startBarDrag(e, view, k, mode);
  };
  const above = r.y * k > TOOLS_H + 28;
  const top = above ? r.y * k - TOOLS_H - 26 : Math.min(frameH - TOOLS_H, (r.y + r.h) * k + 10);
  const left = Math.max(4, Math.min(frameW - TOOLS_W - 4, (r.x + r.w / 2) * k - TOOLS_W / 2));
  const panel: Record<Page, ReactNode> = {
    style: <StylePick spec={spec} onPick={(style) => look({ style }, `进度条样式：${barStyle(style).name}`)} />,
    color: <PalettePick spec={spec} onPick={(palette) => look({ palette, fill: undefined }, "进度条配色")} onFill={(fill) => look({ fill }, "进度条颜色")} />,
    place: <PlaceList view={view} spec={spec} onPick={(anchor) => look(anchorSpec(view, project, anchor), "换进度条位置")} />,
    segments: (
      <div className="pb-pop-segs">
        <SegmentList project={project} />
        <button type="button" className="btn sm" onClick={() => { const ops = splitSegmentOps(project, useEditor.getState().playhead); if (ops.length) void edit(ops, "进度条分段"); }}>在播放头分段</button>
      </div>
    ),
  };
  return (
    <div className="pv-overlay">
      {note && barSnaps(view).map((s) => <i key={s.anchor} className="pb-guide" style={{ top: pct(s.rect.y / H) }} />)}
      <div className="pv-sel pb-sel" style={{ left: pct(r.x / W), top: pct(r.y / H), width: pct(r.w / W), height: pct(r.h / H) }} onPointerDown={(e) => begin(e, "move")} onClick={(e) => { e.stopPropagation(); useVisual.setState({ eatClick: false }); }} aria-label="进度条：拖动换位置，拖两端改长度">
        <span className="pv-sel-tag">{note ?? "进度条"}</span>
        <i className="pb-end left" onPointerDown={(e) => begin(e, "left")} title="拖动：改进度条的长度" />
        <i className="pb-end right" onPointerDown={(e) => begin(e, "right")} title="拖动：改进度条的长度" />
      </div>
      {active && !note && (
        <div className="pb-tools" style={{ top, left, width: TOOLS_W }} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          <div className="pv-toolbar" role="toolbar" aria-label="进度条工具">
            <div className="pv-tb-group">
              {PAGES.map((p) => <button key={p.id} type="button" className={`txt ${page === p.id ? "on" : ""}`} aria-expanded={page === p.id} title={p.hint} onClick={() => setPage(page === p.id ? null : p.id)}>{p.name}</button>)}
            </div>
            <div className="pv-tb-group">
              <button type="button" aria-label="移除进度条" title="移除进度条，能撤销" onClick={() => { setActive(false); void edit(removeBarOps(), "移除进度条"); }}><I.trash size={14} /></button>
            </div>
          </div>
          {page && <div className={`pb-pop ${above ? "up" : "down"}`} style={above && r.y * k < 240 ? { bottom: "auto", top: TOOLS_H + 6 } : undefined}>{panel[page]}</div>}
        </div>
      )}
    </div>
  );
}
