import type { Asset, Clip } from "../../core/model.ts";
import { useEditor } from "../lib/store.ts";
import { useCutout } from "./cutout.ts";
import { t } from "../../core/i18n/index.ts";

/** The 抠出人像 switch in the inspector, for a photo (a video has it under 增强 › 背景). */
export function CutoutSwitch({ clip, asset }: { clip: Clip; asset: Asset }) {
  const project = useEditor((s) => s.project)!;
  const cut = useCutout(project, clip, asset);
  if (!cut.shown) return null;
  return (
    <label className="enhance-row vz-cutout" title={t("editor.preview.cutoutTip")}>
      <span><b>{t("editor.preview.cutout")}</b><small className="muted">{cut.busy !== null ? t("editor.preview.cutoutBusy", { pct: cut.busy }) : t("editor.preview.cutoutNote")}</small></span>
      <input type="checkbox" role="switch" className="switch" checked={cut.on} disabled={cut.busy !== null} onChange={cut.toggle} aria-label={t("editor.preview.cutout")} />
    </label>
  );
}
