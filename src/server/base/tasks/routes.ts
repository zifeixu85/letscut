import type { Hono } from "hono";
import { AppError } from "../app-error.ts";
import { windowOnly } from "../../window-gate.ts";
import type { TaskRunner } from "./runner.ts";

/**
 * The task routes the page uses (useJobs / useTask, 「前端规范与共享层」):
 * - GET  /api/tasks?topic=<topic>   every task of a topic still in memory (after a reconnect: then keep the higher rev)
 * - POST /api/tasks/:id/cancel      stop one
 * - POST /api/tasks/:id/retry       run it again with the same input; a kind that spends money only from the app window
 */
export function registerTaskRoutes(app: Hono, runner: TaskRunner): void {
  app.get("/api/tasks", (c) => {
    const topic = c.req.query("topic");
    if (!topic) throw new AppError("errors.badRequest");
    return c.json({ tasks: runner.list(topic) });
  });
  app.post("/api/tasks/:id/cancel", (c) => {
    const id = c.req.param("id");
    if (!runner.get(id)) throw new AppError(runner.tombstone(id) ? "errors.taskEnded" : "errors.taskMissing", { status: 404 });
    return c.json({ stopped: runner.cancel(id), task: runner.get(id) });
  });
  app.post("/api/tasks/:id/retry", (c) => {
    const id = c.req.param("id");
    const task = runner.get(id);
    if (!task) throw new AppError(runner.tombstone(id) ? "errors.taskGone" : "errors.taskMissing", { status: 404 });
    if (task.paid) {
      const refused = windowOnly(c);
      if (refused) return refused;
    }
    // a task that cannot be retried says why (errors.taskDone / taskNoRetry, 409) through app.onError
    return c.json({ task: runner.retry(id) });
  });
}
