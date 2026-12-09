import { tasksOf } from "../../server/base/tasks/kinds.ts";
import type { TaskRunner } from "../../server/base/tasks/runner.ts";
import { FINISHED, type TaskView } from "../../server/base/tasks/types.ts";
import type { Job, Services } from "../../server/services.ts";
import { SB, shotOfRef, shotRef } from "../../core/storyboard/tasks.ts";

/**
 * 分镜的后台任务在共享的运行器上（src/server/base/tasks）。
 * 每种事一种任务（名字在 src/core/storyboard/tasks.ts，页面也用），推到项目这个主题上（一个项目一份分镜）；在不在做、
 * 做到哪、能不能停、重启后怎么办都问运行器，分镜自己不再记「谁在做」。这里是查法；每种任务的做法在各自的模块里定义
 * （flow 写稿、stills 示意图、film 成片和导出、single 单镜动画）。
 */

export { SB, SB_KINDS, shotOfRef, shotRef } from "../../core/storyboard/tasks.ts";

/** the board as far as its tasks go: they are pushed on its project */
export type BoardKey = { id: string; projectId: string };

export const runnerOf = (services: Services): TaskRunner => tasksOf(services);
export const isOpen = (t: TaskView): boolean => !FINISHED.has(t.status);

/** the board's tasks of a kind, newest first (what the runner still keeps: running, and ended within half an hour) */
export function tasksOn(services: Services, b: BoardKey, kind: string): TaskView[] {
  return runnerOf(services).list(b.projectId).filter((t) => t.kind === kind).sort((x, y) => y.createdAt.localeCompare(x.createdAt));
}

/** the board's task of a kind that is waiting or running */
export const openTask = (services: Services, b: BoardKey, kind: string): TaskView | undefined => tasksOn(services, b, kind).find(isOpen);

/** this shot's own animation, waiting or running */
export const openShotTask = (services: Services, b: BoardKey, shotId: string): TaskView | undefined =>
  tasksOn(services, b, SB.shot).find((t) => t.ref === shotRef(shotId) && isOpen(t));

/** the shots being animated on their own (their tasks waiting or running) */
export const animatingShots = (services: Services, b: BoardKey): string[] =>
  tasksOn(services, b, SB.shot).filter(isOpen).map((t) => shotOfRef(t.ref)).filter((x): x is string => Boolean(x));

/** making the film or exporting it again: the board is held, nothing else is made or changed */
export const producingTask = (services: Services, b: BoardKey): TaskView | undefined => openTask(services, b, SB.film) ?? openTask(services, b, SB.export);

/** what the page, the AI and the tools see of a task: the project's job (wait_job, the job dock) */
export function jobOf(services: Services, t: TaskView): Job {
  const j = services.jobs.get(t.id);
  if (!j) throw new Error(`任务不见了：${t.label}`);
  return j;
}

/** wait for a task to end, at most a minute (a renderer that does not hear 停下 is not waited for forever) */
export async function settleTask(services: Services, t: TaskView | undefined, ms = 60_000): Promise<void> {
  if (!t || !isOpen(t)) return;
  // a task that ended with an error has already said so (its own message, the chat): here it only had to end
  await runnerOf(services).wait(t.id, ms).catch((e: unknown) => console.error(`storyboard: waited for 「${t.label}」 to end, it did not in ${ms / 1000} s`, e));
}
