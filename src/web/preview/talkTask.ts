import { useCallback, useEffect, useSyncExternalStore } from "react";
import { TALK_JOB, TALK_REQUEST_JOB, type TalkTask } from "../../core/visuals/talking.ts";
import type { Job } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { latestGate } from "../ui/latest.ts";
import { useEditor } from "../lib/store.ts";
import { visualsApi, type TalkChoices } from "./visualsApi.ts";

/**
 * The project's talking task as the page knows it, shared by the 「AI 生成」 dock, the chat's line and every menu that
 * opens it. The server keeps the task (src/server/visuals/talking-task.ts); a quiet job says when it changed.
 */

/** the dock's name for this task (its cards go by plan id) */
export const TALK_DOCK_TASK = "talk";
/** how the chat's line names a task: `talk:<id>` where a generation card has its plan id */
export const TALK_REF = "talk:";

/** Is this page the app window? Its preload hands over the window secret, and only the window may start a paid run. */
export const inWindow = (): boolean => Boolean((window as unknown as { aicutDesktop?: { windowSecret?: unknown } }).aicutDesktop?.windowSecret);

/** which control a menu came for (换照片, 换模型), until the panel has shown it */
export type TalkFocus = "photo" | "model";

interface Snapshot { task: TalkTask | null; loaded: boolean; folded: boolean; focus: TalkFocus | null }
/**
 * `rev` counts choices made here: an answer to a request sent before the latest one is not used. `reads` numbers the
 * reads: only the last one sent may answer (a read asked before a run ended must not undo what a later read found).
 */
interface Entry { snap: Snapshot; subs: Set<() => void>; rev: number; reads: ReturnType<typeof latestGate> }

const EMPTY: Snapshot = { task: null, loaded: false, folded: false, focus: null };
const entries = new Map<string, Entry>();

function entry(projectId: string): Entry {
  let e = entries.get(projectId);
  if (!e) { e = { snap: EMPTY, subs: new Set(), rev: 0, reads: latestGate() }; entries.set(projectId, e); }
  return e;
}

function put(e: Entry, patch: Partial<Snapshot>): void {
  e.snap = { ...e.snap, ...patch };
  e.subs.forEach((f) => f());
}

const failed = (err: unknown) => useEditor.getState().toast({ tone: "error", text: errText(err) });

/**
 * Ask the server again. Every call is a read of its own (one already on its way may have been asked before the change
 * that made us ask), and only the last one sent is used. A failure leaves what is known: the next change, or opening
 * the project, asks once more.
 */
export async function refreshTalk(projectId: string): Promise<void> {
  const e = entry(projectId);
  const latest = e.reads.start();
  const rev = e.rev;
  try {
    const r = await visualsApi.talkTask(projectId);
    if (latest() && rev === e.rev) put(e, { task: r.task, loaded: true });
  } catch { /* keep what is known */ }
}

/** A choice shown at once, before the server has it. */
function chosen(t: TalkTask, c: TalkChoices): TalkTask {
  const { model, resolution, ...rest } = t;
  const keep = (now: string | undefined, next: string | null | undefined) => (next === null ? undefined : next ?? now);
  const m = keep(model, c.model);
  const r = keep(resolution, c.resolution);
  return { ...rest, ...(c.photo !== undefined ? { photo: c.photo } : {}), ...(c.scope ? { scope: c.scope } : {}), ...(c.mode ? { mode: c.mode } : {}), ...(m ? { model: m } : {}), ...(r ? { resolution: r } : {}) };
}

/** The person changed a choice in the panel. */
export function chooseTalk(projectId: string, choices: TalkChoices): void {
  const e = entry(projectId);
  const rev = ++e.rev;
  if (e.snap.task) put(e, { task: chosen(e.snap.task, choices) });
  visualsApi.talkOpen(projectId, choices).then((r) => { if (rev === e.rev) put(e, { task: r.task }); }, (err: unknown) => { failed(err); e.rev += 1; void refreshTalk(projectId); });
}

/** Open the dock at this task, as it is. */
export function showTalkTask(): void {
  dispatchEvent(new CustomEvent("aicut:generation-open", { detail: TALK_DOCK_TASK }));
}

/** Every way in (right-click, ⋯, ⌘K, the packaging menu): the task with these choices, on the dock. */
export async function openTalking(projectId: string, choices: TalkChoices = {}, focus?: TalkFocus): Promise<void> {
  const e = entry(projectId);
  const rev = ++e.rev;
  try {
    const r = await visualsApi.talkOpen(projectId, choices);
    if (rev === e.rev) put(e, { task: r.task, loaded: true });
    put(e, { folded: false, focus: focus ?? null });
    showTalkTask();
  } catch (err) { failed(err); }
}

/** The person says no. */
export async function cancelTalk(projectId: string, id: string): Promise<void> {
  const e = entry(projectId);
  e.rev += 1;
  try {
    await visualsApi.talkCancel(projectId, id);
    put(e, { task: null });
  } catch (err) {
    failed(err);
    e.rev += 1;
    void refreshTalk(projectId);
  }
}

export const foldTalk = (projectId: string, folded: boolean): void => put(entry(projectId), { folded });
export const focusDone = (projectId: string): void => put(entry(projectId), { focus: null });

export interface TalkState extends Snapshot {
  /** the run going on: it comes with the project's jobs, so a page opened later finds it too */
  job: Job | null;
}

export function useTalkTask(projectId: string | undefined): TalkState {
  const subscribe = useCallback((cb: () => void) => {
    if (!projectId) return () => {};
    const e = entry(projectId);
    e.subs.add(cb);
    return () => { e.subs.delete(cb); };
  }, [projectId]);
  const snap = useSyncExternalStore(subscribe, () => (projectId ? entry(projectId).snap : EMPTY));
  const signal = useEditor((s) => Object.values(s.jobs).filter((j) => j.projectId === projectId && (j.label === TALK_REQUEST_JOB || j.label === TALK_JOB)).map((j) => `${j.id}:${j.status}`).join());
  useEffect(() => { if (projectId) void refreshTalk(projectId); }, [projectId, signal]);
  const job = useEditor((s) => Object.values(s.jobs).find((j) => j.projectId === projectId && j.label === TALK_JOB && j.status === "running") ?? null);
  return { ...snap, job };
}
