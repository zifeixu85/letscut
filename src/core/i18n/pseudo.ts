/**
 * The development pseudo language: English, about 40% longer, with accents and brackets, so text that is not in the
 * tables stands out (it stays plain) and layouts that break when words grow show up. Never shipped to users.
 */
const ACCENT: Record<string, string> = { a: "á", e: "é", i: "í", o: "ó", u: "ú", A: "Á", E: "É", I: "Í", O: "Ó", U: "Ú", c: "ç", n: "ñ", y: "ý" };

export function pseudo(s: string): string {
  const accented = s.replace(/\{[^}]*\}|./gu, (ch) => (ch.length > 1 ? ch : ACCENT[ch] ?? ch));
  const letters = s.replace(/[^A-Za-z]/g, "").length;
  const pad = letters > 0 ? " " + "~".repeat(Math.max(1, Math.round(letters * 0.4))) : "";
  return `[${accented}${pad}]`;
}
