import { useState } from "react";
import type { Clip, Track } from "../../core/model.ts";
import { MAX_DURATION, MIN_DURATION, TRANSITION_TYPES, directionName, transitionType } from "../../core/transitions/catalog.ts";
import type { Direction } from "../../core/transitions/model.ts";
import { addTransitionOps, applyToTrackOps, removeTransitionOps, updateTransitionOps } from "../../core/transitions/ops.ts";
import { trackCuts, trackTransitions, type TransitionPair } from "../../core/transitions/timing.ts";
import { I } from "../components/icons.tsx";
import { tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { useCutFrames } from "./frames.ts";
import { TransitionIcon } from "./icons.tsx";
import { clipName, openLibrary, playAround, useTransitionUi } from "./state.ts";
import { TransitionThumb } from "./Thumb.tsx";
import "./transitions.css";

const sec = (us: number) => `${(us / 1e6).toFixed(1)}s`;

/** The right-hand inspector while a transition is selected: kind, length, direction, apply to the track, remove. */
export function TransitionInspector({ pair }: { pair: TransitionPair }) {
  const project = useEditor((s) => s.project)!;
  const edit = useEditor((s) => s.edit);
  const select = useTransitionUi((s) => s.select);
  const [draft, setDraft] = useState<number | null>(null);
  const [hover, setHover] = useState(false);
  const frames = useCutFrames(project, pair);
  const type = pair.type;
  const id = pair.a.id;
  const canvas = { width: project.settings.width, height: project.settings.height };
  // as long as both clips allow: half of the shorter one, 2 s at most
  const max = Math.max(MIN_DURATION, Math.min(MAX_DURATION, Math.floor(Math.min(pair.a.duration, pair.b.duration) / 2)));
  const shown = draft ?? Math.min(pair.set.duration, max);
  const change = (patch: Parameters<typeof updateTransitionOps>[2], label: string) => void edit(updateTransitionOps(project, id, patch), label);
  const cutsOnTrack = trackCuts(pair.track, project.settings.fps).length;

  return (
    <div className="inspector tx-insp">
      <header className="insp-head">
        <span className="tx-insp-icon"><TransitionIcon type={type.id} size={16} /></span>
        <strong>转场 · {type.name}</strong>
        <span className="muted small">{tc(pair.from)} – {tc(pair.to)} · {sec(pair.duration)}{pair.disabled ? " · 已停用" : ""}</span>
      </header>
      <div className="tx-pair" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} title="悬停播放这个转场">
        <figure><span className="tx-still" style={{ aspectRatio: `${canvas.width} / ${canvas.height}` }}>{frames.a && <img src={frames.a} alt="" />}</span><figcaption>{clipName(project, pair.a.id)}</figcaption></figure>
        <span className="tx-arrow" aria-hidden="true">→</span>
        <figure><span className="tx-still" style={{ aspectRatio: `${canvas.width} / ${canvas.height}` }}>{frames.b && <img src={frames.b} alt="" />}</span><figcaption>{clipName(project, pair.b.id)}</figcaption></figure>
        {hover && <div className="tx-pair-play"><TransitionThumb a={frames.a} b={frames.b} type={type.id} direction={pair.direction} duration={pair.duration} playing canvas={canvas} /></div>}
      </div>
      <label className="tx-field">
        <span>种类<small>左边「转场」里可以悬停看效果</small></span>
        <select className="tx-select" value={type.id} onChange={(e) => change({ type: e.target.value }, `换转场：${transitionType(e.target.value)?.name ?? ""}`)}>
          {TRANSITION_TYPES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <label className="slider">
        <span>时长 <b>{sec(shown)}</b></span>
        <input type="range" min={MIN_DURATION} max={max} step={100_000} value={shown} aria-label="转场时长"
          onChange={(e) => setDraft(Number(e.target.value))}
          onPointerUp={() => { if (draft !== null && draft !== pair.set.duration) change({ duration: draft }, "调整转场时长"); setDraft(null); }}
          onKeyUp={() => { if (draft !== null && draft !== pair.set.duration) change({ duration: draft }, "调整转场时长"); setDraft(null); }} />
      </label>
      <div className="tx-note">默认 {sec(type.duration)}，和剪映一样 · 最长 {sec(max)}（两边较短片段的一半，最多 2 秒）</div>
      {type.directions && (
        <div className="tx-field">
          <span>方向</span>
          <div className="seg sm" role="radiogroup" aria-label="方向">
            {type.directions.map((d: Direction) => (
              <button key={d} role="radio" aria-checked={pair.direction === d} className={pair.direction === d ? "on" : ""} title={`${type.name}${directionName(d)}`}
                onClick={() => change({ direction: d }, `转场方向：${directionName(d)}`)}>{directionName(d)}</button>
            ))}
          </div>
        </div>
      )}
      <section className="enhance">
        <h4 className="enhance-title">声音</h4>
        <div className="tx-note">转场只管画面，声音照常在切点接上，不重叠。</div>
      </section>
      <div className="insp-actions">
        <button className="btn sm ghost" title="在预览里播放切点前后 1.5 秒" onClick={() => playAround(pair.at)}><I.play size={14} />预览</button>
        <button className="btn sm ghost tx-all" disabled={cutsOnTrack < 2} title={`「${pair.track.name}」轨上所有首尾相接的切点都用这个转场和时长（${cutsOnTrack} 个，一次撤销）`}
          onClick={() => void edit(applyToTrackOps(project, pair.track.id, { type: type.id, duration: pair.set.duration, direction: pair.direction }), `转场应用到「${pair.track.name}」的 ${cutsOnTrack} 个切点`)}>应用到本轨所有切点</button>
        <button className="btn sm ghost danger" title="去掉这个转场（Delete）" onClick={() => { select(null); void edit(removeTransitionOps([id]), `删除转场：${type.name}`); }}><I.trash size={14} />删除</button>
      </div>
      <button className="tx-link" onClick={openLibrary}>在左边「转场」里换一种</button>
    </div>
  );
}

/** In a clip's own inspector: the transitions into and out of it, or a way to add one. */
export function ClipTransitions({ clip, track }: { clip: Clip; track: Track }) {
  const project = useEditor((s) => s.project)!;
  const edit = useEditor((s) => s.edit);
  const select = useTransitionUi((s) => s.select);
  if (track.kind !== "video" && track.kind !== "overlay") return null;
  const fps = project.settings.fps;
  const cuts = trackCuts(track, fps);
  const pairs = trackTransitions(track, fps, { withDisabled: true });
  const into = cuts.find((c) => c.b.id === clip.id);
  const out = cuts.find((c) => c.a.id === clip.id);
  if (!into && !out) return null;
  const row = (label: string, other: string, cut: typeof into) => {
    if (!cut) return null;
    const pair = pairs.find((x) => x.a.id === cut.a.id);
    return (
      <div className="tx-row">
        <span><b>{label}</b><small>{other}</small></span>
        {pair ? (
          <button className={`chip ${pair.disabled ? "" : "on"}`} title={pair.disabled ? "已停用：不播放、不导出。选中这个转场，在这里调" : "选中这个转场，在这里调"} onClick={() => select(cut.a.id)}><TransitionIcon type={pair.type.id} size={12} />{pair.type.name} {sec(pair.duration)}{pair.disabled ? " · 已停用" : ""} ›</button>
        ) : (
          <button className="chip link" title="加一个叠化，再在这里换种类、改时长（也可以去左边「转场」里挑）" onClick={() => { void edit(addTransitionOps(cut, { type: "fade" }), "加转场：叠化").then((ok) => { if (ok) { select(cut.a.id); openLibrary(); } }); }}>＋ 加转场</button>
        )}
      </div>
    );
  };
  return (
    <section className="enhance" aria-label="转场">
      <h4 className="enhance-title">转场 <span className="muted">和前后片段之间</span></h4>
      <div className="tx-rows">
        {row("进入", into ? `从 ${clipName(project, into.a.id)}` : "", into)}
        {row("离开", out ? `到 ${clipName(project, out.b.id)}` : "", out)}
      </div>
    </section>
  );
}
