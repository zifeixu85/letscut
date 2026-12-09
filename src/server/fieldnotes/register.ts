import type { Project } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import { isFieldnotesProject } from "../../core/fieldnotes/sync.ts";
import { registerFieldnotesTemplates } from "../../core/fieldnotes/registry.ts";
import type { Services } from "../services.ts";
import type { StoreEvent } from "../store.ts";
import { SYNC_LABEL, derivedOps, renderInBackground, syncProject } from "./service.ts";
import { AppError } from "../base/app-error.ts";

/**
 * Hooks of 「现场手记」 into the shared app: the graphics registries and the store's change events.
 */

const watching = new WeakSet<Services>();
const timers = new Map<string, NodeJS.Timeout>();

type Deriver = (before: Project, after: Project) => OpInput[];

/**
 * Keep the generated layers of 「现场手记」 projects in step with every edit by anyone (editor, agent, plugin).
 * With a store that runs derivers inside an edit the update is part of the same
 * undo step; until then it follows each edit as its own step (undo / redo are left alone). Either way the
 * graphics that changed are rendered in the background afterwards.
 */
export function registerFieldnotes(services: Services): void {
  registerFieldnotesTemplates();
  if (watching.has(services)) return;
  watching.add(services);
  const store = services.store as typeof services.store & { addDeriver?: (fn: Deriver) => void };
  const inEdit = typeof store.addDeriver === "function";
  if (inEdit) store.addDeriver!((_before, after) => derivedOps(services, after));
  services.store.on("change", (ev: StoreEvent) => {
    if (ev.reason !== "edit" || !isFieldnotesProject(ev.project)) return;
    const id = ev.project.id;
    if (inEdit) { renderInBackground(services, id); return; }
    if (ev.tx?.label === SYNC_LABEL) return;
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      syncProject(services, id, { author: "system" }).catch((e: unknown) => {
        // someone edited again meanwhile: their edit schedules the next sync
        if (!(e instanceof AppError && e.key === "errors.projectChanged")) process.stderr.write(`[fieldnotes] sync failed: ${e instanceof Error ? e.message : String(e)}\n`);
      });
    }, 500));
  });
}
