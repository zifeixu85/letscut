import { vi } from "vitest";
// app data in a temp dir of its own; no 剪映 drafts folder (set before any module reads it)
vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-canvas-storage-words-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  process.env.AICUT_JIANYING_DRAFTS = `${root}/no-drafts-here`;
});

import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.ts";
import { registerCanvasRoutes } from "../src/server/canvas/routes.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { registerStorageRoutes, storageReport } from "../src/server/storage.ts";
import { setWindowSecret } from "../src/server/window-gate.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 画布被拒、清理空间等着的说法都是词条（docs/requests/app-error.md）：回给页面的是发请求的页面那种语言的一句话和 code，
 * 中文说法和以前一字不差。
 */

let app: ReturnType<typeof createApp>;
let pid: string;
const headers = { host: "127.0.0.1", "x-aicut-client": "1" };

beforeAll(async () => {
  await mkdir(DATA_ROOT, { recursive: true });
  const services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  pid = (await services.store.create("说法")).id;
  // cleaning is asked from the app window
  setWindowSecret("window-secret-for-test-0123456789abcdef");
  app = createApp(services, (a) => { registerCanvasRoutes(a, services); registerStorageRoutes(a, () => false); });
});
afterAll(async () => { await rm(join(DATA_ROOT, ".."), { recursive: true, force: true, maxRetries: 5 }); });

const send = async (path: string, init: RequestInit) => {
  const r = await app.request(path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
  return { status: r.status, body: (await r.json()) as { error: string; code?: string; params?: Record<string, unknown> } };
};

describe("画布被拒的说法", () => {
  it("粘贴不是图片、视频、声音：415，中文和以前一样；英文页面回英文", async () => {
    const zh = await send(`/api/canvas/${pid}/paste`, { method: "POST", headers: { "content-type": "text/plain" }, body: "字" });
    expect(zh).toEqual({ status: 415, body: { error: "只能粘贴图片、视频或声音", code: "canvas.server.pasteKinds" } });
    const en = await send(`/api/canvas/${pid}/paste`, { method: "POST", headers: { "content-type": "text/plain", "x-aicut-lang": "en" }, body: "字" });
    expect(en.body.error).toBe("Only images, videos or sounds can be pasted");
  });

  it("换进分镜：卡不是做好的画面，400 带 code（以前路由自己包一层，现在交给 onError）", async () => {
    const r = await send(`/api/canvas/${pid}/use/shot`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ card: "card_none", n: 1 }) });
    expect(r).toEqual({ status: 400, body: { error: "只有做好的图片、视频能换进分镜", code: "canvas.server.onlyPictureToShot" } });
  });
});

describe("清理空间等着的说法", () => {
  it("没有剪映草稿文件夹：报告上的那句带 blockedMsg；去清理时 409，按页面语言说", async () => {
    const report = await storageReport();
    expect(report.prores).toMatchObject({ blocked: "没有找到剪映的草稿文件夹，不知道草稿用了哪些副本，这次先不清理", blockedMsg: { key: "storage.server.noDraftsFolder" } });
    const refused = await send("/api/storage/clean", { method: "POST", headers: { "content-type": "application/json", "x-aicut-lang": "en", "x-aicut-window": "window-secret-for-test-0123456789abcdef" }, body: JSON.stringify({ target: "prores" }) });
    expect(refused).toEqual({ status: 409, body: { code: "storage.server.noDraftsFolder", error: "The drafts folder wasn't found, so it's unclear which copies the drafts use. Nothing was cleaned this time" } });
  });
});
