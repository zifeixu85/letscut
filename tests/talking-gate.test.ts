import { afterAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-talking-gate-test-${process.pid}`;
});

import { rm } from "node:fs/promises";
import { Hono } from "hono";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { Jobs, type Services } from "../src/server/services.ts";
import { registerVisualRoutes } from "../src/server/visuals/routes.ts";
import { WINDOW_HEADER, setWindowSecret } from "../src/server/window-gate.ts";

// 让照片说话 spends platform credits, so only the app window may start it (只在窗口里确认):
// the AI's own shell can send the client header and consent:true, but not the window secret.
describe("talking photo needs the window", () => {
  // the real jobs and task runner (the run is a runner task, src/server/visuals/talking-task.ts); only its start is a stand-in
  const runner = new TaskRunner();
  const start = vi.spyOn(runner, "start").mockImplementation(() => ({ id: "job-1", status: "running" }) as never);
  const jobs = new Jobs(runner);
  vi.spyOn(jobs, "get").mockImplementation(() => ({ id: "job-1", projectId: "prj_x", kind: "graphic", label: "照片说话", status: "running", progress: 0 }));
  const services = { store: {}, jobs } as unknown as Services;
  const app = new Hono();
  registerVisualRoutes(app, services);
  const SECRET = "s".repeat(64);
  const talk = (headers: Record<string, string> = {}) =>
    app.request("http://127.0.0.1:4719/api/visuals/projects/prj_x/talking", { method: "POST", headers: { "x-aicut-client": "1", "content-type": "application/json", ...headers }, body: JSON.stringify({ consent: true }) });
  afterAll(async () => { await rm(process.env.AICUT_HOME!, { recursive: true, force: true }); });

  it("refuses a request without the window secret, before any job starts", async () => {
    const r = await talk();
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ code: "window_only" });
    setWindowSecret(SECRET);
    expect((await talk({ [WINDOW_HEADER]: "t".repeat(64) })).status).toBe(403);
    expect(start).not.toHaveBeenCalled();
  });

  it("starts the run from the window", async () => {
    setWindowSecret(SECRET);
    const r = await talk({ [WINDOW_HEADER]: SECRET });
    expect(r.status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]).toEqual(["visuals.talking", expect.objectContaining({ topic: "prj_x", label: "照片说话" })]);
  });

  it("lets a dev server with the gate off through", async () => {
    setWindowSecret("");
    process.env.AICUT_WINDOW_GATE = "off";
    try { expect((await talk()).status).toBe(200); } finally { delete process.env.AICUT_WINDOW_GATE; }
    expect((await talk()).status).toBe(403);
  });
});
