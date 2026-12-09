import { createHash } from "node:crypto";
import { clipsShowing, groupItems, groupOf, isGeneration, versionWord, type GenKind, type GenSwap } from "../../core/generate/plan.ts";
import type { Asset, Clip } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import type { Author } from "../store.ts";
import type { GenerationCenter } from "./center.ts";
import { musicHooks, opsOf } from "./kinds.ts";

/** Putting another version of a generated item into clips of the timeline (switching versions, a reroll's result). */

/**
 * The ops that show `asset` in these clips instead: each keeps its start, track, size, fill and mask, takes the new
 * file from its beginning and is shortened when the new version is shorter; music is fitted to the new piece's bars
 * (the AI 音乐 hooks).
 */
export async function showIn(c: GenerationCenter, projectId: string, kind: GenKind, clips: readonly Clip[], asset: Asset): Promise<OpInput[]> {
  const others = clips.filter((clip) => clip.assetId !== asset.id);
  if (!others.length) return [];
  if (kind === "music") {
    const hooks = musicHooks();
    if (!hooks) throw new Error("AI 音乐还没接上");
    return opsOf(await hooks.swapOps(c.services, projectId, others.map((clip) => clip.id), asset.id)).ops;
  }
  return others.flatMap((clip): OpInput[] => {
    const duration = asset.kind === "image" ? clip.duration : Math.min(clip.duration, Math.floor(asset.duration / clip.speed));
    // where the subject is belongs to the old picture
    return [{ type: "updateClip", clipId: clip.id, patch: { assetId: asset.id, in: 0, duration } }, ...(clip.focus ? [{ type: "unsetClipFields" as const, clipId: clip.id, fields: ["focus" as const] }] : [])];
  });
}

/** The clip as it is now: a reroll asked from it only swaps its result in while this stays the same. */
export const fingerprint = (clip: Clip): string => createHash("sha1").update(JSON.stringify(clip)).digest("hex").slice(0, 16);

const wasOf = (clip: Clip): GenSwap["was"] => ({ assetId: clip.assetId, in: clip.in, duration: clip.duration, ...(clip.focus ? { focus: clip.focus } : {}) });

/**
 * Before a reroll's version is swapped into its clip: the clip as it is goes on the version first (with no fingerprint
 * after yet), so a restart that cuts the swap off after the edit still knows what 撤销 puts back (task-runner.md 十 G8).
 */
export async function noteSwap(c: GenerationCenter, projectId: string, planId: string, takeId: string, before: Clip): Promise<void> {
  await c.update(projectId, planId, (plan) => {
    const take = plan.items.flatMap((i) => i.results).find((t) => t.id === takeId);
    if (take) take.swap = { clipId: before.id, was: wasOf(before), after: "" };
  });
}

/**
 * After a version was swapped into one clip (not music: its pieces are fitted to bars across clips): remember the clip
 * as it was, and its fingerprint right after, on that version. Without `before`: the clip as noteSwap noted it (a swap
 * a restart cut off); nothing when there is no such note.
 */
export async function recordSwap(c: GenerationCenter, projectId: string, planId: string, takeId: string, before?: Clip): Promise<void> {
  const clipId = before?.id ?? (await c.get(projectId, planId)).items.flatMap((i) => i.results).find((t) => t.id === takeId)?.swap?.clipId;
  const after = clipId ? (await c.services.store.get(projectId)).tracks.flatMap((t) => t.clips).find((cl) => cl.id === clipId) : undefined;
  if (!after) return;
  await c.update(projectId, planId, (plan) => {
    const take = plan.items.flatMap((i) => i.results).find((t) => t.id === takeId);
    const was = before ? wasOf(before) : take?.swap?.was;
    if (take && was) take.swap = { clipId: after.id, was, after: fingerprint(after) };
  });
}

/**
 * 「撤销」 beside a version on the timeline, as one undoable change: a clip it was swapped into goes back exactly as it
 * was while untouched since; any other clip showing it shows the version before it again (by number), and a first
 * version simply leaves the timeline. Putting a clip back at its old length can collide with what was placed after it
 * meanwhile; then that clip also just shows the version before.
 */
export async function takeBack(c: GenerationCenter, projectId: string, takeId: string, author: Author): Promise<{ changed: number; planId: string }> {
  const plans = await c.list(projectId);
  const hit = plans.flatMap((plan) => plan.items.map((item) => ({ plan, item, take: item.results.find((t) => t.id === takeId) }))).find((x) => x.take);
  if (!hit?.take) throw new Error("找不到这一版");
  const { plan, item, take } = hit;
  if (!isGeneration(item)) throw new Error("配音片段用撤销或直接删掉");
  const p = await c.services.store.get(projectId);
  const showing = take.assetId ? clipsShowing(p, new Set([take.assetId])).map(({ clip }) => clip) : [];
  if (!showing.length) return { changed: 0, planId: plan.id };
  const s = take.swap;
  const exact = s && item.kind !== "music" ? showing.find((clip) => clip.id === s.clipId && fingerprint(clip) === s.after && (!s.was.assetId || p.assets.some((a) => a.id === s.was.assetId))) : undefined;
  const before = groupItems(plans, groupOf(item)).flatMap(({ item: it }) => it.results)
    .filter((t) => t.status === "done" && t.assetId && t.n < take.n && p.assets.some((a) => a.id === t.assetId)).sort((a, b) => b.n - a.n)[0];
  const back = async (clips: readonly Clip[]): Promise<OpInput[]> => {
    if (!clips.length) return [];
    const prev = before && p.assets.find((a) => a.id === before.assetId);
    return prev ? showIn(c, projectId, item.kind, clips, prev) : [{ type: "removeClips", clipIds: clips.map((clip) => clip.id) }];
  };
  const label = `撤掉「${item.label}」第 ${take.n} ${versionWord(item.kind)}`;
  const restore: OpInput[] = exact && s ? [{ type: "updateClip", clipId: exact.id, patch: s.was }] : [];
  try {
    await c.services.store.edit(projectId, [...restore, ...(await back(showing.filter((clip) => clip !== exact)))], { author, label });
  } catch (e) {
    if (!restore.length) throw e;
    await c.services.store.edit(projectId, await back(showing), { author, label });
  }
  return { changed: showing.length, planId: plan.id };
}

