import { useEffect, type ReactNode } from "react";
import { BRAND, BRAND_MARK } from "../../core/i18n/index.ts";
import { workbenchById, type WorkbenchId } from "../../workbenches/registry.ts";
import { openWorkbench } from "../App.tsx";
import "../start/shell.css";
import { I } from "./icons.tsx";
import { SettingsButton } from "./SettingsDialog.tsx";
import { useWorkbenchAccent } from "../ui/AccentDot.tsx";

/**
 * Shared frame for the result-first workbenches: ‹ back to the home page, the brand, this workbench's name, and the
 * page body. No switcher between workbenches: they are entered from the home page's big entries.
 */
export function WorkbenchShell({ id, actions, children }: { id: WorkbenchId; actions?: ReactNode; children: ReactNode }) {
  // a page whose workbench is not in this build's registry (should not happen: pages come from the registry)
  const wb = workbenchById(id);
  const name = wb?.name ?? "工作台";
  useEffect(() => { document.title = `${name} · ${BRAND}`; }, [name]);
  const home = () => openWorkbench(null);
  // the workbench's colour comes only from the registry and 设置 › 外观 (src/web/ui/accent.ts)
  const accent = useWorkbenchAccent(id);
  return (
    <div className="wb-shell" data-accent={accent}>
      <header className="wb-top">
        <button className="icon-btn ghost" aria-label="回到首页" title="回到首页" onClick={home}><I.back /></button>
        <button className="wb-brand" onClick={home} title="回到首页">
          <span className="brand-mark" aria-hidden="true">{BRAND_MARK}</span><span>{BRAND}</span>
        </button>
        <span className="hs-shell-sep" aria-hidden="true">/</span>
        <h1 className="hs-shell-name" title={wb?.description}>{name}</h1>
        <span className="hs-shell-sp" />
        <div className="wb-actions">{actions}<SettingsButton workbench={id} /></div>
      </header>
      <main className="wb-body">{wb ? children : <p className="muted">这个工作台没有装在这个版本里。</p>}</main>
    </div>
  );
}

export { I };
