/**
 * Browser tests (real Chrome) open the page the way the app serves it: built once into a temp folder and served by
 * the same Hono app as the API (createApp's catch-all from WEB_DIST, as in the packaged app). Page, /api and /ws are
 * one origin, so there is no Vite dev server: no hot-update connection that reloads the page when it drops, no file
 * watching (another session editing src/web or vite.config.ts), no dependency optimizer rewriting node_modules/.vite
 * (2026-11-13: the 分镜 test's page was reloaded mid-run 3 times in 20). tests/arch-e2e.test.ts keeps tests from
 * starting a Vite dev server again.
 *
 * Use (the folder must be set before any app module reads WEB_DIST, so in the test's own vi.hoisted):
 *
 *   vi.hoisted(() => {
 *     process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-<name>-${process.pid}`;
 *     process.env.AICUT_WEB_DIST = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-<name>-web-${process.pid}`;
 *   });
 *   …
 *   const e2e = await startE2eApp(services, (a) => { registerWorkbenches(a, services); … });   // in beforeAll
 *   page.goto(`${e2e.base}/?project=…`);
 *   await e2e.close();                                                                        // in afterAll
 *
 * One build per test file (about half a second on a quiet Mac, a few seconds on a busy one), not one for the whole run:
 * a globalSetup would build for every run, also the ones with no browser test in them, and hand the folder over
 * through the environment; two files in the heavy group build side by side into their own folders.
 */

import { rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import type { Hono } from "hono";
import { WebSocketServer } from "ws";
import { createApp } from "../src/server/app.ts";
import { live } from "../src/server/base/live.ts";
import type { TaskView } from "../src/core/tasks.ts";
import { WEB_DIST } from "../src/server/config.ts";
import type { Services } from "../src/server/services.ts";

export interface E2eApp {
  /** the page, the API and the live connection: http://127.0.0.1:<port> */
  base: string;
  /** cut every live connection (the page reconnects and reads again, as after a restart or a network blip) */
  dropConnections(): void;
  /** stop the server and delete the built page */
  close(): Promise<void>;
}

/** the built page goes to a temp folder of the test's own, never into the repository (dist/web) */
function webFolder(): string {
  const dir = process.env.AICUT_WEB_DIST;
  const temp = [tmpdir(), process.env.TMPDIR ?? "/tmp", "/tmp", "/private/tmp"].map((d) => resolve(d));
  if (!dir || !temp.some((t) => resolve(dir).startsWith(`${t}/`))) {
    throw new Error("浏览器测试要在 vi.hoisted 里把 AICUT_WEB_DIST 设到系统临时目录下（见 tests/e2e-web.ts），不写仓库里的 dist");
  }
  if (resolve(WEB_DIST) !== resolve(dir)) throw new Error("AICUT_WEB_DIST 设晚了：要在 vi.hoisted 里设，应用读它之前");
  // an untidy folder ("…/T//aicut-…", macOS TMPDIR ends with /) is fine: the app makes WEB_DIST tidy (config.ts, app.ts webFile)
  return resolve(dir);
}

/** Build the page into AICUT_WEB_DIST (the module lists are not rewritten: the plugin skips under vitest). */
async function buildPage(dir: string): Promise<void> {
  const { build } = await import("vite");
  await build({ configFile: join(process.cwd(), "vite.config.ts"), logLevel: "error", build: { outDir: dir, emptyOutDir: true } });
}

/** Build the page, start the app (createApp + `extra`) with live sync as src/server/index.ts wires it. */
export async function startE2eApp(services: Services, extra: (app: Hono) => void): Promise<E2eApp> {
  const dir = webFolder();
  await buildPage(dir);
  const app = createApp(services, extra);
  const api = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise<void>((r) => api.once("listening", () => r()));
  const wss = new WebSocketServer({ noServer: true });
  api.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== "/ws") { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      live.open(ws, url.searchParams.has("project") ? (url.searchParams.get("project") ?? "") : undefined);
      ws.on("message", (raw) => live.message(ws, String(raw)));
      ws.on("close", () => live.close(ws));
    });
  });
  const onChange = (e: { project: { id: string } }) => live.publish(e.project.id, e);
  const onJob = (j: { projectId: string }) => live.publish(j.projectId, { type: "job", job: j });
  const onTask = (t: TaskView) => live.publish(t.topic, { type: "task", task: t });
  services.store.on("change", onChange);
  services.jobs.on("job", onJob);
  services.jobs.runner.on("task", onTask);
  return {
    base: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    dropConnections() { for (const ws of wss.clients) ws.terminate(); },
    async close() {
      services.store.off("change", onChange);
      services.jobs.off("job", onJob);
      services.jobs.runner.off("task", onTask);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      // the browser keeps connections open: close them, or close() waits for them
      (api as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((r) => api.close(() => r()));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
