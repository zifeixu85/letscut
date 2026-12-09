/**
 * A workbench module's manifest. Each pluggable workbench has one at
 * src/workbenches/<id>/manifest.ts:
 *
 *   export default defineWorkbench({ id: "clips", name: "切片台", … });
 *
 * The manifest is plain data, read by the server and the page alike (so it imports nothing but types). What else a
 * module brings is found by where it is, not listed here: `server.ts` (its `register(app, services)`: routes, AI tools,
 * recovery), `web/index.tsx` (its page, ?wb=<id>), `web/settings.tsx` (its settings page, optional).
 *
 * `pnpm modules` (scripts/workbench-modules.mjs, run by dev and build) writes the list of installed modules from the
 * folders that have a manifest: a folder that is not there is simply not in the app.
 */

import type { AccentId } from "../web/ui/accent.ts";

/** How open_workbench opens it for the AI: on a project, on one of its sessions, or at its list. */
export type OpenWith = "project" | "session" | "list";

/** Icons the home page draws for a workbench (src/web/home/WorkbenchGrid.tsx); an unknown one gets a plain square. */
export type WorkbenchIcon = "layers" | "globe" | "scissors" | "shuffle";

export interface WorkbenchManifest {
  /** the folder name, ?wb=<id>, the data folder <data>/workbenches/<id> */
  id: string;
  name: string;
  /** one line under the name */
  tagline: string;
  /** shown on hover / in the home card */
  description: string;
  /** who it is for */
  audience: string;
  /** default 主题色 preset (src/web/ui/accent.ts); the user may change it in 设置 › 外观 */
  color: AccentId;
  icon: WorkbenchIcon;
  status: "ready" | "beta" | "building";
  /** pro = only in the commercial build; community = also in the open-source one */
  edition: "pro" | "community";
  /** place among the workbenches (home cards, settings), small first */
  order: number;
  open: OpenWith;
  /** for the AI (English, after "<id> = <name>（…）"): how to open it and what starts new work, e.g. "start new ones with start_remix" */
  ai?: string;
}

export function defineWorkbench(m: WorkbenchManifest): WorkbenchManifest {
  return m;
}
