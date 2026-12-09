import { cloneElement, Fragment, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { t } from "../../core/i18n/index.ts";
import { VideoPopover } from "../components/MediaPreview.tsx";
import { api } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { LINK_PARTS, SEC_RANGE, TIME_ONLY, TOKEN, linkTarget, parseClock, shortUrl, type LinkTarget as Target } from "../lib/chat-text.ts";
import { openProjectWindow, projectHref } from "./ChatCards.tsx";
import { TimeChip } from "./ChatTimeChip.tsx";

/**
 * Small, safe Markdown renderer for agent replies (no HTML passthrough): headings, paragraphs, lists,
 * tables, blockquotes, fenced code, **bold**, `code`, links. Timeline timestamps (mm:ss, hh:mm:ss, ranges,
 * "1.2–3.4 秒") become buttons that seek the preview. Links to a project open it in a new window, links to
 * project media play in place, local file paths show the file in Finder, web links open in the browser.
 */

function LinkChip({ label, target }: { label: string; target: Target }) {
  const [playing, setPlaying] = useState(false);
  const toast = useEditor((s) => s.toast);
  if (target.kind === "web") return <a className="md-link" href={target.url} target="_blank" rel="noopener noreferrer" title={t("editor.chat.md.openWebTip", { url: target.url })}>{label}</a>;
  if (target.kind === "project") {
    return (
      <button type="button" className="md-link chip-link" title={t("editor.chat.md.openProjectTip")}
        onClick={() => { if (!openProjectWindow(target.projectId)) location.assign(projectHref(target.projectId)); }}>
        <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>{label}
      </button>
    );
  }
  if (target.kind === "media") {
    return (
      <>
        <button type="button" className="md-link chip-link" title={t("editor.chat.md.playTip")} onClick={() => setPlaying(true)}>
          <svg width="9" height="9" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" fill="currentColor" /></svg>{label}
        </button>
        {playing && <VideoPopover src={target.path} poster={`${target.path}/poster.jpg`} title={label} onClose={() => setPlaying(false)} />}
      </>
    );
  }
  return (
    <button type="button" className="md-link chip-link" title={t("editor.chat.md.revealTip", { path: target.path })} onClick={() => void api.reveal(target.path).catch((e) => toast({ tone: "error", text: errText(e) }))}>
      <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" /></svg>{label}
    </button>
  );
}
function Inline({ text }: { text: string }) {
  const parts = text.split(TOKEN);
  return (
    <>
      {parts.map((part, i) => {
        if (!part) return null;
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
        const link = LINK_PARTS.exec(part);
        if (link) {
          const target = linkTarget(link[2]!);
          return target ? <LinkChip key={i} label={link[1]!} target={target} /> : <Fragment key={i}>{link[1]}</Fragment>;
        }
        // a bare address, or one written <https://…>: the brackets are Markdown, not text
        const address = /^<https?:\/\/[^\s<>]+>$/.test(part) ? part.slice(1, -1) : part;
        if (/^https?:\/\//.test(address)) {
          const target = linkTarget(address);
          return target ? <LinkChip key={i} label={target.kind === "web" ? shortUrl(address) : target.kind === "project" ? t("editor.chat.md.openProject") : target.kind === "media" ? t("editor.chat.md.play") : address} target={target} /> : <Fragment key={i}>{address}</Fragment>;
        }
        if (part.startsWith("**")) return <strong key={i}><Inline text={part.slice(2, -2)} /></strong>;
        if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
        const clock = TIME_ONLY.exec(part);
        if (clock && part.trim() === "9:16") return <Fragment key={i}>{part}</Fragment>; // aspect ratio, not a time
        if (clock) return <TimeChip key={i} label={part} start={parseClock(clock[1]!)} end={clock[2] ? parseClock(clock[2]) : undefined} />;
        const r = SEC_RANGE.exec(part);
        if (r) return <TimeChip key={i} label={part} start={Number(r[1])} end={Number(r[2])} />;
        return <Fragment key={i}>{part}</Fragment>;
      })}
    </>
  );
}

const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isSeparator = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
const LIST = /^\s*([-*•]|\d+[.、)])\s+/;

/** `content`: what someone wrote (the user or the AI), so each block is marked as user content and not checked for untranslated words */
export function Markdown({ text, content = false }: { text: string; content?: boolean }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    if (line.trim().startsWith("```")) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) body.push(lines[i++]!);
      i++;
      out.push(<pre key={key++}><code>{body.join("\n")}</code></pre>);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      out.push(<p key={key++} className={`md-h md-h${h[1]!.length}`}><Inline text={h[2]!} /></p>);
      i++;
      continue;
    }
    if (isTableRow(line) && i + 1 < lines.length && isSeparator(lines[i + 1]!)) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i]!)) rows.push(cells(lines[i++]!));
      out.push(
        <div key={key++} className="md-table">
          <table>
            <thead><tr>{head.map((c, j) => <th key={j}><Inline text={c} /></th>)}</tr></thead>
            {/* each cell's text sits in a box with a minimum width: a narrow chat scrolls the table instead of stacking a column one character per line */}
            <tbody>{rows.map((r, ri) => <tr key={ri}>{head.map((_, j) => <td key={j}><div className="md-cell"><Inline text={r[j] ?? ""} /></div></td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (line.startsWith(">")) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.startsWith(">")) body.push(lines[i++]!.replace(/^>\s?/, ""));
      out.push(<blockquote key={key++}><Inline text={body.join(" ")} /></blockquote>);
      continue;
    }
    if (LIST.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (i < lines.length && LIST.test(lines[i]!)) items.push(lines[i++]!.replace(LIST, ""));
      const Tag = ordered ? "ol" : "ul";
      out.push(<Tag key={key++}>{items.map((it, j) => <li key={j}><Inline text={it} /></li>)}</Tag>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !LIST.test(lines[i]!) && !isTableRow(lines[i]!) && !/^#{1,4}\s/.test(lines[i]!) && !lines[i]!.startsWith(">") && !lines[i]!.trim().startsWith("```")) para.push(lines[i++]!);
    out.push(<p key={key++}>{para.map((l, j) => <Fragment key={j}>{j > 0 && <br />}<Inline text={l} /></Fragment>)}</p>);
  }
  return <>{content ? out.map((el) => (isValidElement(el) ? cloneElement(el as ReactElement<Record<string, unknown>>, { "data-user-content": "" }) : el)) : out}</>;
}
