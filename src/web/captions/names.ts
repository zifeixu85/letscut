import { langName, SCRIPT_NAMES, type Script } from "../../core/captions.ts";
import { lang, langTag, t } from "../../core/i18n/index.ts";

/**
 * A caption language's name in the interface language. Chinese keeps the names of `langName` (core/captions.ts, whose
 * Chinese the server and the AI prompts also use); other interface languages ask Intl.
 */
export function uiLangName(code: string): string {
  if (code === "src") return t("editor.captions.nameSrc");
  if (code === "zh") return t("editor.captions.nameZh");
  if (lang() === "zh") return langName(code);
  try { return new Intl.DisplayNames([langTag()], { type: "language" }).of(code) ?? code; } catch { return code; }
}

/** A writing system's name in the interface language. */
export function uiScriptName(script: Script): string {
  const names: Record<Script, string> = {
    han: t("editor.captions.script.han"), latin: t("editor.captions.script.latin"), arabic: t("editor.captions.script.arabic"), hebrew: t("editor.captions.script.hebrew"),
    japanese: t("editor.captions.script.japanese"), korean: t("editor.captions.script.korean"), thai: t("editor.captions.script.thai"), devanagari: t("editor.captions.script.devanagari"),
  };
  return names[script] ?? SCRIPT_NAMES[script];
}
