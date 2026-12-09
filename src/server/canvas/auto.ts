import { autoAfterEdit } from "../../core/canvas/auto-hook.ts";
import { AUTO_VERSION, planAuto } from "../../core/canvas/auto.ts";
import { readCanvas, type CanvasEdit } from "../../core/canvas/model.ts";
import type { Project } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import type { ProjectStore } from "../store.ts";

/**
 * 项目里做出来的东西自动上画布：
 * - 每一笔编辑之后（store 的 addAfterEdit），按 core/canvas/auto.ts 的规矩补画布，和那一笔同一步撤销。
 * - 画布还没摆过（老项目、新项目第一次打开画布）：打开时 backfill 一次，不占撤销步，记上规则版本；以后靠上面的钩子。
 */

/** the hook for every store the app uses (the same function: hooking twice is once) */
const hook = (before: Project, after: Project, ops: readonly OpInput[]): OpInput[] => autoAfterEdit(before, after, ops);

export function hookAutoCanvas(store: ProjectStore): void {
  store.addAfterEdit(hook);
}

/**
 * 打开画布时：还没按现在的规则摆过，就摆一次（backfill：不占撤销步、不清重做）。
 * 一个素材都没有也记上版本，之后进来的东西由钩子摆。返回摆了没有。
 */
export async function backfillCanvas(store: ProjectStore, projectId: string, now = new Date().toISOString()): Promise<boolean> {
  const project = await store.get(projectId);
  const canvas = readCanvas(project.canvas);
  if (canvas.auto?.v === AUTO_VERSION) return false;
  const plan = planAuto(project, now);
  const edit: CanvasEdit = plan ?? { auto: { v: AUTO_VERSION, x: 0, y: 0, gone: canvas.auto?.gone ?? [] } };
  await store.backfill(projectId, [{ type: "editCanvas", ...edit }]);
  return true;
}
