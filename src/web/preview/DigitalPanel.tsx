import { useState, type ReactNode } from "react";
import { clipEnd, projectDuration } from "../../core/model.ts";
import { I } from "../components/icons.tsx";
import { talkRow } from "../generate/tasks.ts";
import { api } from "../lib/api.ts";
import { tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { SpeakerOptions, useRestingPlayhead } from "./InsertMenu.tsx";
import { openTalking, useTalkTask } from "./talkTask.ts";
import { V } from "./vicons.tsx";
import { visualsApi, type AvatarOpts, type WindowOpts } from "./visualsApi.ts";
import { t as tr } from "../../core/i18n/index.ts";

/**
 * The 数字人 page of the left panel. Above, the free things: the speaker in the picture shrunk into a corner, or a still
 * photo there. Below, 让照片说话, which costs credits and takes minutes, so it opens its task on the 「AI 生成」 dock.
 * Each row shows what it does and its button; its settings are behind its ⋯ (只露常用项).
 */

type Corner = "tl" | "tr" | "bl" | "br";
const CORNER_NAME: Record<Corner, () => string> = {
  tl: () => tr("editor.talk.corner.tl"), tr: () => tr("editor.talk.corner.tr"), bl: () => tr("editor.talk.corner.bl"), br: () => tr("editor.talk.corner.br"),
};

function Row({ title, sub, action, children }: { title: string; sub: string; action: ReactNode; children: ReactNode }) {
  const [more, setMore] = useState(false);
  return (
    <>
      <div className="vz-entry">
        <span className="vz-entry-text"><b>{title}</b><small>{sub}</small></span>
        <button type="button" className="icon-btn ghost" aria-label={tr("editor.talk.moreOptionsOf", { title })} aria-expanded={more} title={tr("editor.talk.moreOptions")} onClick={() => setMore(!more)}><I.more size={14} /></button>
        {action}
      </div>
      {more && <div className="vz-entry-more">{children}</div>}
    </>
  );
}

function VideoSpeaker({ projectId, at }: { projectId: string; at: number }) {
  const project = useEditor((s) => s.project)!;
  const toast = useEditor((s) => s.toast);
  const [win, setWin] = useState<WindowOpts>({ corner: "tr", shape: "circle", size: 0.3 });
  const [seconds, setSeconds] = useState(5);
  const [busy, setBusy] = useState(false);
  const total = projectDuration(project);
  const onMain = project.tracks.find((t) => t.kind === "video")?.clips.some((c) => c.start <= at && clipEnd(c) > at);
  const run = async () => {
    setBusy(true);
    try {
      await visualsApi.speakerWindow(projectId, { ...win, start: Math.round(at), end: Math.round(Math.min(total, at + seconds * 1e6)) });
      toast({ tone: "ok", text: tr("editor.talk.speakerDone") });
    } catch (e) { toast({ tone: "error", text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); }
  };
  return (
    <Row title={tr("editor.talk.speaker")} sub={onMain ? tr("editor.talk.speakerSub", { time: tc(at), seconds }) : tr("editor.talk.speakerNoMain")}
      action={<button type="button" className="btn sm" disabled={!onMain || busy} onClick={() => void run()}>{busy ? tr("editor.talk.working") : tr("editor.talk.shrink")}</button>}>
      <SpeakerOptions value={win} onChange={setWin} />
      <label className="vz-field" title={tr("editor.talk.durationTip")}><span>{tr("editor.talk.duration")}</span><input type="range" min={1} max={30} step={0.5} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} /><b>{seconds}s</b></label>
    </Row>
  );
}

function PhotoAvatar({ projectId }: { projectId: string }) {
  const assets = useEditor((s) => s.project!.assets);
  const toast = useEditor((s) => s.toast);
  const images = assets.filter((a) => a.kind === "image" && a.role !== "graphic");
  const [photo, setPhoto] = useState<{ assetId: string } | null>(images[0] ? { assetId: images[0].id } : null);
  const [opts, setOpts] = useState<AvatarOpts>({ corner: "auto", size: 0.24, ring: true });
  const [busy, setBusy] = useState(false);
  const name = assets.find((a) => a.id === photo?.assetId)?.name;
  const choose = async () => {
    try {
      const r = await api.pick("files", tr("editor.talk.pickPhotoPrompt"));
      if (r.paths[0]) setPhoto(await visualsApi.photo(projectId, r.paths[0]));
    } catch (e) { toast({ tone: "error", text: e instanceof Error ? e.message : String(e) }); }
  };
  const run = async () => {
    if (!photo) return;
    setBusy(true);
    try {
      const r = await visualsApi.avatar(projectId, photo, opts);
      toast({ tone: "ok", text: tr("editor.talk.photoPlaced", { corner: CORNER_NAME[r.corner as Corner]?.() ?? "", speaking: r.speaking }) });
    } catch (e) { toast({ tone: "error", text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); }
  };
  return (
    <Row title={tr("editor.talk.usePhoto")} sub={name ? tr("editor.talk.usePhotoSub", { name }) : tr("editor.talk.usePhotoSubNone")}
      action={photo
        ? <button type="button" className="btn sm" disabled={busy} onClick={() => void run()}>{busy ? tr("editor.talk.generating") : tr("editor.talk.addPhoto")}</button>
        : <button type="button" className="btn sm" onClick={() => void choose()}>{tr("editor.talk.choosePhoto")}</button>}>
      <div className="vz-photo-row">
        <button type="button" className="btn sm" onClick={() => void choose()} title={tr("editor.talk.choosePhotoTip")}>{photo ? tr("editor.talk.otherOne") : tr("editor.talk.pickOne")}</button>
        {images.length > 0 && (
          <select value={photo?.assetId ?? ""} onChange={(e) => e.target.value && setPhoto({ assetId: e.target.value })} title={tr("editor.talk.projectImages")}>
            <option value="">{tr("editor.talk.projectImagesOpt")}</option>
            {images.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        )}
      </div>
      <div className="vz-corners" role="radiogroup" aria-label={tr("editor.talk.photoPosition")}>
        <button role="radio" aria-checked={opts.corner === "auto"} className={`vz-auto ${opts.corner === "auto" ? "on" : ""}`} title={tr("editor.talk.cornerAutoTip")} onClick={() => setOpts({ ...opts, corner: "auto" })}>{tr("editor.talk.cornerAuto")}</button>
        {(["tl", "tr", "bl", "br"] as const).map((c) => (
          <button key={c} role="radio" aria-checked={opts.corner === c} className={opts.corner === c ? "on" : ""} title={tr("editor.talk.cornerTip", { corner: CORNER_NAME[c]() })} onClick={() => setOpts({ ...opts, corner: c })}><V.corner corner={c} size={22} /></button>
        ))}
      </div>
      <label className="vz-field" title={tr("editor.talk.sizeTip")}><span>{tr("editor.talk.size")}</span><input type="range" min={0.14} max={0.4} step={0.01} value={opts.size ?? 0.24} onChange={(e) => setOpts({ ...opts, size: Number(e.target.value) })} /></label>
      <label className="vz-check" title={tr("editor.talk.ringTip")}><input type="checkbox" checked={opts.ring !== false} onChange={(e) => setOpts({ ...opts, ring: e.target.checked })} />{tr("editor.talk.ring")}</label>
    </Row>
  );
}

export function DigitalPanel() {
  const projectId = useEditor((s) => s.project!.id);
  const at = useRestingPlayhead();
  const { task, job } = useTalkTask(projectId);
  const row = task && task.status !== "done" ? talkRow(task, job) : null;
  return (
    <div className="vz-panel">
      <p className="vz-sub">{tr("editor.talk.speakerWindows")}</p>
      <VideoSpeaker projectId={projectId} at={at} />
      <PhotoAvatar projectId={projectId} />
      <hr className="vz-cut" />
      <button type="button" className="vz-entry" title={tr("editor.talk.entryTip")} onClick={() => void openTalking(projectId)}>
        <span className="vz-entry-text"><b>{tr("editor.talk.title")}</b><small>做成在讲话的视频，要花钱</small></span>
        {row ? <span className={`gen-task-state ${row.tone}`}>{row.state}</span> : <i aria-hidden="true">›</i>}
      </button>
    </div>
  );
}
