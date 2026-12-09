import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { clipEnd, type Asset } from "../../core/model.ts";
import { TRANSCRIBE_KIND, transcriptState } from "../../core/transcript-state.ts";
import type { OpInput } from "../../core/ops.ts";
import { ContextMenu } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { AudioRow, VideoPopover, VideoThumb } from "../components/MediaPreview.tsx";
import { State } from "../components/States.tsx";
import { api, mediaUrl } from "../lib/api.ts";
import { dur, errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { openTalking } from "../preview/talkTask.ts";
import type { TaskView } from "../ui/tasks.ts";
import { useJobs } from "../ui/useJobs.ts";
import { t as tr } from "../../core/i18n/index.ts";

export const ASSET_MIME = "application/x-aicut-asset";

type Filter = "all" | "video" | "image" | "audio";

const roleName = (role: Asset["role"]): string => tr(`editor.media.role.${role}`);
const FILTER_TIP = (f: Filter, n: number): string => tr(`editor.media.filterTip.${f}`, { n });

/** Ops to place an asset sensibly: footage appends to the main track, images overlay at the playhead, audio by role. */
export function placeAssetOps(asset: Asset, at: number, trackId?: string): OpInput[] {
  const p = useEditor.getState().project!;
  if (trackId) return [{ type: "addClip", trackId, clip: { assetId: asset.id, start: at, duration: asset.kind === "image" ? 3_000_000 : asset.duration } }];
  if (asset.kind === "video") {
    const main = p.tracks.find((t) => t.kind === "video");
    const end = main?.clips.length ? Math.max(...main.clips.map(clipEnd)) : 0;
    return [{ type: "addClip", trackKind: "video", clip: { assetId: asset.id, start: end, duration: asset.duration } }];
  }
  if (asset.kind === "image") return [{ type: "addClip", trackKind: "overlay", clip: { assetId: asset.id, start: at, duration: 3_000_000 } }];
  const kind = asset.role === "music" ? "music" : asset.role === "sfx" ? "sfx" : "voice";
  return [{ type: "addClip", trackKind: kind, clip: { assetId: asset.id, start: at, duration: asset.duration, volume: kind === "music" ? 0.6 : 1 } }];
}

export function MediaPanel() {
  const project = useEditor((s) => s.project)!;
  const playhead = useEditor((s) => s.playhead);
  const edit = useEditor((s) => s.edit);
  const toast = useEditor((s) => s.toast);
  const jobs = useEditor((s) => s.jobs);
  const [filter, setFilter] = useState<Filter>("all");
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState<Asset | null>(null);
  // a picture's menu (right-click or ⋯)
  const [menu, setMenu] = useState<{ x: number; y: number; asset: Asset } | null>(null);
  // 「在素材里看」 (src/web/generate/locate.ts): these are shown, scrolled to and lit up for a moment
  const [lit, setLit] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const reveal = (e: Event) => {
      const ids = (e as CustomEvent<{ assetIds?: string[] }>).detail?.assetIds ?? [];
      if (!ids.length) return;
      e.preventDefault();
      setFilter("all");
      setLit(new Set(ids));
    };
    addEventListener("aicut:reveal-asset", reveal);
    return () => removeEventListener("aicut:reveal-asset", reveal);
  }, []);
  useEffect(() => {
    if (!lit.size) return;
    const frame = requestAnimationFrame(() => document.querySelector(".media .reveal")?.scrollIntoView({ block: "center", behavior: "smooth" }));
    const off = setTimeout(() => setLit(new Set()), 2000);
    return () => { cancelAnimationFrame(frame); clearTimeout(off); };
  }, [lit]);
  // processed copies (voice / background / slow motion) are not listed: their original stands for them
  const copyOf = new Map(project.assets.flatMap((a) => (a.derivedFrom ? [[a.id, a.derivedFrom.assetId] as const] : [])));
  const inUse = project.tracks.flatMap((t) => t.clips.flatMap((c) => (c.assetId ? [c.assetId] : [])));
  const used = new Set(inUse.map((id) => copyOf.get(id) ?? id));
  const enhanced = new Set(inUse.flatMap((id) => (copyOf.has(id) ? [copyOf.get(id)!] : [])));
  const originals = project.assets.filter((a) => !a.derivedFrom);
  const list = originals.filter((a) => filter === "all" || a.kind === filter);
  const visuals = list.filter((a) => a.kind !== "audio");
  const sounds = list.filter((a) => a.kind === "audio");
  const transcribing = Object.values(jobs).some((j) => j.kind === "transcribe" && j.status === "running");
  // the project's recognition tasks: an asset cut off by a restart says so and retries that task (src/core/transcript-state.ts)
  const recognition = useJobs(project.id, { kinds: [TRANSCRIBE_KIND] });
  const count = (f: Filter) => originals.filter((a) => f === "all" || a.kind === f).length;

  const importFiles = async (kind: "files" | "folder") => {
    setBusy(true);
    try {
      const r = await api.pick(kind, tr("editor.media.importPick"));
      if (!r.paths.length) return;
      const res = await api.importMedia(project.id, r.paths, !project.tracks.some((t) => t.clips.length));
      toast({ tone: "ok", text: res.assets.length ? tr(res.jobId ? "editor.media.importedRecognizing" : "editor.media.imported", { n: res.assets.length }) : tr("editor.media.alreadyIn") });
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  };
  const add = (a: Asset) => void edit(placeAssetOps(a, playhead), tr("editor.media.addUndo", { name: a.name }));
  const isPhoto = (a: Asset) => a.kind === "image" && a.role !== "graphic";

  return (
    <div className="media">
      <div className="panel-bar">
        <button className="btn sm primary" disabled={busy} onClick={() => void importFiles("files")} title={tr("editor.media.importTip")}><I.plus size={14} />{tr("editor.media.importFiles")}</button>
        <button className="btn sm ghost" disabled={busy} onClick={() => void importFiles("folder")} title={tr("editor.media.importFolderTip")}><I.folder size={14} />{tr("editor.media.folder")}</button>
        <span className="spacer" />
        <div className="seg sm" role="radiogroup" aria-label={tr("editor.media.filterAria")}>
          {(["all", "video", "image", "audio"] as const).map((f) => (
            <button key={f} role="radio" aria-checked={filter === f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)} title={FILTER_TIP(f, count(f))}>{tr(`editor.media.filter.${f}`)}</button>
          ))}
        </div>
      </div>
      {list.length === 0 ? (
        project.assets.length === 0
          ? <State tone="drop" icon={<I.film size={22} />} title={tr("editor.media.dropTitle")} actions={<button className="btn sm" onClick={() => void importFiles("files")}><I.plus size={13} />{tr("editor.media.dropPick")}</button>}>{tr("editor.media.dropBody")}</State>
          : <State icon={<I.search size={20} />} title={tr(`editor.media.none.${filter}`)} actions={<button className="btn sm ghost" onClick={() => setFilter("all")}>{tr("editor.media.showAll")}</button>}>{tr("editor.media.noneHint")}</State>
      ) : (
        <div className="media-scroll">
          {visuals.length > 0 && (
            <ul className="asset-grid">
              {visuals.map((a) => (
                <li key={a.id} className={`asset ${used.has(a.id) ? "used" : ""} ${lit.has(a.id) ? "reveal" : ""}`} draggable onDragStart={(e) => { e.dataTransfer.setData(ASSET_MIME, a.id); e.dataTransfer.effectAllowed = "copy"; }}
                  onContextMenu={isPhoto(a) ? (e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, asset: a }); } : undefined}>
                  <div className="asset-thumb">
                    {a.kind === "video" ? (
                      <VideoThumb poster={mediaUrl(project.id, a.id, "poster.jpg")} strip={mediaUrl(project.id, a.id, "strip.jpg")} duration={a.duration} aspect={a.width && a.height ? a.width / a.height : 16 / 9} title={a.name} live={a.role === "graphic" ? mediaUrl(project.id, a.id) : undefined} onPlay={() => setPlaying(a)}>
                        <span className="thumb-dur">{dur(a.duration)}</span>
                      </VideoThumb>
                    ) : (
                      <button className="asset-img" onClick={() => setPlaying(a)} title={tr("editor.media.viewLarge", { name: a.name })}><img src={mediaUrl(project.id, a.id, "poster.jpg")} alt="" loading="lazy" draggable={false} /></button>
                    )}
                    {used.has(a.id) && <span className="asset-used" title={tr("editor.media.onTimelineTip")}>●</span>}
                    <button className="asset-add" aria-label={tr("editor.media.addAria", { name: a.name })} title={a.kind === "video" ? tr("editor.media.addVideoTip") : tr("editor.media.addImageTip")} onClick={(e) => { e.stopPropagation(); add(a); }}><I.plus size={14} /></button>
                    {isPhoto(a) && <button className="asset-more" aria-label={tr("editor.media.moreAria", { name: a.name })} title={tr("editor.media.moreTip")} onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4, asset: a }); }}><I.more size={14} /></button>}
                  </div>
                  <div className="asset-name" title={tr("editor.media.assetTip", { name: a.name, path: a.path })}>{a.name}</div>
                  <div className="asset-meta">
                    {a.role === "graphic" ? <span className="chip ai">{tr("editor.media.aiGraphic")}</span> : <TranscriptChip asset={a} tasks={recognition.list} busy={transcribing || recognition.busy(TRANSCRIBE_KIND)}
                      onRecognize={() => void api.transcribe(project.id, [a.id]).catch((e: unknown) => toast({ tone: "error", text: errText(e) }))}
                      onRetry={(id) => void recognition.retry(id).catch((e: unknown) => toast({ tone: "error", text: errText(e) }))} />}
                    {enhanced.has(a.id) && <span className="chip ai" title={tr("editor.media.enhancedTip")}>{tr("editor.media.enhanced")}</span>}
                    {a.width ? <span className="muted small">{a.width}×{a.height}</span> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {sounds.length > 0 && (
            <section className="media-sounds">
              <h4>{tr("editor.media.filter.audio")} <span className="muted small">{sounds.length}</span></h4>
              {sounds.map((a) => (
                <AudioRow key={a.id} id={`asset:${a.id}`} url={mediaUrl(project.id, a.id)} name={a.name} duration={a.duration} className={lit.has(a.id) ? "reveal" : undefined}
                  peaks={{ kind: "asset", projectId: project.id, assetId: a.id }}
                  badge={a.code ? <em className="chip ai">{tr("editor.media.aiGenerated")}</em> : undefined}
                  meta={[roleName(a.role), ...(used.has(a.id) ? [tr("editor.media.onTimelineTip")] : [])].join(" · ")}
                  actions={<button className="icon-btn" aria-label={tr("editor.media.addAria", { name: a.name })} title={a.role === "music" ? tr("editor.media.addMusicTip") : tr("editor.media.addAtPlayheadTip")} onClick={() => add(a)}><I.plus size={14} /></button>} />
              ))}
            </section>
          )}
        </div>
      )}
      {menu && createPortal(<ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
        { label: tr("editor.media.talkPhoto"), icon: <I.sparkle size={14} />, onSelect: () => void openTalking(project.id, { photo: { assetId: menu.asset.id } }) },
        { label: tr("editor.media.addToTimeline"), icon: <I.plus size={14} />, onSelect: () => add(menu.asset) },
      ]} />, document.body)}
      {playing && (
        <VideoPopover src={mediaUrl(project.id, playing.id)} image={playing.kind === "image"} poster={mediaUrl(project.id, playing.id, "poster.jpg")} title={playing.name}
          meta={[playing.width ? `${playing.width}×${playing.height}` : "", playing.kind === "video" ? dur(playing.duration) : "", used.has(playing.id) ? tr("editor.media.onTimelineTip") : ""].filter(Boolean).join(" · ")}
          actions={<button className="btn sm" onClick={() => { add(playing); setPlaying(null); }}><I.plus size={13} />{tr("editor.media.addToTimeline")}</button>}
          onClose={() => setPlaying(null)} />
      )}
    </div>
  );
}

interface TranscriptChipProps {
  asset: Asset;
  /** the project's recognition tasks (GET /api/tasks?topic=<project>) */
  tasks: readonly TaskView[];
  /** a recognition is running somewhere in the project */
  busy: boolean;
  onRecognize(): void;
  /** retry the recognition that was cut off (it recognizes only the files it had not finished) */
  onRetry(taskId: string): void;
}

/** an asset's recognition, one chip: done, being recognized, cut off by a restart, failed, not yet; nothing when there is no speech */
function TranscriptChip({ asset, tasks, busy, onRecognize, onRetry }: TranscriptChipProps) {
  const state = transcriptState(asset, tasks);
  if (state === "none") return null;
  if (state === "done") return <span className="chip ok" title={tr("editor.media.recognizedTip")}>{tr("editor.media.recognized")}</span>;
  if (state === "interrupted") {
    const cut = tasks.filter((t) => t.kind === TRANSCRIBE_KIND && t.status === "interrupted" && t.parts?.some((p) => p.id === asset.id)).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
    return <button className="chip warn" disabled={busy || !cut} onClick={() => cut && onRetry(cut.id)} title={tr("editor.media.interruptedTip")}>{tr("editor.media.interrupted")}</button>;
  }
  if (state === "failed") return <button className="chip warn" disabled={busy} onClick={onRecognize} title={tr("editor.media.retryRecognizeTip")}>{tr("editor.media.retryRecognize")}</button>;
  const running = state === "running" || busy;
  return <button className="chip link" disabled={running} onClick={onRecognize} title={tr("editor.media.recognizeTip")}>{running ? tr("editor.media.recognizing") : tr("editor.media.recognize")}</button>;
}
