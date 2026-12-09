/**
 * Words put back together as text (an English transcript ran together as 「Here'ssomething…」 and
 * scrolled sideways). Words of space-separated scripts — English, the Italian names in a Chinese talk, Korean — get a
 * space between them; Chinese and Japanese characters, and the punctuation that leans on a word, get none.
 */

/** Scripts written without spaces between words, with their full-width punctuation. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}　-〿＀-￯]/u;
/** punctuation that sits against the word before it (notice. / others, / don 't) */
const CLOSING = /^[,.!?;:%)\]}”’'…»]/u;
/** punctuation that sits against the word after it */
const OPENING = /[([{“‘«¿¡]$/u;

/** What goes between two words in a row: a space, or nothing. */
export function wordGap(prev: string, next: string): string {
  if (!prev || !next || /\s$/u.test(prev) || /^\s/u.test(next)) return "";
  const last = [...prev].pop()!;
  const first = [...next][0]!;
  if (UNSPACED.test(last) || UNSPACED.test(first) || CLOSING.test(next) || OPENING.test(prev)) return "";
  return " ";
}

/** Words as one text: 「现在把片子交给它」, 「Here's something you'll notice. Many tenors」, 「唱Il mio tesoro」. */
export function joinWords(texts: readonly string[]): string {
  let out = "";
  for (const t of texts) out += wordGap(out, t) + t;
  return out;
}

const FULL_STOP = /[\p{L}\p{N}]\.["”’)]*$/u;
/** a full stop that does not end a sentence: Mr. / e.g. / U.S. / a single letter */
const ABBREVIATION = /^\s*(?:mr|mrs|ms|dr|vs|etc|\p{L}(?:\.\p{L})*)\.["”’)]*$/iu;

/** A word of a space-separated script that ends a sentence with a full stop (notice.), not an abbreviation (Mr.). */
export function endsWithFullStop(word: string): boolean {
  return FULL_STOP.test(word) && !ABBREVIATION.test(word);
}

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const WORD = /[\p{L}\p{N}\p{M}]+(?:['’.-][\p{L}\p{N}\p{M}]+)*/gu;

/**
 * How long a text is, counted the way a word processor does: every Chinese or Japanese character, and every word of
 * other scripts. Shown as 字 when most of it is characters, as 词 when most of it is words.
 */
export function textSize(text: string): { n: number; unit: "字" | "词" } {
  const chars = text.match(CJK_CHAR)?.length ?? 0;
  const words = text.replace(CJK_CHAR, " ").match(WORD)?.length ?? 0;
  return { n: chars + words, unit: chars >= words ? "字" : "词" };
}

/** 「287 词」, 「1203 字」. */
export function sizeLabel(text: string): string {
  const s = textSize(text);
  return `${s.n} ${s.unit}`;
}

/** Scripts that tell the language apart and the language each is read in: Chinese, Japanese and Korean by the character, the others by the word. */
const SCRIPT_LANG: ReadonlyArray<[RegExp, string]> = [
  [/\p{Script=Han}/gu, "zh-CN"],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/gu, "ja-JP"],
  [/\p{Script=Hangul}/gu, "ko-KR"],
  [/\p{Script=Thai}+/gu, "th-TH"],
  [/\p{Script=Devanagari}+/gu, "hi-IN"],
  [/\p{Script=Arabic}+/gu, "ar-SA"],
  [/\p{Script=Cyrillic}+/gu, "ru-RU"],
  [/\p{Script=Latin}+/gu, "en-US"],
];

/**
 * The language a voice should read `text` in (BCP 47), told by the script most of it is in: 「我用 ChatGPT 写稿」 is
 * Chinese, Japanese counts its kanji too. Latin letters are taken as English (a Spanish or French line has to say
 * so); Chinese when there are no letters at all.
 */
export function textLang(text: string): string {
  const n = SCRIPT_LANG.map(([script, lang]) => [lang, text.match(script)?.length ?? 0] as const);
  const han = n[0]![1];
  const best = n.map(([lang, k]) => [lang, lang === "ja-JP" && k ? k + han : k] as const).reduce((a, b) => (b[1] > a[1] ? b : a));
  return best[1] ? best[0] : "zh-CN";
}
