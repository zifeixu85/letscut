import { appendFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * 讲解片这边的过程记录：项目目录里的 motion-log.jsonl，一行一步（用时、成没成、为什么、渲染等过几次重绘）。
 * 记不下来也不影响出片。
 */
export async function motionLog(usage: { projectDir: string; label: string } | undefined, entry: Record<string, unknown>): Promise<void> {
  if (!usage) return;
  await appendFile(join(usage.projectDir, "motion-log.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), label: usage.label, ...entry })}\n`).catch(() => undefined);
}
