import { useEffect, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { paid, speakId, WINDOW_HINT, type VoiceInfo, type VoiceProviderId } from "./api.ts";
import { matches, sections, type VoiceSection } from "./catalog.ts";
import { useCanPay } from "./gate.ts";
import { CHINESE, langLabel, langOf, VOICE_LANGS } from "./langs.ts";
import { forgetVoices, useVoiceLibrary } from "./library.ts";
import { fail, Spinner, tip, Vi } from "./ui.tsx";
import { TAG_CLONED } from "../../core/voice-markers.ts";
import { playVoice } from "./VoicePicker.tsx";

/** voices shown per section before 「显示全部」 */
const FIRST = 40;

const services = (): Array<{ id: VoiceProviderId | "all"; name: string }> => [
  { id: "all", name: t("voices.all") }, { id: "app", name: t("voices.svcMine") }, { id: "platform", name: t("voices.svcPlatform") }, { id: "macos", name: t("voices.macVoices") },
];

export interface VoiceLibraryProps {
  /** language → `speak()` id of its default voice (see DefaultVoices) */
  defaults?: Record<string, string>;
  onDefault?: (lang: string, id: string) => void | Promise<void>;
}

/** Every voice for a language, by service and model: search, listen, and make one the language's default. */
export function VoiceLibrary({ defaults = {}, onDefault }: VoiceLibraryProps) {
  const [lang, setLang] = useState(CHINESE.code);
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState<VoiceProviderId | "all">("all");
  const [text, setText] = useState(CHINESE.sample);
  useEffect(() => { setText(langOf(lang)?.sample ?? ""); }, [lang]);
  const lib = useVoiceLibrary(lang);
  const shown = lib.providers
    ? sections(lib.providers, lib.voices).filter((s) => only === "all" || s.provider === only).map((s) => ({ ...s, voices: s.voices.filter((v) => matches(v, search)) })).filter((s) => s.voices.length)
    : [];
  const count = shown.reduce((n, s) => n + s.voices.length, 0);
  const lang0 = langOf(lang);

  return (
    <div className="vh-library">
      <div className="vh-library-bar">
        <select className="field sm" value={lang} onChange={(e) => setLang(e.target.value)} aria-label={t("voices.language")}>
          {VOICE_LANGS.map((l) => <option key={l.code} value={l.code}>{langLabel(l.code)}</option>)}
        </select>
        <div className="seg sm" role="radiogroup" aria-label={t("voices.services")}>
          {services().map((s) => <button key={s.id} role="radio" aria-checked={only === s.id} className={only === s.id ? "on" : ""} onClick={() => setOnly(s.id)}>{s.name}</button>)}
        </div>
        <label className="vh-search"><Vi.search size={13} /><input className="field sm" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("voices.searchPlaceholder")} aria-label={t("voices.searchAria")} /></label>
        <button className="icon-btn" disabled={lib.loading} onClick={() => forgetVoices(true)} aria-label={t("voices.reloadVoices")} {...tip(t("voices.reloadVoices"), t("voices.reloadVoicesDesc"))}>{lib.loading ? <Spinner size={14} /> : <Vi.refresh size={14} />}</button>
      </div>
      <label className="vh-sample"><span>{t("voices.previewSentence")}</span>
        <input className="field sm" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} dir={lang0?.rtl ? "rtl" : undefined} />
      </label>
      {Object.entries(lib.errors).map(([id, e]) => <p key={id} className="vh-hint warn">{t("voices.providerError", { name: lib.providers?.find((p) => p.id === id)?.name ?? id, error: e })}</p>)}
      {!lib.providers ? <p className="vh-dim"><Spinner /> {t("voices.loadingVoices")}</p>
        : !count ? <p className="vh-dim">{search ? t("voices.noVoicesFound") : t("voices.noVoicesForLang", { lang: langLabel(lang) })}</p>
        : <p className="vh-dim small">{t("voices.voicesForLang", { n: count, lang: langLabel(lang) })}</p>}
      {shown.map((s) => <Section key={s.key} s={s} lang={lang} text={text} current={defaults[lang]} onDefault={onDefault} />)}
    </div>
  );
}

function Section({ s, lang, text, current, onDefault }: { s: VoiceSection; lang: string; text: string; current?: string; onDefault?: (lang: string, id: string) => void | Promise<void> }) {
  const [all, setAll] = useState(false);
  const list = all ? s.voices : s.voices.slice(0, FIRST);
  return (
    <section className="vh-section">
      <h4>{s.title}<small>{t("voices.sectionCount", { note: s.note, n: s.voices.length })}</small></h4>
      <ul>{list.map((v) => <VoiceRow key={v.id} v={v} lang={lang} text={text} isDefault={current === speakId(v.provider, v.id)} onDefault={onDefault} />)}</ul>
      {!all && s.voices.length > FIRST && <button className="btn sm ghost" onClick={() => setAll(true)}>{t("voices.showAll", { n: s.voices.length })}</button>}
    </section>
  );
}

function VoiceRow({ v, lang, text, isDefault, onDefault }: { v: VoiceInfo; lang: string; text: string; isDefault: boolean; onDefault?: (lang: string, id: string) => void | Promise<void> }) {
  const canPay = useCanPay();
  const [busy, setBusy] = useState(false);
  const blocked = paid(v) && !canPay;
  const listen = async () => {
    setBusy(true);
    try { await playVoice({ provider: v.provider, voiceId: v.id, name: v.name }, lang, text.trim() || langOf(lang)?.sample || CHINESE.sample); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <li className={`vh-voice ${isDefault ? "on" : ""}`}>
      <div className="vh-voice-main">
        <b><span data-user-content>{v.name}</span>{isDefault && <em className="vh-badge">{t("voices.default")}</em>}</b>
        <small>{[v.gender ? t(v.gender === "female" ? "voices.female" : "voices.male") : "", v.locale === "multi" ? t("voices.multilingual") : v.locale, ...v.tags.filter((tag) => tag !== TAG_CLONED).slice(0, 3)].filter(Boolean).join(" · ")}</small>
      </div>
      <div className="vh-voice-tags">
        {v.cloned && <span className="chip ai">{t("voices.cloned")}</span>}
        {v.abroad && <span className="chip warn" {...tip(t("voices.overseas"), t("voices.overseasTip"))}><Vi.globe size={11} />{t("voices.overseas")}</span>}
      </div>
      <div className="row">
        <button className="btn sm" disabled={busy || blocked || !text.trim()} onClick={() => void listen()} {...tip(blocked ? WINDOW_HINT : t("voices.preview"), blocked ? t("voices.voiceNeedsWindow") : t(paid(v) ? "voices.previewPaidTip" : "voices.previewFreeTip"))}>{busy ? <Spinner /> : <Vi.play size={12} />}{t("voices.preview")}</button>
        {onDefault && !isDefault && <button className="btn sm ghost" onClick={() => void onDefault(lang, speakId(v.provider, v.id))} {...tip(t("voices.makeDefaultTip", { lang: langLabel(lang) }), t(lang === CHINESE.code ? "voices.makeDefaultZhDesc" : "voices.makeDefaultForeignDesc"))}><Vi.star size={12} />{t("voices.makeDefault")}</button>}
      </div>
    </li>
  );
}
