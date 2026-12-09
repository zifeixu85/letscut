import { useEffect, useState } from "react";
import { fileReach, MIN_PAST, slowFill, speedText, type ExtendSide, type PastFile } from "../../core/generate/extend.ts";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { fmt, t } from "../../core/i18n/index.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { genApi, type ExtendQuote } from "./api.ts";
import { openGenerationTask } from "./GenerationDock.tsx";
import "./generate.css";
import { approxCost } from "../keys/cost.ts";

/**
 * Lengthening a clip past the end of its file (docs/research/2026-10-31-extend-clip.md). While an edge is dragged past
 * the file the timeline stripes that part (PastFileMark); on release it opens this menu there. 「AI 接着生成」 opens a
 * card in the dock, where the user confirms the price; 「放慢补上」 slows the clip to fill the gap, free. Before the start
 * of the file no model can make what comes first, so there the clip moves earlier and the new part follows it.
 */

export interface ExtendMenuProps {
  projectId: string;
  clipId: string;
  side: ExtendSide;
  /** how far past the file the drag went (µs) */
  extra: number;
  /** where the pointer let go (viewport pixels) */
  x: number;
  y: number;
  onClose: () => void;
}

const secs = (us: number): string => fmt.num(us / 1e6, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** a gauge turned down: slower */
const Slower = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="m12 14-3.5-3.5" /><path d="M3.34 19a10 10 0 1 1 17.32 0" /></svg>
);

export function ExtendMenu({ projectId, clipId, side, extra, x, y, onClose }: ExtendMenuProps) {
  const project = useEditor((s) => s.project);
  const edit = useEditor((s) => s.edit);
  const toast = useEditor((s) => s.toast);
  const [quote, setQuote] = useState<ExtendQuote | { error: string } | null>(null);

  useEffect(() => {
    let live = true;
    genApi.extendPrice(projectId, { clipId, seconds: extra / 1e6, side }).then((q) => { if (live) setQuote(q); }, (e: unknown) => { if (live) setQuote({ error: errText(e) }); });
    return () => { live = false; };
  }, [projectId, clipId, side, extra]);

  const clip = project?.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const file = clip?.assetId ? project?.assets.find((a) => a.id === clip.assetId) : undefined;
  const reach = clip && file ? fileReach(clip, file.duration) : null;
  const slow = clip && file && reach ? slowFill(clip, file.duration, { side, reach: side === "end" ? reach.end : reach.start, extra }) : null;

  const make = () => genApi.extend(projectId, { clipId, seconds: extra / 1e6, side })
    .then(({ plan }) => openGenerationTask(plan.id), (e: unknown) => toast({ tone: "error", text: errText(e) }));
  const how = side === "end" ? t("generate.extend.howEnd") : t("generate.extend.howStart", { s: secs(extra) });
  const priced = (q: ExtendQuote) => t("generate.extend.hint", { how, ...(q.seconds * 1e6 - extra > 50_000 ? { seconds: q.seconds } : {}), price: q.credits === null ? null : approxCost(q.credits) });
  const items: MenuEntry[] = [
    {
      label: t("generate.extend.generate", { s: secs(extra) }), icon: <I.sparkle size={14} />,
      hint: !quote ? t("generate.extend.pricing", { how }) : "error" in quote ? quote.error : priced(quote),
      disabled: Boolean(quote && "error" in quote), onSelect: () => void make(),
    },
    {
      label: t("generate.extend.slow"), icon: <Slower />,
      hint: !slow ? t("generate.extend.noClip") : slow.ok ? t("generate.extend.slowOk", { speed: speedText(slow.speed) }) : t("generate.extend.slowTooMuch", { speed: speedText(slow.speed) }),
      disabled: !slow?.ok,
      onSelect: () => { if (slow?.ok) void edit([{ type: "updateClip", clipId, patch: { speed: slow.speed, duration: slow.duration, start: slow.start, in: slow.in } }], t("generate.extend.slowUndo", { speed: speedText(slow.speed) })); },
    },
  ];
  return <ContextMenu x={x} y={y} items={items} onClose={onClose} />;
}

/** The part of a drag past the end (or start) of the clip's file, striped, saying how long it is. */
export function PastFileMark({ past, zoom, height }: { past: PastFile; zoom: number; height: number }) {
  if (past.extra < MIN_PAST) return null;
  const from = past.side === "end" ? past.reach : past.reach - past.extra;
  return (
    <div className={`gen-past ${past.side}`} style={{ transform: `translateX(${(from / 1e6) * zoom}px)`, width: (past.extra / 1e6) * zoom, height }} aria-hidden="true">
      <span>{t("generate.extend.past", { s: secs(past.extra) })}</span>
    </div>
  );
}
