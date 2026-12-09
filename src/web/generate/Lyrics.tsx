import { useState } from "react";
import { MUSIC_LYRICS_MAX } from "../../core/generate/plan.ts";
import { t } from "../../core/i18n/index.ts";

/** Lines of a song's words shown before the rest is folded. */
const PEEK = 4;

const linesOf = (text: string): string[] => text.split("\n").filter((l) => l.trim());
/** a section tag like [Verse]: shown, but not counted as a sung line */
const isTag = (line: string): boolean => /^\s*\[[^\]]*\]\s*$/.test(line);

/** The lines up to and including the n-th sung one (the tags before it come along, none after it). */
function firstSung(lines: readonly string[], n: number): string[] {
  let sung = 0;
  const out: string[] = [];
  for (const line of lines) {
    if (sung === n) break;
    out.push(line);
    if (!isTag(line)) sung++;
  }
  return out;
}

/**
 * A song's words on the card's list, seen before it is confirmed (a song that is sung): the first lines, the rest
 * folded, and a way into the item to change them.
 */
export function LyricsPeek({ lyrics, onEdit }: { lyrics: string; onEdit: () => void }) {
  const [open, setOpen] = useState(false);
  const lines = linesOf(lyrics);
  const sung = lines.filter((l) => !isTag(l)).length;
  const more = sung > PEEK;
  return (
    <div className="gen-lyrics">
      <span className="gen-lyrics-head">{t("generate.lyrics.title")}</span>
      <p className="gen-lyrics-text">{(open || !more ? lines : firstSung(lines, PEEK)).map((l, k) => <span key={k} className={isTag(l) ? "tag" : undefined}>{l}</span>)}</p>
      <span className="gen-lyrics-actions">
        {more && <button type="button" className="gen-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t("generate.text.less") : t("generate.lyrics.showAll", { n: sung })}</button>}
        <button type="button" className="gen-link" onClick={onEdit}>{t("generate.lyrics.edit")}</button>
      </span>
    </div>
  );
}

/** The words of a song, editable on the item: empty means instrumental. Long words show their first lines until opened. */
export function LyricsField({ value, onCommit }: { value: string; onCommit: (lyrics: string) => void }) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const count = text.split("\n").length;
  const commit = () => { const v = text.trim(); if (v !== value) onCommit(v); };
  const rows = open ? Math.min(count + 1, 30) : Math.min(Math.max(count, 3), PEEK + 2);
  return (
    <div className="gen-field">
      <span className="l">
        {t("generate.lyrics.title")}
        {count > PEEK + 2 && <button type="button" className="gen-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t("generate.text.less") : t("generate.lyrics.showRows", { n: count })}</button>}
        <em>{text.trim() ? t("generate.lyrics.sung", { n: text.trim().length }) : t("generate.lyrics.emptyHint")}</em>
      </span>
      {/* Esc closes the dock with the box still focused: keep what was typed first */}
      <textarea aria-label={t("generate.lyrics.title")} value={text} rows={rows} maxLength={MUSIC_LYRICS_MAX} placeholder={t("generate.lyrics.placeholder")}
        onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Escape") commit(); }} />
    </div>
  );
}
