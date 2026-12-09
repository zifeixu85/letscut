import { nanoid } from "nanoid";
import { anchorUses } from "../../core/canvas/anchors.ts";
import { INTERRUPTED, isDraft, ITEM_GAP_Y, STOPPED, nextGroupNumber, placeGroup, readCanvas, type CanvasGroup, type CanvasItem } from "../../core/canvas/model.ts";
import { FINISHED } from "../base/tasks/types.ts";
import { centerFor } from "../generate/center.ts";
import type { Services } from "../services.ts";
import { assetsOf, cardSize, isPaid, refsOf, stepLabel, type CanvasGenAsk } from "./ask.ts";
import { CanvasGenRefused, createAndApprove, paidItem } from "./paid.ts";
import { defineCanvasTasks, failGroup, groupRef, KINDS, taskOfGroup, whenPlaced, type CanvasGenDeps, type FollowInput, type MakeInput } from "./tasks.ts";

export { INTERRUPTED };
export { takeOut, type CanvasGenDeps } from "./tasks.ts";

/**
 * 从画布生成（第 3 步）：点了发送，结果的位置马上占好（占位卡写「生成中」），做完把素材填进去。
 * 整段是撤销记录里的一步（store.step）：放占位、填结果、代码视频加进项目的素材，⌘Z 一次全退。
 * 填结果只用 change（按 id 改几样），生成中用户把卡拖走，位置不会被盖回去。
 * 花积分的（图片、视频）在放占位之前就按按钮上的价钱批准；价钱变了直接拒绝，画布上什么都不留。
 * 做和等都是任务运行器上的任务（tasks.ts）：重启后不打开画布，卡也会被标出来；页面从推送里看进度。
 */

export interface Started {
  group: string;
  items: string[];
  /** 整段做完（测试和关停时等它） */
  done: Promise<void>;
}

/** 已经不用了：任务在运行器里，不再有这张表。只留给 tests/generate-take-back.test.ts 里还没删的 import */
export const forgetRunningForTests = (_groupId: string): boolean => false;

/**
 * 打开画布时的兜底：还在转圈、却没有在做的任务的卡（任务做完了但写不回卡上；或者迁到运行器以前留下的）。
 * 有任务结果的写它的说法；花积分的、还找得到生成卡的接着跟（canvas.follow）；其余写「上次没做完，可以重试」。
 * 重启后被打断的任务由运行器标、由 tasks.ts 的 onTask 写卡，不用等这里。返回处理了几组。
 */
export async function recoverCanvas(services: Services, projectId: string): Promise<number> {
  const runner = defineCanvasTasks(services);
  const canvas = readCanvas((await services.store.get(projectId)).canvas);
  const byGroup = new Map<string, CanvasItem[]>();
  for (const item of Object.values(canvas.items)) {
    if (!item.pending) continue;
    const t = taskOfGroup(runner, projectId, item.pending);
    if (t && !FINISHED.has(t.status)) continue;
    byGroup.set(item.pending, [...(byGroup.get(item.pending) ?? []), item]);
  }
  for (const [gid, items] of byGroup) {
    const ids = items.map((it) => it.id);
    const label = "画布：接回没做完的生成";
    const t = taskOfGroup(runner, projectId, gid);
    const group = canvas.groups[gid];
    if (!t && group?.plan) {
      const plan = await centerFor(services).get(projectId, group.plan).catch(() => null);
      const item = plan?.items.find((i) => i.kind === group.kind);
      if (plan && item) {
        const input: FollowInput = { projectId, groupId: gid, ids: [...items].sort((a, b) => a.y - b.y || a.x - b.x).map((it) => it.id), label, planId: plan.id, itemId: item.id };
        runner.start(KINDS.follow, { topic: projectId, ref: groupRef(gid), label, input });
        continue;
      }
      await failGroup(services, projectId, gid, ids, "找不到这次的生成卡。花了积分的结果去右下「AI 生成」里看", label);
      continue;
    }
    const why = t?.status === "error" ? t.message ?? "没做成" : t?.status === "cancelled" ? STOPPED : INTERRUPTED;
    await failGroup(services, projectId, gid, ids, why, label);
  }
  return byGroup.size;
}

/** 停下这一组（画布上占位卡的「停下」；只给只花 token 的：花积分的已经扣了，停不下来） */
export function stopGroup(services: Services, projectId: string, groupId: string): boolean {
  const runner = defineCanvasTasks(services);
  const t = taskOfGroup(runner, projectId, groupId);
  return Boolean(t && !FINISHED.has(t.status) && runner.cancel(t.id));
}

/**
 * 从占位卡发出去：这张卡得还是占位卡、种类一样，而且它记的（参考、提示词、出几个、比例、时长、模型、资产）和这次发的一样——
 * 界面发送前先把生成框里的存进卡里，对不上说明中间有人改过（另一个窗口、撤销），不发，让用户再看一眼。
 * 卡里不记价钱：花积分的照样按发送键上的价钱批准（expectTotal、窗口闸门不变）。
 */
export function checkDraft(card: CanvasItem | undefined, ask: CanvasGenAsk): CanvasItem {
  const changed = (): never => { throw new CanvasGenRefused("这张占位卡刚被改过（或已经发出去了），再看一眼再发", "draft_changed"); };
  if (!card || !isDraft(card) || card.kind !== ask.kind) return changed();
  const d = card.draft!;
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  if (!same(card.from, ask.refs) || !same(d.anchors, ask.anchors) || d.prompt.trim() !== ask.prompt.trim() || d.count !== ask.count || d.aspect !== ask.aspect || d.seconds !== ask.seconds || (d.model ?? null) !== (ask.model ?? null)) return changed();
  return card;
}

export async function startCanvasGeneration(services: Services, projectId: string, asked: CanvasGenAsk, deps?: CanvasGenDeps): Promise<Started> {
  const runner = defineCanvasTasks(services, deps);
  let ask = asked;
  const store = services.store;
  const project = await store.get(projectId);
  const canvas = readCanvas(project.canvas);
  const draftCard = ask.draft ? checkDraft(canvas.items[ask.draft], ask) : null;
  const cardRefs = refsOf(canvas, project, ask.refs, ask.kind);
  // pinned and named assets ride along: their pictures after the cards', their words in the request
  const assets = assetsOf(project, ask.anchors);
  const refs = { ...cardRefs, images: [...new Set([...cardRefs.images, ...(ask.kind === "text" || ask.kind === "code" || ask.kind === "image" ? assets.images : ask.kind === "video" && !cardRefs.images.length ? assets.images.slice(0, 1) : [])])] };
  if (assets.words) ask = { ...ask, prompt: `${ask.prompt}\n\n要保持一样的：${assets.words}` };
  const from = refs.cards.map((c) => c.id);
  // paid: approved at the button's price before anything is placed (a refusal leaves nothing behind)
  const center = isPaid(ask.kind) ? centerFor(services) : null;
  const paid = center ? await paidItem(project, store.projectDir(projectId), ask, refs.images) : null;

  const groupId = `g_${nanoid(8)}`;
  const size = cardSize(ask.kind, ask.aspect);
  // from a placeholder: the placeholder becomes the first card where it is; a second one goes under it
  const rects = draftCard
    ? [{ x: draftCard.x, y: draftCard.y, ...size }, ...(ask.count > 1 ? placeGroup(canvas, [], [size], { x: draftCard.x, y: draftCard.y + size.h + ITEM_GAP_Y }) : [])]
    : placeGroup(canvas, from, Array.from({ length: ask.count }, () => size), ask.at);
  const at = new Date().toISOString();
  const ids = rects.map((_, k) => (k === 0 && draftCard ? draftCard.id : `c_${nanoid(8)}`));
  const kind = ask.kind;
  const group: CanvasGroup = {
    id: groupId, kind, n: nextGroupNumber(canvas, kind, from), prompt: asked.prompt, count: ask.count, from, at,
    anchors: anchorUses(assets.list, ask.anchors),
    ...(paid ? { model: paid.item.model } : {}),
  };
  const holders: CanvasItem[] = rects.map((r, k) => ({ id: ids[k]!, kind, x: Math.round(r.x), y: Math.round(r.y), w: r.w, h: r.h, from, by: "ai", pending: groupId, group: groupId, at }));
  const label = stepLabel(ask, paid?.total);
  const ref = groupRef(groupId);

  if (kind === "text" || kind === "code") {
    const input: MakeInput = { projectId, groupId, ids, label, ask: { prompt: ask.prompt, count: ask.count, aspect: ask.aspect, seconds: ask.seconds }, refs: { images: refs.images, texts: refs.texts }, place: { holders, group } };
    const placed = whenPlaced(groupId);
    const t = runner.start(kind === "text" ? KINDS.text : KINDS.code, { topic: projectId, ref, label, input });
    await placed;
    return { group: groupId, items: ids, done: runner.wait(t.id).then(() => undefined) };
  }

  // paid: approve, place and follow in one undo step; the follow task started inside it joins the step
  let followed!: (id: string) => void;
  const follow = new Promise<string>((res) => { followed = res; });
  let placed!: () => void;
  const ready = new Promise<void>((res, rej) => {
    placed = res;
    void store.step(label, async () => {
      const plan = await createAndApprove(center!, projectId, paid!, ask.expectTotal);
      const placedGroup: CanvasGroup = { ...group, plan: plan.id, ...(paid!.total !== null ? { credits: paid!.total } : {}) };
      await store.edit(projectId, [{ type: "editCanvas", put: holders, groups: [placedGroup] }], { author: "user", label });
      const input: FollowInput = { projectId, groupId, ids, label, planId: plan.id, itemId: paid!.item.id };
      const t = runner.start(KINDS.follow, { topic: projectId, ref, label, input });
      placed();
      followed(t.id);
    }).catch(rej);
  });
  await ready;
  return { group: groupId, items: ids, done: follow.then((id) => runner.wait(id)).then(() => undefined) };
}
