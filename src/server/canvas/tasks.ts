import { readFile } from "node:fs/promises";
import { z } from "zod";
import { CANVAS_TASKS, groupRef, INTERRUPTED, readCanvas, STOPPED, type CanvasGroup, type CanvasItem } from "../../core/canvas/model.ts";
import type { ShotResult, ShotSpec } from "../../core/storyboard/contract.ts";
import { defineKinds, tasksOf } from "../base/tasks/kinds.ts";
import type { TaskRunner } from "../base/tasks/runner.ts";
import type { TaskContext, TaskPart, TaskView } from "../base/tasks/types.ts";
import { centerFor } from "../generate/center.ts";
import type { Services } from "../services.ts";
import { runStructured } from "../structured.ts";
import { frameSize } from "./ask.ts";
import { waitTakes } from "./paid.ts";
import { saveSpec } from "./specs.ts";

/**
 * 画布生成在统一的任务运行器上：
 * - canvas.text、canvas.code：只花 token 的。存盘；重启后标「上次没做完，可以重试」（下面的 onTask 把卡也写成这句）；
 *   能重试（同一组卡重新转圈再做一次）。放占位和填结果在任务里，整段是撤销记录里的一步。
 * - canvas.follow：花积分的那几张卡等生成中心做完。钱在发送时已经批准、扣过了，这个任务只是跟着，不花钱；
 *   重启后接着跟（resume），开始以后不能停。
 * topic 是项目 id，ref 是 `group:<组 id>`，一组几张卡在 parts 里各一项（代码视频按卡报进度）。
 */

export const KINDS = CANVAS_TASKS;
export { groupRef };
const MAKE_KINDS: ReadonlySet<string> = new Set([KINDS.text, KINDS.code]);
const ALL_KINDS: ReadonlySet<string> = new Set(Object.values(KINDS));

const groupOf = (ref: string | undefined): string | null => (ref?.startsWith("group:") ? ref.slice(6) : null);

export interface CanvasGenDeps {
  /** 文本：一次 AI 调用，出 count 份；花的 token 记到 usage 给的项目账本里 */
  writeText?: (prompt: string, images: Buffer[], count: number, signal: AbortSignal, usage: { projectDir: string; label: string }) => Promise<string[]>;
  /** 代码视频：渲一镜（motion 会话的 renderCodeShot） */
  renderCode?: (services: Services, spec: ShotSpec, signal: AbortSignal, onProgress?: (p: number, message: string) => void) => Promise<ShotResult>;
}

/** 写文本、做代码视频的输入（存盘；重启、重试用它再做） */
export interface MakeInput {
  projectId: string;
  groupId: string;
  ids: string[];
  /** 撤销记录里这一步的名字 */
  label: string;
  ask: { prompt: string; count: number; aspect: "16:9" | "9:16" | "1:1"; seconds: number };
  /** 参考：图片素材 id、文本卡的字 */
  refs: { images: string[]; texts: string[] };
  /** 第一次做时放的占位卡和组；重试时卡还在就只让它们重新转圈 */
  place: { holders: CanvasItem[]; group: CanvasGroup };
}

/** 花积分的那几张卡等生成中心（不花钱：钱在发送时批准过了） */
export interface FollowInput {
  projectId: string;
  groupId: string;
  ids: string[];
  label: string;
  planId: string;
  itemId: string;
}

/** 发送的那一下要等占位放好再回页面（只在第一次做时有人等；重试、重启后没人等） */
const placedWaiters = new Map<string, { ok: () => void; fail: (e: unknown) => void }>();
export function whenPlaced(groupId: string): Promise<void> {
  return new Promise((ok, fail) => placedWaiters.set(groupId, { ok, fail }));
}
function placedSignal(groupId: string, err?: unknown): void {
  const w = placedWaiters.get(groupId);
  placedWaiters.delete(groupId);
  if (w) (err === undefined ? w.ok() : w.fail(err));
}

export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 400);

/** 平台的一个版本填进卡：做好的给素材，做不成的给原因 */
export const takeOut = (t: { assetId?: string; error?: string } | undefined): { media?: string; error?: string } =>
  t?.assetId ? { media: t.assetId } : { error: t?.error ?? "没做成" };

type Out = { media?: string; text?: string; spec?: string; error?: string };
const patchOf = (id: string, out: Out) => ({ id, pending: null, ...(out.media ? { media: out.media } : {}), ...(out.text !== undefined ? { text: out.text } : {}), ...(out.spec ? { spec: out.spec } : {}), ...(out.error ? { error: out.error } : { error: null }) });

/** 这几张还在这一组里转圈的卡（用户删了、撤销了、别处填上了的不算） */
async function stillPending(services: Services, projectId: string, groupId: string, ids: readonly string[]): Promise<string[]> {
  const items = readCanvas((await services.store.get(projectId)).canvas).items;
  return ids.filter((id) => items[id]?.pending === groupId);
}

/** 把一句话写到这一组还在转圈的卡上（出错、停了、上次没做完）。写不进去就打日志往上抛：任务以出错结束，页面照任务显示 */
export async function failGroup(services: Services, projectId: string, groupId: string, ids: readonly string[], error: string, label: string): Promise<void> {
  const left = await stillPending(services, projectId, groupId, ids);
  if (!left.length) return;
  try {
    await services.store.edit(projectId, [{ type: "editCanvas", change: left.map((id) => patchOf(id, { error })) }], { author: "system", label });
  } catch (e) {
    console.error(`画布：${left.length} 张卡没能写上「${error}」（项目 ${projectId}，${left.join("、")}）。页面照任务的状态显示，打开画布时再写一次：`, e);
    throw e;
  }
}

/** 第一次：放占位卡和组；重试：这一组的卡还在就让它们重新转圈，被删掉的放回原处 */
async function placeOrReset(services: Services, i: MakeInput): Promise<void> {
  const items = readCanvas((await services.store.get(i.projectId)).canvas).items;
  const mine = (id: string) => items[id]?.group === i.groupId;
  const put = i.place.holders.filter((h) => !mine(h.id));
  const reset = i.ids.filter(mine).map((id) => ({ id, pending: i.groupId, error: null }));
  await services.store.edit(i.projectId, [{ type: "editCanvas", ...(put.length ? { put, groups: [i.place.group] } : {}), ...(reset.length ? { change: reset } : {}) }], { author: "user", label: i.label });
}

const TextOut = z.object({ texts: z.array(z.string().max(1200)).min(1).max(2) });

async function defaultWriteText(prompt: string, images: Buffer[], count: number, signal: AbortSignal, usage: { projectDir: string; label: string }): Promise<string[]> {
  const ask = [
    `按下面的要求写 ${count} 份文字，给视频用（旁白、标题、分镜点子之类），每份不超过 300 字，${count > 1 ? "两份要明显不同，" : ""}只写正文，不要解释。`,
    images.length ? `附了 ${images.length} 张参考图，看图写。` : "",
    "要求：",
    prompt,
  ].filter(Boolean).join("\n");
  const out = await runStructured(ask, TextOut, { signal, images, usage });
  return out.texts.slice(0, count);
}

async function defaultRenderCode(services: Services, spec: ShotSpec, signal: AbortSignal, onProgress?: (p: number, message: string) => void): Promise<ShotResult> {
  const { renderCodeShot } = await import("../motion/shot.ts");
  return renderCodeShot(services, spec, signal, { author: "user", captions: false, ...(onProgress ? { onProgress } : {}) });
}

/** 文本卡的参考：图片读成字节给 AI 看，文本卡的字并进要求里 */
async function textPrompt(services: Services, i: MakeInput): Promise<{ prompt: string; images: Buffer[] }> {
  const project = await services.store.get(i.projectId);
  const paths = i.refs.images.slice(0, 4).flatMap((id) => project.assets.find((a) => a.id === id)?.path ?? []);
  const images = await Promise.all(paths.map((p) => readFile(p)));
  const prompt = i.refs.texts.length ? `${i.ask.prompt}\n\n参考的文字：\n${i.refs.texts.map((t) => `- ${t}`).join("\n")}` : i.ask.prompt;
  return { prompt, images };
}

/** 写文本 / 做代码视频：放好占位，做，填回去。整段一步撤销 */
function makeRun(services: Services, deps: () => CanvasGenDeps, kind: "text" | "code") {
  return (ctx: TaskContext<MakeInput>): Promise<void> => {
    const i = ctx.input;
    const store = services.store;
    return store.step(i.label, async () => {
      try {
        await placeOrReset(services, i);
      } catch (e) {
        placedSignal(i.groupId, e);
        throw e;
      }
      placedSignal(i.groupId);
      const filled = new Set<string>();
      const fill = async (id: string, out: Out): Promise<void> => {
        await store.edit(i.projectId, [{ type: "editCanvas", change: [patchOf(id, out)] }], { author: "user", label: i.label });
        filled.add(id);
      };
      try {
        if (kind === "text") await writeTexts(services, deps(), ctx, i, fill);
        else await makeCode(services, deps(), ctx, i, fill);
      } catch (e) {
        const msg = ctx.signal.aborted ? STOPPED : errText(e);
        await failGroup(services, i.projectId, i.groupId, i.ids.filter((id) => !filled.has(id)), msg, i.label);
        throw e;
      }
    });
  };
}

async function writeTexts(services: Services, deps: CanvasGenDeps, ctx: TaskContext<MakeInput>, i: MakeInput, fill: (id: string, out: Out) => Promise<void>): Promise<void> {
  ctx.report(null, "正在写");
  const { prompt, images } = await textPrompt(services, i);
  const texts = await (deps.writeText ?? defaultWriteText)(prompt, images, i.ask.count, ctx.signal, { projectDir: services.store.projectDir(i.projectId), label: "画布：写文本" });
  for (const [k, id] of i.ids.entries()) await fill(id, texts[k] ? { text: texts[k] } : { error: "AI 少写了一份" });
}

async function makeCode(services: Services, deps: CanvasGenDeps, ctx: TaskContext<MakeInput>, i: MakeInput, fill: (id: string, out: Out) => Promise<void>): Promise<void> {
  const { width, height } = frameSize(i.ask.aspect);
  const parts: TaskPart[] = i.ids.map((id, k) => ({ id, label: `第 ${k + 1} 张`, status: "queued", progress: null }));
  const setPart = (k: number, patch: Partial<TaskPart>): void => {
    parts[k] = { ...parts[k]!, ...patch };
    ctx.update({ parts: parts.map((p) => ({ ...p })) });
  };
  for (const [k, id] of i.ids.entries()) {
    if (ctx.signal.aborted) throw new Error("已停止");
    const spec: ShotSpec = {
      projectId: i.projectId, storyboardId: "canvas", shotId: id, index: 1, method: "code", seconds: i.ask.seconds, width, height, fps: 30,
      picture: k === 0 ? i.ask.prompt : `${i.ask.prompt}\n（这是第二版：换一种画面做法，和第一版明显不同）`, narration: "",
      ...(i.refs.images.length ? { facts: { assetIds: i.refs.images } } : {}),
    };
    const specId = await saveSpec(services.store, i.projectId, spec as unknown as Record<string, unknown>);
    if (ctx.signal.aborted) throw new Error("已停止");
    setPart(k, { status: "running", progress: 0 });
    ctx.report(k / i.ids.length, "开始写画面");
    try {
      const shot = await (deps.renderCode ?? defaultRenderCode)(services, spec, ctx.signal, (p, step) => {
        const at = Math.max(0, Math.min(1, p));
        setPart(k, { progress: at });
        ctx.report((k + at) / i.ids.length, step);
      });
      setPart(k, { status: "done", progress: 1 });
      await fill(id, { media: shot.assetId, spec: specId });
    } catch (e) {
      if (ctx.signal.aborted) throw e;
      setPart(k, { status: "error" });
      await fill(id, { spec: specId, error: errText(e) });
    }
  }
}

/** 花积分的：等生成中心把这几个版本做完，填回卡上（发送那一下的撤销步骤里；重启后接着跟时是单独一步） */
function followRun(services: Services) {
  return async (ctx: TaskContext<FollowInput>): Promise<void> => {
    const i = ctx.input;
    ctx.report(null, "生成中");
    const center = centerFor(services);
    // a card that cannot be read counts as gone: the cards then say where the paid results are, no silent spin
    const plan = await center.get(i.projectId, i.planId).catch(() => null);
    if (!plan) {
      await failGroup(services, i.projectId, i.groupId, i.ids, "找不到这次的生成卡。花了积分的结果去右下「AI 生成」里看", i.label);
      return;
    }
    try {
      const takes = await waitTakes(center, i.projectId, plan, i.itemId);
      const left = new Set(await stillPending(services, i.projectId, i.groupId, i.ids));
      const change = i.ids.flatMap((id, k) => (left.has(id) ? [patchOf(id, takeOut(takes[k]))] : []));
      if (change.length) await services.store.edit(i.projectId, [{ type: "editCanvas", change }], { author: "system", label: i.label });
    } catch (e) {
      await failGroup(services, i.projectId, i.groupId, i.ids, errText(e), i.label);
      throw e;
    }
  };
}

/**
 * 重启后被标「上次没做完」的任务：把它那一组还在转圈的卡也写成这句（不用等打开画布）。写不进去打日志，
 * 打开画布时 settleOrphans 再写。
 */
function onTask(services: Services) {
  return (v: TaskView): void => {
    if (v.status !== "interrupted" || !MAKE_KINDS.has(v.kind)) return;
    const groupId = groupOf(v.ref);
    if (!groupId) return;
    void (async () => {
      const items = readCanvas((await services.store.get(v.topic)).canvas).items;
      const ids = Object.values(items).filter((it) => it.pending === groupId).map((it) => it.id);
      await failGroup(services, v.topic, groupId, ids, INTERRUPTED, "画布：上次没做完");
    })().catch((e: unknown) => console.error(`画布：没能把上次没做完的卡标出来（项目 ${v.topic}，组 ${groupId}）：`, e));
  };
}

const deps = new WeakMap<TaskRunner, CanvasGenDeps>();

/** 在这个运行器上定义画布的三种任务（每个运行器一次，交给底座的 defineKinds；给了 deps 就换成它，测试用它换掉 AI 和渲染） */
export function defineCanvasTasks(services: Services, given?: CanvasGenDeps): TaskRunner {
  const runner = tasksOf(services);
  if (given || !deps.has(runner)) deps.set(runner, given ?? {});
  return defineKinds(services, "canvas", (r) => {
    const current = (): CanvasGenDeps => deps.get(r) ?? {};
    const common = { persist: true, dedupe: (i: { groupId: string }) => i.groupId };
    r.define<MakeInput, void>(KINDS.text, { ...common, onRestart: "interrupt", retry: true, run: makeRun(services, current, "text") });
    r.define<MakeInput, void>(KINDS.code, { ...common, onRestart: "interrupt", retry: true, run: makeRun(services, current, "code") });
    r.define<FollowInput, void>(KINDS.follow, { ...common, onRestart: "resume", cancellable: false, run: followRun(services) });
    r.on("task", onTask(services));
  });
}

/** 这一组现在的任务（还在内存里的最新一个） */
export function taskOfGroup(runner: TaskRunner, projectId: string, groupId: string): TaskView | undefined {
  const ref = groupRef(groupId);
  return runner.list(projectId).filter((t) => t.ref === ref && ALL_KINDS.has(t.kind)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}
