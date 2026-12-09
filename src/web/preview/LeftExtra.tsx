import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ContextMenu } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { useEditor, type LeftExtra } from "../lib/store.ts";
import { DigitalPanel } from "./DigitalPanel.tsx";
import { PackagePanel } from "./InsertMenu.tsx";
import { closeLeftExtra, useLeftExtra } from "./leftExtra.ts";
import { V } from "./vicons.tsx";
import { t } from "../../core/i18n/index.ts";

export { isLeftExtra } from "./leftExtra.ts";

const EXTRAS: Array<{ id: LeftExtra; label: string; hint: string; icon: ReactNode }> = [
  { id: "transitions", label: t("editor.preview.extra.transitions"), hint: t("editor.preview.extra.transitionsHint"), icon: <I.transition size={14} /> },
  { id: "package", label: t("editor.preview.extra.package"), hint: t("editor.preview.extra.packageHint"), icon: <V.chart size={14} /> },
  { id: "digital", label: t("editor.talk.digital"), hint: t("editor.preview.extra.digitalHint"), icon: <V.pip size={14} /> },
];

/** After the left panel's tabs: the one that is out, with its ×, and the ⋯ for the others. */
export function LeftExtraTabs() {
  const extra = useLeftExtra((s) => s.extra);
  const leftTab = useEditor((s) => s.leftTab);
  const setLeftTab = useEditor((s) => s.setLeftTab);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const out = EXTRAS.find((e) => e.id === extra);
  return (
    <>
      {out && (
        <span className={`tab-extra ${leftTab === out.id ? "on" : ""}`}>
          <button role="tab" aria-selected={leftTab === out.id} title={`${out.label}：${out.hint}`} onClick={() => setLeftTab(out.id)}>{out.icon}<span>{out.label}</span></button>
          <button type="button" className="tab-extra-x" aria-label={t("editor.preview.extra.putAway", { label: out.label })} title={t("editor.preview.extra.putAwayTip")} onClick={closeLeftExtra}><I.close size={11} /></button>
        </span>
      )}
      <button type="button" className="tabs-more icon-btn ghost" aria-label={t("editor.preview.extra.more")} aria-expanded={Boolean(menu)} aria-haspopup="menu" title={t("editor.preview.extra.more")}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }); }}><I.more size={15} /></button>
      {/* out of the row: its scrolling and its button styles are not for the menu */}
      {menu && createPortal(<ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={EXTRAS.map((e) => ({ label: e.label, hint: e.hint, icon: e.icon, onSelect: () => setLeftTab(e.id) }))} />, document.body)}
    </>
  );
}

/** Their pages stay while the tab is out, so a half-made chart survives a look at the transcript. */
export function LeftExtraPanels() {
  const extra = useLeftExtra((s) => s.extra);
  const leftTab = useEditor((s) => s.leftTab);
  if (extra === "package") return <div className="tab-keep" hidden={leftTab !== "package"}><PackagePanel /></div>;
  if (extra === "digital") return <div className="tab-keep" hidden={leftTab !== "digital"}><DigitalPanel /></div>;
  return null;
}
