import { randomUUID } from "node:crypto";
import type { Project } from "../../core/model.ts";
import type { Direction } from "../../core/transitions/model.ts";
import { projectTransitions, type TransitionPair } from "../../core/transitions/timing.ts";

/**
 * Transitions in a 剪映 draft (src/jianying/draft.ts): each becomes 剪映's own free transition of the same kind,
 * referenced by id (剪映 downloads the effect itself when it opens the draft; none of its files are copied).
 * Ids as listed by pyJianYingDraft (Apache-2.0, transition table refreshed from 剪映 2026-03-15); field names as
 * 剪映 writes them: a `transitions` material, referenced from the first clip of the pair.
 */

interface JianyingTransition { resourceId: string; effectId: string; overlap: boolean }

const JIANYING: Record<string, JianyingTransition> = {
  叠化: { resourceId: "6724845717472416269", effectId: "322577", overlap: true },
  闪黑: { resourceId: "6724239388189921806", effectId: "321493", overlap: false },
  闪白: { resourceId: "6724845376098013708", effectId: "322575", overlap: false },
  推近: { resourceId: "6724226861666144779", effectId: "359359", overlap: false },
  拉远: { resourceId: "6724226338418332167", effectId: "359365", overlap: false },
  向左: { resourceId: "6724227717195108867", effectId: "359529", overlap: false },
  向右: { resourceId: "6724227599616184836", effectId: "359527", overlap: false },
  向上: { resourceId: "6724227090872275463", effectId: "359459", overlap: false },
  向下: { resourceId: "6724227330190873100", effectId: "359449", overlap: false },
  模糊: { resourceId: "6911569618171597320", effectId: "4212596", overlap: true },
  向左擦除: { resourceId: "6724849999336706573", effectId: "2917283", overlap: true },
  向右擦除: { resourceId: "6724849898857959950", effectId: "2917284", overlap: true },
  向上擦除: { resourceId: "6724849456891564557", effectId: "2917281", overlap: true },
  向下擦除: { resourceId: "6724849752921346573", effectId: "2917282", overlap: true },
};

/** What a kind of ours falls back to in 剪映 when it has no counterpart there. */
const FALLBACK = "叠化";

export interface DraftTransition {
  /** the 剪映 name it was written as */
  name: string;
  /** our kind has no counterpart in 剪映 and was written as 叠化 */
  fallback: boolean;
  material: Record<string, unknown>;
}

function jianyingName(pair: TransitionPair): string {
  const j = pair.type.jianying;
  return typeof j === "string" ? j : j[(pair.direction ?? "left") as Direction];
}

/** The `transitions` material for one of our transitions. */
export function draftTransition(pair: TransitionPair): DraftTransition {
  const wanted = jianyingName(pair);
  const name = JIANYING[wanted] ? wanted : FALLBACK;
  const j = JIANYING[name]!;
  return {
    name,
    fallback: name !== wanted,
    material: {
      // the fields 剪映 needs to fetch it (no path: it downloads the effect)
      id: randomUUID().toUpperCase(), type: "transition", name, effect_id: j.effectId, resource_id: j.resourceId,
      duration: pair.to - pair.from, is_overlap: j.overlap, platform: "all", category_id: "", category_name: "",
    },
  };
}

/** Transitions to write, keyed by the id of the clip they follow (the segment that references them). */
export function draftTransitions(p: Project): Map<string, DraftTransition> {
  return new Map(projectTransitions(p).filter((x) => !x.track.hidden).map((x) => [x.a.id, draftTransition(x)]));
}

/** Lines for the export report: what the transitions became in 剪映, and what to look at there. */
export function transitionNotes(written: Iterable<DraftTransition>): string[] {
  const list = [...written];
  if (!list.length) return [];
  const names = [...new Set(list.map((x) => x.name))];
  const notes = [`${list.length} 个转场写成了剪映自带的同款（${names.join("、")}），剪映打开草稿时会自动下载这些效果。`];
  const fell = list.filter((x) => x.fallback).length;
  if (fell) notes.push(`${fell} 个转场在剪映里没有同款，已换成叠化。`);
  if (list.some((x) => JIANYING[x.name]?.overlap)) notes.push("叠化、模糊、擦除在剪映里是「重叠型」转场：剪映可能让后一段提前、总长变短一点；这里的成片总长不变。");
  return notes;
}
