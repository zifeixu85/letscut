import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-cover-suggest-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  return { root };
});
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { suggestCoverForVideo } from "../src/server/cover-suggest.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";

// S3 多语言台 2026-11-12: a default cover over the subtitles burned into a video, which the user then adjusts.
// Made-up videos (the client's footage stays out of the repository): letters are short white bars that change every
// second; a progress bar and a title stay put.
const W = 360, H = 640, SECONDS = 8;
const letters = (y: number, outline: boolean) => Array.from({ length: SECONDS }, (_, k) => Array.from({ length: 10 }, (_, j) => {
  const x = 60 + ((j * 23 + k * 37) % 240);
  const on = `enable='between(t,${k},${k + 0.99})'`;
  return [...(outline ? [`drawbox=x=${x - 2}:y=${y - 2}:w=8:h=22:color=black@1:t=fill:${on}`] : []), `drawbox=x=${x}:y=${y}:w=4:h=18:color=white@1:t=fill:${on}`].join(",");
}).join(",")).join(",");
const still = [
  "drawbox=x=0:y=400:w=220:h=20:color=0xF2D23C@1:t=fill", "drawbox=x=220:y=400:w=140:h=20:color=0x8A8A8A@1:t=fill",
  ...Array.from({ length: 8 }, (_, j) => `drawbox=x=${40 + j * 30}:y=20:w=5:h=24:color=white@1:t=fill`),
].join(",");

let plain = "", busy = "";
beforeAll(async () => {
  await mkdir(env.root, { recursive: true });
  plain = join(env.root, "band.mp4");
  busy = join(env.root, "over-picture.mp4");
  // subtitles on a black band under a progress bar, a moving picture above and below
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=black:s=${W}x${H}:r=5:d=${SECONDS}`, "-f", "lavfi", "-i", `testsrc2=s=${W}x200:r=5:d=${SECONDS}`,
    "-filter_complex", `[0:v][1:v]overlay=0:150[a];[1:v]scale=${W}:120[b];[a][b]overlay=0:510,${still},${letters(450, false)}`, "-c:v", "mpeg4", "-q:v", "2", plain]);
  // outlined subtitles right on a moving picture
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `testsrc2=s=${W}x${H}:r=5:d=${SECONDS}`, "-vf", `${still},${letters(450, true)}`, "-c:v", "mpeg4", "-q:v", "2", busy]);
});
afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

describe("a suggested cover", () => {
  it("lies over the changing letters with a little room, not over the bar or the title, and is black on a black band", async () => {
    const s = (await suggestCoverForVideo(plain))!;
    expect(s).not.toBeNull();
    const top = s.cover.y * H;
    const bottom = (s.cover.y + s.cover.h) * H;
    expect(top).toBeLessThanOrEqual(450);
    expect(top).toBeGreaterThan(420);
    expect(bottom).toBeGreaterThanOrEqual(468);
    expect(bottom).toBeLessThan(500);
    expect(s.cover).toMatchObject({ x: 0, w: 1 });
    expect(s.fill).toEqual({ mode: "solid", color: "#000000" });
  });

  it("blurs letters that sit right on a moving picture", async () => {
    const s = (await suggestCoverForVideo(busy))!;
    expect(s.cover.y * H).toBeLessThanOrEqual(452);
    expect((s.cover.y + s.cover.h) * H).toBeGreaterThanOrEqual(466);
    expect(s.fill).toEqual({ mode: "blur" });
  });
});
