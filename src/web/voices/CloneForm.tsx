import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fmt, t } from "../../core/i18n/index.ts";
import { CONSENT_TEXT } from "../../server/voices/types.ts";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { vapi, WINDOW_HINT, type ClonedVoice, type CloneVendor, type ProviderCard, type Recording, type VoiceProviderId } from "./api.ts";
import { chosenVendor, vendorLabel } from "./clone-vendors.ts";
import { useCanPay } from "./gate.ts";
import { cloneLang, RECORDING_LANGS } from "./langs.ts";
import { forgetVoices } from "./library.ts";
import { Recorder } from "./Recorder.tsx";
import { CHECK_LABEL, UploadForm, useRecordings } from "./Recordings.tsx";
import { LEGACY_OWNER_ME } from "../../core/voice-markers.ts";
import { fail, mmss, notify, Spinner, tip, Vi } from "./ui.tsx";
import { costSource } from "../keys/cost.ts";

/** Another place to take the recording from (多语言台: the start of an imported video); `take` gives a file path. */
export interface Sampler {
  id: string;
  name: string;
  /** what is spoken in it */
  lang?: string;
  take: () => Promise<string>;
}

export interface CloneFormProps {
  providers: ProviderCard[];
  /** a recording picked in 我的录音 (「用来复刻」) */
  initial: Recording | null;
  /** go to 我的录音 (shown while no service clones yet) */
  onRecord: () => void;
  /** the language a voice cloned from a video cut will mostly speak */
  defaultLang?: string;
  samplers?: readonly Sampler[];
}

/** What the voice is cloned from: one of 我的录音, or a cut of a video (not checked like a recording). */
type Source = { recording: Recording } | { cut: { path: string; name: string; lang?: string } };

const isSomeoneElse = (owner: string | undefined): owner is string => Boolean(owner && owner !== LEGACY_OWNER_ME && owner !== t("voices.me"));
const langName = (code: string) => RECORDING_LANGS.find((l) => l.code === code)?.name ?? code;

/** The services a provider clones with (null while reading); read again after a voice is made or removed, which can fill one up or free it. */
function useCloneVendors(provider: VoiceProviderId | undefined): { listed: CloneVendor[] | null; reload: () => void } {
  const [listed, setListed] = useState<CloneVendor[] | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!provider) return;
    let alive = true;
    vapi.cloneVendors(provider).then((v) => { if (alive) setListed(v); }).catch((e: unknown) => { if (alive) { setListed([]); fail(e); } });
    return () => { alive = false; };
  }, [provider, round]);
  return { listed, reload: () => setRound((n) => n + 1) };
}

/**
 * Clone a voice from a recording, only with its owner's consent (kept on this Mac and sent with the request), only
 * from the app window: the recording goes to the service. One column — 录音, 名字, 服务商 — then the consent and
 * the button, which says what is still missing. The service follows the recording's language until the user picks one.
 */
export function CloneForm({ providers: all, initial, onRecord, defaultLang = "en-US", samplers = [] }: CloneFormProps) {
  const providers = all.filter((p) => p.cloning);
  const service = providers.find((p) => p.configured);
  const { listed, reload } = useCloneVendors(service?.id);
  const vendors = listed ?? [];
  const { list: recordings, load } = useRecordings();
  const [picked, setPicked] = useState("");
  const [source, setSource] = useState<Source | null>(initial ? { recording: initial } : null);
  const [name, setName] = useState(initial ? voiceNameFor(initial.owner) : "");
  const [owner, setOwner] = useState(isSomeoneElse(initial?.owner) ? initial.owner : "");
  const [relation, setRelation] = useState<"self" | "authorized">(isSomeoneElse(initial?.owner) ? "authorized" : "self");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<ClonedVoice | null>(null);
  const canPay = useCanPay();
  const ids = useId();

  const choose = (next: Source) => {
    setSource(next);
    if (!("recording" in next)) return;
    const who = next.recording.owner;
    if (!name.trim()) setName(voiceNameFor(who));
    // someone else's voice (a client): cloning it needs their written permission
    if (isSomeoneElse(who)) { setOwner(who); setRelation("authorized"); } else if (relation === "authorized") { setOwner(""); setRelation("self"); }
  };
  const heard = !source ? defaultLang : "recording" in source ? source.recording.lang : source.cut.lang ?? defaultLang;
  const vendor = chosenVendor(vendors, picked, heard);
  const missing = [
    !source && t("voices.recording"),
    !name.trim() && t("voices.voiceNameLabel"),
    !vendor && t("voices.vendorLabel"),
    !owner.trim() && t(relation === "self" ? "voices.yourName" : "voices.ownerFullName"),
    !agreed && t("voices.missingConsent"),
  ].filter((x): x is string => Boolean(x));

  const clone = async () => {
    if (!service || !vendor || !source) return;
    setBusy(true);
    try {
      const from = "recording" in source ? { recordingId: source.recording.id } : { samplePath: source.cut.path };
      const lang = "recording" in source ? cloneLang(source.recording.lang) : defaultLang;
      const v = await vapi.clone({ provider: service.id, vendor: vendor.name, name: name.trim(), ...from, lang, consent: { owner: owner.trim(), relation, agreed } });
      setDone(v);
      // the next clone is agreed to on its own: the service may have changed under it (one filled up)
      setAgreed(false);
      forgetVoices();
      reload();
      notify("ok", t("voices.cloneToast", { name: v.name }));
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  if (!providers.length) return <NoCloning onRecord={onRecord} />;
  return (
    <div className="vh-clone">
      <p className="vh-dim vh-lead">{t("voices.cloneLead")}</p>
      {!service && <p className="vh-hint warn">{providers[0]?.detail ?? t("voices.cloneSetupFirst")}</p>}
      <div className="vh-sheet">
        <SourceRow recordings={recordings} reload={load} value={source} onChange={choose} samplers={samplers} />
        <div className="vh-row">
          <label className="vh-label" htmlFor={`${ids}-name`}>{t("voices.voiceNameLabel")}</label>
          <div className="vh-control">
            <input id={`${ids}-name`} className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("voices.cloneNamePh")} maxLength={60} />
          </div>
        </div>
        <div className="vh-row">
          <label className="vh-label" htmlFor={`${ids}-vendor`}>{t("voices.vendorLabel")}</label>
          <div className="vh-control">
            {vendors.length > 1 ? (
              <select id={`${ids}-vendor`} className="field" value={vendor?.name ?? ""} onChange={(e) => setPicked(e.target.value)}>
                {!vendor && <option value="" disabled>{t("voices.pickVendor")}</option>}
                {vendors.map((v) => <option key={v.name} value={v.name} disabled={Boolean(v.blocked)}>{vendorLabel(v)}</option>)}
              </select>
            ) : service && !listed ? <span id={`${ids}-vendor`} className="vh-empty"><Spinner /> {t("voices.loadingVendors")}</span>
              : <span id={`${ids}-vendor`} className="vh-value">{vendors[0]?.name ?? (service ? providers[0]!.name : t("voices.vendorNotReady", { name: providers[0]!.name }))}</span>}
            {vendors.length === 1 && vendors[0]!.blocked && <span className="vh-hint warn">{vendors[0]!.blocked}</span>}
            {(vendor?.note ?? service?.cloning) && <small className="vh-dim">{vendor?.note ?? service?.cloning}</small>}
          </div>
        </div>
      </div>
      <fieldset className="vh-consent">
        <legend><Vi.shield size={13} />{t("voices.consentLegend")}</legend>
        <div className="vh-choices" role="radiogroup" aria-label={t("voices.whoseVoice")}>
          <label className="vh-radio"><input type="radio" name={`${ids}-relation`} checked={relation === "self"} onChange={() => setRelation("self")} />{t("voices.relSelf")}</label>
          <label className="vh-radio"><input type="radio" name={`${ids}-relation`} checked={relation === "authorized"} onChange={() => setRelation("authorized")} />{t("voices.relAuthorized")}</label>
        </div>
        <div className="vh-inline">
          <label htmlFor={`${ids}-owner`}>{t(relation === "self" ? "voices.yourName" : "voices.ownerFullName")}</label>
          <input id={`${ids}-owner`} className="field" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder={t(relation === "self" ? "voices.ownerPhSelf" : "voices.ownerPhOther")} maxLength={80} />
        </div>
        <label className="vh-check"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /><span>{CONSENT_TEXT}</span></label>
        <small className="vh-dim">{t("voices.consentKept")}</small>
      </fieldset>
      <div className="vh-actions">
        <button className="btn primary" disabled={busy || !canPay || missing.length > 0} onClick={() => void clone()}
          {...tip(canPay ? t("voices.cloneVoice") : WINDOW_HINT, t(canPay ? "voices.cloneTip" : "voices.cloneTipBlocked"))}>
          {busy ? <Spinner /> : <Vi.mic size={14} />}{t("voices.cloneVoice")}
        </button>
        {done ? <span className="chip ok" data-user-content><Vi.ok size={12} />{t("voices.cloneDone", { name: done.name })}</span>
          : !canPay ? <span className="vh-hint warn">{t("voices.cloneNeedsWindow", { hint: WINDOW_HINT })}</span>
          : missing.length ? <span className="vh-dim">{t("voices.stillMissing", { items: fmt.list(missing) })}</span>
          : busy ? <span className="vh-dim">{t("voices.cloneBusy")}</span> : null}
      </div>
      <ClonedList key={done?.id ?? ""} onRemoved={reload} />
    </div>
  );
}

/** "王女士的声音", or "我的声音" for my own. */
function voiceNameFor(owner: string | undefined): string {
  return isSomeoneElse(owner) ? t("voices.voiceOf", { owner }) : t("voices.myVoice");
}

interface SourceRowProps {
  recordings: Recording[] | null;
  reload: () => Promise<void>;
  value: Source | null;
  onChange: (s: Source) => void;
  samplers: readonly Sampler[];
}

/**
 * 录音: one of 我的录音, with a listen button; 「新录音」 records one, uploads a file, or cuts a video (多语言台) right
 * here, and the new one is chosen.
 */
function SourceRow({ recordings, reload, value, onChange, samplers }: SourceRowProps) {
  const [adding, setAdding] = useState<"record" | File | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [cutting, setCutting] = useState(false);
  const [playing, setPlaying] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const id = useId();
  const recording = value && "recording" in value ? value.recording : null;
  const cut = value && "cut" in value ? value.cut : null;
  useEffect(() => () => audio.current?.pause(), []);

  const take = (r: Recording) => { audio.current?.pause(); setAdding(null); onChange({ recording: r }); };
  const saved = async (r: Recording) => { await reload(); take(r); };
  const cutFrom = async (s: Sampler) => {
    setCutting(true);
    try {
      const path = await s.take();
      audio.current?.pause();
      setAdding(null);
      onChange({ cut: { path, name: s.name, ...(s.lang ? { lang: s.lang } : {}) } });
      notify("info", t("voices.cutToast", { name: s.name }));
    } catch (e) { fail(e); } finally { setCutting(false); }
  };
  const listen = () => {
    if (playing) { audio.current?.pause(); return; }
    if (!recording) return;
    audio.current?.pause();
    const a = new Audio(vapi.recordingUrl(recording));
    audio.current = a;
    a.onpause = () => setPlaying(false);
    setPlaying(true);
    a.play().catch((e) => { setPlaying(false); fail(e); });
  };
  const items: MenuEntry[] = [
    { label: t("voices.menuRecordNow"), hint: t("voices.menuRecordNowDesc"), icon: <Vi.mic size={14} />, onSelect: () => setAdding("record") },
    { label: t("voices.menuUpload"), hint: t("voices.menuUploadDesc"), icon: <Vi.upload size={14} />, onSelect: () => file.current?.click() },
    ...(samplers.length ? ["divider" as const] : []),
    ...samplers.map((s): MenuEntry => ({ label: t("voices.menuCut", { name: s.name }), icon: <Vi.film size={14} />, onSelect: () => void cutFrom(s) })),
  ];

  return (
    <div className="vh-row">
      <label className="vh-label" htmlFor={`${id}-rec`}>{t("voices.recording")}</label>
      <div className="vh-control">
        <div className="vh-line">
          {recordings?.length || cut ? (
            <select id={`${id}-rec`} className="field" value={recording?.id ?? (cut ? "cut" : "")}
              onChange={(e) => { const r = recordings?.find((x) => x.id === e.target.value); if (r) take(r); }}>
              {!value && <option value="" disabled>{t("voices.pickRecording")}</option>}
              {cut && <option value="cut">{t("voices.cutOption", { name: cut.name })}</option>}
              {recordings?.length ? (
                <optgroup label={t("voices.myRecordings")}>
                  {recordings.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.owner || t("voices.ownerUnset")} · {langName(r.lang)} · {mmss(r.seconds)}{r.checks.length ? " ⚠" : ""}</option>)}
                </optgroup>
              ) : null}
            </select>
          ) : <span id={`${id}-rec`} className="vh-empty">{recordings ? t("voices.noRecordingsHint") : <><Spinner /> {t("voices.loadingRecordings")}</>}</span>}
          <button className="icon-btn" disabled={!recording} onClick={listen} aria-label={t(playing ? "voices.stop" : "voices.listenAria")} {...tip(t(playing ? "voices.stop" : "voices.listenAria"))}>
            {playing ? <Vi.pause size={14} /> : <Vi.play size={14} />}
          </button>
          <button className="btn" aria-haspopup="menu" aria-expanded={Boolean(menu)} disabled={cutting}
            onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setMenu(menu ? null : { x: b.left, y: b.bottom + 4 }); }}>
            {cutting ? <Spinner /> : <Vi.plus size={14} />}{t("voices.newRecording")}
          </button>
          <input ref={file} type="file" hidden accept="audio/*,video/*,.m4a,.mp3,.wav,.aac,.flac,.ogg,.aiff,.mp4,.mov"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) setAdding(f); }} />
        </div>
        {recording ? (
          <div className="vh-status">
            {recording.checks.length
              ? recording.checks.map((c) => <span key={c.id} className="chip warn" {...tip(t("voices.recWarning"), c.message)}><Vi.alert size={11} />{CHECK_LABEL[c.id]}</span>)
              : <span className="chip ok"><Vi.ok size={11} />{t("voices.recOk")}</span>}
            <small className="vh-dim" data-user-content>{recording.owner ? t("voices.recStatus", { who: recording.owner, lang: langName(recording.lang) }) : t("voices.recStatusUnset", { lang: langName(recording.lang) })}</small>
          </div>
        ) : cut ? <small className="vh-dim">{t("voices.cutNote")}</small> : null}
        {adding === "record" && <Recorder onCancel={() => setAdding(null)} onSaved={(r) => void saved(r)} />}
        {adding instanceof File && <UploadForm file={adding} onCancel={() => setAdding(null)} onDone={(r) => void saved(r)} />}
      </div>
      {menu && createPortal(<ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />, document.body)}
    </div>
  );
}

/** No service clones yet (the platform has not opened cloning): keep recordings ready meanwhile. */
function NoCloning({ onRecord }: { onRecord: () => void }) {
  return (
    <div className="vh-clone">
      <p className="vh-dim vh-lead">{t(costSource() === "keys" ? "voices.noCloningKeys" : "voices.noCloningPlatform")}</p>
      <div className="row">
        <button className="btn sm" onClick={onRecord} {...tip(t("voices.openMyRecordings"), t("voices.openMyRecordingsDesc"))}><Vi.mic size={14} />{t("voices.goMyRecordings")}</button>
      </div>
    </div>
  );
}

/** Voices cloned here, with whose voice and when they agreed; deleting one deletes it at the service too. */
function ClonedList({ onRemoved }: { onRemoved: () => void }) {
  const [list, setList] = useState<ClonedVoice[] | null>(null);
  const [sure, setSure] = useState("");
  const canPay = useCanPay();
  const refresh = async () => { try { setList(await vapi.cloned()); } catch (e) { fail(e); } };
  useEffect(() => { void refresh(); }, []);
  if (!list?.length) return null;
  const remove = async (v: ClonedVoice) => {
    if (sure !== v.id) { setSure(v.id); window.setTimeout(() => setSure(""), 4000); return; }
    try { await vapi.removeCloned(v.provider, v.id); notify("info", t("voices.clonedDeleted", { name: v.name })); forgetVoices(); onRemoved(); await refresh(); } catch (e) { fail(e); }
  };
  return (
    <section className="vh-recs">
      <h3>{t("voices.clonedVoices")}<small>{t("voices.clonedCount", { n: list.length })}</small></h3>
      <ul>
        {list.map((v) => (
          <li key={v.id} className="vh-rec">
            <div className="vh-rec-main">
              <b data-user-content>{v.name}</b>
              <small data-user-content>{t("voices.clonedLine", { owner: v.owner, self: v.relation === "self", group: v.group ?? v.provider, date: fmt.date(v.consentAt, { month: "numeric", day: "numeric" }) })}</small>
            </div>
            <span />
            <button className={`btn sm ghost ${sure === v.id ? "danger" : ""}`} disabled={!canPay} onClick={() => void remove(v)} {...tip(canPay ? t(sure === v.id ? "voices.deleteAgain" : "voices.deleteVoice") : WINDOW_HINT, t("voices.deleteVoiceDesc"))}><Vi.trash size={13} />{sure === v.id ? t("voices.confirmDelete") : ""}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
