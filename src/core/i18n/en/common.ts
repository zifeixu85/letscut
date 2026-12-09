import { plural } from "../fmt.ts";
import { BRAND } from "../brand.ts";
import type { Shape } from "../types.ts";
import type { common as zh } from "../zh/common.ts";

export const common = {
  close: "Close",
  closeEsc: "Close (Esc)",
  cancel: "Cancel",
  properties: "Properties",
  recommended: "Suggested",
  quoted: (p: { name: string }) => `“${p.name}”`,
  default: " (default)",
  noFeature: `The local service doesn't have this yet. Please update ${BRAND}.`,
  requestFailed: (p: { status: number }) => `Request failed (${p.status})`,
  changed: "This changed in the meantime. Refresh and try again.",
  readOnlyStop: `A newer version of ${BRAND} made this project, so here it can only be viewed. Update ${BRAND} to edit it`,
  justNow: "Just now",
  minutesAgo: (p: { n: number }) => `${p.n} min ago`,
  hoursAgo: (p: { n: number }) => `${p.n} ${plural(p.n, { one: "hour", other: "hours" })} ago`,
  offline: `Can't reach the local service. Is ${BRAND} still open?`,
  payInWindow: `Confirm in the ${BRAND} window`,
  payInWindowWhy: `Confirm in the ${BRAND} window: anything that costs money can only be clicked in the app window (so the AI can't confirm it by itself)`,
  stepLocked: (p: { desc: string }) => `${p.desc} (finish the previous step first)`,
} satisfies Shape<typeof zh>;
