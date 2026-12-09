import { useEffect, useRef, useState } from "react";
import { PRODUCT } from "../../core/product.ts";
import type { TalkTask } from "../../core/visuals/talking.ts";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { showOnTimeline } from "../generate/locate.ts";
import { Chev, fmt } from "../generate/parts.tsx";
import { talkRow } from "../generate/tasks.ts";
import { api, mediaUrl, type Job } from "../lib/api.ts";
import { tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { cancelTalk, chooseTalk, focusDone, foldTalk, inWindow, openTalking, refreshTalk, useTalkTask, type TalkFocus } from "./talkTask.ts";
import { VisualsError, visualsApi, type TalkEstimate, type TalkModel } from "./visualsApi.ts";
import { cost } from "../keys/cost.ts";
import { Cost } from "../keys/Cost.tsx";
import { t, tIn } from "../../core/i18n/index.ts";

/**
 * 让照片说话, as a task on the 「AI 生成」 dock: the photo lip-synced to the speech by a model on 平台 (万相数字人,
 * HeyGen …), which holds those services' accounts. The user picks the model and resolution here, sees what will be sent
 * and what it costs in credits, and it only runs after they agree to send this photo and voice. The original voice
 * keeps playing. The choices stay with the task (the AI may fill them in), so closing this loses nothing; the agreement
 * is never kept: it belongs to this panel, and closing it takes the tick away.
 */

const prices = (m: TalkModel) => Object.entries(m.perSecond).map(([r, c]) => `${r} 每秒 ${cost(c)}`).join("，");
const modelTip = (m: TalkModel) => `${m.name}：${m.vendor ? `${m.vendor}，` : ""}${m.crossBorder ? "境外服务，照片和声音会出境" : "国内服务"}；一段最长 ${m.maxSeconds} 秒，更长的自动分段${prices(m) ? `；${prices(m)}` : ""}`;
const minutes = (s?: number) => (s ? `每段大约要 ${Math.max(1, Math.round(s / 60))} 分钟` : "要几分钟");

function Options({ task, est, chosen, modelRef, lit }: { task: TalkTask; est: TalkEstimate; chosen?: TalkModel; modelRef: React.Ref<HTMLDivElement>; lit: boolean }) {
  const pick = (c: Parameters<typeof chooseTalk>[1]) => chooseTalk(task.projectId, c);
  const part = typeof task.scope === "object" ? task.scope : null;
  return (
    <>
      {est.models.length > 1 && (
        <div ref={modelRef} className={`vz-seg ${lit ? "vz-talk-lit" : ""}`} role="radiogroup" aria-label={t("editor.talk.modelGroup")}>
          {est.models.map((m) => <button key={m.key} role="radio" aria-checked={est.model === m.key} className={est.model === m.key ? "on" : ""} title={modelTip(m)} onClick={() => pick({ model: m.key, resolution: null })}>{m.name}{m.crossBorder && <em> · {t("editor.talk.overseas")}</em>}</button>)}
        </div>
      )}
      <div className="vz-talk-opts">
        <div className="vz-seg" role="radiogroup" aria-label={t("editor.talk.scopeGroup")}>
          {part && <button role="radio" aria-checked className="on" title={t("editor.talk.scopePartTip", { start: tc(part.start), end: tc(part.end) })}>{t("editor.talk.scopePart")}</button>}
          <button role="radio" aria-checked={task.scope === "first"} className={task.scope === "first" ? "on" : ""} title={t("editor.talk.scopeFirstTip")} onClick={() => pick({ scope: "first" })}>{t("editor.talk.scopeFirst")}</button>
          <button role="radio" aria-checked={task.scope === "all"} className={task.scope === "all" ? "on" : ""} title={t("editor.talk.scopeAllTip")} onClick={() => pick({ scope: "all" })}>{t("editor.talk.scopeAll")}</button>
        </div>
        <div className="vz-seg" role="radiogroup" aria-label={t("editor.talk.modeGroup")}>
          <button role="radio" aria-checked={task.mode === "corner"} className={task.mode === "corner" ? "on" : ""} title={t("editor.talk.modeCornerTip")} onClick={() => pick({ mode: "corner" })}>{t("editor.talk.modeCorner")}</button>
          <button role="radio" aria-checked={task.mode === "full"} className={task.mode === "full" ? "on" : ""} title={t("editor.talk.modeFullTip")} onClick={() => pick({ mode: "full" })}>{t("editor.talk.modeFull")}</button>
        </div>
        {chosen && chosen.resolutions.length > 1 && (
          <div className="vz-seg" role="radiogroup" aria-label={t("editor.talk.resolutionGroup")}>
            {chosen.resolutions.map((r) => <button key={r} role="radio" aria-checked={est.resolution === r} className={est.resolution === r ? "on" : ""} title={`${r}${chosen.perSecond[r] !== undefined ? `：每秒 ${cost(chosen.perSecond[r]!)}` : ""}${r === chosen.resolutions[0] ? "，小圆窗够用" : "，全屏时用"}`} onClick={() => pick({ resolution: r })}>{r}</button>)}
          </div>
        )}
      </div>
    </>
  );
}

/** 换照片: the project's pictures, or one from this Mac (it joins the project, so it can be shown before it is sent). */
function usePhotoMenu(projectId: string, current: string | undefined) {
  const assets = useEditor((s) => s.project?.assets);
  const images = (assets ?? []).filter((a) => a.kind === "image" && a.role !== "graphic");
  const toast = useEditor((s) => s.toast);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const fromMac = async () => {
    try {
      const r = await api.pick("files", t("editor.talk.pickPhotoPrompt"));
      if (r.paths[0]) chooseTalk(projectId, { photo: await visualsApi.photo(projectId, r.paths[0]) });
    } catch (e) { toast({ tone: "error", text: e instanceof Error ? e.message : String(e) }); }
  };
  const items: MenuEntry[] = [
    ...images.map((a) => ({ label: a.id === current ? `${a.name} ✓` : a.name, icon: <img className="vz-talk-menu-img" src={mediaUrl(projectId, a.id, "poster.jpg")} alt="" />, disabled: a.id === current, onSelect: () => chooseTalk(projectId, { photo: { assetId: a.id } }) })),
    ...(images.length ? ["divider" as const] : []),
    { label: t("editor.talk.fromMac"), icon: <I.folder size={14} />, onSelect: () => void fromMac() },
  ];
  return { menu: at && <ContextMenu x={at.x} y={at.y} items={items} onClose={() => setAt(null)} />, openAt: (el: HTMLElement | null) => { const r = el?.getBoundingClientRect(); if (r) setAt({ x: r.left, y: r.bottom + 4 }); } };
}

function Form({ task, focus, onLeave }: { task: TalkTask; focus: TalkFocus | null; onLeave: () => void }) {
  const projectId = task.projectId;
  const toast = useEditor((s) => s.toast);
  const version = useEditor((s) => s.project?.version);
  const [est, setEst] = useState<TalkEstimate | null>(null);
  const [consent, setConsent] = useState(false);
  const [starting, setStarting] = useState(false);
  // It spends credits, so only the app window may start it (src/server/window-gate.ts). A page elsewhere — Codex's
  // browser, a plain tab — shows the cost and says where to confirm; so does a window whose server holds no secret.
  const [elsewhere, setElsewhere] = useState(() => !inWindow());
  // the photo whose picture would not load (moved or deleted): nobody agrees to send a photo they cannot see
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const photo = task.photo;
  const broken = Boolean(photo) && photo?.assetId === unreadable;
  const scopeKey = JSON.stringify(task.scope);
  const photoBtn = useRef<HTMLButtonElement>(null);
  const modelRef = useRef<HTMLDivElement>(null);
  const [lit, setLit] = useState(false);
  const photos = usePhotoMenu(projectId, photo?.assetId);

  useEffect(() => {
    let live = true;
    setEst(null);
    visualsApi.talkEstimate(projectId, { model: task.model, resolution: task.resolution, scope: task.scope })
      .then((r) => { if (live) setEst(r); })
      .catch((e: unknown) => { if (live) setEst({ platform: "error", message: e instanceof Error ? e.message : String(e), models: [], pieces: 0, seconds: 0, photo: false }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, task.model, task.resolution, scopeKey, version]);
  const ok = est?.platform === "ok";
  useEffect(() => { setConsent(false); }, [est?.model, photo?.assetId, scopeKey]);
  // came from 换照片 / 换模型: the control the person asked for
  useEffect(() => {
    if (!focus || !ok) return;
    focusDone(projectId);
    if (focus === "photo") { photos.openAt(photoBtn.current); return; }
    modelRef.current?.scrollIntoView({ block: "nearest" });
    setLit(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, ok]);
  useEffect(() => {
    if (!lit) return;
    const off = setTimeout(() => setLit(false), 1600);
    return () => clearTimeout(off);
  }, [lit]);

  const chosen = est?.models.find((m) => m.key === est.model);
  const vendor = chosen?.vendor ?? chosen?.name ?? t("editor.talk.vendorFallback");
  // a Latin name keeps a space from the Chinese around it
  const spaced = /^[A-Za-z]/.test(vendor) ? ` ${vendor} ` : vendor;
  const run = async () => {
    if (!consent || !est?.model) return;
    setStarting(true);
    try {
      await visualsApi.talking(projectId, { model: est.model, resolution: est.resolution, ...(photo ? { photo } : {}), scope: task.scope, mode: task.mode, consent: true });
    } catch (e) {
      if (e instanceof VisualsError && e.code === "window_only") setElsewhere(true);
      else if (e instanceof VisualsError && e.code === "talk_running") toast({ tone: "info", text: e.message });
      else toast({ tone: "error", text: e instanceof Error ? e.message : String(e) });
      void refreshTalk(projectId);
    } finally { setStarting(false); }
  };
  const canRun = Boolean(ok && est && (photo || est.photo) && est.pieces > 0 && est.credits !== undefined && !est.blocked && consent && !starting && !elsewhere && !broken);

  return (
    <>
      <div className="gen-dock-body">
        <section className="vz-talk">
          {task.status === "failed" && task.error && <p className="vz-note err" role="alert">{task.error}</p>}
          {est && !ok && <p className={`vz-note${est.platform === "off" ? "" : " err"}`}>{est.message}</p>}
          {!est && <p className="vz-note">正在算价格…</p>}
          {ok && <Options task={task} est={est} chosen={chosen} modelRef={modelRef} lit={lit} />}
          <div className="vz-talk-send">
            {photo && !broken
              ? <img src={mediaUrl(projectId, photo.assetId, "poster.jpg")} alt={t("editor.talk.photoAlt")} width={72} height={72} draggable={false} onError={() => setUnreadable(photo.assetId)} />
              : <span className="vz-talk-nophoto" aria-hidden="true"><I.image size={22} /></span>}
            <div className="vz-talk-cost">
              {ok
                ? <span>{est.pieces ? <>会发送{photo && !broken && "这张照片和"} <b>{est.pieces}</b> 段、共 <b>{est.seconds}</b> 秒的声音，<Cost units={est.credits ?? null} approx /></> : t("editor.talk.noSpeech")}</span>
                : <span>{photo && !broken ? t("editor.talk.thisPhoto") : t("editor.talk.noPhoto")}</span>}
              {ok && <small>{chosen?.name ?? "照片说话"}，按秒计价，完成才扣费，失败不扣；同样的照片和声音再次生成不再扣费；{minutes(est.typicalSeconds)}</small>}
              <button ref={photoBtn} type="button" className="chip link" onClick={(e) => photos.openAt(e.currentTarget)}>{photo ? t("editor.talk.changePhoto") : t("editor.talk.pickPhoto")}</button>
            </div>
          </div>
          {ok && est.crossBorder && <p className="vz-note">{t("editor.talk.overseasNote", { vendor: spaced.trimStart() })}</p>}
          {ok && est.blocked && <p className="vz-note err">{est.blocked}</p>}
          {est && !photo && !est.photo && <p className="vz-note err">{t("editor.talk.needPhoto")}</p>}
          {ok && broken && <p className="vz-note err" role="alert">{t("editor.talk.photoUnreadable")}</p>}
          {ok && !elsewhere && !broken && (
            <label className="vz-check vz-talk-consent">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              <span>照片里是我本人（或已获本人同意），同意把这张照片和这{task.scope === "all" ? "些" : "一段"}声音经{PRODUCT.platform.nameZh}发给{spaced}生成视频。</span>
            </label>
          )}
        </section>
      </div>
      <footer className="vz-talk-foot">
        {elsewhere && (
          <span className="vz-talk-window" role="status">
            <b>{tIn("zh", "common.payInWindow")}</b>
            <small>花钱的生成只能在应用窗口里点，免得 AI 自己替你确认</small>
          </span>
        )}
        <button type="button" className="btn ghost" title={t("editor.talk.cancelTaskTip")} onClick={() => { onLeave(); void cancelTalk(projectId, task.id); }}>{t("editor.talk.cancelTask")}</button>
        {!elsewhere && <button type="button" className="btn primary" disabled={!canRun} onClick={() => void run()} title={consent ? "开始生成：发送照片和声音，生成说话视频" : "先勾选同意"}>{starting ? "提交中…" : "生成说话视频"}</button>}
      </footer>
      {photos.menu}
    </>
  );
}

/** A run going on, in this window or another: it goes on whether this panel stays open or not. */
function Running({ task, job }: { task: TalkTask; job: Job | null }) {
  const pct = Math.round((job?.progress ?? 0) * 100);
  return (
    <div className="gen-dock-body">
      <section className="vz-talk">
        <div className="vz-talk-send">
          {task.photo && <img src={mediaUrl(task.projectId, task.photo.assetId, "poster.jpg")} alt="" width={72} height={72} draggable={false} />}
          <p className="vz-talk-cost"><span>{job?.message ?? t("editor.talk.generating")}</span><small>{t("editor.talk.runningNote")}</small></p>
        </div>
        <span className="gen-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${Math.max(2, pct)}%` }} /></span>
      </section>
    </div>
  );
}

function Done({ task, onLeave }: { task: TalkTask; onLeave: () => void }) {
  const r = task.result;
  return (
    <>
      <div className="gen-dock-body">
        <section className="vz-talk">
          <div className="vz-talk-send">
            {task.photo && <img src={mediaUrl(task.projectId, task.photo.assetId, "poster.jpg")} alt="" width={72} height={72} draggable={false} />}
            <p className="vz-talk-cost">
              <span>做好了：<b>{r?.pieces ?? 0}</b> 段、共 <b>{r?.seconds ?? 0}</b> 秒，花了 <Cost units={r?.credits ?? 0} /></span>
              {Boolean(r?.cached) && <small>{r?.cached} 段用了之前生成的，没有再扣费</small>}
            </p>
          </div>
        </section>
      </div>
      <footer className="vz-talk-foot">
        <button type="button" className="btn ghost" onClick={() => void openTalking(task.projectId)}>{t("editor.talk.again")}</button>
        {Boolean(r?.assetIds.length) && <button type="button" className="btn" onClick={() => { onLeave(); showOnTimeline(r!.assetIds); }}><I.target size={13} />{t("editor.talk.showOnTimeline")}</button>}
      </footer>
    </>
  );
}

export interface TalkDockTaskProps { projectId: string; onBack: () => void; onClose: () => void }

/** The task, opened on the dock. Folded it is one line that keeps saying how far it is; closed, it waits in the list. */
export function TalkDockTask({ projectId, onBack, onClose }: TalkDockTaskProps) {
  const { task, job, folded, focus } = useTalkTask(projectId);
  if (!task) return null;
  const row = talkRow(task, job);
  const status = job ? "running" : task.status;
  const close = () => { foldTalk(projectId, false); onClose(); };
  return (
    <>
      <header className="gen-dock-nav">
        <button type="button" className="gen-back" onClick={onBack} title={t("editor.talk.back")}><Chev dir="left" />{t("editor.talk.all")}</button>
        <b>{t("editor.talk.title")}</b>
        <span className={`gen-task-state ${row.tone}`}>{row.state}</span>
        <span className="gen-sp" />
        <button type="button" className={`icon-btn vz-talk-fold ${folded ? "folded" : ""}`} aria-expanded={!folded} aria-label={folded ? t("editor.talk.expand") : t("editor.talk.collapse")} title={folded ? t("editor.talk.expand") : t("editor.talk.collapseTip")} onClick={() => foldTalk(projectId, !folded)}><Chev dir="down" /></button>
        <button type="button" className="icon-btn" aria-label={t("common.close")} title={t("editor.talk.closeTip")} onClick={close}><I.close size={14} /></button>
      </header>
      {folded && status === "running" && <span className="gen-bar vz-talk-fold-bar"><i style={{ width: `${Math.max(2, Math.round((job?.progress ?? 0) * 100))}%` }} /></span>}
      <div className="vz-talk-wrap" hidden={folded}>
        {status === "running" ? <Running task={task} job={job} /> : status === "done" ? <Done task={task} onLeave={close} /> : <Form key={task.id} task={task} focus={focus} onLeave={close} />}
      </div>
    </>
  );
}
