import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-render-seam-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  process.env.AICUT_WEB_DIST = `${root}/no-web`;
  return { root };
});
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { US, type Asset } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { renderProject } from "../src/server/render.ts";
import { skipWithout } from "./local-tools.ts";

/**
 * A cut in speech joins two sounds that were never next to each other: the export fades both sides of the seam
 * (src/core/seams.ts), so the waveform goes through silence there instead of jumping. A steady tone makes the
 * jump easy to see: with the fades its level dips to near nothing at the seam, without them it does not.
 */
let src = "";
beforeAll(async () => {
  await mkdir(env.root, { recursive: true });
  src = join(env.root, "tone.mp4");
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "2", "-c:v", "mpeg4", "-q:v", "4", "-c:a", "aac", "-shortest", src]);
});
afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

async function levels(file: string): Promise<Float32Array> {
  const pcm = join(env.root, "out.f32");
  await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", pcm]);
  const buf = await readFile(pcm);
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}
const rms = (x: Float32Array, from: number, n: number) => Math.sqrt(x.subarray(from, from + n).reduce((s, v) => s + v * v, 0) / n);

describe("export: seam fades", () => {
  it.skipIf(skipWithout("subtitles"))("dips the sound to near silence at a cut instead of jumping", async () => {
    const a: Asset = { id: "a", kind: "video", name: "tone.mp4", path: src, duration: 2 * US, width: 320, height: 180, fps: 15, hasAudio: true, role: "footage", tags: [] };
    const p = applyOps(createProject("接缝", { width: 320, height: 180, fps: 15 }), [
      { type: "addAssets", assets: [a] },
      { type: "addClip", trackKind: "video", clip: { id: "c", assetId: "a", start: 0, duration: 2 * US } },
      // cut where the tone is mid-swing on both sides
      { type: "cutSource", assetId: "a", ranges: [{ start: 501_300, end: 1_000_000 }] },
    ]);
    const out = join(env.root, "seam.mp4");
    await renderProject(p, { quality: "preview", output: out });
    const x = await levels(out);
    const steady = rms(x, Math.round(0.2 * 48_000), 4_800);
    // the quietest 2 ms around the seam (allowing for the encoder's own delay)
    let low = Infinity;
    for (let i = Math.round(0.46 * 48_000); i < Math.round(0.56 * 48_000); i += 24) low = Math.min(low, rms(x, i, 96));
    expect(steady).toBeGreaterThan(0.05);
    expect(low / steady).toBeLessThan(0.2);
  }, 60_000);
});
