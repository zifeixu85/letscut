/**
 * Hand-written product name and platform key prefixes that were in src/ when src/core/product.ts came in (2026-11-16,
 * open-source readiness A7): lines per file. tests/product-identity.test.ts fails on any new one. Moving a file to
 * PRODUCT lowers its count; `ARCH_REPORT=1` lists entries that can come down. Most are comments and prompt text,
 * renamed with the rest of the wording (A5, A8).
 */
export const PRODUCT_BASELINE: Record<string, number> = {
  "src/web/components/SettingsDialog.tsx": 1,
  "private/workbenches/clips/jobs.ts": 1,
  "private/workbenches/clips/web/steps/ExportStep.tsx": 1,
  "private/workbenches/localize/engine/engine.ts": 3,
  "private/workbenches/localize/server.ts": 3,
  "private/workbenches/localize/web/api.ts": 3,
  "private/workbenches/localize/web/gate.ts": 2,
  "private/workbenches/localize/web/panels/VoicePicker.tsx": 1,
  "private/workbenches/localize/web/panels/WatchPanel.tsx": 1,
  "private/workbenches/localize/web/steps/BatchStep.tsx": 1,
  "private/workbenches/localize/web/steps/ImportStep.tsx": 1,
  "private/workbenches/localize/web/steps/SampleStep.tsx": 1,
};
