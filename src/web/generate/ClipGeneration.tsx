import { checkSpend } from "../../core/generate/plan.ts";
import { t } from "../../core/i18n/index.ts";
import { ContextMenu, type MenuEntry, type MenuItem } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { genApi, type VersionTag } from "./api.ts";
import { openGenerationPanel, useGroup } from "./hooks.ts";
import { hhmm } from "./parts.tsx";
import { canPay, WINDOW_HINT } from "./window.ts";
import "./generate.css";
import { cost } from "../keys/cost.ts";

/**
 * A generated clip on the timeline (docs/research/2026-10-29-ai-generation.md §5.3, figure ④): the 「AI v2/3」 badge,
 * and its right-click menu — switch to another version, reroll once at the price shown (the click approves it), or
 * open the inspector's 「AI 生成」 block to change the model or the prompt.
 */

/** 「AI v2/3」: version 2 of 3 (made or being made). The tag comes from useGenerationVersions. */
export function GenerationBadge({ tag }: { tag: VersionTag | undefined }) {
  if (!tag) return null;
  return <i className="gen-clip-badge" title={t("generate.badge.tip", { label: tag.label, n: tag.n, of: tag.of })}>AI v{tag.n}/{tag.of}</i>;
}

export interface GenerationMenuProps {
  projectId: string;
  clipId: string;
  assetId: string;
  /** where the right click was (viewport pixels) */
  x: number;
  y: number;
  onClose: () => void;
  /** what the timeline adds for any clip (让照片说话) */
  extra?: MenuEntry[];
}


/** The clip's right-click menu (the editor's ContextMenu): the group's versions to switch to, one-click reroll, and the inspector for the rest. */
export function GenerationMenu({ projectId, clipId, assetId, x, y, onClose, extra = [] }: GenerationMenuProps) {
  const { st } = useGroup(projectId, assetId, clipId);
  const jobs = useEditor((s) => s.jobs);
  const toast = useEditor((s) => s.toast);
  const group = st?.group;
  const again = st?.quotes?.again.credits ?? null;
  const limit = again !== null && st?.limits ? checkSpend(again, st.limits) : null;
  const fail = (e: unknown) => toast({ tone: "error", text: errText(e) });
  const reroll = () => {
    if (!group || again === null) return;
    genApi.reroll(projectId, group.group, { from: st!.from, mode: "again", takes: 1, clipId }, again)
      .then(() => toast({ tone: "ai", text: t("generate.reroll.started", { label: group.label }) }), fail);
  };
  const items: MenuEntry[] = !group ? [{ label: t("generate.loading"), disabled: true, onSelect: () => {} }] : [
    ...group.versions.filter((v) => v.status !== "failed").map((v): MenuItem => {
      const job = v.jobId ? jobs[v.jobId] : undefined;
      const making = v.status !== "done";
      return {
        label: v.takeId === group.current ? t("generate.menu.versionInUse", { n: v.n }) : t("generate.menu.useVersion", { n: v.n }),
        hint: making ? t("generate.makingPct", job?.status === "running" ? { pct: Math.round(job.progress * 100) } : {}) : `${hhmm(v.doneAt)} · ${cost(v.billed ?? v.credits)}`,
        icon: <I.history size={14} />, disabled: making || v.takeId === group.current,
        onSelect: () => void genApi.use(projectId, v.takeId, clipId).catch(fail),
      };
    }),
    "divider",
    { label: t("generate.reroll.again"), icon: <I.redo size={14} />, hint: !canPay(st?.limits) ? WINDOW_HINT : limit && !limit.ok ? t("generate.limit.over") : again === null ? t("generate.price.unknown") : t("generate.reroll.clickSubmits", { price: cost(again) }), disabled: again === null || (limit !== null && !limit.ok) || !canPay(st?.limits), onSelect: reroll },
    { label: t("generate.reroll.model"), icon: <I.layout size={14} />, onSelect: () => openGenerationPanel(clipId, "model") },
    { label: t("generate.reroll.prompt"), icon: <I.text size={14} />, onSelect: () => openGenerationPanel(clipId, "prompt") },
    "divider",
    { label: t("generate.menu.recipe"), icon: <I.sparkle size={14} />, onSelect: () => openGenerationPanel(clipId, "recipe") },
    ...(extra.length ? ["divider" as const, ...extra] : []),
  ];
  return <ContextMenu x={x} y={y} items={items} onClose={onClose} />;
}
