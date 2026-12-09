import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Track } from "../../core/model.ts";
import { trackVolume } from "../../core/speech-spans.ts";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { useEditor } from "../lib/store.ts";
import { t as tr } from "../../core/i18n/index.ts";
import { canDeleteTrack, canDragTrack, family, hasVolume, kindLabel, moveIndex, slotAnchor, stepSlot } from "./track-order.ts";

interface Props {
  track: Track;
  height: number;
  /** the tracks shown on the timeline, top first */
  shown: Track[];
  dragging: boolean;
  onDragStart: (e: React.PointerEvent, track: Track) => void;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** A track's head: name (double-click to rename), mute / hide, and a menu (⋯ or right-click) for the rest. */
export function TrackHead({ track: t, height, shown, dragging, onDragStart }: Props) {
  const edit = useEditor((s) => s.edit);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [volumeAt, setVolumeAt] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const label = t.name || kindLabel(t.kind);

  const toggle = (key: "muted" | "hidden" | "locked") => {
    const undo = t[key]
      ? { muted: "editor.timeline.undo.unmute", hidden: "editor.timeline.undo.show", locked: "editor.timeline.undo.unlock" } as const
      : { muted: "editor.timeline.undo.mute", hidden: "editor.timeline.undo.hide", locked: "editor.timeline.undo.lock" } as const;
    return edit([{ type: "updateTrack", trackId: t.id, patch: { [key]: !t[key] } }], tr(undo[key], { name: label }));
  };
  const move = (dir: -1 | 1) => {
    const slot = stepSlot(shown, t, dir);
    const index = slot === null ? null : moveIndex(useEditor.getState().project!.tracks, t.id, slotAnchor(shown, slot));
    if (index !== null) void edit([{ type: "moveTrack", trackId: t.id, index }], tr(dir < 0 ? "editor.timeline.undo.moveUp" : "editor.timeline.undo.moveDown", { name: label }));
  };

  const items = (): MenuEntry[] => {
    const all = useEditor.getState().project!.tracks;
    const up = stepSlot(shown, t, -1) !== null;
    const down = stepSlot(shown, t, 1) !== null;
    const deletable = canDeleteTrack(all, t);
    const at = menu ?? { x: 0, y: 0 };
    return [
      { label: tr("editor.timeline.rename"), icon: <I.text size={15} />, onSelect: () => setRenaming(true) },
      ...(hasVolume(t) ? [{ label: tr("editor.timeline.volume"), icon: <I.volume size={15} />, hint: pct(trackVolume(t)), onSelect: () => setVolumeAt(at) }] : []),
      ...(up || down ? ["divider" as const] : []),
      ...(up ? [{ label: family(t.kind) === "visual" ? tr("editor.timeline.moveUpLayer") : tr("editor.timeline.moveUp"), onSelect: () => move(-1) }] : []),
      ...(down ? [{ label: family(t.kind) === "visual" ? tr("editor.timeline.moveDownLayer") : tr("editor.timeline.moveDown"), onSelect: () => move(1) }] : []),
      "divider",
      { label: t.locked ? tr("editor.timeline.unlock") : tr("editor.timeline.lock"), icon: t.locked ? <I.unlock size={15} /> : <I.lock size={15} />, onSelect: () => void toggle("locked") },
      {
        label: tr("editor.timeline.deleteTrack"), icon: <I.trash size={15} />, danger: deletable, disabled: !deletable,
        hint: deletable ? undefined : t.clips.length ? tr("editor.timeline.deleteBlockedClips") : tr("editor.timeline.deleteBlockedLast"),
        onSelect: () => void edit([{ type: "removeTrack", trackId: t.id }], tr("editor.timeline.undo.deleteTrack", { name: label })),
      },
    ];
  };

  const volume = hasVolume(t) && trackVolume(t) !== 1 ? pct(trackVolume(t)) : null;
  return (
    <div className={`tl-head k-${t.kind} ${dragging ? "dragging" : ""} ${canDragTrack(t) ? "can-drag" : ""}`} style={{ height }} data-track-head={t.id}
      onPointerDown={(e) => { if (!renaming && canDragTrack(t)) onDragStart(e, t); }}
      onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
      {renaming ? <Rename track={t} onDone={() => setRenaming(false)} /> : (
        <span className="tl-name" title={tr("editor.timeline.nameTip", { label, volume })} onDoubleClick={() => setRenaming(true)}><i className="swatch" />{label}</span>
      )}
      <span className="tl-tools" onPointerDown={(e) => e.stopPropagation()}>
        {family(t.kind) === "audio" || t.kind === "video" ? (
          <button className={`mini ${t.muted ? "on" : ""}`} aria-label={t.muted ? tr("editor.timeline.unmute") : tr("editor.timeline.mute")} onClick={() => void toggle("muted")}>{t.muted ? <I.mute size={13} /> : <I.volume size={13} />}</button>
        ) : null}
        {family(t.kind) !== "audio" && (
          <button className={`mini ${t.hidden ? "on" : ""}`} aria-label={t.hidden ? tr("editor.timeline.show") : tr("editor.timeline.hide")} onClick={() => void toggle("hidden")}>{t.hidden ? <I.eyeOff size={13} /> : <I.eye size={13} />}</button>
        )}
        {t.locked && <button className="mini on" aria-label={tr("editor.timeline.unlock")} onClick={() => void toggle("locked")}><I.lock size={13} /></button>}
        <button className="mini tl-more" aria-label={tr("editor.timeline.moreFor", { label })} aria-haspopup="menu"
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }); }}><I.more size={13} /></button>
      </span>
      {(menu || volumeAt) && (
        // the menus are children of the head: keep their clicks from starting a track drag or a rename
        <span onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
          {menu && <ContextMenu x={menu.x} y={menu.y} items={items()} onClose={() => setMenu(null)} />}
          {volumeAt && <TrackVolume track={t} label={label} at={volumeAt} onClose={() => setVolumeAt(null)} />}
        </span>
      )}
    </div>
  );
}

/** Inline name editor: Enter or leaving the field keeps it, Esc cancels, an empty name goes back to the default. */
function Rename({ track: t, onDone }: { track: Track; onDone: () => void }) {
  const edit = useEditor((s) => s.edit);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    const name = (ref.current?.value ?? "").trim().slice(0, 40) || kindLabel(t.kind);
    if (keep && name !== t.name) void edit([{ type: "updateTrack", trackId: t.id, patch: { name } }], tr("editor.timeline.undo.renameTrack", { name }));
    onDone();
  };
  return (
    <input ref={ref} className="tl-rename" defaultValue={t.name} aria-label={tr("editor.timeline.trackName")} maxLength={40}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); }}
      onBlur={() => finish(true)} />
  );
}

/** Volume of the whole track (0–200%): heard at once while dragging, one undo step when let go. */
function TrackVolume({ track: t, label, at, onClose }: { track: Track; label: string; at: { x: number; y: number }; onClose: () => void }) {
  const edit = useEditor((s) => s.edit);
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef(trackVolume(t));
  const [value, setValue] = useState(trackVolume(t));
  const [pos, setPos] = useState(at);

  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ x: Math.max(8, Math.min(at.x, innerWidth - r.width - 8)), y: Math.max(8, Math.min(at.y, innerHeight - r.height - 8)) });
    ref.current?.querySelector("input")?.focus();
  }, [at]);

  const show = (v: number) => {
    setValue(v);
    const p = useEditor.getState().project!;
    useEditor.setState({ project: { ...p, tracks: p.tracks.map((x) => (x.id === t.id ? { ...x, volume: v } : x)) } });
  };
  const latest = useRef(value);
  latest.current = value;
  const commit = (v = latest.current) => {
    if (Math.abs(v - start.current) < 1e-6) return;
    start.current = v;
    void edit([{ type: "updateTrack", trackId: t.id, patch: { volume: v } }], tr("editor.timeline.undo.volume", { name: label, value: pct(v) }));
  };
  // closed (Esc, a click elsewhere) before the change was kept: keep it now, so the view and the project agree
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => () => commitRef.current(), []);

  useEffect(() => {
    const outside = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    addEventListener("mousedown", outside);
    addEventListener("keydown", key, true);
    return () => { removeEventListener("mousedown", outside); removeEventListener("keydown", key, true); };
  }, [onClose]);

  return (
    <div className="ctx-menu tl-vol" ref={ref} role="dialog" aria-label={tr("editor.timeline.volumeOf", { label })} style={{ left: pos.x, top: pos.y }}
      onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      <div className="tl-vol-head"><span>{tr("editor.timeline.volumeHead", { label })}</span><b>{pct(value)}</b></div>
      <input type="range" min={0} max={2} step={0.05} value={value} aria-label={tr("editor.timeline.trackVolume")}
        onChange={(e) => show(Number(e.target.value))} onPointerUp={() => commit()} onKeyUp={() => commit()} onBlur={() => commit()} />
      <div className="tl-vol-foot">
        <span>{tr("editor.timeline.volumeNote")}</span>
        <button className="btn sm ghost" disabled={value === 1} onClick={() => { show(1); commit(1); }}>{tr("editor.timeline.volumeReset")}</button>
      </div>
    </div>
  );
}
