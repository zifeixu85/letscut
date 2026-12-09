import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { DISK_FULL, diskFullText, ensureRoom, freeBytes, isDiskFull, RESERVE } from "../src/server/base/disk.ts";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { saveUpload } from "../src/server/chat-files.ts";
import { createProject } from "../src/core/project.ts";
import { exportBytes, renderProject } from "../src/server/render.ts";

/**
 * 写大东西之前先看磁盘还剩多少：导出、下载生成结果、对话里收文件、下模型包。不够就先用中文说，
 * 不等写到一半报 ENOSPC；真写到一半满了（FFmpeg 的「No space left on device」也算），任务里说的也是中文。
 * 磁盘满用 AICUT_TEST_FREE_BYTES 顶替（安装版不认）。
 */

let dir: string;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "aicut-disk-space-")); });
afterAll(() => rm(dir, { recursive: true, force: true }));
afterEach(() => { delete process.env.AICUT_TEST_FREE_BYTES; });
const full = (bytes: number) => { process.env.AICUT_TEST_FREE_BYTES = String(bytes); };

describe("剩余空间", () => {
  it("读得出这块磁盘还剩多少（还不存在的文件夹，看它最近的上一级）", async () => {
    expect(await freeBytes(join(dir, "not", "yet"))).toBeGreaterThan(0);
  });

  it("不够就用中文说要多少、还剩多少；够就不说话（还留一点余量）", async () => {
    full(RESERVE + 100 * 1024 * 1024);
    await expect(ensureRoom(dir, 50 * 1024 * 1024, "导出这条视频")).resolves.toBeUndefined();
    const err = await ensureRoom(dir, 3 * 1024 ** 3, "导出这条视频").then(() => null, (e: Error & { code?: string }) => e);
    expect(err?.message).toBe("磁盘空间不够导出这条视频：大约要 3.0 GB，这块磁盘只剩 612 MB。清出一些空间后再试");
    expect(err?.code).toBe("ENOSPC");
  });

  it("认得出磁盘满了：ENOSPC、FFmpeg 自己的说法；别的错不算", () => {
    expect(diskFullText(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }))).toBe(DISK_FULL);
    expect(diskFullText(new Error("ffmpeg 退出码 1: [out#0] Error writing trailer: No space left on device"))).toBe(DISK_FULL);
    expect(isDiskFull(new Error("ffmpeg 退出码 1: Invalid data found"))).toBe(false);
    expect(diskFullText(new Error("网络断了"))).toBeNull();
  });
});

describe("用到的地方", () => {
  it("任务写到一半磁盘满了：任务上说的是中文，不是 ENOSPC 原文", async () => {
    const runner = new TaskRunner();
    runner.define<undefined, void>("fill", { run: async () => { throw Object.assign(new Error("ENOSPC: no space left on device, write '/x/out.mp4'"), { code: "ENOSPC" }); } });
    const t = runner.start("fill", { topic: "t", label: "导出", input: undefined });
    const done = await runner.wait(t.id, 5000);
    expect(done).toMatchObject({ status: "error", message: DISK_FULL });
  });

  it("导出：空间不够时开始前就说，不开始渲染", async () => {
    const p = { ...createProject("导出"), id: "prj_diskfull" };
    p.tracks[0]!.clips.push({ id: "clp_1", assetId: "ast_none", start: 0, duration: 60_000_000, in: 0, speed: 1 } as never);
    full(RESERVE);
    await expect(renderProject(p, { quality: "final", output: join(dir, "out.mp4") })).rejects.toThrow(/磁盘空间不够导出这条视频：大约要/);
    expect(existsSync(join(dir, "out.mp4"))).toBe(false);
  });

  it("估的导出大小：一分钟 1080p 30 帧 在几百 MB 的量级", () => {
    const mb = exportBytes(1920, 1080, 30, 60e6) / 1024 / 1024;
    expect(mb).toBeGreaterThan(200);
    expect(mb).toBeLessThan(1200);
  });

  it("对话里收文件：空间不够就不收，一个字节都不写", async () => {
    const projectDir = join(dir, "proj");
    full(RESERVE);
    const body = new Blob(["x".repeat(4096)]).stream();
    await expect(saveUpload(projectDir, "a.txt", body, 4096)).rejects.toThrow(/磁盘空间不够收下这个文件/);
    expect(existsSync(projectDir) ? readdirSync(projectDir) : []).toEqual([]);
  });
});
