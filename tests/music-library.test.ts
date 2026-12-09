import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-music-library-${process.pid}`;
  process.env.AICUT_HOME = root;
  return { root };
});
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PRODUCT } from "../src/core/product.ts";
import { LIBRARY_DIR, listLibrary, retryPendingLibrary, saveToLibrary, type LibraryNote } from "../src/server/music/library.ts";

/**
 * 花了积分的 AI 音乐存进「AI 音乐库」失败时（2026-11-13 吞错清单第 3 条）：不再静默，返回一句提醒，
 * 记下来，下次启动或下次存音乐时补存。
 */

const note = (title: string): LibraryNote => ({ title, prompt: "warm piano", model: "suno-v6", seconds: 30, vocals: false, credits: 12, license: { commercial: null }, source: PRODUCT.platform.nameZh, projectId: "prj_t", createdAt: "2026-11-13T01:00:00.000Z" });
const pendingFile = join(env.root, "generated", "music-pending.json");
const song = join(env.root, "downloads", "song.mp3");

beforeEach(async () => {
  await rm(env.root, { recursive: true, force: true });
  await mkdir(join(env.root, "downloads"), { recursive: true });
  await writeFile(song, Buffer.alloc(2000, 7));
});
afterAll(() => rm(env.root, { recursive: true, force: true }));

/** the library folder cannot be made: a plain file sits where it should be */
const breakLibrary = async () => { await rm(LIBRARY_DIR, { recursive: true, force: true }); await mkdir(join(env.root, "generated"), { recursive: true }); await writeFile(LIBRARY_DIR, "not a folder"); };
const fixLibrary = () => rm(LIBRARY_DIR, { force: true });

describe("AI 音乐库：存不进去时", () => {
  it("存得进去时照常，不留待补存的", async () => {
    const r = await saveToLibrary(song, note("第 1 版"), "abc12345");
    expect(r.warning).toBeUndefined();
    expect(existsSync(r.path!)).toBe(true);
    expect((await listLibrary()).map((x) => x.note.title)).toEqual(["第 1 版"]);
  });

  it("存不进去：不抛错，返回一句提醒，记下来", async () => {
    await breakLibrary();
    const r = await saveToLibrary(song, note("第 2 版"), "def67890");
    expect(r.path).toBeUndefined();
    expect(r.warning).toMatch(/已放进这个项目，但没能存进 AI 音乐库.*下次启动时会再存一次/);
    const kept = JSON.parse(readFileSync(pendingFile, "utf8"));
    expect(kept.map((p: { id: string }) => p.id)).toEqual(["def67890"]);
  });

  it("下次补存：存进去了就从待补存里删掉；还是不行就留着；原文件没了就不再补", async () => {
    await breakLibrary();
    await saveToLibrary(song, note("第 2 版"), "def67890");
    expect(await retryPendingLibrary()).toBe(0);
    expect(JSON.parse(readFileSync(pendingFile, "utf8"))).toHaveLength(1);
    await fixLibrary();
    expect(await retryPendingLibrary()).toBe(1);
    expect((await listLibrary()).map((x) => x.note.title)).toEqual(["第 2 版"]);
    expect(JSON.parse(readFileSync(pendingFile, "utf8"))).toEqual([]);

    await breakLibrary();
    await saveToLibrary(join(env.root, "downloads", "gone.mp3"), note("第 3 版"), "ghi00000");
    await fixLibrary();
    expect(await retryPendingLibrary()).toBe(0);
    expect(JSON.parse(readFileSync(pendingFile, "utf8"))).toEqual([]);
  });

  it("下一首存进去时顺手补上之前没存进去的", async () => {
    await breakLibrary();
    await saveToLibrary(song, note("第 4 版"), "jkl11111");
    await fixLibrary();
    await saveToLibrary(song, note("第 5 版"), "mno22222");
    await retryPendingLibrary(); // the one started in the background is the same run
    expect((await listLibrary()).map((x) => x.note.title).sort()).toEqual(["第 4 版", "第 5 版"]);
  });
});
