import type { GenTake } from "../../core/generate/plan.ts";
import { recordUsage, type UsageEntry } from "../usage.ts";
import type { GenerationCenter } from "./center.ts";

/**
 * A paid version's line in the project's usage ledger (usage.jsonl, 「AI 消耗」). The credits are spent once the
 * platform says done; a line that could not be written then (a full disk, a folder being moved) is not dropped
 *: it is said in the log and kept on the version with the time it was
 * paid, and written later — when the app starts and when the project's cards are read. The version itself stays done:
 * the user never pays twice for a ledger that failed. A line written twice is counted once (one ref per asset).
 */

type Line = Omit<UsageEntry, "at">;

/** Write the line now; when that fails, say so and hand back what to keep on the version. */
export async function recordPaid(projectDir: string, line: Line): Promise<GenTake["unrecorded"] | undefined> {
  const at = new Date().toISOString();
  try {
    await recordUsage(projectDir, { ...line, at });
    return undefined;
  } catch (e) {
    console.error(`生成已扣费，但账本没记上（${line.label ?? line.ref ?? ""}）：留在生成记录里，之后补记`, e);
    return { at, line: line as Record<string, unknown> };
  }
}

const settling = new Map<string, Promise<number>>();

/** Write the lines kept on this project's versions, at the time each was paid, and clear them. Returns how many. */
export function settleLedger(c: GenerationCenter, projectId: string): Promise<number> {
  const running = settling.get(projectId);
  if (running) return running;
  const job = settle(c, projectId).finally(() => settling.delete(projectId));
  settling.set(projectId, job);
  return job;
}

async function settle(c: GenerationCenter, projectId: string): Promise<number> {
  const dir = c.services.store.projectDir(projectId);
  let written = 0;
  for (const plan of await c.list(projectId)) {
    for (const take of plan.items.flatMap((i) => i.results)) {
      const kept = take.unrecorded;
      if (!kept) continue;
      try {
        await recordUsage(dir, { ...(kept.line as Line), at: kept.at });
      } catch (e) {
        console.error(`补记账本仍然失败（${String(kept.line.label ?? "")}），下次再试`, e);
        continue;
      }
      await c.update(projectId, plan.id, (p) => {
        const t = p.items.flatMap((i) => i.results).find((x) => x.id === take.id);
        if (t) delete t.unrecorded;
      });
      written++;
    }
  }
  return written;
}
