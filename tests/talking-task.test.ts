import { vi } from "vitest";
// app data in a temp dir, a platform key, fast polling and no window gate (set before any module reads them)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-talking-task-test-${process.pid}`;
  process.env.AICUT_PLATFORM_KEY = "fcwj_test_0123456789abcdef";
  process.env.AICUT_POLL_MS = "20";
  process.env.AICUT_WINDOW_GATE = "off";
});
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { US, type Asset } from "../src/core/model.ts";
import { TALK_JOB, TALK_TAG, talkClipsOver, type TalkTask } from "../src/core/visuals/talking.ts";
import { CACHE_DIR, DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool, type ToolContext } from "../src/server/tools.ts";
import { readUsage } from "../src/server/usage.ts";
import { registerVisualRoutes } from "../src/server/visuals/routes.ts";
import { forgetTalkModels } from "../src/server/visuals/talking-platform.ts";
import "../src/server/visuals/tools.ts";
import { talkBadge, talkNotice, talkRow, withTalkRow, type DockBadge, type TaskRow } from "../src/web/generate/tasks.ts";

vi.setConfig({ testTimeout: 30_000 });

// 让照片说话 as one task of the project: it waits on the 「AI 生成」 dock until the person finishes or
// cancels it, and a project makes one at a time. A fake platform on this Mac answers like the real one.
const WAN = { key: "wan2.2-s2v", kind: "talking", display_name: "万相数字人 2.2", vendor: "阿里云", per_second: { "480P": 7, "720P": 12 }, params: [{ name: "resolution", values: ["480P", "720P"], default: "480P" }], max_audio_seconds: 19.9 };

let server: Server;
let base: string;
let MP4: Buffer;
let hold = false;
let failTask: string | null = null;
/** platform tasks after this number stay running (a piece still out when the app restarts) */
let holdAfter: number | null = null;
/** platform tasks that fail (the piece a closed app left behind) */
const failIds = new Set<string>();
const submitted: Array<Record<string, unknown>> = [];

function platform(req: IncomingMessage, res: ServerResponse, raw: string) {
  const send = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  const url = new URL(req.url ?? "/", base);
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  if (url.pathname === "/v1/models") return send(200, { choice: true, defaults: { talking: WAN.key }, models: [WAN], data: [{ id: "talking", kind: "talking", label: "照片说话" }] });
  if (url.pathname === "/v1/talking/estimate") return send(200, { model: body.model, seconds: body.seconds, credits: Math.round(Number(body.seconds) * 7 * 100) / 100, typical_seconds: 5 });
  if (url.pathname === "/v1/talking/generations" && req.method === "POST") { submitted.push(body); return send(200, { id: `tt_task${submitted.length}`, status: "running" }); }
  const task = /^\/v1\/talking\/generations\/(tt_\w+)$/.exec(url.pathname);
  if (task) {
    if (failIds.has(task[1]!)) return send(200, { id: task[1], status: "failed", error: "任务已取消" });
    if (hold || (holdAfter !== null && Number(task[1]!.slice(7)) > holdAfter)) return send(200, { id: task[1], status: "running", progress: 0.4 });
    if (failTask) return send(200, { id: task[1], status: "failed", error: failTask });
    return send(200, { id: task[1], status: "succeeded", videos: [{ url: `${base}/files/talk.mp4` }], billing: { credits: 30, model: WAN.key } });
  }
  if (url.pathname === "/files/talk.mp4") { res.writeHead(200, { "Content-Type": "video/mp4" }); return res.end(MP4); }
  return send(404, { code: "not_found" });
}

let services: Services;
let app: Hono;
let speech: string;
let photo: string;
let ai: ToolContext;

/** the app as it comes back after a restart: nothing in memory, the same data on disk, what was running picked up */
async function boot(): Promise<void> {
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs(new TaskRunner({ dir: join(DATA_ROOT, "tasks") })));
  app = new Hono();
  registerVisualRoutes(app, services);
  ai = { author: "codex", services, surface: "app" };
  await services.jobs.runner.recover();
}

const send = (method: string, path: string, body?: unknown) => app.request(`http://127.0.0.1:4719/api/visuals/projects/${path}`, { method, headers: { "x-aicut-client": "1", "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const read = async (pid: string) => (await (await send("GET", `${pid}/talking/task`)).json()) as { task: TalkTask | null; job: { id: string; status: string } | null };
const open = async (pid: string, choices: unknown = {}) => (await (await send("POST", `${pid}/talking/task`, choices)).json()) as { task: TalkTask; job: { id: string } | null };
const start = (pid: string, more: Record<string, unknown> = {}) => send("POST", `${pid}/talking`, { photo: { assetId: "a_me" }, scope: "first", mode: "corner", consent: true, ...more });
/** the task once this run ended */
const ended = async (pid: string, r: Response): Promise<TalkTask> => {
  const { id } = (await r.json()) as { id: string };
  await services.jobs.wait(id, 20_000).catch(() => {});
  return (await read(pid)).task!;
};
const ran = async (pid: string, more: Record<string, unknown> = {}) => ended(pid, await start(pid, more));
const allEnded = (pid: string) => vi.waitFor(async () => expect((await read(pid)).job).toBeNull(), { timeout: 20_000, interval: 20 });

async function project(name = "照片说话"): Promise<string> {
  const p = await services.store.create(name);
  const talk: Asset = {
    id: "a_talk", kind: "audio", name: "口播.wav", path: speech, duration: 40 * US, hasAudio: true, role: "footage", tags: [],
    words: [{ start: 1 * US, end: 4 * US, text: "大家好，" }, { start: 4 * US, end: 8 * US, text: "今天讲三件事。" }, { start: 20 * US, end: 26 * US, text: "第二件事是复盘。" }],
  };
  const me: Asset = { id: "a_me", kind: "image", name: "me.png", path: photo, duration: 0, width: 640, height: 800, hasAudio: false, role: "footage", tags: [] };
  await services.store.edit(p.id, [{ type: "addAssets", assets: [talk, me] }, { type: "addClip", trackKind: "voice", clip: { id: "c_voice", assetId: "a_talk", start: 0, duration: 40 * US } }], { author: "user", label: "准备" });
  return p.id;
}

beforeAll(async () => {
  const media = join(DATA_ROOT, "fixtures");
  await mkdir(media, { recursive: true });
  speech = join(media, "speech.wav");
  photo = join(media, "me.png");
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=300:duration=40", speech]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x800", "-frames:v", "1", photo]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x400:rate=25", "-t", "9", "-c:v", "mpeg4", "-q:v", "5", join(media, "talk.mp4")]);
  MP4 = await readFile(join(media, "talk.mp4"));
  server = createServer((req, res) => { let raw = ""; req.on("data", (c) => { raw += c; }); req.on("end", () => platform(req, res, raw)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await writeSettings({ platformUrl: base, generationMaxPerCall: 400, generationMaxPerDay: 4000 });
  await boot();
});

afterAll(async () => {
  server.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  hold = false;
  failTask = null;
  holdAfter = null;
  failIds.clear();
  submitted.length = 0;
  forgetTalkModels();
  await rm(join(CACHE_DIR, "talking"), { recursive: true, force: true });
});

describe("what waits for the user", () => {
  it("what the AI got ready stays through a restart, until the user cancels it", async () => {
    const pid = await project();
    expect((await read(pid)).task).toBeNull();
    const r = await callTool("prepare_talking_photo", { projectId: pid, photo: "a_me", scope: "all", mode: "full" }, ai) as { ok: boolean; credits: number };
    expect(r.ok).toBe(true);
    const { task } = await read(pid);
    expect(task).toMatchObject({ status: "waiting", by: "ai", photo: { assetId: "a_me" }, model: WAN.key, scope: "all", mode: "full" });
    expect(task!.quote).toMatchObject({ credits: r.credits });

    await boot();
    expect((await read(pid)).task?.id).toBe(task!.id);
    await send("DELETE", `${pid}/talking/task/other`);
    expect((await read(pid)).task?.id).toBe(task!.id);
    expect((await send("DELETE", `${pid}/talking/task/${task!.id}`)).status).toBe(200);
    expect((await read(pid)).task).toBeNull();
    await boot();
    expect((await read(pid)).task).toBeNull();
  });

  it("holds no agreement, whoever fills it in", async () => {
    const pid = await project();
    await callTool("prepare_talking_photo", { projectId: pid, photo: "a_me", consent: true }, ai);
    expect((await read(pid)).task).not.toHaveProperty("consent");
    expect((await open(pid, { consent: true })).task).not.toHaveProperty("consent");
    expect(await readFile(join(services.store.projectDir(pid), "talking-task.json"), "utf8")).not.toContain("consent");
    expect(submitted).toEqual([]);
  });

  it("telling the AI: it waits on the dock and nothing opens by itself", async () => {
    const pid = await project();
    const r = await callTool("prepare_talking_photo", { projectId: pid, photo: "a_me" }, ai) as { next: string };
    expect(r.next).toContain("AI 生成");
    expect(r.next).not.toContain("自己打开");
  });

  it("opened by hand it starts from the photo in the project, and what the user picks is kept", async () => {
    const pid = await project();
    const { task } = await open(pid);
    expect(task).toMatchObject({ status: "waiting", by: "user", photo: { assetId: "a_me" }, scope: "first", mode: "corner" });
    expect((await open(pid, { model: WAN.key, resolution: "720P", mode: "full" })).task).toMatchObject({ id: task.id, model: WAN.key, resolution: "720P", mode: "full" });
    // a model without that resolution: the panel clears it
    expect((await open(pid, { resolution: null })).task).not.toHaveProperty("resolution");
    expect((await read(pid)).task).toMatchObject({ id: task.id, mode: "full" });
  });

  it("a range of the timeline is a scope of its own", async () => {
    const pid = await project();
    const scope = { start: 20 * US, end: 26 * US };
    expect((await open(pid, { scope })).task.scope).toEqual(scope);
    const est = (await (await send("GET", `${pid}/talking/estimate?start=${scope.start}&end=${scope.end}`)).json()) as { pieces: number; seconds: number };
    expect(est.pieces).toBe(1);
    expect(est.seconds).toBeGreaterThan(5);
  });

  it("only takes a picture of the project as the photo", async () => {
    const pid = await project();
    expect((await send("POST", `${pid}/talking/task`, { photo: { assetId: "a_talk" } })).status).toBe(400);
    expect((await send("POST", `${pid}/talking/task`, { photo: { assetId: "a_gone" } })).status).toBe(400);
    expect((await read(pid)).task).toBeNull();
  });

  it("gives no price in yuan", async () => {
    const pid = await project();
    const r = await callTool("prepare_talking_photo", { projectId: pid, photo: "a_me" }, ai);
    expect(r).not.toHaveProperty("yuan");
    expect(await (await send("GET", `${pid}/talking/estimate`)).json()).not.toHaveProperty("yuan");
  });
});

describe("one run at a time", () => {
  it("refuses a second run of the project while one is running, and sends nothing for it", async () => {
    hold = true;
    const pid = await project();
    const first = await start(pid);
    expect(first.status).toBe(200);
    const { id } = (await first.json()) as { id: string };
    const second = await start(pid);
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: "talk_running", job: { id } });
    // twice in the same moment, from two windows: still one
    const other = await project("另一个");
    const both = await Promise.all([start(other), start(other)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await vi.waitFor(() => expect(submitted).toHaveLength(2));
    hold = false;
    await allEnded(pid);
    await allEnded(other);
    expect(submitted).toHaveLength(2);
  });

  it("a panel opened while it runs finds the running task and its job", async () => {
    hold = true;
    const pid = await project();
    const { id } = (await (await start(pid)).json()) as { id: string };
    await vi.waitFor(async () => expect((await read(pid)).task?.status).toBe("running"));
    expect((await read(pid)).job).toMatchObject({ id, status: "running" });
    const reopened = await open(pid, { mode: "full" });
    expect(reopened.task).toMatchObject({ status: "running", jobId: id, mode: "corner" });
    expect(reopened.job).toMatchObject({ id });
    hold = false;
    await allEnded(pid);
  });

  it("a running task cannot be cancelled, and the AI cannot replace it", async () => {
    hold = true;
    const pid = await project();
    await start(pid);
    await vi.waitFor(async () => expect((await read(pid)).task?.status).toBe("running"));
    const { task } = await read(pid);
    expect((await send("DELETE", `${pid}/talking/task/${task!.id}`)).status).toBe(409);
    const r = await callTool("prepare_talking_photo", { projectId: pid, photo: "a_me" }, ai) as { ok: boolean; running?: boolean };
    expect(r).toMatchObject({ ok: false, running: true });
    expect((await read(pid)).task?.id).toBe(task!.id);
    hold = false;
    await allEnded(pid);
  });

  it("a finished run says what was made, and the next one may start", async () => {
    const pid = await project();
    await open(pid, { mode: "corner" });
    const task = await ran(pid);
    expect(task).toMatchObject({ status: "done", result: { pieces: 1, cached: 0, credits: 30, model: WAN.key } });
    expect(task.result!.assetIds).toHaveLength(1);
    expect((await read(pid)).job).toBeNull();
    expect((await ran(pid)).result).toMatchObject({ cached: 1, credits: 0 });
    // opened by hand after that: a new task from the same choices
    const next = await open(pid);
    expect(next.task).toMatchObject({ status: "waiting", by: "user", photo: { assetId: "a_me" } });
    expect(next.task.id).not.toBe(task.id);
  });

  it("a failed run keeps the choices and says why, until the user changes something", async () => {
    failTask = "照片没通过人像检测";
    const pid = await project();
    await open(pid, { mode: "full" });
    const task = await ran(pid, { mode: "full" });
    expect(task).toMatchObject({ status: "failed", mode: "full" });
    expect(task.error).toMatch(/没有扣费.*人像检测/);
    expect((await open(pid)).task).toMatchObject({ id: task.id, status: "failed" });
    expect((await open(pid, { photo: { assetId: "a_me" } })).task).toMatchObject({ id: task.id, status: "waiting" });
    expect((await read(pid)).task).not.toHaveProperty("error");
  });

  it("a run cut off by a restart says so, and can be started again", async () => {
    hold = true;
    const pid = await project();
    const { task } = await open(pid);
    await start(pid);
    await vi.waitFor(() => expect(submitted).toHaveLength(1));
    await boot();
    const after = await read(pid);
    expect(after.task).toMatchObject({ id: task.id, status: "failed" });
    expect(after.task!.error).toBe("上次生成被打断了（应用关闭或重启）。再点一次会接着做，已经做好的段不再扣费。");
    expect(after.job).toBeNull();
    // the closed app's piece: the platform gives up on it
    failIds.add("tt_task1");
    hold = false;
    expect((await ran(pid)).status).toBe("done");
  });
});

// it spends credits: a restart never charges a piece twice, and a piece is never sent twice
describe("money", () => {
  const talking = async (pid: string) => (await readUsage(services.store.projectDir(pid))).filter((u) => u.what === "talking");

  it("after a restart, what was made is not sent or charged again, and the rest goes with the same reference", async () => {
    const pid = await project("重启");
    holdAfter = 1; // the first piece comes back; the second is still on the platform when the app closes
    expect((await start(pid, { scope: "all" })).status).toBe(200);
    await vi.waitFor(() => expect(submitted).toHaveLength(2), { timeout: 20_000 });
    expect(await talking(pid)).toHaveLength(1);
    await boot();
    expect((await read(pid)).task?.error).toMatch(/打断.*不再扣费/);
    failIds.add("tt_task2");
    holdAfter = null;
    expect(await ran(pid, { scope: "all" })).toMatchObject({ status: "done", result: { pieces: 2, cached: 1 } });
    // the first piece was not sent again; the second went again under the reference it had, so the platform knows it
    const refs = submitted.map((b) => b.client_ref);
    expect(refs).toHaveLength(3);
    expect(refs[2]).toBe(refs[1]);
    expect(refs[2]).not.toBe(refs[0]);
    // each piece is in the ledger once
    expect((await talking(pid)).map((u) => u.ref).sort()).toEqual([refs[0], refs[1]].sort());
  });

  it("as a task of the runner: not stoppable while it runs, and a retry after a restart pays only for what was missing", async () => {
    const pid = await project("重试");
    holdAfter = 1;
    const { id } = (await (await start(pid, { scope: "all" })).json()) as { id: string };
    await vi.waitFor(() => expect(submitted).toHaveLength(2), { timeout: 20_000 });
    expect(services.jobs.runner.get(id)).toMatchObject({ kind: "visuals.talking", status: "running", canCancel: false, paid: true, ref: "asset:a_me" });
    expect(services.jobs.cancel(id)).toBe(false);
    await boot();
    expect(services.jobs.runner.get(id)).toMatchObject({ status: "interrupted", canRetry: true });
    failIds.add("tt_task2");
    holdAfter = null;
    const again = services.jobs.runner.retry(id);
    expect((await services.jobs.runner.wait(again.id, 20_000)).status).toBe("done");
    expect((await read(pid)).task).toMatchObject({ status: "done", result: { pieces: 2, cached: 1 } });
    expect(submitted).toHaveLength(3);
    expect(await talking(pid)).toHaveLength(2);
  });

  it("two starts at once make one run, each piece is sent once, and a piece once made is never sent again", async () => {
    const pid = await project("同时");
    const both = await Promise.all([start(pid, { scope: "all" }), start(pid, { scope: "all" })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await allEnded(pid);
    const refs = submitted.map((b) => b.client_ref);
    expect(refs).toHaveLength(2);
    expect(new Set(refs).size).toBe(2);
    expect(await talking(pid)).toHaveLength(2);
    expect((await ran(pid, { scope: "all" })).result).toMatchObject({ cached: 2, credits: 0 });
    expect(submitted).toHaveLength(2);
    expect(await talking(pid)).toHaveLength(2);
  });
});

describe("making a piece again", () => {
  it("takes the place of the talking clip it was made for, in one undoable step", async () => {
    const pid = await project();
    await ran(pid);
    const made = await services.store.get(pid);
    const clips = () => services.store.get(pid).then((p) => p.tracks.flatMap((t) => t.clips.filter((c) => p.assets.find((a) => a.id === c.assetId)?.tags.includes(TALK_TAG))));
    expect(await clips()).toHaveLength(1);
    // the paid video lives in the project's own folder, not only in the cache (server-base.md 10.5)
    const talk = () => services.store.get(pid).then((p) => p.assets.filter((a) => a.tags.includes(TALK_TAG) && a.name.startsWith("说话头像")));
    const [first] = await talk();
    expect(first!.path.startsWith(join(services.store.projectDir(pid), "media", "talking"))).toBe(true);
    await ran(pid);
    expect(await clips()).toHaveLength(1);
    expect((await talk()).map((a) => a.path), "made again from the cache: the same file, not a second asset").toEqual([first!.path]);
    const p = await services.store.get(pid);
    expect(p.tracks.filter((t) => t.name.startsWith("说话头像"))).toHaveLength(made.tracks.filter((t) => t.name.startsWith("说话头像")).length);
  });

  it("leaves alone the talking clips it does not cover", async () => {
    const pid = await project();
    await ran(pid, { scope: "all" });
    const p = await services.store.get(pid);
    const all = talkClipsOver(p, [{ start: 0, end: 40 * US }]);
    expect(all.length).toBeGreaterThan(1);
    expect(talkClipsOver(p, [{ start: 20 * US, end: 21 * US }])).toHaveLength(1);
    expect(talkClipsOver(p, [{ start: 39 * US, end: 40 * US }])).toEqual([]);
  });
});

describe("on the dock", () => {
  const at = "2026-11-06T02:00:00.000Z";
  const task = (more: Partial<TalkTask> = {}): TalkTask => ({ id: "talk_1", projectId: "p", by: "ai", status: "waiting", photo: { assetId: "a_me" }, scope: "first", mode: "corner", quote: { pieces: 2, seconds: 12, credits: 84 }, createdAt: at, updatedAt: at, ...more });
  const running = { status: "running" as const, progress: 0.4, message: "第 1/2 段：生成中 40%" };
  const none: DockBadge = { waiting: 0, running: 0, progress: null, fresh: false };

  it("says where the task stands, in credits and never in yuan", () => {
    expect(talkRow(task(), null)).toMatchObject({ tone: "wait", state: "等你确认", finished: false, title: "让照片说话", thumb: { kind: "image", assetId: "a_me" } });
    expect(talkRow(task(), null).meta).toContain("约 84 积分");
    expect(talkRow(task({ by: "user", quote: undefined }), null).meta).toContain("你打开的");
    expect(talkRow(task(), running)).toMatchObject({ tone: "run", state: "40%", progress: 0.4, meta: running.message });
    expect(talkRow(task({ status: "done", result: { pieces: 2, cached: 1, seconds: 12, credits: 42, model: "m", assetIds: ["v"] } }), null)).toMatchObject({ tone: "ok", state: "好了", finished: true, meta: "2 段 · 花了 42 积分 · 1 段没有再扣费" });
    expect(talkRow(task({ status: "failed", error: "读不到照片" }), null)).toMatchObject({ tone: "bad", meta: "读不到照片", finished: false });
    expect(JSON.stringify(talkRow(task(), null))).not.toMatch(/¥|元/);
  });

  it("sits with what waits, what is being made, or what is done", () => {
    const row = (planId: string, tone: TaskRow["tone"], finished: boolean) => ({ planId, tone, finished, title: "", meta: "", state: "", thumb: { kind: "video" as const } });
    const rows = [row("wait", "wait", false), row("run", "run", false), row("old", "ok", true)];
    const order = (t: TaskRow | null) => withTalkRow(rows, t).map((r) => r.planId);
    expect(order(null)).toEqual(["wait", "run", "old"]);
    expect(order(talkRow(task(), null))).toEqual(["talk", "wait", "run", "old"]);
    expect(order(talkRow(task(), running))).toEqual(["wait", "run", "talk", "old"]);
    expect(order(talkRow(task({ status: "done" }), null))).toEqual(["wait", "run", "talk", "old"]);
  });

  it("counts on the round button: waiting, or in the ring while it runs", () => {
    expect(talkBadge(none, null, null, null)).toEqual(none);
    expect(talkBadge(none, task(), null, null)).toMatchObject({ waiting: 1, running: 0 });
    expect(talkBadge({ ...none, waiting: 2 }, task(), null, null).waiting).toBe(3);
    expect(talkBadge(none, task({ status: "running" }), running, null)).toMatchObject({ waiting: 0, running: 1, progress: 0.4 });
    expect(talkBadge({ ...none, running: 1, progress: 0.2 }, task({ status: "running" }), running, null).progress).toBeCloseTo(0.3);
    expect(talkBadge(none, task({ status: "done", updatedAt: "2026-11-06T03:00:00.000Z" }), null, at).fresh).toBe(true);
    expect(talkBadge(none, task({ status: "done" }), null, "2026-11-06T04:00:00.000Z").fresh).toBe(false);
  });

  it("announces what the AI got ready and a run that just ended, nothing else", () => {
    expect(talkNotice(task(), false)).toMatchObject({ tone: "new", meta: "2 段 · 约 84 积分 · 等你确认" });
    expect(talkNotice(task({ by: "user" }), false)).toBeNull();
    const done = task({ status: "done", result: { pieces: 2, cached: 0, seconds: 12, credits: 84, model: "m", assetIds: ["v"] } });
    expect(talkNotice(done, false)).toBeNull();
    expect(talkNotice(done, true)).toMatchObject({ tone: "done", meta: "2 段 · 花了 84 积分" });
    expect(talkNotice(task({ status: "failed", error: "没过" }), true)).toMatchObject({ tone: "bad", meta: "没过" });
  });
});

it("the job a run shows as is the one the guard looks for", () => { expect(TALK_JOB).toBe("照片说话"); });
