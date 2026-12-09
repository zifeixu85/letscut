import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-backdrop-dim-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  process.env.AICUT_WEB_DIST = `${root}/no-web`;
  return { root };
});
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { US, type Asset, type Project } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { BACKDROP_DIM_DEFAULT, backdropCssGrade, backdropDim, backdropDimOps, blurFillSizes } from "../src/core/visuals/backdrop.ts";
import { projectForFormat } from "../src/core/visuals/formats.ts";
import { backdropNotes } from "../src/jianying/draft.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { renderProject } from "../src/server/render.ts";
import { BLUR_FILL_GRADE, blurFillGrade } from "../src/server/visuals/blur-fill.ts";
import { skipWithout } from "./local-tools.ts";

// 背景压暗 on a blurred fill, for a client's 「黑色调」 landscape versions
const [W, H] = [360, 640];
let clip = "";
beforeAll(async () => {
  await mkdir(env.root, { recursive: true });
  const still = join(env.root, "wide.png");
  clip = join(env.root, "wide.mp4");
  // a bright, busy landscape picture in a portrait canvas: the bars above and below are the fill
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=1", "-frames:v", "1", "-update", "1", still]);
  await run(FFMPEG, ["-y", "-v", "error", "-loop", "1", "-i", still, "-t", "1", "-r", "30", "-c:v", "mpeg4", "-q:v", "2", clip]);
});
afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

const project = (dim?: number): Project => {
  const a: Asset = { id: "a", kind: "video", name: "wide.mp4", path: clip, duration: US, width: 640, height: 360, fps: 30, hasAudio: false, role: "footage", tags: [] };
  return applyOps(createProject("压暗", { width: W, height: H }), [
    { type: "addAssets", assets: [a] },
    { type: "addClip", trackKind: "video", clip: { id: "c", assetId: "a", start: 0, duration: US, backdrop: "blur", ...(dim === undefined ? {} : { backdropDim: dim }) } },
  ]);
};

/** Mean luma above black (Y − 16) of the top bar of an export, where only the fill shows. */
async function barLuma(p: Project, name: string): Promise<number> {
  const out = join(env.root, `${name}.mp4`);
  await renderProject(p, { quality: "final", output: out } as never);
  const r = await run(FFMPEG, ["-v", "info", "-ss", "0.5", "-i", out, "-frames:v", "1", "-vf", "crop=360:200:0:0,signalstats,metadata=print:key=lavfi.signalstats.YAVG", "-f", "null", "-"]);
  return Number(/YAVG=([\d.]+)/.exec(r.stderr)![1]) - 16;
}

describe("背景压暗 by default", () => {
  it("is the fill's look from before: the same CSS and the same export filter", () => {
    expect(backdropDim({})).toBe(BACKDROP_DIM_DEFAULT);
    expect(backdropCssGrade({})).toBe("saturate(1.15) brightness(0.88)");
    // the filter the export used before 背景压暗 existed (2026-11-07), character for character
    const before = "lutyuv=y=round(minval+(val-minval)*0.88):u=round((maxval+minval)/2+(val-(maxval+minval)/2)*1.012):v=round((maxval+minval)/2+(val-(maxval+minval)/2)*1.012)";
    expect(BLUR_FILL_GRADE).toBe(before);
    expect(blurFillGrade(1 - backdropDim(project().tracks.find((t) => t.kind === "video")!.clips[0]!))).toBe(before);
  });

  it("is stored as no value, so older projects are unchanged", () => {
    const p = applyOps(project(0.5), backdropDimOps(project(0.5), BACKDROP_DIM_DEFAULT));
    expect(p.tracks.flatMap((t) => t.clips).find((c) => c.id === "c")).not.toHaveProperty("backdropDim");
    expect(backdropDimOps(project(), BACKDROP_DIM_DEFAULT)).toEqual([]);
  });
});

describe("背景压暗 set", () => {
  it("is one updateClip per main picture, the same edit the controls and the AI make", () => {
    expect(backdropDimOps(project(), 0.7)).toEqual([{ type: "updateClip", clipId: "c", patch: { backdropDim: 0.7 } }]);
    expect(backdropDimOps(project(0.7), 0.7)).toEqual([]);
    expect(backdropDimOps(project(), 3)).toEqual([{ type: "updateClip", clipId: "c", patch: { backdropDim: 1 } }]);
  });

  it.skipIf(skipWithout("subtitles"))("darkens the fill in the export, measured on its pixels", async () => {
    const [none, standard, black] = await Promise.all([barLuma(project(0), "none"), barLuma(project(), "default"), barLuma(project(0.7), "black")]);
    expect(none).toBeGreaterThan(40);
    // the default is the old 0.88; 0.7 leaves 30 % of the light
    expect(standard / none).toBeCloseTo(0.88, 1);
    expect(black / none).toBeGreaterThan(0.24);
    expect(black / none).toBeLessThan(0.36);
  }, 60_000);

  it("goes with the clip into a size version that fills with blur", () => {
    const tall: Asset = { id: "t", kind: "video", name: "tall.mp4", path: clip, duration: US, width: 1080, height: 1920, fps: 30, hasAudio: false, role: "footage", tags: [] };
    const p = applyOps(createProject("竖屏", { width: 1080, height: 1920 }), [
      { type: "addAssets", assets: [tall] },
      { type: "addClip", trackKind: "video", clip: { id: "v", assetId: "t", start: 0, duration: US } },
      { type: "updateSettings", patch: { formats: [{ id: "16:9", fit: "blur" }] } },
    ]);
    const wide = projectForFormat(applyOps(p, backdropDimOps(p, 0.7)), "16:9");
    expect(wide.tracks.find((t) => t.kind === "video")!.clips[0]).toMatchObject({ backdrop: "blur", backdropDim: 0.7 });
    // the inspector shows the slider for it, saying which size has the fill
    expect(blurFillSizes(p, "v")).toEqual(["16:9"]);
    expect(blurFillSizes(project(), "c")).toEqual(["9:16"]);
  });

  it("is said in the notes of a 剪映 draft, which cannot darken its blur", () => {
    expect(backdropNotes(project())).toEqual([]);
    expect(backdropNotes(project(0.05))).toEqual([]);
    expect(backdropNotes(project(0.7)).join()).toMatch(/不能压暗.*1 段.*70%/);
  });
});
