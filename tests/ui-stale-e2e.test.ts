import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-ui-stale-e2e-${process.pid}`;
  // the page, built for this run (tests/e2e-web.ts)
  process.env.AICUT_WEB_DIST = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-ui-stale-e2e-web-${process.pid}`;
});

/**
 * 「旧回答盖住新状态」（分镜台 59aaccfc；共享的保护在 src/web/ui/latest.ts），各界面在真浏览器里各测一条：
 * 先让页面取一次数据，这次的回答（还是旧的样子）扣住不送；再改服务端的数据，页面又取一次，这次照常送到；
 * 最后把扣住的旧回答放出去，界面必须还停在新的样子。没有共享保护时旧回答会把界面盖回去。
 * 本机 Chrome + playwright-core；本机没有 Chrome 时跳过。
 */

import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { live } from "../src/server/base/live.ts";
import { registerTaskRoutes } from "../src/server/base/tasks/routes.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { usageSummary } from "../src/server/usage.ts";
import { registerVisuals } from "../src/server/visuals/index.ts";
import { registerWorkbenches } from "../src/server/workbenches.ts";
import { TALK_REQUEST_JOB } from "../src/core/visuals/talking.ts";
import { INSTALLED } from "../src/workbenches/installed.ts";
import { startE2eApp, type E2eApp } from "./e2e-web.ts";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const has = existsSync(CHROME);
// a test: up to two page-ready waits (READY_MS) and short steps; beforeAll builds the page once
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let e2e: E2eApp | undefined;
let browser: import("playwright-core").Browser;
let base = "";
let services: Services;

const call = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
  const r = await fetch(`${base}${path}`, { method, headers: { "x-aicut-client": "1", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.json() as Promise<T>;
};

beforeAll(async () => {
  if (!has) return;
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  e2e = await startE2eApp(services, (a) => {
    registerWorkbenches(a, services);
    registerVisuals(a, services);
    // the editor also asks for these; they live with the agents (src/server/index.ts): empty answers here
    a.get("/api/runtimes", (c) => c.json([]));
    a.get("/api/models", (c) => c.json([]));
    a.get("/api/voices", (c) => c.json([]));
    a.get("/api/projects/:id/chat", (c) => c.json({ messages: [], running: false, queue: [] }));
    a.get("/api/projects/:id/usage", async (c) => c.json(await usageSummary(services.store.projectDir(c.req.param("id")))));
    registerTaskRoutes(a, services.jobs.runner);
  });
  base = e2e.base;
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});

afterAll(async () => {
  await browser?.close();
  await e2e?.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

/**
 * Hold back the answer to the next GET of `url` (it still says how things were when it was asked); every later GET
 * goes through. Returns: `asked` (the held GET reached the server), `release` (send the old answer now), `sent`.
 */
async function holdNextRead(page: import("playwright-core").Page, url: string) {
  let asked!: () => void;
  let release!: () => void;
  const askedP = new Promise<void>((r) => { asked = r; });
  const releaseP = new Promise<void>((r) => { release = r; });
  let held = false;
  let sent: Promise<void> = Promise.resolve();
  await page.route(url, async (route) => {
    if (route.request().method() !== "GET" || held) return route.continue();
    held = true;
    const res = await route.fetch();
    const body = await res.text();
    asked();
    sent = releaseP.then(() => route.fulfill({ response: res, body }));
    await sent;
  });
  return { asked: askedP, release: async () => { release(); await sent; await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); } };
}

/**
 * Two kinds of waiting. Opening a page: the page is built (tests/e2e-web.ts), well under a second on a quiet Mac and
 * a few seconds when the full check renders video on the other lane, so READY_MS leaves room for a busy machine. A
 * step on an open page (a read, a push, a rename) gets STEP_MS: if that is slow, something is wrong. A page that does
 * not get ready says what it was doing last.
 */
const READY_MS = 30_000;
const STEP_MS = 10_000;

async function openPage() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors: string[] = [];
  const trail: string[] = [];
  const t0 = Date.now();
  const note = (line: string) => { trail.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${line}`); if (trail.length > 20) trail.shift(); };
  page.on("pageerror", (e) => { errors.push(e.message); note(`页面出错 ${e.message}`); });
  page.on("console", (m) => { if (m.type() === "error") note(`console.error ${m.text().slice(0, 160)}`); });
  page.on("request", (r) => { if (r.url().includes("/api/")) note(`→ ${r.method()} ${new URL(r.url()).pathname}`); });
  page.on("response", (r) => { if (r.url().includes("/api/")) note(`← ${r.status()} ${new URL(r.url()).pathname}`); });
  page.on("load", () => note("load"));
  /** wait for the page to be ready; past READY_MS, fail with what the page did last */
  const within = async <T,>(ms: number, why: string, wait: Promise<T>): Promise<T> => {
    let timer!: ReturnType<typeof setTimeout>;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`${why}。页面最后做的事：\n${trail.join("\n")}`)), ms); });
    try { return await Promise.race([wait, late]); } finally { clearTimeout(timer); }
  };
  const ready = <T,>(what: string, wait: Promise<T>) => within(READY_MS, `页面 ${READY_MS / 1000} 秒还没准备好（${what}）`, wait);
  /** one step on an open page */
  const step = <T,>(what: string, wait: Promise<T>) => within(STEP_MS, `${STEP_MS / 1000} 秒没等到：${what}`, wait);
  /** a response the page is about to get (set up before goto); no own timeout: `ready` or STEP_MS bounds it */
  const response = (match: (r: import("playwright-core").Response) => boolean | Promise<boolean>) => {
    const p = page.waitForResponse(match, { timeout: 0 });
    p.catch(() => {}); // the page closed first
    return p;
  };
  return { page, errors, ready, step, response, trail: () => trail.join("\n") };
}

/** the pro workbenches are in private/ (not in the public tree): their cases run where they are installed */
const installed = (id: string) => INSTALLED.some((m) => m.id === id);
/** the live topic 切片台's task store pushes on (private/workbenches/clips/model.ts taskTopic) */
const clipsTopic = (sid: string): string => `clips:${sid}`;

describe.skipIf(!has)("旧回答不盖住新状态（真浏览器）", () => {
  it.runIf(installed("clips"))("切片台：早取的那次晚到，任务名不被盖回旧的", async () => {
    const s = await call<{ id: string }>("POST", "/api/wb/clips/sessions", { name: "旧名字" });
    const { page, errors, ready, step, response } = await openPage();
    await page.goto(`${base}/?wb=clips&s=${s.id}`);
    const title = page.locator(".wb-clips h1").filter({ hasText: /名字/ });
    await ready("任务名显示出来", expect.poll(() => title.textContent(), { timeout: READY_MS + 5_000 }).toBe("旧名字"));

    // 1. the page reads the session again (a write was pushed); this answer still says 旧名字 and is held back
    const held = await holdNextRead(page, `**/api/wb/clips/sessions/${s.id}`);
    live.changed(clipsTopic(s.id));
    await step("页面又读了一次", held.asked);
    // 2. the name changes on the server: the page reads again, and this newer answer arrives first
    await call("PATCH", `/api/wb/clips/sessions/${s.id}`, { name: "新名字" });
    await expect.poll(() => title.textContent(), { timeout: STEP_MS }).toBe("新名字");
    // 3. the older answer arrives last: the page stays on the new name
    await held.release();
    await new Promise((r) => setTimeout(r, 500));
    expect(await title.textContent()).toBe("新名字");
    expect(errors).toEqual([]);
    await page.close();
  });

  it.runIf(installed("remix"))("混剪台：早取的那次晚到，任务名不被盖回旧的", async () => {
    const s = await call<{ id: string }>("POST", "/api/wb/remix/sessions", { name: "旧名字" });
    const { page, errors, ready, step, response } = await openPage();
    await page.goto(`${base}/?wb=remix&s=${s.id}`);
    const title = page.locator(".wb-remix-title span");
    await ready("任务名显示出来", expect.poll(() => title.textContent(), { timeout: READY_MS + 5_000 }).toBe("旧名字"));

    const held = await holdNextRead(page, `**/api/wb/remix/sessions/${s.id}`);
    live.changed(s.id);
    await step("页面又读了一次", held.asked);
    await call("PATCH", `/api/wb/remix/sessions/${s.id}`, { name: "新名字" });
    await expect.poll(() => title.textContent(), { timeout: STEP_MS }).toBe("新名字");
    await held.release();
    await new Promise((r) => setTimeout(r, 500));
    expect(await title.textContent()).toBe("新名字");
    expect(errors).toEqual([]);
    await page.close();
  });

  it.runIf(installed("package"))("包装台：早取的那次晚到，项目名不被盖回旧的", async () => {
    // this screen reads again when a task on the project starts or ends (useReloadOnTaskChange over the shared task
    // list, 2026-11-13 S2: it no longer polls the project's jobs); a transcription we end by hand triggers it
    const p = await call<{ id: string }>("POST", "/api/projects", { name: "旧名字" });
    let end!: () => void;
    const ended = new Promise<void>((r) => { end = r; });
    services.jobs.start(p.id, "transcribe", "转写", () => ended);
    const { page, errors, ready, step, response } = await openPage();
    const seenRunning = response(async (r) => r.url().includes(`/api/tasks?topic=${encodeURIComponent(p.id)}`) && (await r.text()).includes('"running"'));

    // 1. the page opens while a transcription runs; its first read of the project (旧名字) is held back
    const held = await holdNextRead(page, `**/api/projects/${p.id}`);
    await page.goto(`${base}/?wb=package&pid=${p.id}`);
    await ready("第一次读项目", held.asked);
    await ready("看到转写在做", seenRunning);
    // 2. the name changes and the transcription ends: the page reads again, and this newer answer arrives first
    await call("POST", `/api/projects/${p.id}/ops`, { ops: [{ type: "rename", name: "新名字" }], label: "改名" });
    end();
    const title = page.locator(".wb-package-title h1");
    await expect.poll(() => title.textContent().catch(() => null), { timeout: STEP_MS }).toBe("新名字");
    // 3. the older answer arrives last: the page stays on the new name
    await held.release();
    await new Promise((r) => setTimeout(r, 500));
    expect(await title.textContent()).toBe("新名字");
    expect(errors).toEqual([]);
    await page.close();
  });

  it("照片说话：早取的那次晚到，待确认的任务不被盖没", async () => {
    const p = await call<{ id: string }>("POST", "/api/projects", { name: "照片说话" });
    const { page, errors, ready, step, response } = await openPage();
    const talkUrl = `/api/visuals/projects/${p.id}/talking/task`;
    const firstRead = response((r) => r.url().endsWith(talkUrl) && r.request().method() === "GET");
    await page.goto(`${base}/?project=${p.id}`);
    await ready("第一次读照片说话的任务", firstRead);
    const dock = page.locator(".gen-dock-root");
    expect(await dock.count()).toBe(0);

    // 1. a change is announced: the page reads the task again; this answer (no task yet) is held back
    const held = await holdNextRead(page, `**${talkUrl}`);
    services.jobs.start(p.id, "graphic", TALK_REQUEST_JOB, async () => ({}), { quiet: true });
    await step("页面又读了一次", held.asked);
    // 2. a talking task is opened (saving it announces again): the page reads again, and this newer answer arrives first
    await call("POST", talkUrl, {});
    await expect.poll(() => dock.count(), { timeout: STEP_MS }).toBe(1);
    // 3. the older answer arrives last: the task stays
    await held.release();
    await new Promise((r) => setTimeout(r, 500));
    expect(await dock.count()).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
  });

  it("画布：重连后取的那次晚到，新放的卡片不被盖没", async () => {
    const p = await call<{ id: string }>("POST", "/api/projects", { name: "画布" });
    const { page, errors, ready, step, response, trail } = await openPage();
    const firstRead = response((r) => r.url().endsWith(`/api/projects/${p.id}`) && r.request().method() === "GET");
    await page.goto(`${base}/?project=${p.id}&view=canvas`);
    await ready("第一次读项目", firstRead);
    const card = page.getByText("新卡片", { exact: true });

    // 1. the connection drops and comes back: the page reads the project again; this answer (no card yet) is held back
    const held = await holdNextRead(page, `**/api/projects/${p.id}`);
    e2e!.dropConnections();
    await step("页面又读了一次", held.asked);
    // 2. a card is put on the canvas: its push (a newer version) arrives first
    const at = new Date().toISOString();
    await call("POST", `/api/projects/${p.id}/ops`, { ops: [{ type: "editCanvas", put: [{ id: "cv_stale_text", kind: "text", x: 80, y: 80, w: 240, h: 120, text: "新卡片", from: [], by: "user", at }] }], label: "画布：加了 1 张" });
    await expect.poll(() => card.count(), { timeout: STEP_MS }).toBe(1);
    // 3. the older answer arrives last: the card stays
    await held.release();
    // seen once under heavy load (1 run in 17): the card gone at the end. Say what the page did, if it happens again
    const counts: number[] = [];
    for (let k = 0; k < 5; k++) { counts.push(await card.count()); await new Promise((r) => setTimeout(r, 100)); }
    expect(await card.count(), `卡片数（每 0.1 秒）：${counts.join(" ")}\n${trail()}`).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
  });
});
