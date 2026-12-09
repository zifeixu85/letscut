import { useState } from "react";
import { TRANSITION_TYPES } from "../../core/transitions/catalog.ts";
import { addTransitionOps } from "../../core/transitions/ops.ts";
import { targetCut, transitionOf } from "../../core/transitions/timing.ts";
import { tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { useCutFrames } from "./frames.ts";
import { TransitionIcon } from "./icons.tsx";
import { TRANSITION_MIME, cutName, playAround, useTransitionUi } from "./state.ts";
import { TransitionThumb } from "./Thumb.tsx";
import "./transitions.css";

/**
 * The 「转场」 tab of the left panel (with 素材, like 剪映, not on the timeline): every transition
 * as a card that plays on the real frames of the cut it would go to; 「加上」 or drag it onto any cut.
 */
export function TransitionsPanel() {
  const project = useEditor((s) => s.project)!;
  const selection = useEditor((s) => s.selection);
  const playhead = useEditor((s) => s.playhead);
  const edit = useEditor((s) => s.edit);
  const seek = useEditor((s) => s.seek);
  const selected = useTransitionUi((s) => s.selected);
  const selectTransition = useTransitionUi((s) => s.select);
  const setDragging = useTransitionUi((s) => s.setDragging);
  const [hover, setHover] = useState<string | null>(null);
  // the target follows the playhead in half-second steps, so playing does not redraw the cards every frame
  const coarse = Math.round(playhead / 500_000) * 500_000;
  const cut = targetCut(project, { transition: selected, selection, playhead: coarse });
  const frames = useCutFrames(project, cut);
  const current = cut ? transitionOf(cut.a) : undefined;
  const canvas = { width: project.settings.width, height: project.settings.height };

  if (!cut) {
    return (
      <div className="media tx-panel">
        <div className="tx-empty">
          <b>还没有可以加转场的地方</b>
          <span>同一条轨道上两段画面首尾相接，中间就能加转场。把视频或图片挨着放到时间线上试试。</span>
        </div>
      </div>
    );
  }

  const add = async (type: string, name: string) => {
    const ok = await edit(addTransitionOps(cut, { type }), `加转场：${name}`);
    if (!ok) return;
    selectTransition(cut.a.id);
    playAround(cut.at);
  };

  return (
    <div className="media tx-panel">
      <div className="panel-bar">
        <button className="tx-target" onClick={() => seek(cut.at)} title="转场会加到这个切点。换切点：移动播放头、选中一个片段，或者直接把转场拖到时间线的切点上。点这里，播放头跳到切点">
          <i className={`swatch k-${cut.track.kind}`} />
          <span>加到 <b>{cutName(project, cut, 8)}</b></span>
          <span className="tc">{tc(cut.at)}</span>
        </button>
      </div>
      <div className="tx-hint">悬停看效果（用这个切点前后的真实画面）· 点「加上」或拖到时间线任意切点</div>
      <div className="media-scroll">
        <ul className="asset-grid tx-grid">
          {TRANSITION_TYPES.map((t) => {
            const used = current?.type === t.id;
            return (
              <li key={t.id} className={`asset ${used ? "tx-used" : ""}`} draggable
                title={`${t.name}：${t.use}。悬停看效果；点「${used ? "已加" : "加上"}」加到这个切点；也能拖到时间线任意切点`}
                onMouseEnter={() => setHover(t.id)} onMouseLeave={() => setHover(null)}
                onDragStart={(e) => { e.dataTransfer.setData(TRANSITION_MIME, t.id); e.dataTransfer.effectAllowed = "copy"; setDragging(t.id); }}
                onDragEnd={() => setDragging(null)}>
                <div className="asset-thumb">
                  <TransitionThumb a={frames.a} b={frames.b} type={t.id} duration={t.duration} playing={hover === t.id} canvas={canvas} />
                  <span className="thumb-dur">{t.duration / 1e6}s</span>
                  <button className="asset-add tx-add" aria-label={`把「${t.name}」加到这个切点`} onClick={() => void add(t.id, t.name)}>{used ? "✓ 已加" : "＋ 加上"}</button>
                </div>
                <div className="asset-name"><TransitionIcon type={t.id} />{t.name}</div>
                <div className="asset-meta">{used ? <span className="chip on">当前切点在用</span> : <span className="muted small">{t.use}</span>}</div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
