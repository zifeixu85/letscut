import { tIn, type Args, type Key } from "../../core/i18n/index.ts";
import { zh } from "../../core/i18n/zh/index.ts";

/**
 * The interface's words, looked up on the server (docs/requests/app-error.md): the sentence a response carries in
 * `error`, a task's text for whoever has no table (MCP, the AI, an old page). The page itself looks keys up with
 * `t()`; here the language is passed in, or is the server's own (the settings' choice; "system" = the Mac's first
 * language, as the app window sees it).
 */

export type ServerLang = "zh" | "en";
/** a page may also ask in the development pseudo-language: words still missing from the tables then stand out */
export type WordsLang = ServerLang | "pseudo";
export type Params = Record<string, string | number>;

type Table = Record<string, Record<string, unknown>>;

/** the Chinese table's entry: every key starts there */
function entry(key: string): unknown {
  const dot = key.indexOf(".");
  if (dot <= 0) return undefined;
  return (zh as Table)[key.slice(0, dot)]?.[key.slice(dot + 1)];
}

/** whether the entry takes parameters (a function in the table) */
export const hasParams = (key: string): boolean => typeof entry(key) === "function";

/** whether `s` names an entry of the tables */
export const isKey = (s: unknown): s is Key => typeof s === "string" && entry(s) !== undefined;

/** the entry's sentence in `lang` (a missing key reads as the key itself) */
export function wordsIn<K extends Key>(lang: WordsLang, key: K, ...args: Args<K>): string {
  return wordsOf(lang, key, args[0] as Params | undefined);
}

/** the same with the key and parameters as data (a stored task message, an error read back) */
export function wordsOf(lang: WordsLang, key: string, params?: Params): string {
  return (tIn as (l: WordsLang, k: string, p?: Params) => string)(lang, key, params ?? {});
}

let pref: "system" | ServerLang = "system";
let system: ServerLang | null = null;

/** the language the server speaks when no page asked: the settings' choice */
export function serverLang(): ServerLang {
  if (pref !== "system") return pref;
  const forced = process.env.AICUT_SYSTEM_LANG;
  if (forced === "zh" || forced === "en") return forced;
  return system ?? "zh";
}

/** the settings' choice changed (settings.ts calls this after every write, index.ts once at start) */
export function setLangPref(next: "system" | ServerLang | undefined): void {
  pref = next ?? "system";
}

/** what the Mac prefers, read once at start (system-lang.ts; Node's own locale is en-US whatever the Mac says) */
export function setSystemLang(next: ServerLang): void {
  system = next;
}

/** the language a request's page speaks (`x-aicut-lang`), or the server's own */
export function requestLang(header: string | undefined | null): WordsLang {
  return header === "zh" || header === "en" || header === "pseudo" ? header : serverLang();
}
