import { readAnchors, updateAnchor, type ProjectAnchor } from "../../core/canvas/anchors.ts";
import type { Project } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import type { Anchor } from "../../core/storyboard/model.ts";

/**
 * 分镜的锚点就是本片资产（project.anchors：资产只有一份，分镜、画布、对话共用）。
 * 分镜读的是 readAnchors(project)（只有 storyboard.anchors 的旧项目也读得到）；分镜自己不再存一份。
 * 分镜写资产只加、只改：AI 写分镜时没提到的资产留着（可能是画布或别处建的），用户点删才删（dropAnchors）。
 * 外观改了 rev 加 1（updateAnchor），画布上用过它的卡就标「资产改过」。
 */

/** 分镜改资产时动的字段（rev、钉住、拿自我的资产这些是资产库的，分镜不碰） */
const FIELDS = ["kind", "name", "look", "refAssetIds", "photos", "state", "stateOf"] as const;

type Fields = Pick<Anchor, (typeof FIELDS)[number]>;

const fieldsOf = (a: Anchor): Fields => ({ kind: a.kind, name: a.name, look: a.look, refAssetIds: a.refAssetIds, photos: a.photos, state: a.state, stateOf: a.stateOf });

const same = (a: Anchor, b: Anchor): boolean => FIELDS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

/**
 * 分镜这次对资产做了什么，套到项目现在的资产上：base 是这次改动开始时的资产（AI 在旧分镜上做了很久时，
 * 只算它自己改的，不把这期间画布上的改动改回去），next 是改完的。base 里有、next 里没有的不删，除非在 drop 里。
 */
export function mergeAnchors(latest: readonly ProjectAnchor[], base: readonly Anchor[], next: readonly Anchor[], drop: readonly string[] = []): ProjectAnchor[] {
  const before = new Map(base.map((a) => [a.id, a]));
  let list: ProjectAnchor[] = latest.filter((a) => !drop.includes(a.id));
  for (const a of next) {
    if (drop.includes(a.id)) continue;
    const was = before.get(a.id);
    if (was && same(was, a)) continue;
    const now = list.find((x) => x.id === a.id);
    if (now) {
      if (!same(now, a)) list = updateAnchor(list, a.id, fieldsOf(a));
    } else if (!was) {
      // new in this change; one deleted elsewhere meanwhile stays deleted
      list = [...list, { id: a.id, ...fieldsOf(a), rev: 1 } as ProjectAnchor];
    }
  }
  return list;
}

/**
 * 写分镜时一起写的资产操作：有改动，或者资产还只在旧的 storyboard.anchors 里（第一次写就搬上来，之后分镜里不再存），
 * 就是一个 setAnchors；都没有就不写。
 */
export function anchorOps(project: Pick<Project, "anchors" | "storyboard">, base: readonly Anchor[], next: readonly Anchor[], drop: readonly string[] = []): { ops: OpInput[]; list: ProjectAnchor[] } {
  const latest = readAnchors(project);
  const list = mergeAnchors(latest, base, next, drop);
  const moving = !Array.isArray(project.anchors) && latest.length > 0;
  const changed = JSON.stringify(list) !== JSON.stringify(latest);
  return { ops: changed || moving ? [{ type: "setAnchors", anchors: list as unknown as Record<string, unknown>[] }] : [], list };
}
