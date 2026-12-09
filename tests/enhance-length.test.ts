import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { holdToLength } from "../src/server/enhance/index.ts";
import { FFMPEG, FFPROBE } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";

// 2026-11-08: a cut-out came out a frame shorter than the footage it stands for (a variable frame rate source keeps
// its last frame on screen past its time stamp, and the person mask ends with that frame), so a clip using the
// footage to its end no longer fit. The processed copy now holds its last frame to the full length.
let dir = "";
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "aicut-enhance-length-")); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

const seconds = async (file: string) => Number((await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file])).stdout.trim());

describe("a processed copy", () => {
  it("holds the last frame until the end of the range, a little past it rather than short of it", () => {
    const f = holdToLength("[fg]", { offset: 0, duration: 130_823_667 }, 30);
    expect(f).toMatch(/^\[fg\]tpad=stop_mode=clone:stop_duration=\d+(\.\d+)?,trim=duration=([\d.]+),setpts=PTS-STARTPTS\[full\]$/);
    const trimmed = Number(/trim=duration=([\d.]+)/.exec(f)![1]);
    expect(trimmed).toBeGreaterThanOrEqual(130.823667);
    expect(trimmed).toBeLessThan(130.823667 + 3 / 30);
  });

  it("starts from the input itself when nothing else was drawn", () => {
    expect(holdToLength("0:v", { offset: 0, duration: 1_000_000 }, 25)).toMatch(/^\[0:v\]tpad=/);
  });

  it("is as long as the range even when the picture ends early", async () => {
    const out = join(dir, "held.webm");
    // one second of picture standing for one and a half seconds of footage
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-t", "1", "-i", "testsrc=size=160x120:rate=30",
      "-filter_complex", `[0:v]format=yuva420p[fg];${holdToLength("[fg]", { offset: 0, duration: 1_500_000 }, 30)}`, "-map", "[full]",
      "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-deadline", "realtime", "-cpu-used", "8", out]);
    expect(await seconds(out)).toBeGreaterThanOrEqual(1.5);
    expect(await seconds(out)).toBeLessThan(1.6);
  });
});
