import type { Project } from "../model.ts";
import type { OpInput } from "../ops.ts";
import { AUTO_DEFAULTS, planAuto, type AutoOptions, type Frame } from "./auto.ts";
import { readCanvas, type CanvasEdit, type ItemPatch } from "./model.ts";

/**
 * 每一笔编辑之后要给画布补的改动（ProjectStore.edit 里的「编辑后补几步」钩子调它，补的改动和原来那笔是同一步撤销）。
 *
 * - 这一笔加了、删了、改了素材，或者改了分镜：按 ./auto.ts 的规矩把画布补齐。
 * - 用户删了一张自动摆的卡：记进 auto.gone，以后不再摆回来。
 * - 用户挪了一张自动摆的卡：记 held，以后不再自动摆回去。
 *
 * 只读 before / after / 这一笔的 ops，不碰别的；没有要补的返回空数组。钩子补的改动直接应用，不再触发钩子。
 */

const TOUCHES_ASSETS = new Set(["addAssets", "removeAsset", "updateAsset", "setStoryboard", "setCanvas"]);
const MOVE_KEYS = ["x", "y", "w", "h"] as const;

export function autoAfterEdit(before: Pick<Project, "canvas">, after: Pick<Project, "assets" | "storyboard" | "canvas" | "updatedAt"> & { settings?: Partial<Frame> }, ops: readonly OpInput[], opts: AutoOptions = AUTO_DEFAULTS): OpInput[] {
  const was = readCanvas(before.canvas);
  const now = readCanvas(after.canvas);
  const held: ItemPatch[] = [];
  const gone: string[] = [];
  let relevant = false;
  for (const op of ops) {
    if (TOUCHES_ASSETS.has(op.type)) relevant = true;
    if (op.type !== "editCanvas") continue;
    // a card of the user's own now shows an asset (a canvas generation filled in): its automatic card goes
    if ((op.put ?? []).some((c) => c.media && !c.auto) || (op.change ?? []).some((c) => typeof c.media === "string")) relevant = true;
    // a region moved, closed, opened; a card put back into its region (held taken off): lay out again
    if (op.regions || (op.change ?? []).some((c) => c.held === null)) relevant = true;
    for (const id of op.remove ?? []) {
      const card = was.items[id];
      if (card?.auto && card.media && !now.items[id]) gone.push(card.media);
    }
    for (const c of op.change ?? []) {
      const card = now.items[c.id];
      if (card?.auto && !card.held && c.held === undefined && MOVE_KEYS.some((k) => c[k] !== undefined)) held.push({ id: c.id, held: true });
    }
  }
  if (!relevant && !gone.length && !held.length) return [];

  const marks: CanvasEdit = {
    ...(held.length ? { change: held } : {}),
    ...(gone.length && now.auto ? { auto: { ...now.auto, gone: [...new Set([...now.auto.gone, ...gone])].slice(-2000) } } : {}),
  };
  if (!relevant) return Object.keys(marks).length ? [{ type: "editCanvas", ...marks }] : [];

  // plan on the project as it will be once the marks are in (a card just let go of is held, a deleted one is gone)
  const items = held.length ? { ...now.items, ...Object.fromEntries(held.map((h) => [h.id, { ...now.items[h.id]!, held: true }])) } : now.items;
  const marked = { ...after, canvas: { ...now, items, ...(marks.auto ? { auto: marks.auto } : {}) } };
  const plan = planAuto(marked, after.updatedAt, opts);
  const edit: CanvasEdit = {
    ...(plan ?? {}),
    ...(marks.change || plan?.change ? { change: [...(marks.change ?? []), ...(plan?.change ?? [])] } : {}),
    ...(plan?.auto ?? marks.auto ? { auto: plan?.auto ?? marks.auto } : {}),
  };
  return Object.keys(edit).length ? [{ type: "editCanvas", ...edit }] : [];
}
