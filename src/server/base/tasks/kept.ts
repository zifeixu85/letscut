import { defineKinds, tasksOf } from "./kinds.ts";
import type { Msg, TaskContext, TaskDef, TaskView } from "./types.ts";

/**
 * Background work kept on disk, declared once where the module is loaded (docs/requests/task-runner.md 第十一节第 3 条):
 * cut off by a restart (the app closed, the server stopped) it says 「上次没做完」 and is not started again by itself;
 * 重试 runs it with the same input. The input must be plain JSON (ids, options, the AI's code), with whatever the work
 * needs from the caller (who asked: `author`, `turnId`).
 *
 *   const AUDIO = keptKind<AudioInput>({ key: "audio.create", kind: "audio", run: (services, ctx) => makeAudio(…) });
 *   const view = AUDIO.start(services, { topic: projectId, label, input });
 *
 * Every declared kind is defined on a runner before it looks at what the last run left (Services does it when made);
 * `start` defines its own kind too, for a runner made before the module was loaded.
 */

export interface KeptKind<I> {
  /** a module's name for defineKinds: "audio.create" */
  key: string;
  /** the task kind the pages know: "audio", "graphic" */
  kind: string;
  run(services: object, ctx: TaskContext<I>): Promise<unknown>;
  /** default true */
  retry?: boolean;
  paid?: boolean;
  cancellable?: boolean;
  lane?: TaskDef<I>["lane"];
  concurrency?: number;
}

export interface KeptStart<I> {
  topic: string;
  label: string | Msg;
  input: I;
  ref?: string;
  quiet?: boolean;
}

const KEPT = new Map<string, KeptKind<never>>();

function define<I>(services: object, k: KeptKind<I>): void {
  defineKinds(services, k.key, (runner) => runner.define<I, unknown>(k.kind, {
    persist: true,
    onRestart: "interrupt",
    // waiting in line when the app stopped: the user starts it again (it may no longer be wanted)
    keepQueue: false,
    retry: k.retry ?? true,
    ...(k.paid ? { paid: true } : {}),
    ...(k.cancellable === false ? { cancellable: false } : {}),
    ...(k.lane ? { lane: k.lane } : {}),
    ...(k.concurrency ? { concurrency: k.concurrency } : {}),
    run: (ctx) => k.run(services, ctx),
  }));
}

/** declare a kept kind; returns how to start one */
export function keptKind<I>(k: KeptKind<I>): { start(services: object, opts: KeptStart<I>): TaskView; define(services: object): void } {
  if (KEPT.has(k.key) && KEPT.get(k.key)!.kind !== k.kind) throw new Error(`kept kind ${k.key} declared twice with different kinds`);
  KEPT.set(k.key, k as unknown as KeptKind<never>);
  return {
    define: (services) => define(services, k),
    start: (services, opts) => {
      define(services, k);
      return tasksOf(services).start<I>(k.kind, opts);
    },
  };
}

/** define every kept kind declared so far on this services' runner (before it recovers what the last run left) */
export function defineKeptKinds(services: object): void {
  for (const k of KEPT.values()) define(services, k);
}
