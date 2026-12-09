import type { GenPlan } from "../src/core/generate/plan.ts";
import type { GenerationCenter } from "../src/server/generate/center.ts";

/**
 * center.waitFor for tests. In the app it gives back the card as it is when the time runs out (the dock then shows what
 * there is), so a test that waited for something and did not check it would pass on a timeout. This throws instead,
 * saying where each version got to.
 */
export async function waitForPlan(c: GenerationCenter, projectId: string, planId: string, done: (plan: GenPlan) => boolean, ms: number): Promise<GenPlan> {
  const plan = await c.waitFor(projectId, planId, done, ms);
  if (!done(plan)) {
    const where = plan.items.map((i) => `${i.label}：${i.status}，${i.results.map((t) => `第 ${t.n} 版 ${t.status}${t.error ? `（${t.error}）` : ""}`).join("、") || "还没有版本"}`).join("；");
    throw new Error(`等了 ${ms / 1000} 秒，生成卡 ${planId} 还没到要等的样子：${where}`);
  }
  return plan;
}
