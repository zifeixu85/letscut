import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// 数据放临时目录，不碰默认数据目录
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-motion-shot-test-${process.pid}`;
  return { before };
});

import type { ShotSpec } from "../src/core/storyboard/contract.ts";
import { REPO_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import type { strictReview, writePage } from "../src/server/motion/craft-ai.ts";
import { stopMotionRenderers } from "../src/server/motion/renderer.ts";
import { MOTION_DIR, renderCodeShot, shotReviewOf } from "../src/server/motion/shot.ts";
import { run as exec } from "../src/server/process.ts";
import type { Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";

const home = join(process.env.AICUT_HOME!);
const ELECTRON = join(REPO_ROOT, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const suite = existsSync(ELECTRON) && process.env.AICUT_SKIP_ELECTRON !== "1" ? describe : describe.skip;

afterAll(async () => {
  // 先停下、等渲染进程都退出再删临时 AICUT_HOME：测试超时时它们可能还在启动，删早了会读不到任务文件
  await stopMotionRenderers();
  await rm(home, { recursive: true, force: true });
  if (env.before === undefined) delete process.env.AICUT_HOME;
  else process.env.AICUT_HOME = env.before;
});

const page = (body: string) => `<html><head><style>body{background:var(--bg);color:var(--ink);font-family:var(--font-body)}.t{position:absolute;left:80px;top:220px;font-size:var(--size-title)}</style></head><body><div class="t" id="t">左右随机</div><script>${body}</script></body></html>`;

suite("renderCodeShot（不套模板：写 → 量 → 严格复查 → 改 → 成片）", () => {
  it("页面报错时交回去改；复查提的问题改一轮；渲出成片、加进项目素材；再做同一镜用缓存，做法能沿用", { timeout: 180_000 }, async () => {
    expect(MOTION_DIR.startsWith(home)).toBe(true);
    const store = new ProjectStore(join(home, "projects"));
    const p = await store.create("代码动画测试", { width: 540, height: 960 });
    const services = { store } as unknown as Services;

    const asked: Array<string[] | undefined> = [];
    const writer: typeof writePage = async (_b, o = {}) => {
      asked.push(o.problems);
      // 第一版脚本报错；之后每一版都由 t 算出位置
      if (asked.length === 1) return { html: page(`throw new Error("第一版写错了");`), note: "第一版" };
      return { html: page(`const t0 = document.getElementById("t"); window.render = (t) => { t0.style.transform = "translateX(" + (motion.progress(t, 0, 1.6, "cubic-bezier(0.16, 1, 0.3, 1)") * 120) + "px)"; };`), note: "改好的" };
    };
    const reviews: string[] = [];
    const reviewer: typeof strictReview = async (input) => {
      reviews.push(input.sheet);
      expect(existsSync(input.sheet)).toBe(true);
      expect(input.marks[0]).toMatchObject({ index: 0 });
      // 没看过创作过程：只拿到旁白和必须读懂的东西
      expect(Object.keys(input).sort()).toEqual(["index", "marks", "measured", "mustRead", "narration", "opening", "phone", "sheet", "signal", "total", "usage"].filter((k) => k in input).sort());
      return reviews.length === 1
        ? { sees: "一行字往右移", issues: [{ frame: "#0", where: "左上", what: "字太靠边", fix: "往里收", keep: "字号", type: "layout", severity: "P1" }] }
        : { sees: "「左右随机」四个字从左往右", issues: [] };
    };
    const spec: ShotSpec = {
      projectId: p.id, storyboardId: "sb1", shotId: "s1", index: 1, method: "code", seconds: 2, width: 540, height: 960, fps: 10,
      picture: "一行字从左往右", narration: "左右随机", beats: [{ at: 0.2, words: "左右随机", mustSee: "四个字完整" }], isOpening: true,
    };
    const r = await renderCodeShot(services, spec, undefined, { writer, reviewer, mustRead: [{ text: "左右随机", from: 0, to: 2 }] });

    // 第 1 版：脚本报错（量出来的）+ 复查提 1 条，一起交回去改一次；第 2 版通过
    expect(asked.length).toBe(2);
    expect(asked[1]!.join()).toMatch(/页面报错/);
    expect(asked[1]!.join()).toMatch(/字太靠边/);
    expect(reviews.length).toBe(2);
    expect(r.review!.findings).toEqual([]);
    expect(r.review?.sheet && existsSync(r.review.sheet)).toBe(true);

    const project = await store.get(p.id);
    const asset = project.assets.find((a) => a.id === r.assetId)!;
    expect(asset).toMatchObject({ kind: "video", duration: 2_000_000, width: 540, height: 960 });
    expect(asset.tags).toContain("shot:sb1/s1");
    expect(project.tracks.flatMap((t) => t.clips)).toEqual([]); // 只加素材，不上时间线
    const probe = await exec(FFMPEG, ["-v", "info", "-i", asset.path, "-map", "0:v", "-f", "null", "-"], { check: false });
    expect(Number(/frame=\s*(\d+)/.exec(probe.stderr)?.[1])).toBe(20);

    // 做法能沿用（分镜台按新长度重渲时用）
    const back = await shotReviewOf(asset);
    expect(back?.plan?.html).toContain("window.render");
    expect(back?.plan?.style?.colors.bg).toMatch(/^#/);

    // 同一镜再做一次：用缓存，不再写、不再复查，不重复加素材
    const again = await renderCodeShot(services, spec, undefined, { writer, reviewer, mustRead: [{ text: "左右随机", from: 0, to: 2 }] });
    expect(again.assetId).toBe(r.assetId);
    expect(asked.length).toBe(2);
    expect((await store.get(p.id)).assets.filter((a) => a.id === r.assetId)).toHaveLength(1);
  });
});
