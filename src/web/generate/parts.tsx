import { useEffect, useState } from "react";
import { round2, type GenKind, type ItemKind } from "../../core/generate/plan.ts";
import { I } from "../components/icons.tsx";
import { fmt as f, t } from "../../core/i18n/index.ts";
import { genApi, type Limits, type PlanItemView } from "./api.ts";

/** Small pieces the dock, the chat line and the inspector share. */

export const fmt = (n: number): string => f.num(round2(n), { maximumFractionDigits: 2 });
export const mmss = (s: number): string => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
export const hhmm = (iso?: string): string => (iso ? f.date(iso, { hour: "2-digit", minute: "2-digit", hour12: false }) : "");
export const KIND_NAME: Record<GenKind, string> = { video: t("generate.kind.video"), image: t("generate.kind.image"), music: t("generate.kind.music") };

/** Where a finished version shows: a video's poster, the picture itself. */
export const versionUrl = (projectId: string, kind: GenKind, assetId: string): string => (kind === "video" ? `/media/${projectId}/${assetId}/poster.jpg` : `/media/${projectId}/${assetId}`);

export function Coin({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <ellipse cx="12" cy="7" rx="7" ry="3" /><path d="M5 7v5c0 1.7 3.1 3 7 3s7-1.3 7-3V7" /><path d="M5 12v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5" />
    </svg>
  );
}

/** The dock's own mark, on its round button and its notices: two cards stacked, what it holds. */
export function DockGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="8" width="12" height="12" rx="3" /><path d="M8 4.5h8.5A3.5 3.5 0 0 1 20 8v8.5" />
    </svg>
  );
}

/** A small chevron: right for 「go in」, left for 「back」, down for a dropdown. */
export function Chev({ dir = "right", size = 14 }: { dir?: "right" | "left" | "down"; size?: number }) {
  const d = dir === "down" ? "m6 9 6 6 6-6" : dir === "left" ? "m15 6-6 6 6 6" : "m9 6 6 6-6 6";
  return <svg className="gen-chev" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}

/** after a picture failed to load: when to ask again (a version just made may not have its poster yet) */
const RETRY_MS = [2000, 4000, 8000];

/**
 * A picture that may not be ready yet — a version just made whose poster is still being cut, a file still being
 * written. A failed load is asked again (with ?r=n, so the browser does not reuse the failure); until it loads, and if
 * it never does, nothing is drawn, so what is underneath (the kind's icon) shows, never the broken-image mark.
 * Give it `key={src}` so a new picture starts over.
 */
export function Picture({ src, alt = "" }: { src: string; alt?: string }) {
  const [tries, setTries] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!failed || tries >= RETRY_MS.length) return;
    const timer = setTimeout(() => { setTries((n) => n + 1); setFailed(false); }, RETRY_MS[tries]);
    return () => clearTimeout(timer);
  }, [failed, tries]);
  if (failed) return null;
  return <img src={tries ? `${src}${src.includes("?") ? "&" : "?"}r=${tries}` : src} alt={alt} onError={() => setFailed(true)} />;
}

/** A picture for a task or an item: a finished version or the still it starts from, over the kind's icon. */
export function Thumb({ projectId, kind, assetId, frame, className = "" }: { projectId: string; kind: ItemKind; assetId?: string; frame?: string; className?: string }) {
  // a music version or a read line has no picture: its glyph stands in for it
  const src = kind === "music" || kind === "voice" ? null : assetId ? versionUrl(projectId, kind, assetId) : frame ? genApi.frameUrl(projectId, frame) : null;
  return (
    <span className={`gen-th ${kind === "voice" ? "music" : kind} ${className}`}>
      {kind === "video" ? <I.film size={16} /> : kind === "music" ? <I.music size={16} /> : kind === "voice" ? <I.volume size={16} /> : <I.image size={16} />}
      {src && <Picture key={src} src={src} />}
    </span>
  );
}

/** What the item is for, after its timeline time (once, when the label starts with it too: 「00:03 深夜城市空镜」). */
export function Label({ item }: { item: Pick<PlanItemView, "at" | "label"> }) {
  const tc = item.at !== undefined ? mmss(item.at) : null;
  return <>{tc && <span className="tc">{tc}</span>}{tc && item.label.startsWith(tc) ? item.label.slice(tc.length).trim() : item.label}</>;
}

/** Every picture this item would send, each one visible (first / last frame, references). */
export function Stills({ projectId, item }: { projectId: string; item: PlanItemView }) {
  const all = [...(item.first ? [{ f: item.first, what: t("generate.still.first") }] : []), ...(item.last ? [{ f: item.last, what: t("generate.still.last") }] : []), ...(item.references ?? []).map((f, k) => ({ f, what: t("generate.still.reference", { n: k + 1 }) }))];
  if (!all.length) return null;
  return (
    <div className="gen-stills" aria-label={t("generate.still.list")}>
      {all.map(({ f, what }) => (
        <a key={`${what}${f.file}`} href={genApi.frameUrl(projectId, f.file)} target="_blank" rel="noreferrer" title={t("generate.still.tip", { what, ...(f.at !== undefined ? { where: t("generate.still.atTimeline", { at: mmss(f.at) }) } : f.from ? { where: f.from } : {}) })}>
          <Picture key={f.file} src={genApi.frameUrl(projectId, f.file)} alt={what} /><span>{what}</span>
        </a>
      ))}
    </div>
  );
}

/** Today's spending against the daily limit as a thin line with no track: what is spent, then this, in the theme colour. */
export function Budget({ limits, total }: { limits: Limits; total: number }) {
  const cap = Math.max(1, limits.perDay);
  const used = Math.min(100, (limits.spentToday / cap) * 100);
  const add = Math.min(100 - used, (total / cap) * 100);
  return (
    <span className="gen-meter" title={t("generate.budget.tip")} aria-hidden="true"><i className="spent" style={{ width: `${used}%` }} /><i className="this" style={{ width: `${add}%` }} /></span>
  );
}

/** 「今天 49.6 → 50.4 / 600」 beside the line */
export const budgetText = (limits: Limits, total: number): string => t("generate.budget.line", { spent: fmt(limits.spentToday), after: fmt(limits.spentToday + total), cap: fmt(limits.perDay) });
