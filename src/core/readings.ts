/**
 * How a voice reads names it would get wrong: the AI respelled Italian titles so the cloned voice
 * says them right (Il mio tesoro → eel MEE-oh teh-ZOH-roh), and the transcript then showed the respelling. Like the
 * 「本机配音」读音表 (写法 → 读法): the voiceover's script keeps the name as written, the project keeps how it is
 * read, and only the text sent to the voice is respelled. Transcript, captions and re-reads all see the written name.
 */

/** A name as written (`text`) and the respelling the voice reads (`say`). */
export interface Reading { text: string; say: string }

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const LETTER = /^[\p{L}\p{N}]/u;

/** `from` as a whole word (a Latin name does not match inside a longer word; Chinese has no word edges). */
function pattern(from: string): string {
  const latin = (ch: string | undefined) => Boolean(ch && LETTER.test(ch) && !/\p{Script=Han}/u.test(ch));
  return `${latin([...from][0]) ? "(?<![\\p{L}\\p{N}])" : ""}${escape(from)}${latin([...from].pop()) ? "(?![\\p{L}\\p{N}])" : ""}`;
}

/** Replace every `from` with its `to`, longest first so a phrase wins over a name inside it. */
function replaceAll(text: string, pairs: Array<[string, string]>, flags: string): string {
  const list = pairs.filter(([from]) => from.trim()).sort((a, b) => b[0].length - a[0].length);
  if (!list.length) return text;
  const to = new Map(list.map(([from, t]) => [from.toLowerCase(), t]));
  return text.replace(new RegExp(list.map(([from]) => pattern(from)).join("|"), `gu${flags}`), (m) => to.get(m.toLowerCase()) ?? m);
}

/** The script as the voice reads it: each written name replaced by its respelling (any capitalisation). */
export function readAloud(script: string, readings: Reading[]): string {
  return replaceAll(script, readings.map((r) => [r.text, r.say]), "i");
}

/** A respelled script back to how it is written: each respelling replaced by its name. */
export function writtenScript(script: string, readings: Reading[]): string {
  return replaceAll(script, readings.map((r) => [r.say, r.text]), "");
}

/** A phonetic respelling: hyphenated syllables, the stressed one in capitals (MEE-oh, teh-ZOH-roh, DAHL-lah). */
const RESPELLING = /(?<![\p{L}\p{N}])[A-Za-z]+(?:-[A-Za-z]+)+(?![\p{L}\p{N}])/gu;
const STRESSED = /^[B-DF-HJ-NP-TV-Z]*[AEIOUY]+[B-DF-HJ-NP-TV-Z]*$/;

/** The respelled words of a script (MEE-oh, teh-ZOH-roh), each once. */
export function respellings(script: string): string[] {
  return [...new Set([...script.matchAll(RESPELLING)].map(([word]) => word).filter((word) => {
    const parts = word.split("-");
    // one syllable of 3–6 capitals around a vowel (ZOH, DAHL; not AI, GPT or USA), another in small letters
    return parts.some((s) => s.length >= 3 && s.length <= 6 && STRESSED.test(s)) && parts.some((s) => s === s.toLowerCase());
  }))];
}

/** Whether a script has phonetic respellings in it (so its written form should be found). */
export const hasRespelling = (script: string): boolean => respellings(script).length > 0;

/** Readings merged: a newer one for the same name replaces the older. */
export function mergeReadings(old: Reading[], add: Reading[]): Reading[] {
  const clean = add.map((r) => ({ text: r.text.trim(), say: r.say.trim() })).filter((r) => r.text && r.say && r.text !== r.say);
  return [...old.filter((r) => !clean.some((n) => n.text.toLowerCase() === r.text.toLowerCase())), ...clean];
}
