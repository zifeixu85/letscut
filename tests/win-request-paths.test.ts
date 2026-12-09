import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-win-request-paths-test-${process.pid}`;
});

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { onThisComputer, requestPath } from "../src/server/base/request-path.ts";
import { createApp } from "../src/server/app.ts";
import "../src/server/brand/cards.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { registerExportRoutes } from "../src/server/exports.ts";
import "../src/server/fieldnotes/tools.ts";
import { Jobs, Services } from "../src/server/services.ts";
import "../src/server/sound/tools.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool, type ToolContext } from "../src/server/tools.ts";
import { registerVisualRoutes } from "../src/server/visuals/routes.ts";

/**
 * Every path a request or the AI names (an import, a reference video, a folder to read) is checked in one place
 * (base/request-path.ts) before anything touches the disk: on Windows a share on another computer (\\host\share,
 * //host/share) would be connected to with the user's Windows sign-in (NTLM). macOS takes any path, as before.
 *
 * Written on a Mac: `//` + a real file is a share to Windows' path rules and that same file on a Mac (a doubled
 * leading slash is one slash there), so an entry that let it through would go on to read it.
 */

const real = process.platform;
const as = (p: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: p, configurable: true });
const headers = { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1" };
let services: Services;
let app: ReturnType<typeof createApp>;
let ctx: ToolContext;
let pid: string;
let share: { video: string; picture: string; folder: string };

beforeAll(async () => {
  const fixtures = join(DATA_ROOT, "fixtures");
  await mkdir(join(fixtures, "folder"), { recursive: true });
  // never read: each is refused by its path (no FFmpeg here, so this stays in the quick group)
  for (const f of ["clip.mp4", "still.png"]) await writeFile(join(fixtures, f), "x");
  await writeFile(join(fixtures, "folder", "timeline.json"), "{}");
  share = { video: `/${join(fixtures, "clip.mp4")}`, picture: `/${join(fixtures, "still.png")}`, folder: `/${join(fixtures, "folder")}` };
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = createApp(services, (a) => { registerExportRoutes(a, services); registerVisualRoutes(a, services); });
  ctx = { author: "claude", services, surface: "app", turnId: "turn_1" };
  pid = (await services.store.create("网络共享")).id;
});
afterAll(() => rm(DATA_ROOT, { recursive: true, force: true }));
afterEach(() => as(real));

const post = async (url: string, body: unknown) => {
  const r = await app.request(url, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as { code?: string } };
};
const REFUSED = { status: 400, body: { code: "errors.notOnThisComputer" } };

describe("the one check", () => {
  it("on Windows: only a local absolute path", () => {
    expect(onThisComputer("\\\\evil\\share\\a.mp4", "win32")).toBe(false);
    expect(onThisComputer("//evil/share/a.mp4", "win32")).toBe(false);
    expect(onThisComputer("a.mp4", "win32")).toBe(false);
    expect(onThisComputer("C:\\v\\a.mp4", "win32")).toBe(true);
  });

  it("macOS: any path, as before", () => {
    for (const p of ["/Users/x/a.mp4", "//Users/x/a.mp4", "relative/a.mp4"]) expect(onThisComputer(p, "darwin")).toBe(true);
  });

  it("in a schema: refused with its own words (not a shape error), and the field keeps its own rules", () => {
    as("win32");
    const S = z.object({ path: requestPath(z.string().min(2)) });
    expect(() => S.parse({ path: "//evil/share/a.mp4" })).toThrow(expect.objectContaining({ key: "errors.notOnThisComputer" }));
    expect(S.safeParse({ path: "C" }).success).toBe(false);
    expect(S.parse({ path: "C:\\v\\a.mp4" })).toEqual({ path: "C:\\v\\a.mp4" });
    expect(z.toJSONSchema(S, { io: "input" })).toMatchObject({ properties: { path: { type: "string", minLength: 2 } } });
  });
});

describe("on Windows, every entry that takes a path refuses a share before touching it", () => {
  it("importing media: the page's import, the AI's import_media, and importMedia itself", async () => {
    as("win32");
    expect(await post(`/api/projects/${pid}/import`, { paths: [share.video] })).toMatchObject(REFUSED);
    await expect(callTool("import_media", { projectId: pid, paths: [share.video] }, ctx)).rejects.toMatchObject({ key: "errors.notOnThisComputer" });
    await expect(services.importMedia(pid, [share.video], { transcribe: false })).rejects.toMatchObject({ key: "errors.notOnThisComputer" });
    expect((await services.store.get(pid)).assets).toEqual([]);
  });

  it("a 剪映 draft folder to import (the page's and the AI's)", async () => {
    as("win32");
    expect(await post("/api/jianying/import", { folder: share.folder })).toMatchObject(REFUSED);
    await expect(callTool("import_jianying_draft", { folder: share.folder }, ctx)).rejects.toMatchObject({ key: "errors.notOnThisComputer" });
  });

  it("music, a sound or a voice-over file (the page's and the AI's add_audio)", async () => {
    as("win32");
    expect(await post(`/api/projects/${pid}/audio`, { path: share.video, role: "music" })).toMatchObject(REFUSED);
    await expect(callTool("add_audio", { projectId: pid, path: share.video, role: "music" }, ctx)).rejects.toMatchObject({ key: "errors.notOnThisComputer" });
  });

  it("a reference video to measure, a downloaded sound, an engine folder", async () => {
    as("win32");
    await expect(callTool("measure_reference", { projectId: pid, path: share.video }, ctx)).rejects.toMatchObject({ key: "errors.notOnThisComputer" });
    await expect(callTool("add_downloaded_sound", { projectId: pid, path: share.video, source: "kenney" }, ctx)).rejects.toMatchObject({ key: "errors.notOnThisComputer" });
    await expect(callTool("import_fieldnotes_storyboard", { folder: share.folder }, ctx)).rejects.toMatchObject({ key: "errors.notOnThisComputer" });
    await expect(callTool("import_composition", { folder: share.folder }, ctx)).rejects.toMatchObject({ key: "errors.notOnThisComputer" });
  });

  it("footage, an avatar photo, a photo for the panel", async () => {
    as("win32");
    expect(await post(`/api/visuals/projects/${pid}/footage`, { source: { path: share.video }, footage: { start: 0, duration: 1_000_000 } })).toMatchObject(REFUSED);
    expect(await post(`/api/visuals/projects/${pid}/avatar`, { source: { path: share.picture }, avatar: {} })).toMatchObject(REFUSED);
    expect(await post(`/api/visuals/projects/${pid}/photo`, { path: share.picture })).toMatchObject(REFUSED);
  });
});
