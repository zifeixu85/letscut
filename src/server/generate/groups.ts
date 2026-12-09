import { clipsShowing, groupItems, groupOf, isGeneration, round2, type GenFrame, type GenItem, type GenKind, type GenPlan, type GenReplace, type GenStage, type GenUse, type MusicParams, type GenParams, type TakeStatus } from "../../core/generate/plan.ts";
import type { Project } from "../../core/model.ts";
import type { Msg } from "../../core/tasks.ts";

/**
 * Version groups as the editor shows them: every version of one place in
 * the edit, across the items a reroll added. The timeline's 「AI v2/3」 badge and the media panel's folding read the
 * tags; the inspector's 「AI 生成」 block and the clip menu read a group.
 */

/** What a generated asset is: version `n` of a group that has `of` versions (made or being made). */
export interface VersionTag { group: string; takeId: string; n: number; of: number; label: string; kind: GenKind }

/** The version a project asset is (a fitted copy counts as the version it was made from). */
export function versionOf(plans: readonly GenPlan[], p: Project, assetId: string): { plan: GenPlan; item: GenItem; takeId: string; group: string } | null {
  const source = p.assets.find((a) => a.id === assetId)?.derivedFrom?.assetId;
  for (const plan of plans) {
    for (const item of plan.items) {
      const take = item.results.find((t) => t.assetId && (t.assetId === assetId || t.assetId === source));
      if (take) return { plan, item, takeId: take.id, group: groupOf(item) };
    }
  }
  return null;
}

/** Every generated asset of the project (and every copy fitted from one) → its version tag. */
export function versionTags(plans: readonly GenPlan[], p: Project): Record<string, VersionTag> {
  const out: Record<string, VersionTag> = {};
  const groups = new Set(plans.flatMap((plan) => plan.items.map(groupOf)));
  for (const group of groups) {
    const members = groupItems(plans, group);
    const takes = members.flatMap(({ item }) => item.results.filter((t) => t.status !== "failed").map((t) => ({ item, t })));
    for (const { item, t } of takes) {
      // a line read by a paid voice is a voiceover clip, not a version
      if (t.status !== "done" || !t.assetId || !isGeneration(item)) continue;
      out[t.assetId] = { group, takeId: t.id, n: t.n, of: takes.length, label: item.label, kind: item.kind };
    }
  }
  for (const a of p.assets) {
    const from = a.derivedFrom?.assetId;
    if (from && out[from] && !out[a.id]) out[a.id] = out[from]!;
  }
  return out;
}

export interface GroupVersion {
  takeId: string; itemId: string; planId: string; n: number; status: TakeStatus; credits: number;
  assetId?: string; billed?: number; at: string; doneAt?: string; jobId?: string; error?: string; errorMsg?: Msg; code?: string; from?: string;
}
/** How one item of the group was made. */
export interface GroupRecipe {
  itemId: string; model: string; params: GenParams; prompt: string; by: string; at: string;
  stage?: GenStage; use?: GenUse; text?: boolean; music?: MusicParams; first?: GenFrame; last?: GenFrame; references?: GenFrame[]; replace?: GenReplace;
}
export interface GroupView {
  group: string;
  label: string;
  kind: GenKind;
  /** every version, failed ones too, by number */
  versions: GroupVersion[];
  recipes: Record<string, GroupRecipe>;
  /** credits paid for the group */
  spent: number;
  /** versions on the timeline now */
  placed: Array<{ takeId: string; clipId: string; start: number }>;
  /** the version the clip asked about shows */
  current?: string;
}

export function groupView(plans: readonly GenPlan[], p: Project, group: string, clipId?: string): GroupView {
  const members = groupItems(plans, group);
  if (!members.length) throw new Error("找不到这一组生成的版本");
  const first = members[0]!.item;
  if (!isGeneration(first)) throw new Error("配音没有版本组");
  const versions = members.flatMap(({ plan, item }) => item.results.map((t): GroupVersion => ({
    takeId: t.id, itemId: item.id, planId: plan.id, n: t.n, status: t.status, credits: t.credits, at: t.at,
    ...(t.assetId ? { assetId: t.assetId } : {}), ...(t.billed !== undefined ? { billed: t.billed } : {}), ...(t.doneAt ? { doneAt: t.doneAt } : {}),
    ...(t.jobId ? { jobId: t.jobId } : {}), ...(t.error ? { error: t.error } : {}), ...(t.errorMsg ? { errorMsg: t.errorMsg } : {}), ...(t.code ? { code: t.code } : {}), ...(t.from ? { from: t.from } : {}),
  }))).sort((a, b) => a.n - b.n);
  const recipes = Object.fromEntries(members.map(({ plan, item }) => [item.id, {
    itemId: item.id, model: item.model, params: item.params, prompt: item.prompt, by: plan.by, at: plan.createdAt,
    ...(item.stage ? { stage: item.stage } : {}), ...(item.use ? { use: item.use } : {}), ...(item.text ? { text: true } : {}), ...(item.music ? { music: item.music } : {}),
    ...(item.first ? { first: item.first } : {}), ...(item.last ? { last: item.last } : {}), ...(item.references?.length ? { references: item.references } : {}), ...(item.replace ? { replace: item.replace } : {}),
  } satisfies GroupRecipe]));
  const byAsset = new Map(versions.filter((v) => v.assetId).map((v) => [v.assetId!, v.takeId]));
  const placed = clipsShowing(p, new Set(byAsset.keys())).map(({ clip, version }) => ({ takeId: byAsset.get(version)!, clipId: clip.id, start: round2(clip.start / 1e6) })).sort((a, b) => a.start - b.start);
  return {
    group, label: first.label, kind: first.kind, versions, recipes,
    spent: round2(versions.reduce((s, v) => s + (v.status === "done" ? v.billed ?? v.credits : 0), 0)),
    placed, ...(clipId ? { current: placed.find((x) => x.clipId === clipId)?.takeId } : {}),
  };
}
