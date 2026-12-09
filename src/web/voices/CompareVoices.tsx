import { useEffect, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { paid, refOf, vapi, WINDOW_HINT } from "./api.ts";
import { useCanPay } from "./gate.ts";
import { CHINESE, langLabel, langOf, VOICE_LANGS } from "./langs.ts";
import { Spinner, tip, Vi } from "./ui.tsx";
import { VoicePicker } from "./VoicePicker.tsx";

/**
 * The same sentence in two voices, side by side (需求单 voice-clone 第 4 条): e.g. 「我的声音」 (MiniMax) against the
 * voice cloned with ElevenLabs, so the user hears which one sounds less mechanical before using it.
 */

type Slot = "a" | "b";
interface Heard { url?: string; error?: string; busy?: boolean }

export interface CompareVoicesProps {
  /** languages to offer, first one chosen (default: 中文 and the 18 markets) */
  langs?: readonly string[];
  /** where a chosen voice is used, said under the title */
  useHint?: string;
}

export function CompareVoices({ langs = VOICE_LANGS.map((l) => l.code), useHint = t("voices.compareHintDefault") }: CompareVoicesProps) {
  const [lang, setLang] = useState(langs[0] ?? CHINESE.code);
  const [text, setText] = useState(langOf(lang)?.sample ?? "");
  const [voices, setVoices] = useState<Record<Slot, string>>({ a: "", b: "" });
  const [heard, setHeard] = useState<Record<Slot, Heard>>({ a: {}, b: {} });
  useEffect(() => { setText(langOf(lang)?.sample ?? ""); setHeard({ a: {}, b: {} }); }, [lang]);

  const canPay = useCanPay();
  const chosen = (["a", "b"] as const).filter((s) => voices[s]);
  const blocked = chosen.some((s) => paid(refOf(voices[s]))) && !canPay;
  const busy = chosen.some((s) => heard[s].busy);

  const readAll = async () => {
    setHeard({ a: {}, b: {} });
    await Promise.all(chosen.map(async (s) => {
      setHeard((h) => ({ ...h, [s]: { busy: true } }));
      try {
        const r = await vapi.preview(refOf(voices[s]), lang, text.trim());
        setHeard((h) => ({ ...h, [s]: { url: r.url } }));
      } catch (e) {
        setHeard((h) => ({ ...h, [s]: { error: e instanceof Error ? e.message : String(e) } }));
      }
    }));
  };

  return (
    <div className="vh-clone">
      <p className="vh-dim">{t("voices.compareLead", { hint: useHint })}</p>
      <div className="vh-fields">
        <label><span>{t("voices.language")}</span>
          <select className="field" value={lang} onChange={(e) => setLang(e.target.value)}>{langs.map((code) => <option key={code} value={code}>{langLabel(code)}</option>)}</select>
        </label>
        <label className="wide"><span>{t("voices.readThis")} <small>{t("voices.maxChars")}</small></span>
          <textarea className="field" rows={2} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} dir={langOf(lang)?.rtl ? "rtl" : undefined} />
        </label>
      </div>
      <div className="vh-compare">
        {(["a", "b"] as const).map((s) => (
          <section key={s}>
            <b>{t(s === "a" ? "voices.voiceA" : "voices.voiceB")}</b>
            <VoicePicker lang={lang} value={voices[s]} sample={text} onChange={(id) => { setVoices((x) => ({ ...x, [s]: id })); setHeard((h) => ({ ...h, [s]: {} })); }} aria-label={t(s === "a" ? "voices.voiceA" : "voices.voiceB")} />
            {heard[s].busy ? <span className="vh-dim"><Spinner /> {t("voices.reading")}</span>
              : heard[s].url ? <audio src={heard[s].url} controls autoPlay={s === "a"} />
              : heard[s].error ? <span className="vh-hint warn">{heard[s].error}</span> : null}
          </section>
        ))}
      </div>
      <div className="row">
        <button className="btn primary" disabled={chosen.length < 2 || !text.trim() || busy || blocked} onClick={() => void readAll()}
          {...tip(blocked ? WINDOW_HINT : t("voices.readBothTip"), blocked ? t("voices.compareNeedsWindow") : t("voices.readBothDesc"))}>
          {busy ? <Spinner /> : <Vi.play size={13} />}{t("voices.readBoth")}
        </button>
        {blocked && <span className="vh-hint warn">{t("voices.compareBlocked", { hint: WINDOW_HINT })}</span>}
      </div>
    </div>
  );
}
