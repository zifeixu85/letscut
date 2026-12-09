import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-canvas-tools-test-${process.pid}`;
});

import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readCanvas, type CanvasItem } from "../src/core/canvas/model.ts";
import { createApp } from "../src/server/app.ts";
import { registerCanvasRoutes } from "../src/server/canvas/routes.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool, toolCatalog, type ToolContext } from "../src/server/tools.ts";

/** 对话里用画布：看、放文本卡、准备一次生成（只准备，用户自己点发送） */

let services: Services;
let app: ReturnType<typeof createApp>;
let ctx: ToolContext;
const headers = { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1" };
const AT = "2026-11-11T00:00:00.000Z";

beforeAll(async () => {
  await mkdir(join(DATA_ROOT, "fixtures"), { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36", "-frames:v", "1", join(DATA_ROOT, "fixtures", "still.png")]);
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = createApp(services, (a) => registerCanvasRoutes(a, services));
  ctx = { author: "claude", services, surface: "app", turnId: "turn_1" };
});
afterAll(async () => {
  await rm(DATA_ROOT, { recursive: true, force: true });
});

const card = (id: string, kind: CanvasItem["kind"], extra: Partial<CanvasItem> = {}): CanvasItem => ({ id, kind, x: 0, y: 0, w: 200, h: 112, from: [], by: "user", at: AT, ...extra });

async function project(): Promise<string> {
  const p = await services.store.create("对话里用画布");
  const { assets } = await services.importMedia(p.id, [join(DATA_ROOT, "fixtures", "still.png")], { place: false, transcribe: false, keepCanvas: true });
  await services.store.edit(p.id, [{ type: "editCanvas", put: [card("c_pic", "image", { media: assets[0]!.id }), card("c_txt", "text", { x: 300, text: "冰比水轻 9%" })] }], { author: "user", label: "画布：放卡" });
  return p.id;
}

describe("粘贴到画布", () => {
  it("剪贴板里的图存进项目目录，同样的只存一份；不是图片视频声音的不收", async () => {
    const pid = await project();
    const png = await (await import("node:fs/promises")).readFile(join(DATA_ROOT, "fixtures", "still.png"));
    const send = (body: Uint8Array | string, type: string) => app.request(`/api/canvas/${pid}/paste`, { method: "POST", headers: { host: "127.0.0.1", "x-aicut-client": "1", "content-type": type }, body: typeof body === "string" ? body : new Blob([new Uint8Array(body)]) });
    const a = (await (await send(png, "image/png")).json()) as { path: string };
    expect(a.path).toMatch(/canvas\/pasted\/粘贴的图片 \d\d-\d\d \d\d\.\d\d\.png$/);
    expect(((await (await send(png, "image/png")).json()) as { path: string }).path).toBe(a.path);
    expect((await send("hello", "text/plain")).status).toBe(415);
    expect((await send(new Uint8Array(), "image/png")).status).toBe(400);
  });
});

describe("画布工具", () => {
  it("登记了三个工具", () => {
    const names = toolCatalog().map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["canvas_get", "canvas_add_text", "canvas_propose"]));
  });

  it("canvas_get：卡片按位置排，写清楚是什么、从哪来、用在哪", async () => {
    const pid = await project();
    const r = (await callTool("canvas_get", { projectId: pid }, ctx)) as { cards: Array<{ id: string; kind: string; file?: string; text?: string }>; open: string };
    expect(r.cards).toMatchObject([{ id: "c_pic", kind: "图片", file: "still.png" }, { id: "c_txt", kind: "文本", text: "冰比水轻 9%" }]);
    expect(r.open).toContain("view=canvas");
  });

  it("canvas_add_text：放在点名的卡右边，连线，一步撤销，算这一轮 AI 的", async () => {
    const pid = await project();
    const { ids } = (await callTool("canvas_add_text", { projectId: pid, texts: ["慢慢推近", "从水下往上看"], near: "c_pic" }, ctx)) as { ids: string[] };
    const items = readCanvas((await services.store.get(pid)).canvas).items;
    expect(ids.map((id) => items[id])).toMatchObject([{ kind: "text", from: ["c_pic"], by: "ai" }, { kind: "text", from: ["c_pic"], by: "ai" }]);
    expect(items[ids[0]!]!.x).toBeGreaterThan(200);
    const top = (await services.store.history(pid)).undo[0]!;
    expect(top).toMatchObject({ label: "画布：AI 放了 2 张文本卡", author: "claude" });
    await services.store.undo(pid);
    expect(readCanvas((await services.store.get(pid)).canvas).items[ids[0]!]).toBeUndefined();
  });

  it("canvas_propose：只放一张占位卡（记着要生成的东西），不开始；一步撤销", async () => {
    const pid = await project();
    const r = (await callTool("canvas_propose", { projectId: pid, kind: "code", prompt: "冰的格子慢慢撑开", refs: ["c_txt"], note: "先看动起来的样子" }, ctx)) as { placeholder: string; price: string; next: string };
    expect(r.price).toBe("只花 token，不花积分");
    expect(r.next).toContain("自己点发送");
    const c = readCanvas((await services.store.get(pid)).canvas);
    // nothing made: a placeholder right of its reference, linked to it
    expect(c.items[r.placeholder]).toMatchObject({ kind: "code", from: ["c_txt"], by: "ai", draft: { prompt: "冰的格子慢慢撑开", note: "先看动起来的样子", count: 1, aspect: "16:9" } });
    expect(c.items[r.placeholder]!.pending).toBeUndefined();
    expect(c.items[r.placeholder]!.x).toBeGreaterThan(c.items.c_txt!.x + c.items.c_txt!.w);
    expect((await services.store.history(pid)).undo[0]).toMatchObject({ label: "画布：AI 准备了一张代码视频占位", author: "claude" });
  });

  it("canvas_propose 两次：两张占位卡，不互相盖掉、不叠在一起", async () => {
    const pid = await project();
    const a = (await callTool("canvas_propose", { projectId: pid, kind: "code", prompt: "第一种", refs: ["c_txt"] }, ctx)) as { placeholder: string };
    const b = (await callTool("canvas_propose", { projectId: pid, kind: "code", prompt: "第二种", refs: ["c_txt"] }, ctx)) as { placeholder: string };
    const c = readCanvas((await services.store.get(pid)).canvas);
    expect([c.items[a.placeholder]?.draft?.prompt, c.items[b.placeholder]?.draft?.prompt]).toEqual(["第一种", "第二种"]);
    expect(c.items[b.placeholder]!.y).toBeGreaterThanOrEqual(c.items[a.placeholder]!.y + c.items[a.placeholder]!.h);
  });

  it("canvas_propose：长度落在生成栏有的几个上（4/6/8/10），并告诉 AI", async () => {
    const pid = await project();
    const r = (await callTool("canvas_propose", { projectId: pid, kind: "code", prompt: "冰的格子", seconds: 15 }, ctx)) as { seconds?: string; placeholder: string };
    expect(r.seconds).toContain("10 秒");
    expect(readCanvas((await services.store.get(pid)).canvas).items[r.placeholder]?.draft?.seconds).toBe(10);
  });

  it("canvas_propose：没有的卡、没有的资产说清楚；用不上的参考写出来", async () => {
    const pid = await project();
    await expect(callTool("canvas_propose", { projectId: pid, kind: "text", prompt: "写三句", refs: ["c_nope"] }, ctx)).rejects.toThrow("画布上没有这些卡：c_nope");
    await expect(callTool("canvas_propose", { projectId: pid, kind: "text", prompt: "写三句", anchors: ["an_nope"] }, ctx)).rejects.toThrow("本片资产里没有");
    const r = (await callTool("canvas_propose", { projectId: pid, kind: "code", prompt: "动起来", refs: ["c_pic", "c_txt"] }, ctx)) as { notUsed?: string[] };
    expect(r.notUsed ?? []).toEqual([]);
  });
});
