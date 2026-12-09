/**
 * Numbers, dates, lists and plurals. Dates and numbers follow the system's region (an English interface on a Chinese
 * system still writes 2026/11/13, i18n-plan 第 9 节第 8 条); lists and plurals follow the interface language.
 */
import { lang, langTag } from "./lang.ts";

export const num = (n: number, opts?: Intl.NumberFormatOptions): string => new Intl.NumberFormat(undefined, opts).format(n);
export const date = (d: Date | string | number, opts: Intl.DateTimeFormatOptions = { dateStyle: "medium" }): string =>
  new Intl.DateTimeFormat(undefined, opts).format(new Date(d));
/** 「a、b、c」（narrow：中文和以前的 join("、") 一字不差，long 会出「a、b和c」） / “a, b, and c” */
export const list = (items: readonly string[]): string =>
  lang() === "zh" ? new Intl.ListFormat("zh-CN", { type: "conjunction", style: "narrow" }).format(items) : new Intl.ListFormat("en", { type: "conjunction" }).format(items);

/** one form in Chinese; "1 clip" / "6 clips" in English: give the English forms, Chinese takes `other` */
export function plural(n: number, forms: { one: string; other: string }): string {
  const rule = new Intl.PluralRules(langTag(lang() === "zh" ? "zh" : "en")).select(n);
  return rule === "one" ? forms.one : forms.other;
}
