import { t } from "../../core/i18n/index.ts";
import { MARKETS } from "../../core/markets.ts";

/**
 * Languages the voice hub picks voices for: Chinese (剪辑台's AI 配音, 口播稿, 混剪台) and the 18 foreign markets
 * 多语言台 dubs into — the same codes its batches keep their voices under, so a default set here is the one a new
 * batch starts with.
 */

export interface VoiceLang { code: string; name: string; region?: string; sample: string; rtl?: boolean }

export const CHINESE: VoiceLang = { code: "zh-CN", name: t("voices.langZh"), sample: "大家好，今天用三分钟讲清楚一件事。" };

export const FOREIGN: readonly VoiceLang[] = MARKETS.map((m) => ({ code: m.code, name: m.name, region: m.region, sample: m.sample, ...(m.rtl ? { rtl: true } : {}) }));

export const VOICE_LANGS: readonly VoiceLang[] = [CHINESE, ...FOREIGN];

export const langOf = (code: string): VoiceLang | undefined => VOICE_LANGS.find((l) => l.code === code);

/** "英语 · 美国" */
export const langLabel = (code: string): string => {
  const l = langOf(code);
  return l ? (l.region ? `${l.name} · ${l.region}` : l.name) : code;
};

/** What a recording reads (我的录音): the two read-aloud scripts' languages, then the markets' other languages. */
export const RECORDING_LANGS: ReadonlyArray<{ code: string; name: string }> = [
  { code: "zh", name: t("voices.langZh") },
  { code: "en", name: t("voices.langEn") },
  ...FOREIGN.filter((l) => !l.code.startsWith("en-")).map((l) => ({ code: l.code, name: l.name })),
];

/** The cloning language for a recording's language ("zh" → "zh", "en" → "en-US"). */
export const cloneLang = (recordingLang: string): string => (recordingLang === "en" ? "en-US" : recordingLang);
