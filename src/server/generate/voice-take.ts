import type { GenPlan, GenTake, VoiceItem } from "../../core/generate/plan.ts";
import type { Author } from "../store.ts";
import { readUsage } from "../usage.ts";
import type { GenerationCenter } from "./center.ts";
import { voiceHooks } from "./kinds.ts";
import { askOf, CREDITS_PER_YUAN } from "./voice-card.ts";

/** The asset a confirmed line becomes: one per version, known again after a restart. */
export const voiceAssetOf = (take: Pick<GenTake, "id">): string => `ast_vo_${take.id.replace(/^gtk_/, "")}`;

const creditsOf = (r: { yuan?: number; credits?: number }): number => r.yuan !== undefined ? Math.round(r.yuan * CREDITS_PER_YUAN * 100) / 100 : r.credits ?? 0;

/**
 * Read a confirmed line (the runner's voice step): the voiceover code reads it, puts it where the card said and writes
 * its cost in the project's ledger, as create_voiceover always has — so neither the approval nor this step counts or
 * records it again. The voice services count their own spend against today's limit (a platform voice resends the same
 * client_ref, so a read cut off by a restart is not paid twice).
 *
 * The line's asset has an id of its own per version: when a restart cut this step off after the line was placed (and
 * its cost written), the project already has it, and the version is only marked done — not read and placed again
 * (task-runner.md 十 V2).
 */
export async function readVoiceTake(c: GenerationCenter, plan: GenPlan, item: VoiceItem, take: GenTake, author: Author, report: (x: number, msg?: string) => void): Promise<{ assetId: string }> {
  const set = (patch: Partial<GenTake>) => c.update(plan.projectId, plan.id, (p) => {
    const t = p.items.flatMap((i) => i.results).find((x) => x.id === take.id);
    if (t) Object.assign(t, patch);
  });
  const assetId = voiceAssetOf(take);
  const hooks = voiceHooks();
  try {
    if ((await c.services.store.get(plan.projectId)).assets.some((a) => a.id === assetId)) {
      // what it cost is in the ledger (the read writes it after placing the line); without a line there, the card's price
      const entry = (await readUsage(c.services.store.projectDir(plan.projectId))).find((e) => e.ref === `asset:${assetId}`);
      await set({ status: "done", assetId, billed: entry ? creditsOf(entry) : take.credits, doneAt: new Date().toISOString(), error: undefined, code: undefined });
      report(1, "完成");
      return { assetId };
    }
    if (!hooks) throw new Error("配音还没接上生成卡");
    await set({ status: "running", error: undefined, code: undefined, submittedAt: take.submittedAt ?? new Date().toISOString() });
    report(0.1, `配音：${item.label}`);
    const r = await hooks.read(c.services, askOf(plan.projectId, item), { author, assetId, ...(plan.turnId ? { turnId: plan.turnId } : {}) });
    await set({ status: "done", assetId: r.assetId, billed: creditsOf(r), doneAt: new Date().toISOString() });
    report(1, "完成");
    return { assetId: r.assetId };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await set({ status: "failed", error: message, code: "failed" }).catch((err: unknown) => console.error("配音：没能记下失败", err));
    throw e;
  }
}
