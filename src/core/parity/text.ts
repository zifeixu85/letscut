/**
 * Captions against the script, character by character. Both are compared without spaces, punctuation and
 * symbols (captions drop and change those on purpose) and with full-width forms folded, so what remains is
 * what was said. The texts are nearly the same, so a two-pointer walk that re-synchronises after each
 * difference finds the edits (a substitution, a missing or extra run) quickly even for a 24-minute script.
 */

export const normalizeText = (s: string) => s.replace(/\[\[|\]\]/g, "").normalize("NFKC").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();

export interface TextEdit {
  /** position in the normalized script */
  at: number;
  expected: string;
  got: string;
  /** a little of the script around it, for the report */
  context: string;
}

export interface TextDiff { equal: boolean; expectedLength: number; gotLength: number; /** characters that differ */ distance: number; /** share of the script said the same in the captions */ match: number; edits: TextEdit[] }

const ANCHOR = 6;

/** Where a and b agree again after a difference at (i, j): the nearest pair of offsets with ANCHOR equal characters. */
function resync(a: string, b: string, i: number, j: number, reach: number): [number, number] | null {
  for (let span = 1; span <= reach; span++) {
    for (let da = 0; da <= span; da++) {
      const db = span - da;
      if (i + da > a.length || j + db > b.length) continue;
      const atEnd = i + da === a.length && j + db === b.length;
      if (atEnd || (a.substr(i + da, ANCHOR) === b.substr(j + db, ANCHOR) && i + da + ANCHOR <= a.length)) return [da, db];
    }
  }
  return null;
}

export function diffText(script: string, captions: string, maxEdits = 400): TextDiff {
  const a = normalizeText(script);
  const b = normalizeText(captions);
  const edits: TextEdit[] = [];
  let i = 0, j = 0, distance = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; continue; }
    const hit = resync(a, b, i, j, 80) ?? resync(a, b, i, j, 600) ?? [a.length - i, b.length - j];
    const [da, db] = hit;
    edits.push({ at: i, expected: a.slice(i, i + da), got: b.slice(j, j + db), context: a.slice(Math.max(0, i - 8), i + da + 8) });
    distance += Math.max(da, db);
    i += da;
    j += db;
    if (edits.length >= maxEdits) { distance += Math.max(a.length - i, b.length - j); break; }
  }
  return { equal: edits.length === 0, expectedLength: a.length, gotLength: b.length, distance, match: a.length ? Math.max(0, 1 - distance / a.length) : 1, edits };
}
