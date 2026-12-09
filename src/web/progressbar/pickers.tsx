import { useEffect, useRef, useState, type CSSProperties } from "react";
import { BAR_PALETTES, BAR_STYLES, barPalette, type BarStyle } from "../../core/progressbar/catalog.ts";
import { barFit } from "../../core/progressbar/layout.ts";
import type { ProgressBar } from "../../core/progressbar/model.ts";
import { mergeSegmentOps, renameSegmentOps } from "../../core/progressbar/ops.ts";
import { barLayout, type BarSegment } from "../../core/progressbar/timeline.ts";
import type { Project } from "../../core/model.ts";
import { I } from "../components/icons.tsx";
import { tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import "./progressbar.css";

/** The parts of the bar's controls: the left page and the control area on the picture show the same ones. */

function Mini({ style, spec }: { style: BarStyle; spec: ProgressBar }) {
  const c = barPalette(spec);
  const vars = { "--pb-fill": c.fill, "--pb-track": c.track } as CSSProperties;
  return <span className={`pb-mini ${style.id}`} style={vars} aria-hidden="true"><i /><i /><i /></span>;
}

export function StylePick({ spec, onPick }: { spec: ProgressBar; onPick: (id: string) => void }) {
  return (
    <div className="pb-styles" role="radiogroup" aria-label="进度条样式">
      {BAR_STYLES.map((s) => (
        <button key={s.id} type="button" role="radio" aria-checked={spec.style === s.id} className={spec.style === s.id ? "on" : ""} title={`${s.name}：${s.hint}`} onClick={() => onPick(s.id)}>
          <Mini style={s} spec={spec} /><span>{s.name}</span>
        </button>
      ))}
    </div>
  );
}

/** The system colour panel fires for every move of the hand: one edit, when it closes. */
function OwnColor({ value, chosen, onPick }: { value: string; chosen: boolean; onPick: (hex: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const commit = () => onPick(el.value.toUpperCase());
    el.addEventListener("change", commit);
    return () => el.removeEventListener("change", commit);
  }, [onPick]);
  return (
    <label className={`pb-color-own ${chosen ? "on" : ""}`} title="自己选一个进度颜色">
      <input ref={ref} key={value} type="color" defaultValue={value} aria-label="自己选一个进度颜色" />
    </label>
  );
}

export function PalettePick({ spec, onPick, onFill }: { spec: ProgressBar; onPick: (id: string) => void; onFill: (hex: string) => void }) {
  return (
    <div className="pb-colors" role="radiogroup" aria-label="进度条配色">
      {BAR_PALETTES.map((p) => {
        const on = !spec.fill && spec.palette === p.id;
        return <button key={p.id} type="button" role="radio" aria-checked={on} aria-label={p.name} className={on ? "on" : ""} style={{ "--pb-fill": p.fill, "--pb-track": p.track } as CSSProperties} title={p.name} onClick={() => onPick(p.id)}><i /></button>;
      })}
      <OwnColor value={(spec.fill ?? barPalette(spec).fill).slice(0, 7)} chosen={Boolean(spec.fill)} onPick={onFill} />
    </div>
  );
}

function Row({ s, project, room }: { s: BarSegment; project: Project; room?: number }) {
  const edit = useEditor((st) => st.edit);
  const seek = useEditor((st) => st.seek);
  const on = useEditor((st) => st.playhead >= s.start && st.playhead < s.end);
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => {
    if (draft !== null && draft !== s.title) void edit(renameSegmentOps(s.clipId, draft.trim()), "改进度条标题");
    setDraft(null);
  };
  const several = (barLayout(project)?.segments.length ?? 0) > 1;
  return (
    <div className={`pb-seg ${on ? "now" : ""}`}>
      <button type="button" className="pb-seg-time" title="跳到这一段" onClick={() => seek(s.start)}>{tc(s.start).slice(0, 5)}</button>
      <input value={draft ?? s.title} placeholder="不写字" aria-label="这一段的标题" onChange={(e) => setDraft(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { setDraft(null); e.stopPropagation(); } }} />
      <button type="button" className="pb-seg-x" disabled={!several} aria-label="去掉这一段的分界" title="去掉分界：和相邻的段合并" onClick={() => void edit(mergeSegmentOps(project, s.clipId), "合并进度条分段")}><I.close size={11} /></button>
      {room !== undefined && <small className="pb-seg-note">这段放不下，最多 {room} 个字</small>}
    </div>
  );
}

export function SegmentList({ project }: { project: Project }) {
  const t = barLayout(project);
  if (!t) return null;
  const tight = new Map(barFit(project).map((i) => [i.index, i.room]));
  return <div className="pb-segs">{t.segments.map((s, i) => <Row key={s.clipId} s={s} project={project} room={tight.get(i)} />)}</div>;
}
