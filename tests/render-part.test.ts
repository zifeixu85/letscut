import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-render-part-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  process.env.AICUT_WEB_DIST = `${root}/no-web`;
  return { root };
});
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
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
 * 渲染先写隐藏的临时名，写完再改名：导出目录里不会有一个看着像导完、其实只有半截的
 * 成片；上次被关掉的进程留下的半截文件，下次往同一个目录渲染时删掉，这个进程自己正在写的不碰。
 */

let clip = "";
beforeAll(async () => {
  await mkdir(env.root, { recursive: true });
  clip = join(env.root, "src.mp4");
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-t", "1", "-c:v", "mpeg4", "-q:v", "4", clip]);
});
afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

describe("渲染的半截文件", () => {
  it.skipIf(skipWithout("subtitles"))("写完才出现最终的名字；死掉的进程留下的半截文件被删，自己进程的留着", async () => {
    const out = join(env.root, "out");
    await mkdir(out, { recursive: true });
    const stale = join(out, ".成片-v1.part-999999-abcdef.mp4");
    const mine = join(out, `.别的-v1.part-${process.pid}-abcdef.mp4`);
    await writeFile(stale, "half");
    await writeFile(mine, "still writing");
    const a: Asset = { id: "a", kind: "video", name: "src.mp4", path: clip, duration: US, width: 320, height: 180, fps: 15, hasAudio: false, role: "footage", tags: [] };
    const p = applyOps(createProject("半截", { width: 320, height: 180, fps: 15 }), [
      { type: "addAssets", assets: [a] },
      { type: "addClip", trackKind: "video", clip: { id: "c", assetId: "a", start: 0, duration: US } },
    ]);
    const target = join(out, "成片-v2.mp4");
    const r = await renderProject(p, { quality: "preview", output: target });
    expect(r.path).toBe(target);
    expect(existsSync(target)).toBe(true);
    const left = await readdir(out);
    expect(left.filter((f) => f.includes(".part-")), "只剩自己进程的那个").toEqual([`.别的-v1.part-${process.pid}-abcdef.mp4`]);
  });

  it("渲染失败时不留下半截文件，也没有最终的名字", async () => {
    const out = join(env.root, "fail");
    await mkdir(out, { recursive: true });
    const a: Asset = { id: "a", kind: "video", name: "missing.mp4", path: join(env.root, "missing.mp4"), duration: US, width: 320, height: 180, fps: 15, hasAudio: false, role: "footage", tags: [] };
    const p = applyOps(createProject("失败", { width: 320, height: 180, fps: 15 }), [
      { type: "addAssets", assets: [a] },
      { type: "addClip", trackKind: "video", clip: { id: "c", assetId: "a", start: 0, duration: US } },
    ]);
    await expect(renderProject(p, { quality: "preview", output: join(out, "成片-v1.mp4") })).rejects.toThrow();
    expect(await readdir(out)).toEqual([]);
  });
});
