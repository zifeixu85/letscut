import type { TaskView } from "../../core/tasks.ts";
import { defineKinds, tasksOf } from "../base/tasks/kinds.ts";
import type { Job, Services } from "../services.ts";
import type { Author } from "../store.ts";
import { enhance, LABEL, type EffectId } from "./index.ts";
import { matchVoices } from "./voices.ts";

/**
 * 画面声音增强 and 统一人声 as tasks kept on disk: cut off by a restart
 * they say so and nothing starts by itself; a retry does it again (what was already processed comes from the cache).
 * Kind "enhance", as the pages know it. Nothing is written to the project until the very end of an effect, so a cut-off
 * one leaves the project as it was; 统一人声 changes one recording at a time, so its parts say how far it got.
 */

interface Who { author: Author; turnId?: string }
export type EnhanceInput =
  | ({ how: "effect"; projectId: string; clipId: string; effect: EffectId; params?: Record<string, unknown>; off?: boolean } & Who)
  | ({ how: "match"; projectId: string; referenceClipId?: string; denoise?: number; strength: number } & Who);

export const ENHANCE_KIND = "enhance";

/** what 统一人声 cut off halfway says: how many recordings sound alike already (the project is uneven until it is redone) */
export function matchCutOff(last: Pick<TaskView, "parts">): string {
  const parts = last.parts ?? [];
  if (!parts.length) return "上次没做完：还没开始统一，可以重试";
  const done = parts.filter((p) => p.status === "done").length;
  return `上次没做完：${done} 段已经统一，还差 ${parts.length - done} 段，现在前后音色不一样，可以重试`;
}

export function defineEnhanceKind(services: Services): void {
  defineKinds(services, "enhance", (runner) => runner.define<EnhanceInput, unknown>(ENHANCE_KIND, {
    persist: true,
    onRestart: "interrupt",
    keepQueue: false,
    retry: true,
    interruptedText: (last) => (last.ref === "match" ? matchCutOff(last) : "上次没做完，效果还没生效，可以重试"),
    run: (ctx) => {
      const i = ctx.input;
      const who = { author: i.author, ...(i.turnId ? { turnId: i.turnId } : {}) };
      const report = (x: number, m?: string) => ctx.report(x, m);
      if (i.how === "match") return matchVoices(services, i.projectId, { referenceClipId: i.referenceClipId, denoise: i.denoise, strength: i.strength }, who, report, (parts) => ctx.update({ parts }));
      return enhance(services, i.projectId, { clipId: i.clipId, effect: i.effect, params: i.params, off: i.off }, who, report);
    },
  }));
}

function start(services: Services, label: string, ref: string, input: EnhanceInput): Job {
  defineEnhanceKind(services);
  const v = tasksOf(services).start<EnhanceInput>(ENHANCE_KIND, { topic: input.projectId, label, ref, input });
  return services.jobs.get(v.id)!;
}

/** One effect on a clip's footage (the enhance tool, 剪映's cut-outs made again). */
export function startEffect(services: Services, e: { projectId: string; clipId: string; effect: EffectId; params?: Record<string, unknown>; off?: boolean }, who: Who, label?: string): Job {
  return start(services, label ?? `${e.off ? "关闭" : ""}${LABEL[e.effect]}`, `clip:${e.clipId}:${e.effect}`, { how: "effect", ...e, ...who });
}

/** 统一人声: every speech recording on the timeline made to sound alike. */
export function startMatchVoices(services: Services, m: { projectId: string; referenceClipId?: string; denoise?: number; strength: number }, who: Who): Job {
  return start(services, "统一人声", "match", { how: "match", ...m, ...who });
}
