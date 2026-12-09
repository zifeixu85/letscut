import { useEffect, useState, type ComponentType } from "react";
import { WORKBENCHES, type WorkbenchId } from "../../workbenches/registry.ts";
import { openWorkbench } from "../App.tsx";
import type { Settings } from "../lib/api.ts";
import type { ChatFlow } from "../lib/auto-flow.ts";
import { I } from "./icons.tsx";
import { t } from "../../core/i18n/index.ts";
import { wbText } from "../lib/wb-text.ts";
import { AccentDot } from "../ui/AccentDot.tsx";
import { SETTINGS_LOADERS } from "../workbench-pages.ts";

/**
 * Settings pages of the workbenches, under 「工作台」 in the settings dialog. A workbench adds its own page by
 * creating src/workbenches/<id>/web/settings.tsx:
 *
 *   export default function Settings({ values, save }: WorkbenchSettingsProps) { … }   // its own options
 *   export const usesExportFolder = true;   // once its finished results go through deliverFolder / deliverExport
 *
 * Its options live in the app settings under workbenches.<id>, so they persist like everything else. Shared
 * settings (AI 搭档 and 权限, 导出位置, 配音, 音乐库) stay on the 通用 pages and are read by every workbench.
 */

export interface WorkbenchSettingsProps {
  /** this workbench's saved options (settings.workbenches[id]) */
  values: Record<string, unknown>;
  /** merge options into this workbench's settings */
  save: (patch: Record<string, unknown>) => Promise<void>;
}

export interface WorkbenchSettingsModule { default?: ComponentType<WorkbenchSettingsProps>; usesExportFolder?: boolean }
type SettingsModule = WorkbenchSettingsModule;

// the settings pages of the workbenches in this build (generated, scripts/workbench-modules.mjs)
const moduleOf = (id: string) => SETTINGS_LOADERS[id];

export const workbenchTab = (id: WorkbenchId) => `wb:${id}` as const;
export type WorkbenchTab = ReturnType<typeof workbenchTab>;
export const WORKBENCH_TABS = WORKBENCHES.map((w) => ({ id: workbenchTab(w.id), label: wbText(w, "name"), workbench: w.id }));

/** The editor's own options (the editor is not under src/workbenches). */
function EditorSettings({ values, save }: WorkbenchSettingsProps) {
  const flow: ChatFlow = values.defaultFlow === "auto" ? "auto" : "guided";
  return (
    <section className="set-section">
      <h3>{t("settings.wb.flowTitle")}</h3>
      <p className="muted small">{t("settings.wb.flowHint")}</p>
      <div className="seg" role="radiogroup" aria-label={t("settings.wb.flowAria")}>
        {([["guided", t("settings.wb.guided"), t("settings.wb.guidedHint")], ["auto", t("settings.wb.auto"), t("settings.wb.autoHint")]] as const).map(([id, label, hint]) => (
          <button key={id} role="radio" aria-checked={flow === id} className={flow === id ? "on" : ""} title={hint} onClick={() => void save({ defaultFlow: id })}>{label}</button>
        ))}
      </div>
    </section>
  );
}

/** One workbench's page: what it shares with the app, then its own options. */
export function WorkbenchPage({ id, settings, save, onGeneral, onClose }: { id: WorkbenchId; settings: Settings | null; save: (patch: Partial<Settings>) => Promise<void>; onGeneral: (tab: "ai" | "jianying" | "voice" | "music") => void; onClose: () => void }) {
  const info = WORKBENCHES.find((w) => w.id === id)!;
  const name = wbText(info, "name");
  const [mod, setMod] = useState<SettingsModule | null | undefined>(id === "editor" ? { default: EditorSettings, usesExportFolder: true } : undefined);
  useEffect(() => {
    if (id === "editor") return;
    const load = moduleOf(id);
    if (!load) { setMod(null); return; }
    let live = true;
    load().then((m) => { if (live) setMod(m); }).catch(() => { if (live) setMod(null); });
    return () => { live = false; };
  }, [id]);
  const values = settings?.workbenches?.[id] ?? {};
  const saveOwn = async (patch: Record<string, unknown>) => {
    await save({ workbenches: { ...(settings?.workbenches ?? {}), [id]: { ...values, ...patch } } });
  };
  const Own = mod?.default;
  const exportReady = mod?.usesExportFolder === true;
  return (
    <>
      <section className="set-section">
        <div className="set-head">
          <h3 className="wb-set-title"><AccentDot workbench={id} />{name}</h3>
          {id !== "editor" && <button className="btn sm ghost" onClick={() => { onClose(); openWorkbench(id); }}>{t("settings.wb.open", { name })}<I.send size={12} /></button>}
        </div>
        <p className="muted small">{t("settings.wb.intro", { tagline: wbText(info, "tagline") })}</p>
        <ul className="wb-shared">
          <li><button onClick={() => onGeneral("ai")}><I.sparkle size={13} />{t("settings.tab.ai")}</button><span>{t("settings.wb.used")}</span></li>
          <li><button onClick={() => onGeneral("jianying")}><I.download size={13} />{t("settings.export.title")}</button><span className={exportReady ? "" : "pending"}>{exportReady ? t("settings.wb.used") : t("settings.wb.pending")}</span></li>
          <li><button onClick={() => onGeneral("voice")}><I.wave size={13} />{t("settings.wb.voice")}</button><span>{t("settings.wb.used")}</span></li>
          <li><button onClick={() => onGeneral("music")}><I.music size={13} />{t("settings.music.title")}</button><span>{t("settings.wb.used")}</span></li>
        </ul>
      </section>
      {mod === undefined ? <div className="skeleton-row" /> : Own ? (
        <Own values={values} save={saveOwn} />
      ) : (
        <section className="set-section">
          <h3>{t("settings.wb.ownTitle", { name })}</h3>
          <p className="muted small">{t("settings.wb.ownHint", { name })}</p>
        </section>
      )}
    </>
  );
}
