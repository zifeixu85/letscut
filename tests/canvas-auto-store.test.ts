import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-canvas-auto-store-test-${process.pid}`;
});

import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AUTO_VERSION } from "../src/core/canvas/auto.ts";
import { readCanvas } from "../src/core/canvas/model.ts";
import type { Asset } from "../src/core/model.ts";
import { createApp } from "../src/server/app.ts";
import { registerCanvasRoutes } from "../src/server/canvas/routes.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 自动上画布接进编辑（canvas.md 第七节 B 步）：老项目打开画布时补齐一次、不占撤销步；之后进来的素材和它的卡同一步，
 * 撤销一起没；画布上自己的卡显示了某个素材，那个素材的自动卡就让出来。
 */

let services: Services;
let app: ReturnType<typeof createApp>;
const US = 1_000_000;
const headers = { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1" };
const img = (id: string, name: string, tags: string[]): Asset =>
  ({ id, kind: "image", name, path: `/p/${id}.png`, duration: 5 * US, hasAudio: false, role: "image", tags, width: 1920, height: 1080 }) as Asset;
const music = (id: string): Asset => ({ id, kind: "audio", name: `${id}.m4a`, path: `/p/${id}.m4a`, duration: 30 * US, hasAudio: true, role: "music", tags: ["AI 配乐"] }) as Asset;

beforeAll(async () => {
  await mkdir(DATA_ROOT, { recursive: true });
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = createApp(services, (a) => registerCanvasRoutes(a, services));
});
afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true, maxRetries: 5 }); });

const openCanvas = async (pid: string) => (await (await app.request(`/api/canvas/${pid}/auto`, { method: "POST", headers, body: "{}" })).json()) as { laid: boolean };
const canvasOf = async (pid: string) => readCanvas((await services.store.get(pid)).canvas);
const undoSteps = async (pid: string) => (await services.store.history(pid)).undo.map((t) => t.label);

async function oldProject(): Promise<string> {
  const p = await services.store.create("老项目");
  // made before the hook was there: backfill brings the assets in without running it (and without a step)
  await services.store.backfill(p.id, [{ type: "addAssets", assets: [img("gen1", "弹孔.png", ["ai-generated"]), music("bgm")] }]);
  return p.id;
}

describe("老项目打开画布", () => {
  it("没摆过：摆一次，不多一步撤销；再打开不再摆", async () => {
    const pid = await oldProject();
    const before = await undoSteps(pid);
    expect(readCanvas((await services.store.get(pid)).canvas).auto).toBeUndefined();
    expect(await openCanvas(pid)).toEqual({ laid: true });
    const c = await canvasOf(pid);
    expect(Object.values(c.items).map((i) => [i.media, i.auto?.region])).toEqual(expect.arrayContaining([["gen1", "generated"], ["bgm", "sound"]]));
    expect(c.auto?.v).toBe(AUTO_VERSION);
    expect(await undoSteps(pid)).toEqual(before);
    expect(await openCanvas(pid)).toEqual({ laid: false });
  });

  it("一个素材都没有：也记上版本，之后进来的由编辑时摆", async () => {
    const p = await services.store.create("空项目");
    expect(await openCanvas(p.id)).toEqual({ laid: true });
    expect((await canvasOf(p.id)).auto?.v).toBe(AUTO_VERSION);
    await services.store.edit(p.id, [{ type: "addAssets", assets: [img("g", "图.png", ["ai-generated"])] }], { author: "user", label: "生成图片" });
    expect(Object.values((await canvasOf(p.id)).items).map((i) => i.media)).toEqual(["g"]);
  });
});

describe("之后进来的东西", () => {
  it("生成一张图：撤销记录只多生成那一步，卡在「生成」区；撤销后卡和图一起没", async () => {
    const pid = await oldProject();
    await openCanvas(pid);
    const before = await undoSteps(pid);
    await services.store.step("生成图片", () => services.store.edit(pid, [{ type: "addAssets", assets: [img("gen2", "裂纹.png", ["ai-generated"])] }], { author: "user", label: "生成图片" }));
    expect(await undoSteps(pid)).toEqual(["生成图片", ...before]);
    const card = Object.values((await canvasOf(pid)).items).find((i) => i.media === "gen2");
    expect(card?.auto?.region).toBe("generated");
    await services.store.undo(pid);
    expect((await services.store.get(pid)).assets.some((a) => a.id === "gen2")).toBe(false);
    expect(Object.values((await canvasOf(pid)).items).some((i) => i.media === "gen2")).toBe(false);
  });

  it("画布上自己的卡显示了这个素材（拖进来、画布生成填上）：它的自动卡让出来，不摆两张", async () => {
    const pid = await oldProject();
    await openCanvas(pid);
    expect(Object.values((await canvasOf(pid)).items).filter((i) => i.media === "gen1")).toHaveLength(1);
    await services.store.edit(pid, [{ type: "editCanvas", put: [{ id: "mine", kind: "image", x: 2000, y: 0, w: 240, h: 135, media: "gen1", from: [], by: "user", at: "2026-11-13T00:00:00.000Z" }] }], { author: "user", label: "画布：放卡" });
    const showing = Object.values((await canvasOf(pid)).items).filter((i) => i.media === "gen1");
    expect(showing.map((i) => i.id)).toEqual(["mine"]);
  });
});
