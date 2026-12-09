import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-canvas-generate-test-${process.pid}`;
  process.env.AICUT_PLATFORM_KEY = "fcwj_test_0123456789abcdef";
  process.env.AICUT_POLL_MS = "20";
});

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readCanvas, type CanvasItem } from "../src/core/canvas/model.ts";
import { changedSince, readAnchors } from "../src/core/canvas/anchors.ts";
import type { ShotSpec } from "../src/core/storyboard/contract.ts";
import { createApp } from "../src/server/app.ts";
import { INTERRUPTED } from "../src/server/canvas/generate.ts";
import { defineCanvasTasks, groupRef } from "../src/server/canvas/tasks.ts";
import { registerCanvasRoutes } from "../src/server/canvas/routes.ts";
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

let services: Services;
let app: ReturnType<typeof createApp>;
const WINDOW = "w".repeat(64);
const written: string[] = [];
const rendered: ShotSpec[] = [];
let renderFails = false;
let holdCode: Promise<void> | null = null;

beforeAll(async () => {
  await mkdir(join(DATA_ROOT, "fixtures"), { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36", "-frames:v", "1", join(DATA_ROOT, "fixtures", "still.png")]);
  PNG = await readFile(join(DATA_ROOT, "fixtures", "still.png"));
  server = createServer((req, res) => { let raw = ""; req.on("data", (c) => { raw += c; }); req.on("end", () => platform(req, res, raw)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await writeSettings({ platformUrl: base, generationMaxPerCall: 200, generationMaxPerDay: 600 });
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = createApp(services, (a) => registerCanvasRoutes(a, services, {
    writeText: async (prompt, _images, count) => { written.push(prompt); if (prompt.includes("让 AI 出错")) throw new Error("AI 没回"); return Array.from({ length: count }, (_, k) => `第 ${k + 1} 份：冰里藏着空格子`); },
    renderCode: async (svc, spec, _signal, onProgress) => {
      rendered.push(spec);
      onProgress?.(0.4, "第 2 轮：复查中");
      if (holdCode) await holdCode;
      if (renderFails) throw new Error("页面报错了");
      const assetId = `ast_mo_${rendered.length}`;
      await svc.store.edit(spec.projectId, [{ type: "addAssets", assets: [{ id: assetId, kind: "video", name: "代码动画.mp4", path: join(DATA_ROOT, "fixtures", "still.png"), duration: spec.seconds * 1e6, hasAudio: false, role: "footage", tags: ["代码动画"] }] }], { author: "user", label: "代码动画" });
      return { shotId: spec.shotId, assetId, seconds: spec.seconds, review: { sheet: "", findings: [] } };
    },
  }));
  setWindowSecret(WINDOW);
});

afterAll(async () => {
  server.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

const post = (path: string, body: unknown, windowed = true) =>
  app.request(path, { method: "POST", headers: { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1", ...(windowed ? { [WINDOW_HEADER]: WINDOW } : {}) }, body: JSON.stringify(body) });

const AT = "2026-11-11T10:00:00.000Z";
const card = (id: string, over: Partial<CanvasItem> = {}): CanvasItem => ({ id, kind: "text", x: 0, y: 0, w: 240, h: 88, text: "大多数东西冻住会沉下去", from: [], by: "user", at: AT, ...over });

async function projectWithCards(...cards: CanvasItem[]): Promise<string> {
  const p = await services.store.create("画布生成");
  if (cards.length) await services.store.edit(p.id, [{ type: "editCanvas", put: cards }], { author: "user", label: "画布：加了几张" });
  return p.id;
}
const canvasOf = async (pid: string) => readCanvas((await services.store.get(pid)).canvas);
const until = async (ok: () => Promise<boolean>, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await ok())) { if (Date.now() > end) throw new Error("等太久了"); await new Promise((r) => setTimeout(r, 20)); }
};
const labels = async (pid: string) => (await services.store.history(pid)).undo.map((t) => t.label);

describe("文本", () => {
  it("占位马上出来，放在来源右边；做完填字；整段一步撤销", async () => {
    const pid = await projectWithCards(card("t1"));
    const r = await post(`/api/canvas/${pid}/generate`, { kind: "text", refs: ["t1"], prompt: "写三句旁白", count: 2 }, false);
    expect(r.status).toBe(200);
    const { group, items } = (await r.json()) as { group: string; items: string[] };
    expect(items).toHaveLength(2);
    await until(async () => Object.values((await canvasOf(pid)).items).filter((i) => i.group === group).every((i) => !i.pending));
    const c = await canvasOf(pid);
    expect(c.items[items[0]!]).toMatchObject({ kind: "text", by: "ai", from: ["t1"], text: "第 1 份：冰里藏着空格子", x: 304 });
    expect(c.items[items[1]!]?.y).toBeGreaterThan(c.items[items[0]!]!.y);
    expect(c.groups[group]).toMatchObject({ kind: "text", n: 1, count: 2, from: ["t1"] });
    expect(written.at(-1)).toContain("大多数东西冻住会沉下去");
    expect(await labels(pid)).toEqual(["画布：生成文本 2 个", "画布：加了几张"]);
    await services.store.undo(pid);
    expect(Object.keys((await canvasOf(pid)).items)).toEqual(["t1"]);
  });
});

describe("代码视频", () => {
  it("从空白处新建（没有参考，给了点）：占位放在点的那个位置", async () => {
    const pid = await projectWithCards();
    const { items } = (await (await post(`/api/canvas/${pid}/generate`, { kind: "text", prompt: "写一句", at: { x: 900, y: -300 } }, false)).json()) as { items: string[] };
    expect((await canvasOf(pid)).items[items[0]!]).toMatchObject({ x: 900, y: -300 });
    await until(async () => !(await canvasOf(pid)).items[items[0]!]?.pending);
  });

  it("spec 另存，卡上只记 id；渲好的素材填进卡；素材和卡同一步撤销", async () => {
    const pid = await projectWithCards(card("t1"));
    const { items } = (await (await post(`/api/canvas/${pid}/generate`, { kind: "code", refs: ["t1"], prompt: "冰的分子格子撑开，标出多了 9%", seconds: 6, aspect: "9:16" }, false)).json()) as { items: string[] };
    await until(async () => !(await canvasOf(pid)).items[items[0]!]?.pending);
    const done = (await canvasOf(pid)).items[items[0]!]!;
    expect(done.media).toMatch(/^ast_mo_/);
    expect(done).toMatchObject({ kind: "code", w: 152, h: 270 });
    const spec = await readSpec(services.store, pid, done.spec!);
    expect(spec).toMatchObject({ method: "code", seconds: 6, width: 1080, height: 1920, picture: "冰的分子格子撑开，标出多了 9%" });
    // the spec itself is not in the project (only its id); the group keeps the user's sentence
    expect(JSON.stringify((await services.store.get(pid)).canvas)).not.toContain('"picture"');
    expect(await labels(pid)).toEqual(["画布：生成代码视频", "画布：加了几张"]);
    await services.store.undo(pid);
    const back = await services.store.get(pid);
    expect(back.assets.some((a) => a.id === done.media)).toBe(false);
    expect(readCanvas(back.canvas).items[items[0]!]).toBeUndefined();
  });

  it("渲不出来：卡上写原因，不留「生成中」", async () => {
    renderFails = true;
    try {
      const pid = await projectWithCards();
      const { items } = (await (await post(`/api/canvas/${pid}/generate`, { kind: "code", prompt: "随便" }, false)).json()) as { items: string[] };
      await until(async () => !(await canvasOf(pid)).items[items[0]!]?.pending);
      expect((await canvasOf(pid)).items[items[0]!]).toMatchObject({ error: "页面报错了" });
    } finally {
      renderFails = false;
    }
  });
});

describe("图片（假的生成平台，不花钱）", () => {
  async function withPicture(): Promise<{ pid: string; still: string }> {
    const p = await services.store.create("画图");
    const still = "ast_still";
    await services.store.edit(p.id, [{ type: "addAssets", assets: [{ id: still, kind: "image", name: "冰块.png", path: join(DATA_ROOT, "fixtures", "still.png"), duration: 0, hasAudio: false, role: "image", tags: [] }] }], { author: "user", label: "导入" });
    await services.store.edit(p.id, [{ type: "editCanvas", put: [card("ice", { kind: "image", media: still, w: 240, h: 135, text: "冰块特写" })] }], { author: "user", label: "画布：加了 1 张" });
    return { pid: p.id, still };
  }

  it("报价不花钱；在窗口外点不了；价钱对上才做，参考图跟着走，做好的填进卡；生成中拖走不回退", async () => {
    const { pid } = await withPicture();
    const ask = { kind: "image", refs: ["ice"], prompt: "冰块在冷光下", count: 2, aspect: "16:9" };
    const quote = (await (await post(`/api/canvas/${pid}/quote`, ask, false)).json()) as { total: number; maxRefs: number; refs: number; modelName: string };
    expect(quote).toMatchObject({ total: 6, maxRefs: 10, refs: 1, modelName: "Seedream 5.0 Pro", windowOnly: true });
    expect((await post(`/api/canvas/${pid}/generate`, { ...ask, expectTotal: 6 }, false)).status).toBe(403);
    const wrong = await post(`/api/canvas/${pid}/generate`, { ...ask, expectTotal: 5 });
    expect(wrong.status).toBe(409);
    expect(Object.keys((await canvasOf(pid)).items)).toEqual(["ice"]);
    holding = true;
    const { items } = (await (await post(`/api/canvas/${pid}/generate`, { ...ask, expectTotal: 6 })).json()) as { items: string[] };
    expect((await canvasOf(pid)).items[items[0]!]?.pending).toBeTruthy();
    await services.store.edit(pid, [{ type: "editCanvas", change: [{ id: items[0]!, x: 900, y: 600 }] }], { author: "user", label: "画布：挪了 1 张" });
    holding = false;
    await until(async () => Object.values((await canvasOf(pid)).items).filter((i) => items.includes(i.id)).every((i) => !i.pending), 15_000);
    const c = await canvasOf(pid);
    expect(c.items[items[0]!]).toMatchObject({ x: 900, y: 600 });
    expect(c.items[items[0]!]?.media).toBeTruthy();
    expect(c.items[items[1]!]?.media).toBeTruthy();
    // the platform's versions are imported inside the same step: the user's move in between splits it in two, no more
    expect((await labels(pid)).filter((l) => l !== "画布：挪了 1 张" && l !== "画布：加了 1 张" && l !== "导入")).toEqual(["画布：生成图片 2 个 · 花了 6 积分", "画布：生成图片 2 个 · 花了 6 积分"]);
    expect(spentIn((await labels(pid))[0]!)).toBe(6);
    expect(spentIn("画布：生成文本")).toBeNull();
    expect(submitted.at(-1)).toMatchObject({ model: "seedream-5-pro" });
    expect(JSON.stringify(submitted.at(-1))).toContain("image");
  });
});

describe("服务重启后的占位卡", () => {
  it("只花 token 的：标「中断了」，不再「生成中」；还在做的不碰", async () => {
    const pid = await projectWithCards(
      card("lost", { kind: "code", pending: "g_lost", group: "g_lost", by: "ai", w: 240, h: 135, text: undefined }),
    );
    await services.store.edit(pid, [{ type: "editCanvas", groups: [{ id: "g_lost", kind: "code", n: 1, prompt: "撑开的格子", count: 1, from: [], anchors: [], at: AT }] }], { author: "user", label: "画布" });
    const r = await post(`/api/canvas/${pid}/recover`, {}, false);
    expect(await r.json()).toEqual({ groups: 1 });
    const lost = (await canvasOf(pid)).items.lost!;
    expect(lost.pending).toBeUndefined();
    expect(lost.error).toBe(INTERRUPTED);
    expect(await (await post(`/api/canvas/${pid}/recover`, {}, false)).json()).toEqual({ groups: 0 });
  });

  it("花积分的：重启后把平台做好的版本认回这几张卡", async () => {
    const p = await services.store.create("重启接回");
    await services.store.edit(p.id, [{ type: "addAssets", assets: [{ id: "ast_s", kind: "image", name: "冰块.png", path: join(DATA_ROOT, "fixtures", "still.png"), duration: 0, hasAudio: false, role: "image", tags: [] }] }], { author: "user", label: "导入" });
    await services.store.edit(p.id, [{ type: "editCanvas", put: [card("ice", { kind: "image", media: "ast_s", w: 240, h: 135 })] }], { author: "user", label: "画布" });
    holding = true;
    const ask = { kind: "image", refs: ["ice"], prompt: "冷光", count: 1 };
    const q = (await (await post(`/api/canvas/${p.id}/quote`, ask, false)).json()) as { total: number };
    const { group, items } = (await (await post(`/api/canvas/${p.id}/generate`, { ...ask, expectTotal: q.total })).json()) as { group: string; items: string[] };
    expect((await canvasOf(p.id)).groups[group]).toMatchObject({ credits: 3 });
    expect((await canvasOf(p.id)).groups[group]?.plan).toMatch(/^gp_/);
    // following it now: opening the canvas leaves it alone
    expect(await (await post(`/api/canvas/${p.id}/recover`, {}, false)).json()).toEqual({ groups: 0 });
    expect(services.jobs.runner.list(p.id).find((t) => t.ref === groupRef(group))).toMatchObject({ kind: "canvas.follow", status: "running", canCancel: false });
    // a card left spinning with no task behind it (from before the runner): opening the canvas follows it again
    const fresh = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
    defineCanvasTasks(fresh);
    const { recoverCanvas } = await import("../src/server/canvas/generate.ts");
    expect(await recoverCanvas(fresh, p.id)).toBe(1);
    expect(fresh.jobs.runner.list(p.id).find((t) => t.ref === groupRef(group))).toMatchObject({ kind: "canvas.follow" });
    holding = false;
    await until(async () => !(await canvasOf(p.id)).items[items[0]!]?.pending, 15_000);
    expect((await canvasOf(p.id)).items[items[0]!]?.media).toBeTruthy();
    expect((await canvasOf(p.id)).items[items[0]!]?.error).toBeUndefined();
  });
});

describe("参考只算用得上的", () => {
  it("视频卡当图片参考：不算进去，报价里的张数也不算", async () => {
    const pid = await projectWithCards(card("v", { kind: "video", media: "ast_none", w: 240, h: 135 }));
    const q = (await (await post(`/api/canvas/${pid}/quote`, { kind: "image", refs: ["v"], prompt: "冷光" }, false)).json()) as { refs: number };
    expect(q.refs).toBe(0);
  });
});

describe("资产", () => {
  const get = async (path: string) => (await app.request(path, { headers: { host: "127.0.0.1" } })).json();
  const patch = (path: string, body: unknown) => app.request(path, { method: "PATCH", headers: { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1" }, body: JSON.stringify(body) });

  async function withPerson(): Promise<{ pid: string; id: string }> {
    const p = await services.store.create("资产");
    await services.store.edit(p.id, [{ type: "addAssets", assets: [{ id: "ast_face", kind: "image", name: "脸.png", path: join(DATA_ROOT, "fixtures", "still.png"), duration: 0, hasAudio: false, role: "image", tags: [] }] }], { author: "user", label: "导入" });
    await services.store.edit(p.id, [{ type: "editCanvas", put: [card("face", { kind: "image", media: "ast_face", w: 240, h: 135 })] }], { author: "user", label: "画布" });
    const r = (await (await post(`/api/canvas/${p.id}/assets`, { name: "小林老师", kind: "人物", look: "短发、白衬衫", cards: ["face"], pinned: true }, false)).json()) as { own: { id: string } };
    return { pid: p.id, id: r.own.id };
  }

  it("从画布存成本片资产（一步可撤销）；资产库按文件夹列出来", async () => {
    const { pid } = await withPerson();
    const view = (await get(`/api/canvas/${pid}/assets`)) as { own: Array<{ name: string; folder: string; pinned?: boolean; refAssetIds: string[] }> };
    expect(view.own).toMatchObject([{ name: "小林老师", folder: "人物", pinned: true, refAssetIds: ["ast_face"] }]);
    expect(await labels(pid)).toContain("资产：存了「小林老师」");
    await services.store.undo(pid);
    expect(readAnchors(await services.store.get(pid))).toEqual([]);
  });

  it("钉住的资产自动带上：参考图并进去、那句话写进要求、组记下当时的版本；改了外观就算「资产改过」", async () => {
    const { pid, id } = await withPerson();
    const q = (await (await post(`/api/canvas/${pid}/quote`, { kind: "image", prompt: "站在冰箱前" }, false)).json()) as { refs: number; assets: string[]; total: number };
    expect(q).toMatchObject({ refs: 1, assets: ["小林老师"] });
    const { group } = (await (await post(`/api/canvas/${pid}/generate`, { kind: "text", prompt: "写一句开场" }, false)).json()) as { group: string };
    await until(async () => Object.values((await canvasOf(pid)).items).filter((i) => i.group === group).every((i) => !i.pending));
    expect(written.at(-1)).toContain("小林老师");
    const g = (await canvasOf(pid)).groups[group]!;
    expect(g.anchors).toEqual([{ id, rev: 1 }]);
    expect(g.prompt).toBe("写一句开场");
    expect((await patch(`/api/canvas/${pid}/assets/${id}`, { look: "换了新照片" })).status).toBe(200);
    expect(changedSince(readAnchors(await services.store.get(pid)), g.anchors)).toEqual([id]);
    expect((await patch(`/api/canvas/${pid}/assets/${id}`, { pinned: false })).status).toBe(200);
    expect(await labels(pid)).toContain("资产：取消钉住「小林老师」");
  });

  it("存进我的资产，在别的项目里用；我的资产改了，那边提示有新版，点了才换", async () => {
    const { pid, id } = await withPerson();
    const { mine } = (await (await post(`/api/canvas/${pid}/assets/${id}/to-mine`, {}, false)).json()) as { mine: { id: string; files: string[] } };
    expect(mine.files).toHaveLength(1);
    const fileName = mine.files[0]!.split("/").pop()!;
    expect((await app.request(`/api/canvas/mine/file/${fileName}`, { headers: { host: "127.0.0.1" } })).status).toBe(200);
    expect((await app.request(`/api/canvas/mine/file/${encodeURIComponent("../../fixtures/still.png")}`, { headers: { host: "127.0.0.1" } })).status).toBe(404);
    expect((await app.request(`/api/canvas/mine/file/0123456789abcdef.png`, { headers: { host: "127.0.0.1" } })).status).toBe(404);
    const other = await services.store.create("另一个项目");
    expect((await post(`/api/canvas/${other.id}/mine/${mine.id}/use`, {}, false)).status).toBe(200);
    const there = readAnchors(await services.store.get(other.id));
    expect(there).toMatchObject([{ name: "小林老师", mine: { id: mine.id, rev: 1 } }]);
    expect((await services.store.get(other.id)).assets.some((a) => a.id === there[0]!.refAssetIds[0])).toBe(true);
    await patch(`/api/canvas/mine/${mine.id}`, { look: "戴眼镜" });
    const view = (await get(`/api/canvas/${other.id}/assets`)) as { own: Array<{ newer?: number; look: string }> };
    expect(view.own[0]).toMatchObject({ newer: 2, look: "短发、白衬衫" });
    await post(`/api/canvas/${other.id}/mine/${mine.id}/use`, {}, false);
    expect(readAnchors(await services.store.get(other.id))).toMatchObject([{ look: "戴眼镜", mine: { rev: 2 }, rev: 2 }]);
  });
});

describe("从占位卡发出去（先放占位卡，生成框挂在旁边）", () => {
  const draftCard = (over: Partial<CanvasItem> = {}): CanvasItem =>
    card("d1", { x: 400, y: 50, text: undefined, from: ["t1"], draft: { prompt: "写一句", anchors: [], count: 1, aspect: "16:9", seconds: 6 }, ...over });

  it("占位卡就地变成生成中、再填上字；出 2 个时第二张在它下面；撤销回到占位卡", async () => {
    const pid = await projectWithCards(card("t1"), draftCard({ draft: { prompt: "写一句", anchors: [], count: 2, aspect: "16:9", seconds: 6 } }));
    const r = await post(`/api/canvas/${pid}/generate`, { kind: "text", refs: ["t1"], prompt: "写一句", count: 2, draft: "d1" }, false);
    expect(r.status).toBe(200);
    const { items } = (await r.json()) as { items: string[] };
    expect(items[0]).toBe("d1");
    await until(async () => Object.values((await canvasOf(pid)).items).filter((i) => items.includes(i.id)).every((i) => !i.pending));
    const c = await canvasOf(pid);
    expect(c.items.d1).toMatchObject({ x: 400, y: 50, from: ["t1"], text: "第 1 份：冰里藏着空格子" });
    expect(c.items.d1!.draft).toBeUndefined();
    expect(c.items[items[1]!]!.x).toBe(400);
    expect(c.items[items[1]!]!.y).toBeGreaterThan(50 + c.items.d1!.h);
    await services.store.undo(pid);
    expect((await canvasOf(pid)).items.d1).toMatchObject({ draft: { prompt: "写一句" } });
  });

  it("卡上记的和这次发的对不上（中间改过、发过）：不发，卡不动", async () => {
    const pid = await projectWithCards(card("t1"), draftCard());
    const bad = async (body: Record<string, unknown>) => {
      const r = await post(`/api/canvas/${pid}/generate`, { kind: "text", refs: ["t1"], prompt: "写一句", draft: "d1", ...body }, false);
      expect(r.status).toBe(409);
      expect(((await r.json()) as { code: string }).code).toBe("draft_changed");
    };
    await bad({ prompt: "写两句" });
    await bad({ refs: [] });
    await bad({ kind: "code" });
    await bad({ count: 2 });
    await bad({ draft: "t1" });
    expect((await canvasOf(pid)).items.d1).toMatchObject({ draft: { prompt: "写一句" } });
    expect((await canvasOf(pid)).items.d1!.pending).toBeUndefined();
  });
});

describe("代码视频的进度", () => {
  it("生成中任务里有做到哪一步；做完任务是做好了", async () => {
    let release!: () => void;
    holdCode = new Promise<void>((r) => { release = r; });
    try {
      const pid = await projectWithCards();
      const { items } = (await (await post(`/api/canvas/${pid}/generate`, { kind: "code", prompt: "格子" }, false)).json()) as { items: string[] };
      // the task (pushed to the page; GET /api/tasks?topic= after a reconnect) says how far it got
      const task = () => services.jobs.runner.list(pid).find((t) => t.kind === "canvas.code")!;
      // the fake render reports 0.4 and then waits for release(): wait for that report instead of guessing a time
      await until(async () => task()?.message === "第 2 轮：复查中");
      expect(task()).toMatchObject({ status: "running", progress: 0.4, parts: [{ id: items[0], status: "running", progress: 0.4 }] });
      expect((await canvasOf(pid)).items[items[0]!]?.pending).toBeTruthy();
      release();
      await until(async () => !(await canvasOf(pid)).items[items[0]!]?.pending);
      await until(async () => task().status === "done");
      expect(task().parts).toEqual([expect.objectContaining({ status: "done", progress: 1 })]);
    } finally {
      holdCode = null;
    }
  });
});

describe("我的资产只导入自己文件夹里的图", () => {
  it("anchors.json 被改过、指向别处的图：用在项目里时跳过它", async () => {
    const { writeFile, mkdir: mk } = await import("node:fs/promises");
    const { MINE_DIR } = await import("../src/server/canvas/mine.ts");
    await mk(MINE_DIR, { recursive: true });
    const outside = join(DATA_ROOT, "fixtures", "still.png");
    const { readMine } = await import("../src/server/canvas/mine.ts");
    const list = await readMine();
    await writeFile(join(MINE_DIR, "anchors.json"), JSON.stringify([...list, { id: "my_bad", kind: "人物", name: "被改过", look: "", files: [outside], rev: 1, at: AT }]));
    const p = await services.store.create("别处的图");
    expect((await post(`/api/canvas/${p.id}/mine/my_bad/use`, {}, false)).status).toBe(200);
    const after = await services.store.get(p.id);
    expect(after.assets.some((a) => a.path === outside)).toBe(false);
    expect(readAnchors(after)).toMatchObject([{ name: "被改过", refAssetIds: [] }]);
  });
});
