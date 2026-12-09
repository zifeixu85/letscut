import { Shot, editShot, estimateSeconds, handOff, newId, type RedoItem, type Storyboard } from "../../core/storyboard/model.ts";
import { boards, type WriteMeta } from "../../server/storyboard/store.ts";

/**
 * 页面和 AI 工具共用的改镜头：改一镜、加一镜、删一镜（写进项目，一步撤销）。旧的逐步流程（写要点 / 脚本 / 分镜、确认、
 * 回退、改锚点）11-13 删了：现在 AI 写分镜走 flow.ts。
 */

/** 改一镜：返回要重做的部分（只重做这一镜） */
export async function editOneShot(id: string, shotId: string, patch: Parameters<typeof editShot>[2], who: Pick<WriteMeta, "author" | "turnId"> = { author: "user" }): Promise<{ board: Storyboard; redo: RedoItem[] }> {
  let redo: RedoItem[] = [];
  const board = await boards().update(id, (b) => {
    const r = editShot(b, shotId, patch);
    redo = r.redo;
    return handOff(r.board);
  }, { label: `分镜：改第 ${await shotNumber(id, shotId)} 镜`, ...who });
  return { board, redo };
}

/** 第几镜（1 起，给撤销记录写） */
const shotNumber = async (id: string, shotId: string): Promise<number> => (await boards().get(id)).shots.findIndex((s) => s.id === shotId) + 1;

/** 在某一镜后面加一镜（after 不给就加在最后） */
export const addShot = (id: string, shot: Pick<Shot, "method" | "picture"> & Partial<Shot>, after?: string, who: Pick<WriteMeta, "author" | "turnId"> = { author: "user" }) =>
  boards().update(id, (b) => {
    const fresh = Shot.parse({ id: newId("shot"), narration: "", beats: [], castIds: [], stale: [], ...shot, seconds: shot.seconds ?? Math.max(2, estimateSeconds(shot.narration ?? "") + 0.4 || 3) });
    const i = after ? b.shots.findIndex((s) => s.id === after) + 1 : b.shots.length;
    return handOff({ ...b, shots: [...b.shots.slice(0, i || b.shots.length), fresh, ...b.shots.slice(i || b.shots.length)] });
  }, { label: "分镜：加一镜", ...who });

export const removeShot = async (id: string, shotId: string, who: Pick<WriteMeta, "author" | "turnId"> = { author: "user" }) =>
  boards().update(id, (b) => handOff({ ...b, shots: b.shots.filter((s) => s.id !== shotId) }), { label: `分镜：删掉第 ${await shotNumber(id, shotId)} 镜`, ...who });
