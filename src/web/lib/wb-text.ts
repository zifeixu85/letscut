import { t, type Key } from "../../core/i18n/index.ts";
import type { WorkbenchInfo } from "../../workbenches/registry.ts";

type Field = "name" | "tagline" | "description" | "audience";

/** a workbench's name or line in the interface language; a module the tables do not know yet shows its own data */
export function wbText(w: Pick<WorkbenchInfo, "id" | Field>, field: Field): string {
  const key = `workbenches.${w.id}.${field}` as Key;
  const s = (t as (k: Key) => string)(key);
  return s === key || s === `[${key}]` ? w[field] : s;
}
