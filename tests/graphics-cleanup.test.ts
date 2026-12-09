import { vi } from "vitest";
// app data and the Trash in a temp dir (set before any module reads them)
const temp = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-graphics-cleanup-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  process.env.HOME = `${root}/home`;
  process.env.AICUT_JIANYING_RUNNING = "0";
  return { root, home: `${root}/home` };
});
// the renderer draws one frame; FFmpeg writes a file at its last argument, or fails on ProRes when told to
const runs = vi.hoisted(() => [] as string[][]);
const ffmpeg = vi.hoisted(() => ({ proresFails: false }));
vi.mock("../src/server/process.ts", async (original) => {
  const { mkdir, readFile, writeFile } = await import("node:fs/promises");
  return {
    ...(await original<typeof import("../src/server/process.ts")>()),
    run: async (_cmd: string, args: string[]) => {
      const job = args.find((a) => a.endsWith("job.json"));
      if (job) {
        const { outDir } = JSON.parse(await readFile(job, "utf8")) as { outDir: string };
        await mkdir(outDir, { recursive: true });
        await writeFile(`${outDir}/f00001.png`, "frame");
      } else {
        runs.push(args);
        if (ffmpeg.proresFails && args.includes("prores_ks")) throw new Error("磁盘已满");
        await writeFile(args[args.length - 1]!, "video");
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  };
});

// drafts use a stand-in codec
vi.mock("../src/jianying/codec.ts", async (actual) => ({
  ...(await actual<typeof import("../src/jianying/codec.ts")>()),
  codecAvailable: async () => true,
  encryptDraftJson: async (json: string) => Buffer.from(`sealed:${json}`),
}));

import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Asset, Project } from "../src/core/model.ts";
import { createProject } from "../src/core/project.ts";
import { createApp } from "../src/server/app.ts";
import { DATA_ROOT, PROJECTS_DIR } from "../src/server/config.ts";
import { ensureAltFiles, premultipliedMark, renderGraphic } from "../src/server/graphics.ts";
import { exportDraft } from "../src/jianying/draft.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";

// worker threads ignore a changed HOME: stop here rather than touch the real home folder or the real Trash
if (homedir() !== temp.home) throw new Error(`这个测试必须用临时 HOME，现在是 ${homedir()}`);

const GRAPHICS = join(DATA_ROOT, "graphics");
const proresRuns = () => runs.filter((args) => args.includes("prores_ks"));

/** A graphic on disk: its WebM, and its ProRes copy when `prores` is set. */
async function graphic(folder: string, prores = false): Promise<Asset> {
  const dir = join(GRAPHICS, folder);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "graphic.webm"), "webm");
  if (prores) await writeFile(join(dir, "graphic.mov"), "prores");
  return { id: `ast_${folder}`, kind: "video", name: "图形", path: join(dir, "graphic.webm"), altPath: join(dir, "graphic.mov"), duration: 1_000_000, width: 1920, height: 1080, fps: 30, hasAudio: false, role: "graphic" } as Asset;
}

async function saved(assets: Asset[], history = ""): Promise<Project> {
  const p = { ...createProject("测试"), assets };
  const dir = join(PROJECTS_DIR, p.id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "project.json"), JSON.stringify(p));
  if (history) await writeFile(join(dir, "history.json"), history);
  return p;
}

const app = createApp(new Services(new ProjectStore(PROJECTS_DIR), new Jobs()));
const remove = (id: string) => app.request(`http://127.0.0.1:4719/api/projects/${id}`, { method: "DELETE", headers: { host: "127.0.0.1:4719", "x-aicut-client": "1" } });
const inTrash = (name: string) => existsSync(join(temp.home, ".Trash", name));

beforeEach(async () => {
  runs.length = 0;
  ffmpeg.proresFails = false;
  await rm(temp.root, { recursive: true, force: true });
  await mkdir(temp.home, { recursive: true });
});
afterAll(async () => { await rm(temp.root, { recursive: true, force: true }); });

describe("AI motion graphics: the ProRes copy is made only for 剪映", () => {
  it("makes a new graphic as WebM only, and still says where the copy will go", async () => {
    const a = await renderGraphic("<html></html>", 1920, 1080, 30, 1, "图形");

    expect(proresRuns()).toEqual([]);
    expect(a.path.endsWith("graphic.webm")).toBe(true);
    expect(a.altPath?.endsWith("graphic.mov")).toBe(true);
    expect(existsSync(a.altPath!)).toBe(false);
  });

  it("makes the copy when a 剪映 draft needs it", async () => {
    const asset = await graphic("gfx_needcopy");
    const p = createProject("测试");
    const track = { ...p.tracks[0]!, clips: [{ assetId: asset.id }] };

    await ensureAltFiles({ ...p, assets: [asset], tracks: [track] } as Project);

    expect(proresRuns()).toHaveLength(1);
    expect(existsSync(asset.altPath!)).toBe(true);
    expect(existsSync(premultipliedMark(asset.altPath!))).toBe(true);
  });

  it("keeps the last draft when the copy cannot be made", async () => {
    const draftsRoot = join(temp.root, "drafts");
    const app = join(temp.root, "VideoFusion-macOS.app");
    await mkdir(draftsRoot, { recursive: true });
    await mkdir(join(app, "Contents"), { recursive: true });
    await writeFile(join(app, "Contents", "Info.plist"), "<plist><dict>\n<key>CFBundleShortVersionString</key>\n<string>11.6.0</string>\n</dict></plist>");
    const p = createProject("测试");
    await exportDraft(p, { draftsRoot, app });
    const last = await exportDraft(p, { draftsRoot, app });
    expect(last.updated).toBe(true); // a second export replaces the first: the case this test is about
    const asset = await graphic("gfx_nodisk");
    ffmpeg.proresFails = true;

    const failed = exportDraft({ ...p, assets: [asset], tracks: [{ ...p.tracks[0]!, clips: [{ assetId: asset.id }] }] } as Project, { draftsRoot, app });

    await expect(failed).rejects.toThrow("磁盘已满");
    expect(existsSync(last.folder)).toBe(true);
  });
});

describe("deleting a project takes its graphics along", () => {
  it("moves a graphic only this project used to the Trash, and counts it as freed", async () => {
    const asset = await graphic("gfx_onlymine");
    const size = 200_000;
    await writeFile(asset.path, Buffer.alloc(size));
    const p = await saved([asset]);

    const r = await remove(p.id);

    expect(r.status).toBe(200);
    expect(existsSync(join(GRAPHICS, "gfx_onlymine"))).toBe(false);
    expect(inTrash("gfx_onlymine")).toBe(true);
    expect(((await r.json()) as { freedBytes: number }).freedBytes).toBeGreaterThanOrEqual(size);
  });

  it("keeps a graphic another project has in its timeline", async () => {
    const shared = await graphic("gfx_timeline");
    const p = await saved([shared]);
    await saved([shared]);

    await remove(p.id);

    expect(existsSync(shared.path)).toBe(true);
  });

  it("keeps a graphic another project can bring back with undo", async () => {
    const shared = await graphic("gfx_undo");
    const p = await saved([shared]);
    await saved([], JSON.stringify({ undo: [{ path: shared.path }] }));

    await remove(p.id);

    expect(existsSync(shared.path)).toBe(true);
  });

  it("keeps a graphic a workbench session reuses, like the 混剪台 end card", async () => {
    const card = await graphic("gfx_endcard");
    const p = await saved([card]);
    await mkdir(join(DATA_ROOT, "workbenches", "remix"), { recursive: true });
    await writeFile(join(DATA_ROOT, "workbenches", "remix", "rmx_test.json"), JSON.stringify({ endCard: { key: "k", asset: card } }));

    await remove(p.id);

    expect(existsSync(card.path)).toBe(true);
  });

  it("keeps a shared cache graphic: any project may be about to use it", async () => {
    const cached = await graphic("h_0123456789abcdef");
    const p = await saved([cached]);

    await remove(p.id);

    expect(existsSync(cached.path)).toBe(true);
  });

  it("keeps a graphic with a ProRes copy: a 剪映 draft points at that file", async () => {
    const drafted = await graphic("gfx_drafted", true);
    const p = await saved([drafted]);

    await remove(p.id);

    expect(existsSync(drafted.altPath!)).toBe(true);
  });

  it("leaves the user's own media alone", async () => {
    const own = join(temp.home, "素材", "口播.mp4");
    await mkdir(dirname(own), { recursive: true });
    await writeFile(own, "video");
    const p = await saved([{ id: "ast_own", kind: "video", name: "口播.mp4", path: own, duration: 1_000_000, hasAudio: true } as Asset]);

    await remove(p.id);

    expect(existsSync(own)).toBe(true);
  });

  it("still deletes a project it cannot read", async () => {
    const dir = join(PROJECTS_DIR, "prj_broken");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "project.json"), "{ not json");

    expect((await remove("prj_broken")).status).toBe(200);
    expect(existsSync(dir)).toBe(false);
  });
});
