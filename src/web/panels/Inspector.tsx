import { BAR_TRACK } from "../../core/progressbar/model.ts";
import { BarInspector } from "../progressbar/BarInspector.tsx";
import { useState } from "react";
import { findClip, type Clip, type TextStylePatch } from "../../core/model.ts";
import { isTalking } from "../../core/visuals/talking.ts";
import { I } from "../components/icons.tsx";
import { dur, tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { toChat } from "../generate/chat.ts";
import { GenerationSection } from "../generate/GenerationSection.tsx";
import { TalkingSection } from "../preview/TalkingSection.tsx";
import { BackdropDimRow } from "../preview/BackdropDim.tsx";
import { CanvasBackground } from "../preview/CanvasBackground.tsx";
import { CoverPanel } from "../preview/CoverControls.tsx";
import { CutoutSwitch } from "../preview/CutoutSwitch.tsx";
import { TextPanel } from "../preview/TextPanel.tsx";
import { EnhanceSection } from "./EnhanceSection.tsx";
import { Group } from "./InspectorGroup.tsx";
import { ProjectInfo } from "./ProjectInfo.tsx";
import { ClipTransitions, TransitionInspector } from "../transitions/TransitionInspector.tsx";
import { useSelectedTransition } from "../transitions/state.ts";
import { lockedTip } from "../lib/read-only.ts";
import { t as tr } from "../../core/i18n/index.ts";

interface NumProps { label: string; value: number; min: number; max: number; step: number; unit?: string; fmt?: (v: number) => string; onCommit: (v: number) => void }

/** Slider that previews locally and commits one edit on release. */
function Num({ label, value, min, max, step, unit = "", fmt, onCommit }: NumProps) {
  const [draft, setDraft] = useState<number | null>(null);
  const v = draft ?? value;
  return (
    <label className="slider">
      <span>{label} <b>{fmt ? fmt(v) : `${Math.round(v * 100) / 100}${unit}`}</b></span>
      <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={() => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); }}
        onKeyUp={() => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); }} />
    </label>
  );
}

/** A switched-off clip (停用, V): on the timeline, but not played or exported (src/core/playable.ts); 启用 does what V does. */
function SwitchedOff() {
  return (
    <div className="insp-off" role="status">
      <span><b>{tr("editor.inspector.off.title")}</b><small className="muted">{tr("editor.inspector.off.hint")}</small></span>
      <button className="btn sm" title={tr("editor.inspector.off.enableTip")} onClick={() => dispatchEvent(new CustomEvent("aicut:toggle-disabled"))}>{tr("editor.inspector.off.enable")}</button>
    </div>
  );
}

/** a read-only project (src/web/lib/read-only.ts): every control in the inspector greyed like the other entries, the reason on hover */
export function Inspector() {
  const readOnly = useEditor((s) => s.readOnly);
  return (
    <fieldset className="insp-lock" disabled={Boolean(readOnly)} title={readOnly ? lockedTip(tr("common.properties")) : undefined}>
      <InspectorBody />
    </fieldset>
  );
}

function InspectorBody() {
  const project = useEditor((s) => s.project)!;
  const selection = useEditor((s) => s.selection);
  const edit = useEditor((s) => s.edit);
  const chat = useEditor((s) => s.surface) === "app";
  // a selected transition (src/web/transitions) has its own view
  const transition = useSelectedTransition();
  if (transition) return <TransitionInspector pair={transition} />;
  const hit = selection.length === 1 ? findClip(project, selection[0]!) : null;
  // nothing selected: the project, and its canvas colour (src/web/preview/CanvasBackground.tsx), in one column
  if (!hit) return selection.length ? <ProjectInfo selected={selection.length} /> : <div className="vz-insp-stack"><ProjectInfo selected={0} /><CanvasBackground /></div>;
  const { clip, track } = hit;
  if (track.id === BAR_TRACK) return <BarInspector project={project} clipId={clip.id} />;
  // a cover over what is burned into the picture (core/cover.ts): its colour and place, nothing of a picture's
  if (clip.cover) {
    return (
      <div className="inspector">
        <header className="insp-head">
          <span className={`swatch k-${track.kind}`} />
          <strong>{clip.label ?? tr("editor.inspector.cover")}</strong>
          <span className="muted small">{tc(clip.start)} · {dur(clip.duration)}</span>
        </header>
        {clip.disabled && <SwitchedOff />}
        <CoverPanel clipId={clip.id} cover={clip.cover} />
        <div className="insp-actions">
          <button className="btn sm ghost" title={tr("editor.inspector.splitCoverTip")} onClick={() => dispatchEvent(new CustomEvent("aicut:split"))}><I.split size={14} />{tr("editor.inspector.split")}</button>
          <button className="btn sm ghost danger" title={tr("editor.inspector.deleteCoverTip")} onClick={() => dispatchEvent(new CustomEvent("aicut:delete"))}><I.trash size={14} />{tr("editor.inspector.delete")}</button>
        </div>
      </div>
    );
  }
  const asset = clip.assetId ? project.assets.find((a) => a.id === clip.assetId) : undefined;
  const patch = (p: Partial<Clip>, label: string) => void edit([{ type: "updateClip", clipId: clip.id, patch: p }], label);
  const visual = track.kind === "video" || track.kind === "overlay";
  const audible = asset && (asset.kind === "audio" || asset.hasAudio);
  const isText = clip.text !== undefined;
  const style = { ...(track.kind === "caption" ? project.settings.captionStyle : {}), ...clip.style };
  const setStyle = (s: TextStylePatch) => patch({ style: { ...clip.style, ...s } }, tr("editor.inspector.editStyleUndo"));

  return (
    <div className="inspector">
      <header className="insp-head">
        <span className={`swatch k-${track.kind}`} />
        <strong title={asset?.name ?? clip.text} {...(isText ? {} : { "data-user-content": "" })}>{isText ? (track.kind === "caption" ? tr("editor.inspector.kind.caption") : tr("editor.inspector.kind.text")) : asset?.name ?? tr("editor.inspector.kind.clip")}</strong>
        <span className="muted small">{tc(clip.start)} · {dur(clip.duration)}</span>
      </header>
      {clip.disabled && <SwitchedOff />}
      {isText && (
        <label className="insp-text">
          <textarea defaultValue={clip.text} key={clip.id + clip.text} rows={2} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== clip.text) patch({ text: v, ...(track.kind === "caption" ? { label: "手改" } : {}) }, tr("editor.inspector.editTextUndo")); }} />
        </label>
      )}
      {isText && track.kind === "text" && <TextPanel clip={clip} track={track} />}
      {isText && track.kind !== "text" && (
        <div className="cap-controls">
          <label className="color-field"><span>{tr("editor.inspector.textColor")}</span><input type="color" value={style.color ?? "#FFFFFF"} onChange={(e) => setStyle({ color: e.target.value.toUpperCase() })} /></label>
          <label className="color-field"><span>{tr("editor.inspector.stroke")}</span><input type="color" value={style.strokeColor ?? "#000000"} onChange={(e) => setStyle({ strokeColor: e.target.value.toUpperCase() })} /></label>
          <Num label={tr("editor.inspector.fontSize")} value={style.size ?? 64} min={24} max={200} step={2} onCommit={(v) => setStyle({ size: v })} />
        </div>
      )}
      {(visual || isText) && (
        <Group title={tr("editor.inspector.group.picture")}>
          {isText && clip.follow && (
            <div className="follow-row" role="status">
              <span><b>{tr("editor.inspector.follow.title")}</b><small className="muted">{clip.follow.target === "face" ? tr("editor.inspector.follow.face") : tr("editor.inspector.follow.object")}</small></span>
              <button className="btn sm ghost" title={tr("editor.inspector.follow.cancelTip")} onClick={() => void edit([{ type: "unsetClipFields", clipId: clip.id, fields: ["follow"] }], tr("editor.inspector.follow.cancelUndo"))}>{tr("editor.inspector.follow.cancel")}</button>
            </div>
          )}
          {visual && asset?.width && asset.height && (() => {
            const { width: W, height: H } = project.settings;
            const contain = Math.min(W / asset.width, H / asset.height);
            const cover = Math.max(W / asset.width, H / asset.height) / contain;
            if (Math.abs(cover - 1) < 0.01) return null;
            const filled = Math.abs((clip.transform?.scale ?? 1) - cover) < 0.01;
            return (
              <button className={`btn sm ${filled ? "" : "primary"}`} title={filled ? tr("editor.inspector.fit.restoreTip") : tr("editor.inspector.fit.fillTip")} onClick={() => patch({ transform: { x: 0, y: 0, rotation: 0, opacity: 1, ...clip.transform, scale: filled ? 1 : Math.round(cover * 1000) / 1000 } }, filled ? tr("editor.inspector.fit.restore") : tr("editor.inspector.fit.fill"))}>
                {filled ? tr("editor.inspector.fit.restore") : tr("editor.inspector.fit.fillButton")}
              </button>
            );
          })()}
          <Num label={tr("editor.inspector.scale")} value={clip.transform?.scale ?? 1} min={0.2} max={3} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => patch({ transform: { x: 0, y: 0, rotation: 0, opacity: 1, ...clip.transform, scale: v } }, tr("editor.inspector.scaleUndo"))} />
          <Num label={tr("editor.inspector.x")} value={clip.transform?.x ?? 0} min={-0.5} max={0.5} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => patch({ transform: { y: 0, scale: 1, rotation: 0, opacity: 1, ...clip.transform, x: v } }, tr("editor.inspector.moveUndo"))} />
          <Num label={tr("editor.inspector.y")} value={clip.transform?.y ?? 0} min={-0.5} max={0.5} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => patch({ transform: { x: 0, scale: 1, rotation: 0, opacity: 1, ...clip.transform, y: v } }, tr("editor.inspector.moveUndo"))} />
          <Num label={tr("editor.inspector.opacity")} value={clip.transform?.opacity ?? 1} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => patch({ transform: { x: 0, y: 0, scale: 1, rotation: 0, ...clip.transform, opacity: v } }, tr("editor.inspector.opacityUndo"))} />
          <BackdropDimRow project={project} clip={clip} />
        </Group>
      )}
      {audible && (
        <Group title={tr("editor.inspector.group.sound")}>
          <Num label={tr("editor.inspector.volume")} value={clip.volume} min={0} max={2} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onCommit={(v) => patch({ volume: v }, tr("editor.inspector.volumeUndo"))} />
          <Num label={tr("editor.inspector.fadeIn")} value={clip.fadeIn / 1e6} min={0} max={Math.min(5, clip.duration / 2e6)} step={0.1} unit="s" onCommit={(v) => patch({ fadeIn: Math.round(v * 1e6) }, tr("editor.inspector.fadeInUndo"))} />
          <Num label={tr("editor.inspector.fadeOut")} value={clip.fadeOut / 1e6} min={0} max={Math.min(5, clip.duration / 2e6)} step={0.1} unit="s" onCommit={(v) => patch({ fadeOut: Math.round(v * 1e6) }, tr("editor.inspector.fadeOutUndo"))} />
          {/* music ducking per clip (core/speech-spans): music that stays up, or speech that does not lower the music */}
          {(track.kind === "music" || track.kind === "video" || track.kind === "voice") && (
            <label className="enhance-row" title={track.kind === "music" ? tr("editor.inspector.duck.tipMusic") : tr("editor.inspector.duck.tipClip")}>
              <span>
                <b>{track.kind === "music" ? tr("editor.inspector.duck.music") : tr("editor.inspector.duck.clip")}</b>
                <small className="muted">{track.kind === "music" ? tr("editor.inspector.duck.musicSub", { n: Math.round(project.settings.duckTo * 100) }) : tr("editor.inspector.duck.clipSub")}</small>
              </span>
              <input type="checkbox" role="switch" className="switch" checked={clip.duck !== false}
                onChange={(e) => patch({ duck: e.target.checked }, e.target.checked ? tr("editor.inspector.duck.on") : tr("editor.inspector.duck.off"))} />
            </label>
          )}
        </Group>
      )}
      {asset && asset.kind !== "image" && (
        <Group title={tr("editor.inspector.group.speed")}>
          <div className="speed-row">
            {[0.5, 0.75, 1, 1.1, 1.25, 1.5, 2].map((s) => (
              <button key={s} className={`chip ${clip.speed === s ? "on" : ""}`} title={tr("editor.inspector.speedTip", { s })} onClick={() => patch({ speed: s, duration: Math.round((clip.duration * clip.speed) / s) }, tr("editor.inspector.speedUndo", { s }))}>{s}×</button>
            ))}
          </div>
        </Group>
      )}
      {visual && <ClipTransitions clip={clip} track={track} />}
      {asset && (asset.kind === "video" || asset.kind === "audio") && <EnhanceSection clip={clip} asset={asset} />}
      {visual && asset?.kind === "image" && <Group title={tr("editor.inspector.group.enhance")} note={tr("editor.inspector.group.enhanceNote")}><CutoutSwitch clip={clip} asset={asset} /></Group>}
      {asset && isTalking(asset) && <TalkingSection clip={clip} asset={asset} />}
      {asset && <GenerationSection projectId={project.id} clipId={clip.id} assetId={asset.id} onDraft={chat ? (text) => toChat("draft", text) : undefined} />}
      <div className="insp-actions">
        <button className="btn sm ghost" title={tr("editor.inspector.splitTip")} onClick={() => dispatchEvent(new CustomEvent("aicut:split"))}><I.split size={14} />{tr("editor.inspector.split")}</button>
        <button className="btn sm ghost danger" title={tr("editor.inspector.deleteTip")} onClick={() => dispatchEvent(new CustomEvent("aicut:delete"))}><I.trash size={14} />{tr("editor.inspector.delete")}</button>
      </div>
    </div>
  );
}
