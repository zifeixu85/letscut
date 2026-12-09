import { PRODUCT } from "../src/core/product.ts";
import { vi } from "vitest";
// app data, 剪映 drafts and the Trash in a temp dir (set before any module reads them)
const temp = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-storage-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  process.env.AICUT_JIANYING_DRAFTS = `${root}/drafts`;
  process.env.HOME = `${root}/home`;
  return { root, home: `${root}/home`, drafts: `${root}/drafts` };
});
// no 剪映 here: an encrypted draft cannot be read
vi.mock("../src/jianying/codec.ts", async (actual) => ({
  ...(await actual<typeof import("../src/jianying/codec.ts")>()),
  readDraftJson: async (path: string) => JSON.parse(await (await import("node:fs/promises")).readFile(path, "utf8")) as unknown,
}));
// a draft being written, for as many checks as `answers` holds
const exporting = vi.hoisted(() => ({ answers: [] as boolean[] }));
vi.mock("../src/jianying/draft.ts", async (actual) => ({
  ...(await actual<typeof import("../src/jianying/draft.ts")>()),
  draftExportRunning: () => exporting.answers.shift() ?? false,
}));
const trash = vi.hoisted(() => ({ fails: false }));
vi.mock("../src/server/files.ts", async (actual) => {
  const real = await actual<typeof import("../src/server/files.ts")>();
  return { ...real, moveToTrash: async (path: string) => { if (trash.fails) throw new Error("无法移到废纸篓"); return real.moveToTrash(path); } };
});

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Hono } from "hono";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { CACHE_DIR, DATA_ROOT, EXPORTS_DIR, PROJECTS_DIR } from "../src/server/config.ts";
import { registerStorageRoutes, storageReport } from "../src/server/storage.ts";
import { WINDOW_HEADER, setWindowSecret } from "../src/server/window-gate.ts";

// worker threads ignore a changed HOME: stop here rather than touch the real Trash
if (homedir() !== temp.home) throw new Error(`这个测试必须用临时 HOME，现在是 ${homedir()}`);

const GRAPHICS = join(DATA_ROOT, "graphics");
const SECRET = "s".repeat(64);
const COPY = 1000;

async function put(path: string, size: number): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, Buffer.alloc(size));
  return path;
}
/** A graphic with its WebM and a ProRes copy; returns the copy's path. */
async function graphic(folder: string): Promise<string> {
  await put(join(GRAPHICS, folder, "graphic.webm"), 10);
  return put(join(GRAPHICS, folder, "graphic.mov"), COPY);
}
async function draft(name: string, paths: string[], file = "draft_info.json"): Promise<void> {
  await put(join(temp.drafts, name, file), 0);
  await writeFile(join(temp.drafts, name, file), JSON.stringify({ materials: { videos: paths.map((path) => ({ path })) } }));
}

let chatting = "";
const app = new Hono();
app.onError((e, c) => c.json({ error: String(e) }, 400)); // as createApp does
registerStorageRoutes(app, (id) => id === chatting);
const clean = (target: string, headers: Record<string, string> = { [WINDOW_HEADER]: SECRET }) =>
  app.request("http://127.0.0.1:4719/api/storage/clean", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ target }) });
const trashed = async () => (existsSync(join(temp.home, ".Trash")) ? readdir(join(temp.home, ".Trash")) : []);

beforeEach(async () => {
  exporting.answers = [];
  chatting = "";
  trash.fails = false;
  setWindowSecret(SECRET);
  await rm(temp.root, { recursive: true, force: true });
  await mkdir(temp.home, { recursive: true });
  await mkdir(temp.drafts, { recursive: true });
  await mkdir(GRAPHICS, { recursive: true });
  await mkdir(PROJECTS_DIR, { recursive: true });
});
afterAll(async () => { await rm(temp.root, { recursive: true, force: true }); });

describe("what the app's folder holds", () => {
  it("tells ProRes copies no draft uses from the ones a draft points at", async () => {
    const used = await graphic("gfx_used");
    await graphic("gfx_free");
    await draft("草稿", [used]);

    expect((await storageReport()).prores).toEqual({ free: COPY, inUse: COPY });
  });

  it("reads every timeline of a draft", async () => {
    const used = await graphic("gfx_timeline");
    await draft("草稿", [], "draft_info.json");
    await draft("草稿", [used], "Timelines/abc/draft_info.json");

    expect((await storageReport()).prores).toEqual({ free: 0, inUse: COPY });
  });

  it("does not count a copy whose WebM is gone: it could not be made again", async () => {
    await put(join(GRAPHICS, "gfx_only", "graphic.mov"), COPY);

    expect((await storageReport()).prores).toEqual({ free: 0, inUse: COPY });
  });

  it("counts what an interrupted transcode left behind, even beside a copy in use", async () => {
    const used = await graphic("gfx_left");
    await put(join(GRAPHICS, "gfx_left", "graphic.mov.abc12.mov"), 300);
    await draft("草稿", [used]);

    expect((await storageReport()).prores).toEqual({ free: 300, inUse: COPY });
  });

  it("keeps a copy a project uses as its footage: a draft read into a project brings the file itself", async () => {
    const footage = await graphic("gfx_footage");
    await graphic("gfx_normal");
    await put(join(PROJECTS_DIR, "prj_a", "project.json"), 0);
    await writeFile(join(PROJECTS_DIR, "prj_a", "project.json"), JSON.stringify({ assets: [
      { id: "a", path: footage },
      { id: "b", path: join(GRAPHICS, "gfx_normal", "graphic.webm"), altPath: join(GRAPHICS, "gfx_normal", "graphic.mov") },
    ] }, null, 1));

    expect((await storageReport()).prores).toEqual({ free: COPY, inUse: COPY });
  });

  it("finds footage in a workbench session too", async () => {
    const footage = await graphic("gfx_session");
    await put(join(DATA_ROOT, "workbenches", "remix", "rmx_a.json"), 0);
    await writeFile(join(DATA_ROOT, "workbenches", "remix", "rmx_a.json"), JSON.stringify({ assets: [{ path: footage }] }));

    expect((await storageReport()).prores).toEqual({ free: 0, inUse: COPY });
  });

  it("offers nothing when 剪映's draft folder is not there: drafts may live somewhere else", async () => {
    await graphic("gfx_nofolder");
    await rm(temp.drafts, { recursive: true, force: true });

    const { prores } = await storageReport();

    expect(prores.free).toBe(0);
    expect(prores.blocked).toContain("草稿文件夹");
  });

  it("says why nothing can be cleaned while a draft cannot be read", async () => {
    await graphic("gfx_unknown");
    await put(join(temp.drafts, "加密草稿", "draft_info.json"), 40);

    const { prores } = await storageReport();

    expect(prores.free).toBe(0);
    expect(prores.blocked).toContain("1 个剪映草稿");
  });

  it("adds up the AI's tools, exports and caches", async () => {
    await put(join(PROJECTS_DIR, "prj_a", "agent", ".venv", "bin", "python"), 500);
    await put(join(PROJECTS_DIR, "prj_b", "agent", ".cache", "pip", "wheel"), 200);
    await put(join(PROJECTS_DIR, "prj_b", "agent", "work", "结果.mp4"), 900);
    await put(join(EXPORTS_DIR, "prj_a", "成片.mp4"), 700);
    await put(join(DATA_ROOT, "多语言成片", "英语.mp4"), 100);
    await put(join(CACHE_DIR, "voice", "a.wav"), 50);

    const r = await storageReport();

    expect(r.tools).toBe(700);
    expect(r.exports).toBe(800);
    expect(r.cache).toBe(50);
    expect(r.total).toBe(500 + 200 + 900 + 700 + 100 + 50);
  });
});

describe("cleaning the ProRes copies", () => {
  it("moves the unused ones to the Trash as one folder that says where each came from", async () => {
    const used = await graphic("gfx_used");
    const free = await graphic("gfx_free");
    const left = await put(join(GRAPHICS, "gfx_used", "graphic.mov.abc12.mov"), 300);
    await draft("草稿", [used]);

    const r = await clean("prores");

    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, freedBytes: COPY + 300 });
    expect(existsSync(free)).toBe(false);
    expect(existsSync(left)).toBe(false);
    expect(existsSync(used)).toBe(true);
    expect(existsSync(join(GRAPHICS, "gfx_free", "graphic.webm"))).toBe(true);
    const box = await trashed();
    expect(box).toHaveLength(1);
    expect(await readFile(join(temp.home, ".Trash", box[0]!, "清单-原位置.tsv"), "utf8")).toContain(free);
    expect((await storageReport()).prores.free).toBe(0);
  });

  it("moves nothing while a draft cannot be read", async () => {
    const copy = await graphic("gfx_unknown");
    await put(join(temp.drafts, "加密草稿", "draft_info.json"), 40);

    const r = await clean("prores");

    expect(r.status).toBe(409);
    expect(existsSync(copy)).toBe(true);
  });

  it("puts everything back when the Trash refuses", async () => {
    const one = await graphic("gfx_one");
    const two = await graphic("gfx_two");
    trash.fails = true;

    const r = await clean("prores");

    expect(r.status).toBe(400);
    expect(existsSync(one)).toBe(true);
    expect(existsSync(two)).toBe(true);
    expect((await readdir(DATA_ROOT)).filter((f) => f.startsWith(`${PRODUCT.storage.dataDir}-清理`))).toEqual([]);
  });

  it("waits for a draft being written: it may be making these copies", async () => {
    const copy = await graphic("gfx_free");
    exporting.answers = [true];

    expect((await clean("prores")).status).toBe(409);
    expect(existsSync(copy)).toBe(true);
  });

  it("looks again after reading the drafts, which takes a while", async () => {
    const copy = await graphic("gfx_free");
    exporting.answers = [false, true];

    expect((await clean("prores")).status).toBe(409);
    expect(existsSync(copy)).toBe(true);
  });

  it("cleans one thing at a time", async () => {
    await graphic("gfx_free");

    const statuses = (await Promise.all([clean("prores"), clean("prores")])).map((r) => r.status).sort();

    expect(statuses).toEqual([200, 409]);
  });

  it("works only from the app window", async () => {
    const copy = await graphic("gfx_free");

    const r = await clean("prores", {});

    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ code: "window_only" });
    expect(existsSync(copy)).toBe(true);
  });
});

describe("cleaning the AI's tools", () => {
  it("also takes a Python environment the AI made in its work folder, and nothing else there", async () => {
    const env = await put(join(PROJECTS_DIR, "prj_a", "agent", "work", "venv", "pyvenv.cfg"), 300);
    const script = await put(join(PROJECTS_DIR, "prj_a", "agent", "work", "tr.py"), 40);
    const folder = await put(join(PROJECTS_DIR, "prj_a", "agent", "work", "crop", "sheet.jpg"), 60);

    expect((await storageReport()).tools).toBe(300);
    const r = await clean("tools");

    expect(r.status).toBe(200);
    expect(existsSync(env)).toBe(false);
    expect(existsSync(script)).toBe(true);
    expect(existsSync(folder)).toBe(true);
  });

  it("moves its Python environment and caches, and leaves its work", async () => {
    const venv = await put(join(PROJECTS_DIR, "prj_a", "agent", ".venv", "bin", "python"), 500);
    const cache = await put(join(PROJECTS_DIR, "prj_a", "agent", ".cache", "pip", "wheel"), 200);
    const work = await put(join(PROJECTS_DIR, "prj_a", "agent", "work", "结果.mp4"), 900);

    const r = await clean("tools");

    expect(await r.json()).toEqual({ ok: true, freedBytes: 700 });
    expect(existsSync(venv)).toBe(false);
    expect(existsSync(cache)).toBe(false);
    expect(existsSync(work)).toBe(true);
  });

  it("waits while any AI is working: a chat handed over to another project keeps using the first one's folder", async () => {
    const tools = await put(join(PROJECTS_DIR, "prj_first", "agent", ".venv", "bin", "python"), 500);
    await mkdir(join(PROJECTS_DIR, "prj_second"), { recursive: true });
    chatting = "prj_second";

    expect((await clean("tools")).status).toBe(409);
    expect(existsSync(tools)).toBe(true);
  });
});

it("refuses anything else", async () => {
  expect((await clean("projects")).status).toBe(400);
});
