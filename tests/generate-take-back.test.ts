import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-generate-take-back-test-${process.pid}`;
  process.env.AICUT_PLATFORM_KEY = "fcwj_test_0123456789abcdef";
  process.env.AICUT_POLL_MS = "20";
});

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readCanvas, type CanvasItem } from "../src/core/canvas/model.ts";
import type { ShotSpec } from "../src/core/storyboard/contract.ts";
import { createApp } from "../src/server/app.ts";
import { forgetRunningForTests, INTERRUPTED } from "../src/server/canvas/generate.ts";
import { registerCanvasRoutes } from "../src/server/canvas/routes.ts";
import { centerFor, type GenerationHub } from "../src/server/generate/center.ts";
import { registerPlatformRoutes } from "../src/server/platform.ts";
import { spentIn } from "../src/server/canvas/ask.ts";
import { readSpec } from "../src/server/canvas/specs.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { setWindowSecret, WINDOW_HEADER } from "../src/server/window-gate.ts";

vi.setConfig({ testTimeout: 30_000 });

/**
 * 从画布生成：占位马上出来、做完填进去、整段一步撤销；
 * 文本和代码视频用替身（不调本机 AI、不开渲染器），图片走一个假的生成平台（不花钱）。
 */

const param = (name: string, values: unknown[], def: unknown) => ({ name, values, default: def });
const MODELS = [
  { key: "seedance-2.5", kind: "video", display_name: "Seedance 2.5", modes: ["text", "image"], per_second: { "720p": 2 },
    params: [param("resolution", ["480p", "720p"], "720p"), param("duration", [4, 5, 6, 8, 10], 5), param("aspect_ratio", ["16:9", "9:16", "1:1"], "16:9"), param("audio", [true, false], true)] },
  { key: "seedream-5-pro", kind: "image", display_name: "Seedream 5.0 Pro", per_image: 3, params: [param("resolution", ["1K", "2K"], "1K")] },
];

let PNG: Buffer;
let server: Server;
let base = "";
let holding = false;
const submitted: Array<Record<string, unknown>> = [];
const tasks = new Map<string, number>();

function platform(req: IncomingMessage, res: ServerResponse, raw: string) {
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  const url = req.url ?? "";
  if (url.startsWith("/files/")) { res.setHeader("content-type", "image/png"); res.end(PNG); return; }
  res.setHeader("content-type", "application/json");
  const send = (x: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(x)); };
  if (url === "/v1/models") return send({ choice: true, defaults: { video: "seedance-2.5", image: "seedream-5-pro" }, models: MODELS, data: [{ id: "video", kind: "video" }, { id: "image", kind: "image" }] });
  if (url === "/v1/images/estimate") return send({ model: body.model, credits: 3 });
  if (url === "/v1/videos/estimate") return send({ model: body.model, credits: 2 * Number(body.duration ?? 5) });
  if (url === "/v1/images/generations") {
    submitted.push(body);
    const id = `it_${submitted.length}`;
    tasks.set(id, 0);
    return send({ id, status: "queued" });
  }
  const m = /^\/v1\/images\/generations\/([\w-]+)$/.exec(url);
  if (m) {
    const polls = (tasks.get(m[1]!) ?? 0) + 1;
    tasks.set(m[1]!, polls);
    if (holding || polls < 2) return send({ id: m[1], status: "running", progress: 40 });
    return send({ id: m[1], status: "succeeded", images: [{ url: `${base}/files/${m[1]}.png` }], billing: { credits: 3, balance: 500, model: "seedream-5-pro" } });
  }
  send({ code: "not_found" }, 404);
}

const hub: GenerationHub = { attach: () => true, history: async () => ({ id: "chat_a" }) };
let services: Services;
let app: ReturnType<typeof createApp>;
const WINDOW = "w".repeat(64);
const written: string[] = [];
const rendered: ShotSpec[] = [];
let renderFails = false;

beforeAll(async () => {
  await mkdir(join(DATA_ROOT, "fixtures"), { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36", "-frames:v", "1", join(DATA_ROOT, "fixtures", "still.png")]);
  PNG = await readFile(join(DATA_ROOT, "fixtures", "still.png"));
  server = createServer((req, res) => { let raw = ""; req.on("data", (c) => { raw += c; }); req.on("end", () => platform(req, res, raw)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await writeSettings({ platformUrl: base, generationMaxPerCall: 200, generationMaxPerDay: 600 });
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = createApp(services, (a) => { registerPlatformRoutes(a, services, hub); registerCanvasRoutes(a, services, {
    writeText: async (prompt, _images, count) => { written.push(prompt); return Array.from({ length: count }, (_, k) => `第 ${k + 1} 份：冰里藏着空格子`); },
    renderCode: async (svc, spec) => {
      rendered.push(spec);
      if (renderFails) throw new Error("页面报错了");
      const assetId = `ast_mo_${rendered.length}`;
      await svc.store.edit(spec.projectId, [{ type: "addAssets", assets: [{ id: assetId, kind: "video", name: "代码动画.mp4", path: join(DATA_ROOT, "fixtures", "still.png"), duration: spec.seconds * 1e6, hasAudio: false, role: "footage", tags: ["代码动画"] }] }], { author: "user", label: "代码动画" });
      return { shotId: spec.shotId, assetId, seconds: spec.seconds, review: { sheet: "", findings: [] } };
    },
  }); });
  setWindowSecret(WINDOW);
});

afterAll(async () => {
  server.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

const post = (path: string, body: unknown) =>
  app.request(path, { method: "POST", headers: { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1", [WINDOW_HEADER]: WINDOW }, body: JSON.stringify(body) });
const until = async (ok: () => Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await ok())) { if (Date.now() > end) throw new Error("等太久了"); await new Promise((r) => setTimeout(r, 20)); }
};

/** 撤销拿走了花过积分的版本，「AI 生成」里「用这一版」把它从 generated/ 重新导入：算一步可撤销的编辑 */
describe("useTake：素材被撤销拿走了，文件还在就重新导入", () => {
  it("撤销画布上的生成后，用这一版把图找回来；这一步也能撤销", async () => {
    const p = await services.store.create("找回");
    await services.store.edit(p.id, [{ type: "addAssets", assets: [{ id: "ast_s", kind: "image", name: "冰块.png", path: join(DATA_ROOT, "fixtures", "still.png"), duration: 0, hasAudio: false, role: "image", tags: [] }] }], { author: "user", label: "导入" });
    await services.store.edit(p.id, [{ type: "editCanvas", put: [{ id: "ice", kind: "image", x: 0, y: 0, w: 240, h: 135, media: "ast_s", from: [], by: "user", at: "2026-11-11T10:00:00.000Z" }] }], { author: "user", label: "画布" });
    const ask = { kind: "image", refs: ["ice"], prompt: "冷光", count: 1 };
    const q = (await (await post(`/api/canvas/${p.id}/quote`, ask)).json()) as { total: number };
    const { items } = (await (await post(`/api/canvas/${p.id}/generate`, { ...ask, expectTotal: q.total })).json()) as { items: string[] };
    await until(async () => !readCanvas((await services.store.get(p.id)).canvas).items[items[0]!]?.pending);
    const made = readCanvas((await services.store.get(p.id)).canvas).items[items[0]!]!.media!;
    const plan = (await centerFor(services).list(p.id))[0]!;
    const take = plan.items[0]!.results[0]!;
    expect(take).toMatchObject({ status: "done", assetId: made });
    expect(take.file).toBeTruthy();

    await services.store.undo(p.id);
    expect((await services.store.get(p.id)).assets.some((a) => a.id === made)).toBe(false);
    const before = (await services.store.history(p.id)).undo.length;

    const r = await post(`/api/generation/${p.id}/takes/${take.id}/use`, {});
    expect(r.status).toBe(200);
    const back = await services.store.get(p.id);
    const again = back.assets.find((a) => a.path === take.file);
    expect(again?.tags).toContain("ai-generated");
    expect((await centerFor(services).list(p.id))[0]!.items[0]!.results[0]!.assetId).toBe(again!.id);
    expect((await services.store.history(p.id)).undo.length).toBe(before + 1);
    await services.store.undo(p.id);
    expect((await services.store.get(p.id)).assets.some((a) => a.id === again!.id)).toBe(false);
  });

  it("记录里的文件不在这个项目的 generated/ 里：当作没有，不导进来", async () => {
    const p = await services.store.create("别处的文件");
    const c = centerFor(services);
    const outside = join(DATA_ROOT, "fixtures", "still.png");
    await c.create({ id: "gp_out", projectId: p.id, title: "t", createdAt: "2026-11-11T10:00:00.000Z", by: "user", surface: "app", approvals: [],
      items: [{ id: "gi_1", label: "图", kind: "image", prompt: "x", model: "seedream-5-pro", params: {}, takes: 1, credits: 3, status: "approved", results: [{ id: "tk_out", n: 1, status: "done", credits: 3, assetId: "ast_gone", file: outside, taskId: "it_yyyyyy", at: "2026-11-11T10:00:00.000Z" }] }] });
    const r = await post(`/api/generation/${p.id}/takes/tk_out/use`, {});
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect((await services.store.get(p.id)).assets.some((a) => a.path === outside)).toBe(false);
  });

  it("文件也不在了：照旧说删掉了", async () => {
    const p = await services.store.create("文件没了");
    const c = centerFor(services);
    await c.create({ id: "gp_gone", projectId: p.id, title: "t", createdAt: "2026-11-11T10:00:00.000Z", by: "user", surface: "app", approvals: [],
      items: [{ id: "gi_1", label: "图", kind: "image", prompt: "x", model: "seedream-5-pro", params: {}, takes: 1, credits: 3, status: "approved", results: [{ id: "tk_1", n: 1, status: "done", credits: 3, assetId: "ast_gone", file: "/nope/AI图片-x.png", taskId: "it_zzzzzz", at: "2026-11-11T10:00:00.000Z" }] }] });
    const r = await post(`/api/generation/${p.id}/takes/tk_1/use`, {});
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await r.json())).toContain("删掉");
  });
});
