import { useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { paid, refOf, speakId, vapi, WINDOW_HINT, type VoiceInfo, type VoiceRef } from "./api.ts";
import { sections, voiceLabel } from "./catalog.ts";
import { useCanPay } from "./gate.ts";
import { CHINESE, langOf } from "./langs.ts";
import { findVoice, useVoiceLibrary } from "./library.ts";
import { fail, Spinner, tip, Vi } from "./ui.tsx";
import "./voices.css";

let playing: HTMLAudioElement | null = null;

/** Read a sentence with a voice and play it (one at a time). Paid voices only from the window (the server checks). */
export async function playVoice(ref: VoiceRef, lang: string, text: string): Promise<void> {
  const { url } = await vapi.preview(ref, lang, text);
  playing?.pause();
  playing = new Audio(url);
  await playing.play();
}

export interface VoicePickerProps {
  /** the chosen voice as `speak()` takes it ("" = none chosen) */
  value: string;
  onChange: (id: string, voice?: VoiceInfo) => void;
  /** language the voice will read (BCP 47, default 中文): only voices that speak it are listed */
  lang?: string;
  /** an empty choice at the top, e.g. "默认声音（设置 › 配音）" */
  emptyLabel?: string;
  /** what the listen button reads (default: a sentence in the language) */
  sample?: string;
  /** hide the line under the picker that says what the voice costs */
  compact?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
}

/**
 * Pick any voice of the voice hub — 我的声音, the platform's MiniMax / ElevenLabs voices (cloned ones too), the
 * Mac's own — grouped by service and model, with a listen button. Workbenches keep the returned id and hand it to
 * `speak()` / `create_voiceover`.
 */
export function VoicePicker({ value, onChange, lang = CHINESE.code, emptyLabel, sample, compact, disabled, ...rest }: VoicePickerProps) {
  const lib = useVoiceLibrary(lang);
  const canPay = useCanPay();
  const [listening, setListening] = useState(false);
  const ref = value ? refOf(value) : null;
  const chosen = ref ? findVoice(lib, ref.provider, ref.voiceId) : undefined;
  const list = lib.providers ? sections(lib.providers, lib.voices) : [];
  const section = ref ? list.find((s) => s.provider === ref.provider && s.voices.some((v) => v.id === ref.voiceId)) : undefined;
  const blocked = Boolean(ref && paid(ref) && !canPay);
  const text = sample?.trim() || langOf(lang)?.sample || CHINESE.sample;

  const listen = async () => {
    if (!ref) return;
    setListening(true);
    try { await playVoice({ ...ref, name: chosen?.name }, lang, text); } catch (e) { fail(e); } finally { setListening(false); }
  };

  return (
    <div className={`vh-picker ${compact ? "compact" : ""}`}>
      <div className="vh-picker-row">
        <select className="field sm" value={value} disabled={disabled || (!lib.providers && !value)} aria-label={rest["aria-label"] ?? t("voices.pickerAria")}
          onChange={(e) => { const r = e.target.value ? refOf(e.target.value) : null; onChange(e.target.value, r ? findVoice(lib, r.provider, r.voiceId) : undefined); }}>
          {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
          {!emptyLabel && !value && <option value="" disabled>{lib.loading ? t("voices.loadingVoices") : t("voices.pickerPick")}</option>}
          {value && !chosen && <option value={value}>{lib.loading ? t("voices.loadingVoices") : t("voices.pickerUnavailable", { id: ref?.voiceId.split("::").pop() ?? "" })}</option>}
          {list.map((s) => (
            <optgroup key={s.key} label={t("voices.pickerGroup", { title: s.title, note: s.note })}>
              {s.voices.map((v) => { const id = speakId(v.provider, v.id); return <option key={id} value={id}>{voiceLabel(v)}</option>; })}
            </optgroup>
          ))}
        </select>
        <button className="icon-btn" disabled={disabled || !ref || listening || blocked} onClick={() => void listen()} aria-label={t("voices.pickerPreviewAria")}
          {...tip(blocked ? WINDOW_HINT : t("voices.pickerPreviewTip"), blocked ? t("voices.voiceNeedsWindow") : t(ref?.provider === "platform" ? "voices.pickerSamplePlatformTip" : "voices.pickerSampleTip"))}>
          {listening ? <Spinner size={14} /> : <Vi.play size={14} />}
        </button>
      </div>
      {!compact && (lib.loading && !lib.providers ? <small className="vh-dim"><Spinner size={11} /> {t("voices.loadingVoices")}</small>
        // a voice abroad reads only for a click in the window
        : section ? <small className={`vh-dim ${chosen?.abroad ? "warn" : ""}`}>{chosen?.abroad ? t("voices.pickerAbroad", { note: section.note }) : section.note}</small>
        : value && !chosen && !lib.loading ? <small className="vh-hint warn">{t("voices.pickerUnusable")}</small>
        : null)}
    </div>
  );
}
