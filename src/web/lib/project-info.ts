import { modelName } from "../../core/agent-models.ts";
import { CAPTION_TEMPLATES } from "../../core/captions.ts";
import { projectDuration, type Project, type TrackKind } from "../../core/model.ts";
import { aspectLabel } from "../../core/project.ts";
import { costOf, paidUsd, spendName, unsureOf, type Cost } from "../../core/usage-cost.ts";
import type { SpendLine, UsageSummary } from "./api.ts";
import { t } from "../../core/i18n/index.ts";
import { named } from "./catalog.ts";

/** the caption template's name in the interface language */
const captionTemplateName = (id: string | undefined): string | undefined => {
  const x = CAPTION_TEMPLATES.find((tpl) => tpl.id === id);
  return x ? named("tpl", x).name : undefined;
};

/** How many of a list's items stay visible before the rest fold behind one button. */
export const FOLD_KEEP = 3;

/**
 * A long list in a chat card: the first few items, the rest folded. Folding one item saves no space,
 * so a list folds only when it would hide at least two.
 */
export function foldList<T>(items: readonly T[], open: boolean, keep = FOLD_KEEP): { shown: readonly T[]; hidden: number; foldable: boolean } {
  const foldable = items.length > keep + 1;
  if (!foldable || open) return { shown: items, hidden: 0, foldable };
  return { shown: items.slice(0, keep), hidden: items.length - keep, foldable };
}

/** one timeline line: 「画中画 2 段」 */
const KIND_COUNT: Record<TrackKind, (n: number) => string> = {
  video: (n) => t("editor.project.count.video", { n }),
  overlay: (n) => t("editor.project.count.overlay", { n }),
  caption: (n) => t("editor.project.count.caption", { n }),
  text: (n) => t("editor.project.count.text", { n }),
  voice: (n) => t("editor.project.count.voice", { n }),
  music: (n) => t("editor.project.count.music", { n }),
  sfx: (n) => t("editor.project.count.sfx", { n }),
};
const KIND_ORDER: TrackKind[] = ["video", "overlay", "caption", "text", "voice", "music", "sfx"];

export interface ProjectFacts {
  aspect: string;
  size: string;
  fps: number;
  duration: number;
  /** clips on the timeline by kind, in timeline order, only kinds that have any */
  counts: Array<{ kind: TrackKind; label: string }>;
  assets: { total: number; used: number };
  /** caption template name, when the video has captions */
  captions?: string;
  /** extra output sizes besides the main one */
  extra: string[];
  /** music level while someone speaks, in percent, when there is music */
  duckTo?: number;
}

/** What the inspector shows about the whole video when no clip is selected. */
export function projectFacts(p: Project): ProjectFacts {
  const { width, height, fps } = p.settings;
  const byKind = new Map<TrackKind, number>();
  for (const t of p.tracks) byKind.set(t.kind, (byKind.get(t.kind) ?? 0) + t.clips.length);
  const counts = KIND_ORDER.filter((k) => (byKind.get(k) ?? 0) > 0).map((k) => ({ kind: k, label: KIND_COUNT[k](byKind.get(k) ?? 0) }));
  const used = new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.assetId).filter(Boolean)));
  return {
    aspect: aspectLabel(width, height),
    size: `${width}×${height}`,
    fps,
    duration: projectDuration(p),
    counts,
    assets: { total: p.assets.length, used: p.assets.filter((a) => used.has(a.id)).length },
    captions: byKind.get("caption") ? captionTemplateName(p.settings.captionTemplate) : undefined,
    extra: (p.settings.formats ?? []).map((f) => f.id),
    duckTo: byKind.get("music") && p.settings.ducking !== false ? Math.round(p.settings.duckTo * 100) : undefined,
  };
}

/** 980 / 85.3k / 1.24M */
export function tokenCount(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

/** ¥6.10; a cost under one fen is not shown as nothing. */
export function yuanText(n: number): string {
  if (!n) return "¥0";
  return n < 0.01 ? "<¥0.01" : `¥${n.toFixed(2)}`;
}

/** $7.35, likewise. */
export function usdText(n: number): string {
  if (!n) return "$0";
  return n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`;
}

export interface UsageLine { key: string; label: string; value: string; detail: string }

export interface UsageTotal extends Cost { tokens: number }

/** The 「AI 消耗」 totals: API 费用, 积分 and tokens, each on its own. */
export function usageTotal(u: UsageSummary): UsageTotal {
  return { tokens: u.agent.input + u.agent.output, ...costOf(u.spend, paidUsd(u)) };
}

/** The API 费用 total: what the user's own keys paid network services. Local agents' tokens are never turned into money. */
export function apiCostText(u: UsageSummary): string {
  return usdText(paidUsd(u));
}

/** Whether there is a real paid amount to show: a $0 tile would read as a statement. */
export function hasApiCost(u: UsageSummary): boolean {
  return paidUsd(u) > 0;
}

/** Behind the API 费用's 「?」: what the figure is. */
export function apiNote(): string {
  return t("editor.project.apiNote");
}

/** Behind the token total's 「?」: what they were. */
export function tokenNote(u: UsageSummary): string {
  const a = u.agent;
  return [t("editor.project.tokenIo", { input: tokenCount(a.input), cached: tokenCount(a.cached), output: tokenCount(a.output) }), t("editor.project.tokenSub")].join("\n");
}

/** Behind 「?」 when part of a total was never confirmed (a request that timed out); "" when every charge is sure. */
export function unsureNote(u: Pick<UsageSummary, "spend">): string {
  const unsure = unsureOf(u.spend);
  if (!unsure) return "";
  const paid = [...(unsure.credits ? [t("editor.project.credits", { n: unsure.credits })] : []), ...(unsure.yuan ? [yuanText(unsure.yuan)] : [])].join(" + ");
  return t("editor.project.unsure", { paid: paid || t("editor.project.unsureCount", { n: unsure.count }) });
}

const SPEND_COUNT: Readonly<Record<SpendLine["what"], (n: number) => string>> = {
  video: (n) => t("editor.project.spend.video", { n }),
  image: (n) => t("editor.project.spend.image", { n }),
  music: (n) => t("editor.project.spend.music", { n }),
  talking: (n) => t("editor.project.spend.talking", { n }),
  voice: (n) => t("editor.project.spend.voice", { n }),
  generate: (n) => t("editor.project.spend.generate", { n }),
};

function spendLine(l: SpendLine): UsageLine {
  const count = SPEND_COUNT[l.what](l.count);
  const { credits, yuan } = costOf([l]);
  const facts = [count, ...(l.seconds ? [t("editor.project.seconds", { n: l.seconds })] : [])].join(" · ");
  return {
    key: `${l.what}|${l.model}`,
    label: spendName(l),
    // what was billed in 元 goes in as 积分, with the 元 beside it; a line that names no charge shows its count, never 0
    value: credits ? (yuan ? t("editor.project.creditsWithYuan", { n: credits, yuan: yuanText(yuan) }) : t("editor.project.credits", { n: credits })) : count,
    detail: [facts, unsureNote({ spend: [l] })].filter(Boolean).join("\n"),
  };
}

/** The inspector's 「AI 消耗」 rows: every paid service and model, then the tokens by model. */
export function usageLines(u: UsageSummary): UsageLine[] {
  return [
    ...u.spend.map(spendLine),
    ...u.agent.models.map((m) => ({ key: `agent|${m.model}`, label: modelName(m.model), value: t("editor.project.tokens", { n: tokenCount(m.tokens) }), detail: t("editor.project.turns", { n: m.turns }) })),
  ];
}
