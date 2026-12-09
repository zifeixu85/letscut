import { useCallback, useEffect, useRef, useState } from "react";
import { fmt, t } from "../../core/i18n/index.ts";
import { vapi, type Recording } from "./api.ts";
import { RECORDING_LANGS } from "./langs.ts";
import { Recorder } from "./Recorder.tsx";
import { Bar, fail, mmss, notify, Spinner, tip, Vi } from "./ui.tsx";

/**
 * 我的录音: voices kept on this Mac to clone from. Record one here, or upload a file someone sent (a client records
 * at home); both get the same checks. Free and local: a recording leaves this Mac only when it is cloned, with the
 * owner's consent.
 */

/** short chip text per check; the full advice is in the tooltip */
export const CHECK_LABEL: Record<Recording["checks"][number]["id"], string> = { short: t("voices.checkShort"), long: t("voices.checkLong"), silent: t("voices.checkSilent"), quiet: t("voices.checkQuiet"), clipping: t("voices.checkClipping"), noisy: t("voices.checkNoisy") };

export function useRecordings(): { list: Recording[] | null; load: () => Promise<void> } {
  const [list, setList] = useState<Recording[] | null>(null);
  const load = useCallback(async () => { try { setList(await vapi.recordings()); } catch (e) { fail(e); setList([]); } }, []);
  useEffect(() => { void load(); }, [load]);
  return { list, load };
}

/** 我的录音: record one, upload one, listen, rename, delete, or take one to 「复刻声音」. */
export function RecordingsPanel({ onUse }: { onUse: (r: Recording) => void }) {
  const { list, load } = useRecordings();
  const [recording, setRecording] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="vh-clone">
      <p className="vh-dim"><Vi.shield size={13} /> {t("voices.recordingsLead")}</p>
      <div className="row">
        <button className="btn primary" disabled={recording} onClick={() => { setRecording(true); setFile(null); }} {...tip(t("voices.recordOneTip"), t("voices.recordOneDesc"))}><Vi.mic size={14} />{t("voices.recordOne")}</button>
        <button className="btn" onClick={() => input.current?.click()} {...tip(t("voices.menuUpload"), t("voices.uploadFileDesc"))}><Vi.upload size={14} />{t("voices.menuUpload")}</button>
        <input ref={input} type="file" hidden accept="audio/*,video/*,.m4a,.mp3,.wav,.aac,.flac,.ogg,.aiff,.mp4,.mov" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { setFile(f); setRecording(false); } }} />
      </div>
      {recording && <Recorder onCancel={() => setRecording(false)} onSaved={() => { setRecording(false); void load(); }} />}
      {file && <UploadForm file={file} onDone={() => { setFile(null); void load(); }} onCancel={() => setFile(null)} />}
      <section className="vh-recs">
        <h3>{t("voices.myRecordings")}{list?.length ? <small>{t("voices.recordingsCount", { n: list.length })}</small> : null}</h3>
        {!list ? <Spinner /> : !list.length ? <p className="vh-dim">{t("voices.noRecordings")}</p>
          : <ul>{list.map((r) => <RecordingRow key={r.id} r={r} onChanged={load} onUse={() => onUse(r)} />)}</ul>}
      </section>
    </div>
  );
}

/** Name an uploaded file, say whose voice and which language it is, and keep it in 我的录音 (checked like a take). */
export function UploadForm({ file, onDone, onCancel }: { file: File; onDone: (r: Recording) => void; onCancel: () => void }) {
  const langs = RECORDING_LANGS;
  const [name, setName] = useState(file.name.replace(/\.[^.]+$/, "").slice(0, 60));
  const [owner, setOwner] = useState("");
  const [lang, setLang] = useState("en");
  const [progress, setProgress] = useState<number | null>(null);
  const save = async () => {
    setProgress(0);
    try {
      const r = await vapi.saveRecording(file, { filename: file.name, name: name.trim(), owner: owner.trim(), lang, source: "file" }, setProgress);
      notify(r.checks.length ? "info" : "ok", r.checks.length ? t("voices.savedWarn", { name: r.name, n: r.checks.length }) : t("voices.saved", { name: r.name }));
      onDone(r);
    } catch (e) { fail(e); setProgress(null); }
  };
  return (
    <section className="vh-recorder">
      <header className="row"><b data-user-content>{t("voices.uploadTitle", { name: file.name })}</b><small className="vh-dim">{(file.size / 1024 ** 2).toFixed(1)} MB</small></header>
      <div className="vh-fields">
        <label><span>{t("voices.name")}</span><input className="field" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label><span>{t("voices.whoseVoice")}</span><input className="field" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder={t("voices.uploadOwnerPh")} /></label>
        <label><span>{t("voices.uploadLang")}</span>
          <select className="field" value={lang} onChange={(e) => setLang(e.target.value)}>{langs.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}</select>
        </label>
      </div>
      {progress !== null && <Bar value={progress} label={t("voices.uploadProgress")} />}
      <div className="row">
        <button className="btn primary" disabled={progress !== null || !name.trim()} onClick={() => void save()} {...tip(t("voices.saveToRecordings"), t("voices.uploadSaveDesc"))}>{progress !== null ? <Spinner size={13} /> : <Vi.ok size={14} />}{t("voices.saveToRecordings")}</button>
        <button className="btn ghost" disabled={progress !== null} onClick={onCancel}>{t("voices.cancel")}</button>
      </div>
    </section>
  );
}

function RecordingRow({ r, onChanged, onUse }: { r: Recording; onChanged: () => Promise<void>; onUse: () => void }) {
  const langs = RECORDING_LANGS;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(r.name);
  const [sure, setSure] = useState(false);
  const rename = async () => {
    setEditing(false);
    if (!name.trim() || name.trim() === r.name) { setName(r.name); return; }
    try { await vapi.updateRecording(r.id, { name: name.trim() }); await onChanged(); } catch (e) { fail(e); setName(r.name); }
  };
  const remove = async () => {
    if (!sure) { setSure(true); window.setTimeout(() => setSure(false), 4000); return; }
    try { await vapi.removeRecording(r.id); notify("info", t("voices.recordingDeleted", { name: r.name })); await onChanged(); } catch (e) { fail(e); }
  };
  return (
    <li className="vh-rec">
      <div className="vh-rec-main">
        {editing
          ? <input className="field" autoFocus onFocus={(e) => e.currentTarget.select()} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => void rename()} onKeyDown={(e) => { if (e.key === "Enter") void rename(); if (e.key === "Escape") { setName(r.name); setEditing(false); } }} aria-label={t("voices.recordingNameAria")} />
          : <button className="vh-rec-name" onClick={() => setEditing(true)} {...tip(t("voices.rename"), t("voices.renameDesc"))} data-user-content>{r.name}</button>}
        <small data-user-content>
          {t("voices.recMeta", { who: r.owner || t("voices.ownerUnsetVoice"), lang: langs.find((l) => l.code === r.lang)?.name ?? r.lang, time: mmss(r.seconds), mic: r.source === "mic", date: fmt.date(r.createdAt, { month: "numeric", day: "numeric" }) })}
        </small>
        <div className="row">
          {r.checks.length ? r.checks.map((c) => <span key={c.id} className="chip warn" {...tip(t("voices.recWarning"), c.message)}><Vi.alert size={11} />{CHECK_LABEL[c.id]}</span>)
            : <span className="chip ok"><Vi.ok size={11} />{t("voices.recOk")}</span>}
        </div>
      </div>
      <audio src={vapi.recordingUrl(r)} controls preload="none" />
      <div className="vh-rec-actions">
        <button className="btn sm" onClick={onUse} {...tip(t("voices.useToCloneTip"), t("voices.useToCloneDesc"))}>{t("voices.useToClone")}</button>
        <button className={`btn sm ghost ${sure ? "danger" : ""}`} onClick={() => void remove()} {...tip(sure ? t("voices.deleteAgain") : t("voices.deleteRecording"), t("voices.deleteRecordingDesc"))}><Vi.trash size={13} />{sure ? t("voices.confirmDelete") : ""}</button>
      </div>
    </li>
  );
}
