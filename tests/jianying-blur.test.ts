import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-jianying-blur-test-${process.pid}`;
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
import { buildDraftInfo, JY_BACKDROP_BLUR } from "../src/jianying/draft.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { renderProject } from "../src/server/render.ts";
import { BLUR_FILL_GRADE } from "../src/server/visuals/blur-fill.ts";
import { skipWithout } from "./local-tools.ts";

// 剪映 blurs a backdrop with σ = 1000 × canvas_blur.blur pixels; the draft takes the one of its
// four levels that looks like our own export, which blurs by σ ≈ 60 output pixels
const LEVELS = [0.0625, 0.375, 0.75, 1.0];
const [W, H] = [1080, 1920];
let still = "";
let clip = "";

beforeAll(async () => {
  await mkdir(env.root, { recursive: true });
  still = join(env.root, "wide.png");
  clip = join(env.root, "wide.mp4");
  // a busy landscape picture in a portrait canvas: the bars above and below are the blurred fill
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=1", "-frames:v", "1", "-update", "1", still]);
  await run(FFMPEG, ["-y", "-v", "error", "-loop", "1", "-i", still, "-t", "1", "-r", "30", "-c:v", "mpeg4", "-q:v", "1", clip]);
});
afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

const project = (): Project => {
  const a: Asset = { id: "a", kind: "video", name: "wide.mp4", path: clip, duration: US, width: 1920, height: 1080, fps: 30, hasAudio: false, role: "footage", tags: [] };
  return applyOps(createProject("模糊背景", { width: W, height: H }), [
    { type: "addAssets", assets: [a] },
    { type: "addClip", trackKind: "video", clip: { id: "c", assetId: "a", start: 0, duration: US, backdrop: "blur" } },
  ]);
};

/** PSNR (dB) of the top bar of our export against the same picture blurred by σ at full size and graded the same way. */
async function againstSigma(exported: string, sigma: number): Promise<number> {
  const bar = "crop=1080:560:0:0";
  const r = await run(FFMPEG, ["-v", "info", "-ss", "0.5", "-i", exported, "-i", still, "-lavfi",
    `[0:v]${bar},format=yuv420p[a];[1:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},format=yuv420p,gblur=sigma=${sigma},${BLUR_FILL_GRADE},${bar}[b];[a][b]psnr`,
    "-frames:v", "1", "-f", "null", "-"]);
  return Number(/average:([\d.]+)/.exec(r.stderr)![1]);
}

describe("a blurred backdrop in a 剪映 draft", () => {
  it("is written as 剪映's first blur level", () => {
    const d = buildDraftInfo(project(), "D", "/tmp/d", "5.9.0") as { materials: { canvases: Array<{ type: string; blur: number }> } };
    expect(d.materials.canvases).toContainEqual(expect.objectContaining({ type: "canvas_blur", blur: 0.0625 }));
    expect(JY_BACKDROP_BLUR).toBe(0.0625);
  });

  it.skipIf(skipWithout("subtitles"))("is the level that looks like our export", async () => {
    const out = join(env.root, "out.mp4");
    await renderProject(project(), { quality: "final", output: out } as never);
    const scores = await Promise.all(LEVELS.map((v) => againstSigma(out, v * 1000)));
    const best = LEVELS[scores.indexOf(Math.max(...scores))];
    expect(best).toBe(JY_BACKDROP_BLUR);
    // and clearly so: the next level is far off
    const [first, second] = [...scores].sort((x, y) => y - x);
    expect(first! - second!).toBeGreaterThan(6);
  }, 60_000);
});
