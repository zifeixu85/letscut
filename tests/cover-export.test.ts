import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-cover-export-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  return { root };
});
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isCoverTrack, type CoverFill } from "../src/core/cover.ts";
import { US, type Asset, type Project } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { clipGeometry } from "../src/core/visuals/layout.ts";
import { bakeCovers, solidPng } from "../src/jianying/covers.ts";
import { coverFilters } from "../src/server/covers.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";

// The cover is drawn the same in the export, and a 剪映 draft gets it as a picture in the same place
const canvas = { width: 1080, height: 1920 };
const band = { x: 0, y: 0.7, w: 1, h: 0.06 };
let clip = "";

beforeAll(async () => {
  await mkdir(env.root, { recursive: true });
  clip = join(env.root, "red.mp4");
  // a red picture: the colour along any side of a cover on it is red
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0xD02020:s=1080x1920:r=10", "-t", "2", "-c:v", "mpeg4", "-q:v", "2", clip]);
});
afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

const project = (fill: CoverFill): Project => {
  const footage: Asset = { id: "a1", kind: "video", name: "red.mp4", path: clip, duration: 2 * US, width: 1080, height: 1920, hasAudio: false, role: "footage", tags: [] };
  return applyOps(createProject("遮挡", canvas), [
    { type: "addAssets", assets: [footage] },
    { type: "addClip", trackKind: "video", clip: { id: "v1", assetId: "a1", start: 0, duration: 2 * US } },
    { type: "addCover", cover: { ...band, fill }, id: "c1" },
  ]);
};

describe("a cover in the export", () => {
  it("is a filled box while it lasts", () => {
    const { filters, out } = coverFilters({ ...band, fill: { mode: "solid", color: "#112233" } }, 0, "[b1]", { canvas, k: 1, from: 0, to: 2 * US });
    expect(filters).toEqual([`[b1]drawbox=x=0:y=1344:w=1080:h=115:color=0x112233@1:t=fill:enable='between(t,0.000,2.000)'[cv0]`]);
    expect(out).toBe("[cv0]");
  });

  it("takes the average colour of the strip outside its side, at the output size", () => {
    const { filters } = coverFilters({ ...band, fill: { mode: "edge", side: "top" } }, 1, "[b1]", { canvas, k: 0.5, from: US, to: 2 * US });
    expect(filters[1]).toBe("[cvb1]crop=540:2:0:670,format=rgb24,scale=1:1:flags=area,scale=540:58:flags=neighbor,setsar=1[cvf1]");
    expect(filters[2]).toBe("[cva1][cvf1]overlay=0:672:enable='between(t,1.000,2.000)'[cv1]");
  });
});

describe("a blurred cover", () => {
  it("blurs the picture under it with some picture around it, cut back to its place", () => {
    const { filters } = coverFilters({ ...band, fill: { mode: "blur" } }, 2, "[b1]", { canvas, k: 1, from: 0, to: 2 * US });
    // sigma 2.2 % of the short side (23.8 px), 48 px around it, inside the frame
    expect(filters[1]).toBe("[cvb2]crop=1080:211:0:1296,gblur=sigma=23.8,crop=1080:115:0:48,setsar=1[cvf2]");
    expect(filters[2]).toBe("[cva2][cvf2]overlay=0:1344:enable='between(t,0.000,2.000)'[cv2]");
  });

  it("becomes the place's average colour in a 剪映 draft, and says so", async () => {
    const { project: p, notes } = await bakeCovers(project({ mode: "blur" }));
    const a = p.assets.find((x) => x.id === p.tracks.find(isCoverTrack)!.clips[0]!.assetId)!;
    const hex = /cover-([0-9A-F]{6})-/.exec(a.path)![1]!;
    expect(Number.parseInt(hex.slice(0, 2), 16)).toBeGreaterThan(180);
    expect(notes.join()).toMatch(/模糊.*平均色/);
  });
});

describe("a cover in a 剪映 draft", () => {
  it("is a picture of its colour exactly where the cover is", async () => {
    const { project: p, notes } = await bakeCovers(project({ mode: "solid", color: "#112233" }));
    expect(notes).toEqual([]);
    const t = p.tracks.find(isCoverTrack)!;
    const c = t.clips[0]!;
    const a = p.assets.find((x) => x.id === c.assetId)!;
    expect(a).toMatchObject({ kind: "image", width: 1080, height: 115 });
    expect(existsSync(a.path)).toBe(true);
    const box = clipGeometry(canvas, t.kind, c, a).box;
    expect(box.x).toBeCloseTo(0, 0);
    expect(box.y).toBeCloseTo(1344, 0);
    expect(box.w).toBeCloseTo(1080, 0);
    expect(box.h).toBeCloseTo(115, 0);
    expect(c.cover).toBeUndefined();
  });

  it("takes an edge colour from the footage as a fixed colour, and says so", async () => {
    const { project: p, notes } = await bakeCovers(project({ mode: "edge", side: "top" }));
    const a = p.assets.find((x) => x.id === p.tracks.find(isCoverTrack)!.clips[0]!.assetId)!;
    const hex = /cover-([0-9A-F]{6})-/.exec(a.path)![1]!;
    const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(180);
    expect(g).toBeLessThan(70);
    expect(b).toBeLessThan(70);
    expect(notes.join()).toMatch(/取边色.*平均色/);
  });

  it("writes a real PNG", async () => {
    const png = solidPng(3, 2, "#FF0000");
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    const file = join(env.root, "s.png");
    await (await import("node:fs/promises")).writeFile(file, png);
    const raw = join(env.root, "s.rgb");
    await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", raw]);
    expect([...(await readFile(raw))]).toEqual([255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0]);
  });
});
