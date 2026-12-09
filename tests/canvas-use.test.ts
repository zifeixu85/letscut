import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-canvas-use-test-${process.pid}`;
});

import { mkdir } from "node:fs/promises";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readCanvas, type CanvasItem } from "../src/core/canvas/model.ts";
import { Shot } from "../src/core/storyboard/model.ts";
import { createApp } from "../src/server/app.ts";
import { registerUseRoutes } from "../src/server/canvas/use.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { createBoard } from "../src/workbenches/storyboard/ai.ts";
import { boards } from "../src/server/storyboard/store.ts";

/** 第 5 步：画布上的结果用回去，和那边的改动同一步撤销 */

let services: Services;
let app: ReturnType<typeof createApp>;
const headers = { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1" };
const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
const AT = "2026-11-11T00:00:00.000Z";
const FIX = join(DATA_ROOT, "fixtures");

beforeAll(async () => {
  await mkdir(FIX, { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36", "-frames:v", "1", join(FIX, "still.png")]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=10", "-t", "2", "-pix_fmt", "yuv420p", join(FIX, "clip.mp4")]);
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  boards().bind(services.store);
  app = createApp(services, (a) => registerUseRoutes(a, services));
});

afterAll(async () => {
  await rm(DATA_ROOT, { recursive: true, force: true });
});

const card = (id: string, kind: CanvasItem["kind"], media: string | undefined, x = 0): CanvasItem =>
  ({ id, kind, x, y: 0, w: 200, h: 112, ...(media ? { media } : {}), from: [], by: "user", at: AT });

/** a project with a picture card, a video card, a pending card and (optionally) a three-shot storyboard */
async function project(withBoard: boolean): Promise<{ pid: string; image: string; video: string }> {
  const p = await services.store.create("用回去");
  const { assets } = await services.importMedia(p.id, [join(FIX, "still.png"), join(FIX, "clip.mp4")], { place: false, transcribe: false, keepCanvas: true });
  const image = assets.find((a) => a.kind === "image")!.id;
  const video = assets.find((a) => a.kind === "video")!.id;
  await services.store.edit(p.id, [{ type: "editCanvas", put: [card("c_img", "image", image), card("c_vid", "video", video, 300), { ...card("c_wait", "image", undefined, 600), pending: "g1" }] }], { author: "user", label: "画布：放卡" });
  if (withBoard) {
    const b = await boards().create(await createBoard(services, { topic: "用回去", projectId: p.id }));
    await boards().update(b.id, (x) => ({ ...x, shots: [1, 2, 3].map((n) => Shot.parse({ id: `s${n}`, method: "generate", picture: `第 ${n} 镜`, seconds: 3 })) }));
  }
  return { pid: p.id, image, video };
}

const items = async (pid: string) => readCanvas((await services.store.get(pid)).canvas).items;
const mainClips = async (pid: string) => (await services.store.get(pid)).tracks.find((t) => t.kind === "video")?.clips ?? [];

describe("放到时间线", () => {
  it("两张卡接在主轨末尾，卡上记「时间线」；撤销一步，时间线和画布一起退回", async () => {
    const { pid, image, video } = await project(false);
    const r = await post(`/api/canvas/${pid}/use/timeline`, { cards: ["c_vid", "c_img", "c_wait"] });
    expect(r.status).toBe(200);
    expect((await mainClips(pid)).map((c) => c.assetId)).toEqual([video, image]);
    expect((await items(pid)).c_vid!.used).toEqual(["时间线"]);
    expect((await services.store.history(pid)).undo[0]?.label).toBe("画布：放到时间线 2 个");
    await services.store.undo(pid);
    expect(await mainClips(pid)).toEqual([]);
    expect((await items(pid)).c_vid!.used).toBeUndefined();
  });

  it("只有还在生成的卡：说清楚，不动项目", async () => {
    const { pid } = await project(false);
    const before = (await services.store.history(pid)).undo.length;
    const r = await post(`/api/canvas/${pid}/use/timeline`, { cards: ["c_wait"] });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toContain("还没有");
    expect((await services.store.history(pid)).undo.length).toBe(before);
  });
});

describe("换成第 N 镜", () => {
  it("图片换成第 2 镜的分镜图、视频换成第 3 镜的视频；各撤销一步，分镜和画布一起退回", async () => {
    const { pid, image, video } = await project(true);
    expect((await post(`/api/canvas/${pid}/use/shot`, { card: "c_img", n: 2 })).status).toBe(200);
    expect((await post(`/api/canvas/${pid}/use/shot`, { card: "c_vid", n: 3 })).status).toBe(200);
    const shots = (await boards().byProject(pid))!.shots;
    expect(shots[1]!.frame).toMatchObject({ status: "ok", assetId: image, n: 1 });
    expect(shots[2]!.clip).toMatchObject({ status: "ok", assetId: video });
    expect((await items(pid)).c_img!.used).toEqual(["第 2 镜"]);
    await services.store.undo(pid);
    expect((await boards().byProject(pid))!.shots[2]!.clip.assetId).toBeUndefined();
    expect((await items(pid)).c_vid!.used).toBeUndefined();
    expect((await items(pid)).c_img!.used).toEqual(["第 2 镜"]);
    const list = (await (await app.request(`/api/canvas/${pid}/shots`, { headers })).json()) as { shots: Array<{ n: number; frame: string | null }> };
    expect(list.shots.map((s) => s.frame)).toEqual([null, image, null]);
  });

  it("没有分镜、没有这一镜：说清楚", async () => {
    const { pid } = await project(false);
    expect(((await (await post(`/api/canvas/${pid}/use/shot`, { card: "c_img", n: 1 })).json()) as { error: string }).error).toContain("还没有分镜");
    const withB = await project(true);
    expect(((await (await post(`/api/canvas/${withB.pid}/use/shot`, { card: "c_img", n: 9 })).json()) as { error: string }).error).toContain("没有第 9 镜");
  });
});

describe("取这一帧当图", () => {
  it("视频第 1 秒截一张放在右边，连着视频；一步撤销；同一帧再取不再截第二个文件", async () => {
    const { pid } = await project(false);
    const r = await post(`/api/canvas/${pid}/use/frame`, { card: "c_vid", at: 1 });
    expect(r.status).toBe(200);
    const { id } = (await r.json()) as { id: string };
    const now = await items(pid);
    expect(now[id]).toMatchObject({ kind: "image", from: ["c_vid"] });
    expect(now[id]!.x).toBeGreaterThan(now.c_vid!.x + now.c_vid!.w);
    const p = await services.store.get(pid);
    expect(p.assets.find((a) => a.id === now[id]!.media)).toMatchObject({ kind: "image", name: "clip · 第 1.0 秒.png" });
    expect(now[id]!.text).toBe("clip · 第 1.0 秒");
    expect((await services.store.history(pid)).undo[0]?.label).toBe("画布：取第 1.0 秒当图");
    const assetsBefore = p.assets.length;
    await services.store.undo(pid);
    expect((await items(pid))[id]).toBeUndefined();
    expect((await services.store.get(pid)).assets.length).toBe(assetsBefore - 1);
    // the same frame again: the picture on disk is reused, the project gets it back
    const again = (await (await post(`/api/canvas/${pid}/use/frame`, { card: "c_vid", at: 1 })).json()) as { id: string };
    expect((await items(pid))[again.id]?.media).toBeTruthy();
  });

  it("图片卡不能取帧", async () => {
    const { pid } = await project(false);
    expect((await post(`/api/canvas/${pid}/use/frame`, { card: "c_img", at: 0 })).status).toBe(400);
  });
});
