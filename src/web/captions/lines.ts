import { scriptOf, type Script } from "../../core/captions.ts";
import { t } from "../../core/i18n/index.ts";
import { uiLangName } from "./names.ts";

/** A language a caption line can show: "src" is the captions' own text, the rest are translations. */
export interface LineOption { value: string; label: string }

export function lineOptions(sourceLang: string, langs: readonly string[]): LineOption[] {
  return [{ value: "src", label: t("editor.captions.sourceLabel", { name: uiLangName(sourceLang) }) }, ...langs.map((l) => ({ value: l, label: uiLangName(l) }))];
}

/** Two lines: the second is the first other language; null when there is none to add. */
export function twoLines(lines: readonly string[], options: readonly LineOption[]): string[] | null {
  const top = lines[0] ?? "src";
  const other = options.find((o) => o.value !== top);
  return other ? [top, other.value] : null;
}

/** The top line shows `lang`; when the bottom one already did, the two swap. */
export function setTop(lines: readonly string[], lang: string): string[] {
  const [top, bottom] = lines;
  if (bottom === undefined) return [lang];
  return bottom === lang ? [lang, top ?? "src"] : [lang, bottom];
}

export function setBottom(lines: readonly string[], lang: string): string[] {
  const top = lines[0] ?? "src";
  return top === lang ? [lines[1] ?? "src", lang] : [top, lang];
}

/** The writing systems a project's caption languages use, each once, the source's first. */
export function projectScripts(sourceLang: string, langs: readonly string[]): Script[] {
  return [...new Set([sourceLang, ...langs].map(scriptOf))];
}
