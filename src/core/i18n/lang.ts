/**
 * Which language the interface speaks (docs/i18n.md). The choice lives in the settings file (`language`) and, so the
 * first paint already has it, in this browser's storage; the page reloads after a change.
 * - "system": Chinese when the system prefers Chinese, English otherwise (docs/requests/i18n-plan.md 第 9 节第 2 条).
 * - "pseudo": development only, every string stretched and accented to find text that is not in the tables, or that
 *   breaks the layout when it grows (src/core/i18n/pseudo.ts).
 */
export const LANGS = ["zh", "en"] as const;
export type Lang = (typeof LANGS)[number] | "pseudo";
export type LangPref = "system" | (typeof LANGS)[number];
export const LANG_PREFS: readonly LangPref[] = ["system", "zh", "en"];
/** each language's own name, shown as is in every interface language (mark it lang="…" where it is shown) */
export const LANG_NAMES: Record<(typeof LANGS)[number], string> = { zh: "中文", en: "English" };

const KEY = "aicut-lang";
const DEV = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);

/** the system's languages, best first; [] outside a page (Node has a navigator too, set to en-US: the server and tests stay Chinese) */
function systemLanguages(): readonly string[] {
  if (typeof document === "undefined") return [];
  const nav = (globalThis as { navigator?: { languages?: readonly string[]; language?: string } }).navigator;
  return nav?.languages?.length ? nav.languages : nav?.language ? [nav.language] : [];
}

export function resolveLang(pref: LangPref | "pseudo", system: readonly string[] = systemLanguages()): Lang {
  if (pref === "pseudo") return DEV ? "pseudo" : "en";
  if (pref !== "system") return pref;
  const first = system[0]?.toLowerCase() ?? "zh";
  return first.startsWith("zh") ? "zh" : "en";
}

function stored(): string | null {
  try { return (globalThis as { localStorage?: Storage }).localStorage?.getItem(KEY) ?? null; } catch { return null; }
}

/** what this browser last chose ("system" when nothing is stored); `?lang=pseudo` in the address picks the dev language */
export function langPref(): LangPref | "pseudo" {
  const q = (globalThis as { location?: { search?: string } }).location?.search ?? "";
  if (DEV && /[?&]lang=pseudo\b/.test(q)) return "pseudo";
  const s = stored();
  return s === "zh" || s === "en" || s === "system" || (DEV && s === "pseudo") ? (s as LangPref | "pseudo") : "system";
}

/** remember the choice for the next load (the caller reloads the page) */
export function storeLangPref(pref: LangPref | "pseudo"): void {
  try { (globalThis as { localStorage?: Storage }).localStorage?.setItem(KEY, pref); } catch { /* no storage: next load follows the system */ }
}

let current: Lang = resolveLang(langPref());

/** the language strings come out in now */
export const lang = (): Lang => current;
/** tests and the server: speak this language from now on */
export function useLang(l: Lang): void { current = l; }
/** the BCP 47 tag for Intl and <html lang> */
export const langTag = (l: Lang = current): string => (l === "zh" ? "zh-CN" : "en");
