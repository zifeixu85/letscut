import { useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../core/i18n/index.ts";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { cost } from "../keys/cost.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { genApi, type Allowance, type Limits } from "./api.ts";
import { hhmm } from "./parts.tsx";
import { putState } from "./store.ts";
import { canPay, WINDOW_HINT } from "./window.ts";

/**
 * The dock's ⋯ (on the list and on a card): where 「自动确认」 is set, and the one place it is. 「全部确认」 decides the
 * cards waiting now; this decides the cards the AI makes later in this conversation. While it is on, a small chip beside
 * the dock's title says what is left (AutoChip). Turning it on lets money be spent, so it is the window's click only.
 */

const AMOUNTS = [50, 100, 200];

const mark = (on: boolean) => (on ? <I.check size={12} /> : <span className="gen-menu-blank" />);

export function DockMenu({ projectId, allowance, limits }: { projectId: string; allowance: Allowance | null; limits: Limits | null }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const toast = useEditor((s) => s.toast);
  const pays = canPay(limits);
  const set = (credits: number | null) => {
    const call = credits === null ? genApi.stopAllowance(projectId) : genApi.allow(projectId, credits);
    void call.then((r) => {
      putState(projectId, r.limits, r.allowance);
      if (credits !== null && !r.allowance) toast({ tone: "error", text: t("generate.auto.noRoom") });
    }, (e: unknown) => toast({ tone: "error", text: errText(e) }));
  };
  // a grant below the amount picked (today's limit had less left) still marks the amount picked
  const picked = allowance ? AMOUNTS.find((n) => n >= allowance.credits) ?? AMOUNTS.at(-1)! : null;
  const items: MenuEntry[] = [
    { label: t("generate.auto.head"), disabled: true, onSelect: () => {} },
    { label: t("generate.auto.ask"), icon: mark(!allowance), onSelect: () => set(null) },
    ...AMOUNTS.map((n): MenuEntry => ({
      label: t("generate.auto.upTo", { money: cost(n) }), icon: mark(picked === n), disabled: !pays, onSelect: () => set(n),
      ...(!pays ? { hint: WINDOW_HINT } : picked === n && allowance ? { hint: t("generate.auto.left", { left: cost(allowance.left), until: hhmm(allowance.until) }) } : {}),
    })),
    "divider",
    { label: t("generate.dock.foot"), icon: <I.lock size={12} />, disabled: true, onSelect: () => {} },
  ];
  return (
    <>
      <button type="button" className={`icon-btn ${at ? "on" : ""}`} aria-label={t("generate.dock.more")} title={t("generate.dock.more")} aria-haspopup="menu" aria-expanded={Boolean(at)}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(at ? null : { x: r.right, y: r.bottom + 4 }); }}>
        <I.more size={16} />
      </button>
      {/* on the page itself: the dock's blur makes it the frame of anything fixed inside it */}
      {at && createPortal(<ContextMenu x={at.x} y={at.y} items={items} onClose={() => setAt(null)} />, document.body)}
    </>
  );
}

/** Beside the dock's title while 「自动确认」 is on: what is left of it. */
export function AutoChip({ allowance }: { allowance: Allowance | null }) {
  if (!allowance) return null;
  return <span className="gen-auto" title={t("generate.auto.chipTip", { until: hhmm(allowance.until) })}><i aria-hidden="true" />{t("generate.auto.chip", { left: cost(allowance.left) })}</span>;
}
