/**
 * The interface's words (docs/i18n.md): `t("home.recent")`, `t("task.queuedAt", { n: 3 })`.
 * Chinese tables (zh/) are the source; each other language's table has the same shape, checked by the compiler.
 * A key that is not in the table shows as the key itself (and is reported once), never as a blank.
 */
import { en } from "./en/index.ts";
import { lang, type Lang } from "./lang.ts";
import { pseudo } from "./pseudo.ts";
import { zh, type Dict } from "./zh/index.ts";

export { BRAND, BRAND_MARK } from "./brand.ts";
export * as fmt from "./fmt.ts";
export { lang, langPref, langTag, LANG_NAMES, LANG_PREFS, LANGS, resolveLang, storeLangPref, useLang, type Lang, type LangPref } from "./lang.ts";

type Area = keyof Dict & string;
/** every key: `<area>.<name>` */
export type Key = { [A in Area]: `${A}.${keyof Dict[A] & string}` }[Area];
type EntryAt<K> = K extends `${infer A}.${infer R}` ? (A extends Area ? (R extends keyof Dict[A] ? Dict[A][R] : never) : never) : never;
/** a function entry takes its parameters; a plain string takes none */
export type Args<K> = EntryAt<K> extends (p: infer P) => string ? [params: P] : [];

type Table = Record<string, Record<string, unknown>>;
const warned = new Set<string>();

function lookup(table: Table, key: string): unknown {
  const dot = key.indexOf(".");
  return table[key.slice(0, dot)]?.[key.slice(dot + 1)];
}

export function t<K extends Key>(key: K, ...args: Args<K>): string {
  return say(lang(), key, args[0]);
}

/**
 * The same words in a given language, without looking at the page: for the server, which answers each request in the
 * language of the settings file (docs/requests/app-error.md).
 */
export function tIn<K extends Key>(l: Lang, key: K, ...args: Args<K>): string {
  return say(l, key, args[0]);
}

function say(l: Lang, key: string, params: unknown): string {
  const entry = lookup((l === "zh" ? zh : en) as Table, key);
  if (entry === undefined) {
    if (!warned.has(key)) { warned.add(key); console.warn(`[i18n] 词条表里没有 ${key}`); }
    return key;
  }
  const s = typeof entry === "function" ? (entry as (p: unknown) => string)(params) : String(entry);
  return l === "pseudo" ? pseudo(s) : s;
}

/**
 * Words for data that has an id (a capability, a market bundle, a platform): the table's entry when the table holds
 * the same Chinese as the data, otherwise the data's own text (so a changed or unknown item never shows stale words). For data the tables do not cover yet (docs/i18n.md 第五节).
 */
export function tOr(key: string, fallback: string): string {
  // only words the table knows: when the data's text is no longer the one the Chinese table copied, show the data
  if (lookup(zh as Table, key) !== fallback) return fallback;
  const l = lang();
  const entry = lookup((l === "zh" ? zh : en) as Table, key);
  if (typeof entry !== "string") return fallback;
  return l === "pseudo" ? pseudo(entry) : entry;
}

/** a language's name in the interface language (Intl): "es" → "Spanish"; in Chinese the data's own name when given */
export function languageName(code: string, zhName?: string): string {
  if (lang() === "zh" && zhName) return zhName;
  try { return new Intl.DisplayNames([lang() === "zh" ? "zh-CN" : "en"], { type: "language" }).of(code) ?? code; } catch { return code; }
}
/** a country or region's name in the interface language: "MX" → "Mexico"; in Chinese the data's own name when given */
export function regionName(code: string, zhName?: string): string {
  if (lang() === "zh" && zhName) return zhName;
  try { return new Intl.DisplayNames([lang() === "zh" ? "zh-CN" : "en"], { type: "region" }).of(code) ?? code; } catch { return code; }
}

/** a key held as data (a list of options, a table of steps), turned into words where it is shown */
export const keyOf = <K extends Key>(k: K): K => k;
