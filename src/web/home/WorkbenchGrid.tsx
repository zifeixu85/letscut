import type { ReactNode } from "react";
import type { WorkbenchIcon } from "../../workbenches/define.ts";
import { MODULES, type WorkbenchId } from "../../workbenches/registry.ts";
import { openWorkbench } from "../App.tsx";
import { openWindow, wantsNewWindow } from "../lib/windows.ts";
import { accentFor } from "../ui/accent.ts";
import { useAccentPref } from "../ui/useAccent.ts";
import { t } from "../../core/i18n/index.ts";
import { wbText } from "../lib/wb-text.ts";

const svg = (paths: ReactNode) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths}</svg>
);
const ICONS: Record<WorkbenchIcon, ReactNode> = {
  layers: svg(<><path d="m12 3 9 5-9 5-9-5z" /><path d="m3 13 9 5 9-5" /></>),
  globe: svg(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>),
  scissors: svg(<><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M8.1 8.1 20 20M8.1 15.9 20 4" /></>),
  shuffle: svg(<><path d="M16 3h5v5" /><path d="M4 20 21 3" /><path d="M21 16v5h-5" /><path d="m15 15 6 6" /><path d="M4 4l5 5" /></>),
};
const PLAIN = svg(<rect x="4" y="4" width="16" height="16" rx="3" />);

const STATUS: Record<string, string> = { beta: t("home.beta"), building: t("home.building") };

function open(id: WorkbenchId, e: React.MouseEvent) {
  if (wantsNewWindow(e)) openWindow({ wb: id });
  else openWorkbench(id);
}

/**
 * 包装、多语言、切片、混剪 as four big entries (big entries, not a dropdown). Each does one job
 * step by step and makes an ordinary project that opens in the editor. Each card wears its workbench's own colour
 * (the manifest's `color` or 设置 › 外观, the same `data-accent` its page uses) as a small accent: top bar, icon, badge, a faint tint.
 * No 分镜台 entry: 分镜 is a view inside the editor.
 */
export function WorkbenchGrid() {
  // every installed module, in its manifest's order (the editor is the home page itself)
  const big = MODULES;
  const pref = useAccentPref();
  return (
    <section className="hs-sec" aria-labelledby="hs-wb-title">
      <div className="hs-sec-h">
        <h2 id="hs-wb-title">{t("home.workbenches")}</h2>
        <p>{t("home.workbenchesLede")}</p>
      </div>
      <div className="hs-wb-grid">
        {big.map((w) => (
          <button key={w.id} type="button" className="hs-wb" data-accent={accentFor(w.id, w.color, pref)}
            onClick={(e) => open(w.id, e)} title={t("home.openWorkbench", { name: wbText(w, "name") })}>
            <span className="hs-wb-top">
              <span className="hs-wb-icon">{w.icon ? ICONS[w.icon] : PLAIN}</span>
              <b>{wbText(w, "name")}</b>
              {STATUS[w.status] && <span className="hs-wb-badge">{STATUS[w.status]}</span>}
            </span>
            <span className="hs-wb-tag">{wbText(w, "tagline")}</span>
            <span className="hs-wb-desc">{wbText(w, "description")}</span>
            <span className="hs-wb-who">{t("home.forWhom", { who: wbText(w, "audience") })}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
