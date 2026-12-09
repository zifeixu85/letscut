import { TaskRunner } from "./runner.ts";

/**
 * Where a module defines its task kinds, without caring whether the runner is there yet (2026-11-13: the first
 * migrations each wrote their own "once per runner" guard, and a test whose stand-in services had no runner could not
 * even register its routes).
 *
 *   export const defineTalkTask = (services: Services) => defineKinds(services, "visuals.talking", (runner) => {
 *     runner.define(TALK_KIND, { … });
 *     runner.on("task", …);          // listeners too: they are set up once, with the kinds
 *   });
 *
 * and wherever a task is started: `tasksOf(services).start(TALK_KIND, …)`.
 */

/** what is read of the services object: `jobs.runner` when there is one (any object, so base/ does not import services) */
type HasRunner = { jobs?: { runner?: TaskRunner } | null };

const spare = new WeakMap<object, TaskRunner>();

/**
 * The task runner of these services: the app's (`services.jobs.runner`), or — for a stand-in services object without
 * one, as tests make — a runner of its own, made once and kept for that object.
 */
export function tasksOf(services: object): TaskRunner {
  const own = (services as HasRunner).jobs?.runner;
  if (own) return own;
  let r = spare.get(services);
  if (!r) {
    r = new TaskRunner();
    spare.set(services, r);
  }
  return r;
}

const done = new WeakMap<TaskRunner, Set<string>>();

/**
 * Run `setup` once per runner for `key` (a module's name: "visuals.talking", "clips"): a second registerX() with the
 * same services — tests do that — does nothing, a new runner (new services) gets its own kinds. Returns the runner.
 */
export function defineKinds(services: object, key: string, setup: (runner: TaskRunner) => void): TaskRunner {
  const runner = tasksOf(services);
  let keys = done.get(runner);
  if (!keys) {
    keys = new Set();
    done.set(runner, keys);
  }
  if (keys.has(key)) return runner;
  keys.add(key);
  setup(runner);
  return runner;
}
