import { useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { CHINESE, FOREIGN, langLabel } from "./langs.ts";
import { tip, Vi } from "./ui.tsx";
import { VoicePicker } from "./VoicePicker.tsx";

export interface DefaultVoicesProps {
  /** language → `speak()` id; `zh-CN` is the Chinese default every Chinese voiceover uses */
  defaults: Record<string, string>;
  onDefault: (lang: string, id: string | undefined) => void | Promise<void>;
}

/**
 * Default voices: one for Chinese (剪辑台's AI 配音, 口播稿's 重新配音, 混剪台), one per foreign language (a new
 * 多语言台 batch starts with it and can still change it per language).
 */
export function DefaultVoices({ defaults, onDefault }: DefaultVoicesProps) {
  const foreign = FOREIGN.filter((l) => defaults[l.code]);
  const [adding, setAdding] = useState("");
  const free = FOREIGN.filter((l) => !defaults[l.code] && l.code !== adding);
  return (
    <section className="vh-defaults">
      <div className="vh-default-row main">
        <div><b>{CHINESE.name}</b><small>{t("voices.defaultZhDesc")}</small></div>
        <VoicePicker lang={CHINESE.code} value={defaults[CHINESE.code] ?? ""} onChange={(id) => void onDefault(CHINESE.code, id || undefined)} aria-label={t("voices.defaultVoiceFor", { lang: CHINESE.name })} />
      </div>
      {[...foreign, ...(adding ? FOREIGN.filter((l) => l.code === adding) : [])].map((l) => (
        <div key={l.code} className="vh-default-row">
          <div><b>{langLabel(l.code)}</b><small>{t("voices.defaultForeignDesc")}</small></div>
          <div className="vh-default-pick">
            <VoicePicker lang={l.code} value={defaults[l.code] ?? ""} onChange={(id) => { if (id) { setAdding(""); void onDefault(l.code, id); } }} aria-label={t("voices.defaultVoiceFor", { lang: l.name })} />
            <button className="icon-btn" onClick={() => { if (adding === l.code) setAdding(""); else void onDefault(l.code, undefined); }} aria-label={t("voices.removeDefaultAria")} {...tip(t("voices.removeDefaultTip"), t("voices.removeDefaultDesc"))}><Vi.trash size={13} /></button>
          </div>
        </div>
      ))}
      {free.length > 0 && !adding && (
        <select className="field sm vh-add-lang" value="" onChange={(e) => setAdding(e.target.value)} aria-label={t("voices.addDefaultAria")}>
          <option value="">{t("voices.addDefaultOption")}</option>
          {free.map((l) => <option key={l.code} value={l.code}>{langLabel(l.code)}</option>)}
        </select>
      )}
    </section>
  );
}
