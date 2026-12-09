import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import type { Project } from "../../core/model.ts";
import { TALK_JOB, TALK_REQUEST_JOB, TalkScope, TalkTask, photoAvatarClip } from "../../core/visuals/talking.ts";
import { defineKinds, tasksOf } from "../base/tasks/kinds.ts";
import type { TaskView } from "../base/tasks/types.ts";
import type { Job, Jobs, Services } from "../services.ts";
import { makeTalking, type TalkInput } from "./talking.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * A project's talking photo as one task, kept in <project>/talking-task.json so a refresh or a restart loses nothing.
 * It waits on the 「AI 生成」 dock until the person starts or cancels it. Starting it spends credits, so it stays behind
 * the window gate (POST …/talking) and the box the user ticks there; nothing in here starts a run or holds an agreement.
 *
 * A run is a task of the shared runner (src/server/base/tasks): kind
 * `visuals.talking`, kept on disk, one per project, not stoppable once it runs (the photo and the voice are on their
 * way), cut off by a restart → told in this task's own words below. Pieces already made come from the cache
 * (talking-platform.ts), so making it again does not pay for them twice.
 */

const FILE = "talking-task.json";
const CUT_OFF = "上次生成被打断了（应用关闭或重启）。再点一次会接着做，已经做好的段不再扣费。";
export const TALK_KIND = "visuals.talking";

/** What a run keeps on disk (task-runner input): the project and the choices; the agreement is not kept. */
interface TalkRun { projectId: string; choices: Omit<TalkInput, "consent"> }
type TalkResult = Awaited<ReturnType<typeof makeTalking>>;

/** The choices the panel or a menu sends: null clears one, and what is left out stays as it is. */
export const TalkChoices = z.object({
  photo: z.object({ assetId: z.string().min(1) }).nullable().optional(),
  model: z.string().min(1).max(80).regex(/^[\w.:-]+$/).nullable().optional(),
  resolution: z.string().max(20).nullable().optional(),
  scope: TalkScope.optional(),
  mode: z.enum(["corner", "full"]).optional(),
});
export type TalkChoices = z.infer<typeof TalkChoices>;

/** A choice that cannot be used (a photo that is not a picture of this project): told to the person, nothing changes. */
export class TalkRefused extends Error {}

/** The run going on in this project, if any: a project makes one at a time. */
export const runningTalk = (jobs: Jobs, projectId: string): Job | null => jobs.list(projectId).find((j) => j.label === TALK_JOB && j.status === "running") ?? null;

const fileOf = (services: Services, projectId: string) => join(services.store.projectDir(projectId), FILE);

async function stored(services: Services, projectId: string): Promise<TalkTask | null> {
  let text: string;
  try { text = await readFile(fileOf(services, projectId), "utf8"); } catch { return null; }
  try { return TalkTask.parse(JSON.parse(text)); } catch { return null; }
}

/** Changes to a project's task happen one after another: a run ending must not undo a choice made that moment. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const next = (turns.get(projectId) ?? Promise.resolve()).then(fn);
  turns.set(projectId, next.catch(() => {}));
  return next;
}

/** The task as it stands, after any change on its way (a run the restart cut off is written down first). */
export function talkTask(services: Services, projectId: string): Promise<TalkTask | null> {
  return inTurn(projectId, () => stored(services, projectId));
}

/** Open windows hear of a change through a quiet job and ask again. */
const tell = (services: Services, projectId: string, id: string) => services.jobs.start(projectId, "graphic", TALK_REQUEST_JOB, async () => ({ task: id }), { quiet: true });

async function save(services: Services, task: TalkTask): Promise<TalkTask> {
  const out = { ...task, updatedAt: new Date().toISOString() };
  const file = fileOf(services, task.projectId);
  await writeAtomic(file, JSON.stringify(out));
  tell(services, task.projectId, task.id);
  return out;
}

function checkPhoto(p: Project, photo: TalkChoices["photo"]): void {
  if (!photo) return;
  const asset = p.assets.find((a) => a.id === photo.assetId);
  if (asset?.kind !== "image") throw new TalkRefused(asset ? `「${asset.name}」不是图片` : "项目里没有这张图片");
}

/** The choices over what was there: null clears one (a model without that resolution), absent leaves it. */
function withChoices<T extends TalkTask>(t: T, c: TalkChoices): T {
  const { model, resolution, ...rest } = t;
  return {
    ...rest,
    ...(c.photo !== undefined ? { photo: c.photo } : {}),
    ...(c.scope ? { scope: c.scope } : {}),
    ...(c.mode ? { mode: c.mode } : {}),
    ...(c.model === null ? {} : c.model ? { model: c.model } : model ? { model } : {}),
    ...(c.resolution === null ? {} : c.resolution ? { resolution: c.resolution } : resolution ? { resolution } : {}),
  } as T;
}

const blank = (p: Project, by: TalkTask["by"], last?: TalkTask | null): TalkTask => {
  const now = new Date().toISOString();
  const image = p.assets.find((a) => a.kind === "image" && a.role !== "graphic");
  const id = last?.photo?.assetId ?? photoAvatarClip(p)?.assetId ?? image?.id;
  return {
    id: `talk_${nanoid(8)}`, projectId: p.id, by, status: "waiting", photo: id ? { assetId: id } : null, scope: "first", mode: last?.mode ?? "corner", createdAt: now, updatedAt: now,
    ...(last?.model ? { model: last.model } : {}), ...(last?.resolution ? { resolution: last.resolution } : {}),
  };
};

/**
 * The person opens it or changes a choice. While a run goes on it is left as it is, for the panel to follow; a finished
 * one gives way to a new task with the same photo and model. Changing a choice clears what went wrong before.
 */
export function openTalkTask(services: Services, projectId: string, choices: TalkChoices): Promise<TalkTask> {
  return inTurn(projectId, async () => {
    const now = await stored(services, projectId);
    if (now?.status === "running" || runningTalk(services.jobs, projectId)) return now ?? blank(await services.store.get(projectId), "user");
    const p = await services.store.get(projectId);
    checkPhoto(p, choices.photo);
    if (!now || now.status === "done") return save(services, withChoices(blank(p, "user", now), choices));
    if (!Object.values(choices).some((v) => v !== undefined)) return now;
    const { error: _old, quote: _priced, ...rest } = now;
    return save(services, withChoices({ ...rest, status: "waiting" }, choices));
  });
}

/** The AI got one ready; it replaces what was waiting. Null while a run goes on. */
export function offerTalkTask(services: Services, p: Project, fields: Pick<TalkTask, "photo" | "scope" | "mode" | "model" | "resolution" | "quote">): Promise<TalkTask | null> {
  return inTurn(p.id, async () => (runningTalk(services.jobs, p.id) ? null : save(services, { ...blank(p, "ai"), ...fields })));
}

/** The person says no. False while it runs: what is on its way cannot be called back. */
export function cancelTalkTask(services: Services, projectId: string, id: string): Promise<boolean> {
  return inTurn(projectId, async () => {
    const now = await stored(services, projectId);
    if (now?.id !== id) return true;
    if (now.status === "running" || runningTalk(services.jobs, projectId)) return false;
    await rm(fileOf(services, projectId), { force: true });
    tell(services, projectId, id);
    return true;
  });
}

/** The run started from this project's task, or from a new one when it has none (a run asked for directly). */
function runBegins(services: Services, projectId: string, input: TalkInput, jobId: string): Promise<TalkTask> {
  return inTurn(projectId, async () => {
    const now = await stored(services, projectId);
    const base = now && now.status !== "done" ? now : blank(await services.store.get(projectId), "user", now);
    const { error: _old, result: _before, ...rest } = base;
    const photo = input.photo && "assetId" in input.photo ? input.photo : undefined;
    return save(services, withChoices({ ...rest, status: "running", jobId }, { ...(photo ? { photo } : {}), model: input.model, resolution: input.resolution, scope: input.scope, mode: input.mode }));
  });
}

function runEnds(services: Services, projectId: string, jobId: string, end: Pick<TalkTask, "status" | "result" | "error">): Promise<unknown> {
  return inTurn(projectId, async () => {
    const now = await stored(services, projectId);
    if (now?.jobId !== jobId) return;
    const { jobId: _done, ...rest } = now;
    await save(services, { ...rest, ...end });
  });
}

/**
 * The talking photo as a kind of the services' task runner: once per runner, before it picks up what the last run of
 * the app left (registerVisualRoutes does it at start-up). A retry runs the same choices again; the runner's retry
 * route takes paid kinds from the app window only, as the start does.
 */
export function defineTalkTask(services: Services): void {
  defineKinds(services, TALK_KIND, (runner) => {
    runner.define<TalkRun, TalkResult>(TALK_KIND, {
      persist: true,
      onRestart: "interrupt",
      retry: true,
      paid: true,
      cancellable: false,
      // one run per project at a time: asked again while one runs, that one is handed back
      dedupe: (i) => i.projectId,
      run: async (ctx) => {
        const { projectId, choices } = ctx.input;
        // the person agreed when they started it (or retried it from the window)
        const input: TalkInput = { ...choices, consent: true };
        await runBegins(services, projectId, input, ctx.id);
        try {
          const r = await makeTalking(services, projectId, input, (x, m) => ctx.report(x, m), { author: "user" });
          await runEnds(services, projectId, ctx.id, { status: "done", result: { pieces: r.pieces, cached: r.cached, seconds: r.seconds, credits: r.credits, model: r.model, assetIds: r.assetIds } });
          return r;
        } catch (e) {
          await runEnds(services, projectId, ctx.id, { status: "failed", error: e instanceof Error ? e.message : String(e) });
          throw e;
        }
      },
    });
    // a run the restart cut off (runner.recover marks it interrupted): its task says so, and that nothing made is paid again
    runner.on("task", (v: TaskView) => {
      if (v.kind !== TALK_KIND || v.status !== "interrupted") return;
      runEnds(services, v.topic, v.id, { status: "failed", error: CUT_OFF }).catch((e: unknown) => console.error("照片说话：没能记下上次被打断", e));
    });
  });
}

/**
 * Start a run: the caller has checked the window, the agreement and that none is going on. The check and this call
 * happen with nothing in between, so two clicks at once make one run.
 */
export function startTalkRun(services: Services, projectId: string, input: TalkInput): Job {
  defineTalkTask(services);
  const { consent: _agreed, ...choices } = input;
  const photo = input.photo && "assetId" in input.photo ? input.photo.assetId : undefined;
  const v = tasksOf(services).start<TalkRun>(TALK_KIND, { topic: projectId, label: TALK_JOB, input: { projectId, choices }, ...(photo ? { ref: `asset:${photo}` } : {}) });
  return services.jobs.get(v.id)!;
}
