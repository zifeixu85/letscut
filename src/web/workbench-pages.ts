// 生成的文件，别手改：`pnpm modules`（scripts/workbench-modules.mjs）按 src/workbenches/*/manifest.ts 和 AICUT_WORKBENCHES 重新生成。
import type { ComponentType } from "react";
import type { WorkbenchSettingsModule } from "./components/WorkbenchSettings.tsx";

/** the workbench pages in this build, loaded on demand (?wb=<id>) */
export const PAGE_LOADERS: Readonly<Record<string, () => Promise<{ default: ComponentType }>>> = {
  "storyboard": () => import("@aicut/workbench/storyboard/web/index.tsx"),
};

/** their settings pages (src/workbenches/<id>/web/settings.tsx), loaded when opened */
export const SETTINGS_LOADERS: Readonly<Record<string, () => Promise<WorkbenchSettingsModule>>> = {
};
