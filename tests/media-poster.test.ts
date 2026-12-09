import { vi } from "vitest";
// the app's data (and its cache) in a temp dir, set before any module reads it
const temp = vi.hoisted(() => {
  const root = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-media-poster-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  return { root };
});
// real FFmpeg, counted; told to, it fails once or writes nothing once (an encoder that exits 0 without output)
const ffmpeg = vi.hoisted(() => ({ posters: [] as string[], fail: 0, empty: 0 }));
vi.mock("../src/server/process.ts", async (original) => {
  const real = await original<typeof import("../src/server/process.ts")>();
  return {
    ...real,
    run: async (cmd: string, args: string[], opts?: Parameters<typeof real.run>[2]) => {
      const out = args.at(-1) ?? "";
      if (out.includes("/cache/") && out.endsWith(".jpg")) {
        ffmpeg.posters.push(out);
        if (ffmpeg.fail > 0) { ffmpeg.fail--; throw new Error("ffmpeg 退出码 1: 坏了一次"); }
        if (ffmpeg.empty > 0) { ffmpeg.empty--; return { code: 0, stdout: "", stderr: "" }; }
      }
      return real.run(cmd, args, opts);
    },
  };
});

import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FFMPEG, poster, probe } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";

/**
 * 卡片的缩略图（/media/:pid/:aid/poster.jpg，画布 E 步起每张卡都用）：
 * - jpg 图片以前一张都出不来：命令带着 `-ss 0`，jpg 一帧都解不出来，FFmpeg 却退出码 0、不写文件，接着改名报 ENOENT；
 * - 几个素材指向同一个文件、同时要缩略图：只生成一次，个个都拿到同一张；
 * - 失败了不留着：下一次请求重新生成；FFmpeg 什么都没写的时候说清楚，不报改名失败。
 */

const media = join(temp.root, "media");
const file = (name: string) => join(media, name);

beforeAll(async () => {
  mkdirSync(media, { recursive: true });
  const src = ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=25:duration=2"];
  await run(FFMPEG, [...src, "-frames:v", "1", file("still.jpg")]);
  await run(FFMPEG, [...src, "-frames:v", "1", file("still.png")]);
  await run(FFMPEG, [...src, "-pix_fmt", "yuv420p", file("clip.mp4")]);
  await run(FFMPEG, [...src, "-frames:v", "1", file("retry.jpg")]);
  await run(FFMPEG, [...src, "-frames:v", "1", file("empty.png")]);
});
afterAll(() => rmSync(temp.root, { recursive: true, force: true }));

const isJpeg = (path: string): boolean => {
  const head = readFileSync(path).subarray(0, 3);
  return statSync(path).size > 1000 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
};

describe("素材缩略图", { timeout: 30_000 }, () => {
  for (const name of ["still.jpg", "still.png", "clip.mp4"]) {
    it(`${name}：6 个素材指向它、同时要缩略图，只生成一次，6 个都拿到同一张图`, async () => {
      const assets = await Promise.all(Array.from({ length: 6 }, () => probe(file(name), "footage")));
      const before = ffmpeg.posters.length;
      const got = await Promise.all(assets.map((a) => poster(a)));
      expect(new Set(got).size).toBe(1);
      expect(isJpeg(got[0]!), "是一张 jpg").toBe(true);
      expect(ffmpeg.posters.length - before, "FFmpeg 只跑了一次").toBe(1);
      // asked again: from the cache, nothing generated
      expect(await poster(assets[0]!)).toBe(got[0]);
      expect(ffmpeg.posters.length - before).toBe(1);
    });
  }

  it("失败了不留着：同时等着的都拿到这次的错，下一次请求重新生成，成了", async () => {
    const assets = await Promise.all(Array.from({ length: 3 }, () => probe(file("retry.jpg"), "footage")));
    ffmpeg.fail = 1;
    const first = await Promise.allSettled(assets.map((a) => poster(a)));
    expect(first.map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
    const again = await poster(assets[0]!);
    expect(isJpeg(again)).toBe(true);
  });

  it("FFmpeg 退出码 0 却什么都没写：说清楚是缩略图没生成出来（不是改名失败），下次重新生成", async () => {
    const asset = await probe(file("empty.png"), "footage");
    ffmpeg.empty = 1;
    await expect(poster(asset)).rejects.toThrow(/没生成出来/);
    expect(isJpeg(await poster(asset))).toBe(true);
  });
});
