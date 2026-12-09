import { workbenchById } from "../../workbenches/registry.ts";
import { accentFor, type AccentId } from "./accent.ts";
import { useAccentPref } from "./useAccent.ts";
import "./ui.css";

/** the colour a workbench shows now (its default from the registry, or what 设置 › 外观 says) */
export function useWorkbenchAccent(workbench: string): AccentId {
  const pref = useAccentPref();
  return accentFor(workbench, workbenchById(workbench)?.color ?? "tangerine", pref);
}

/** a small dot in a workbench's colour (settings sidebar, settings page titles) */
export function AccentDot({ workbench }: { workbench: string }) {
  return <span className="wb-dot ui-dot" data-accent={useWorkbenchAccent(workbench)} aria-hidden="true" />;
}
