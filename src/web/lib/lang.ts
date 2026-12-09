import { langPref, langTag, storeLangPref, type LangPref } from "../../core/i18n/index.ts";

/** <html lang>: screen readers and the browser's line breaking follow it */
export function markLang(): void {
  document.documentElement.lang = langTag();
}

/**
 * The settings file holds the language (the same value the server reads); this browser keeps a copy so the first paint
 * already has it. When they differ (changed in another window), take the file's and load the page again — only when
 * the copy could be written, so a browser without storage never reloads in a loop.
 */
export function followSettingsLang(pref: LangPref | undefined): void {
  if (!pref || langPref() === "pseudo" || langPref() === pref) return;
  storeLangPref(pref);
  if (langPref() === pref) location.reload();
}

/** the user picked a language: remember it and load the page again in it */
export function switchLang(pref: LangPref): void {
  storeLangPref(pref);
  location.reload();
}
