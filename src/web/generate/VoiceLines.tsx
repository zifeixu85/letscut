import type { GenVoice } from "../../core/generate/plan.ts";
import { t } from "../../core/i18n/index.ts";
import type { PlanItemView } from "./api.ts";
import { mmss } from "./parts.tsx";
import type { ItemNow } from "./drafts.ts";
import { linePrice } from "./voice-money.ts";

/**
 * Lines a paid voice will read, on a waiting card (docs/requests/voice-card.md): one row each — the words, where it goes
 * and how long it is, its price (a line read before costs nothing). The voice and the stretch they cover are said once
 * above them when they all share a voice. A row opens the line to change its words or leave it out.
 */

/** 「我的声音（MiniMax）· 放在 00:03 · 平稳讲解」 */
export const lineWhere = (v: GenVoice): string =>
  [v.voiceName, v.replaceClipId ? t("generate.voice.redo") : t("generate.voice.at", { at: mmss(v.start) }), v.tone].filter(Boolean).join(" · ");

/** The line's number on its card (第 2 句), counting its lines in order. */
export const lineNo = (items: readonly PlanItemView[], id: string): number => items.filter((i) => i.kind === "voice").findIndex((i) => i.id === id) + 1;

/** 「我的声音（MiniMax）· 放在 00:42–01:05 · 约 21 秒」: what the lines share, once. */
export function VoiceSummary({ items }: { items: readonly PlanItemView[] }) {
  const voiced = items.flatMap((i) => (i.voice ? [i.voice] : []));
  const placed = voiced.filter((v) => !v.replaceClipId);
  if (!voiced.length) return null;
  const who = voiced[0]!.voiceName;
  const seconds = Math.round(voiced.reduce((s, v) => s + (v.seconds ?? 0), 0));
  if (!placed.length) return <p className="gen-from">{who}</p>;
  const from = Math.min(...placed.map((v) => v.start));
  const to = Math.max(...placed.map((v) => v.start + (v.seconds ?? 0)));
  return <p className="gen-from">{t("generate.voice.summary", { who, from: mmss(from), to: mmss(to), s: seconds })}</p>;
}

/** One waiting line: its words, then where and how long; the price at the end, 「改字」 there on hover. A click opens it. */
export function VoiceLine({ n, item, x, showVoice, onOpen }: { n: number; item: PlanItemView; x: ItemNow; showVoice: boolean; onOpen: () => void }) {
  const v = item.voice;
  const meta = [
    v ? (v.replaceClipId ? t("generate.voice.redo") : mmss(v.start)) : t("generate.voice.voiceover"),
    v?.seconds ? t("generate.voice.about", { s: Math.round(v.seconds) }) : "",
    showVoice ? v?.voiceName : "",
    v?.tone,
  ].filter(Boolean).join(" · ");
  return (
    <li>
      <button type="button" className={`gen-vline ${x.skip ? "off" : ""}`} onClick={onOpen}>
        <span className="gen-vline-n">{n}</span>
        <span className="gen-vline-main"><span className="gen-vline-text" data-user-content="">{x.prompt}</span><span className="gen-vline-meta">{meta}</span></span>
        <span className="gen-vline-end">
          <span className="gen-vline-price">{x.loading ? <i className="spin" /> : x.skip ? t("generate.voice.skipped") : linePrice(v, x.credits)}</span>
          <span className="gen-vline-edit" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>{t("generate.voice.edit")}
          </span>
        </span>
      </button>
    </li>
  );
}
