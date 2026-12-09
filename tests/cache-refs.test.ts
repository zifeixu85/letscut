import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cacheReferences } from "../src/server/cache-refs.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 只读检查：哪些项目在用缓存文件夹里的文件。增强后的声音、对口型结果、配音都被直接放进项目，
 * 在它们搬走之前缓存一个都不能清。项目现在的样子和每一步撤销快照都看；什么都不写、不挪。
 */

let home: string;
beforeAll(async () => { home = await mkdtemp(join(tmpdir(), "aicut-cache-refs-")); });
afterAll(() => rm(home, { recursive: true, force: true }));

describe("引用了缓存的项目", () => {
  it("列出项目现在用的、只在撤销记录里用的，按缓存文件夹分；文件不在了也标出来；一个字节都不写", async () => {
    const projects = join(home, "projects");
    const cache = join(home, "cache");
    mkdirSync(join(cache, "enhanced", "k1"), { recursive: true });
    mkdirSync(join(cache, "talking"), { recursive: true });
    const enhanced = join(cache, "enhanced", "k1", "voice.wav");
    const talking = join(cache, "talking", "s2v-1.mp4");
    writeFileSync(enhanced, "x");
    writeFileSync(talking, "x");
    const store = new ProjectStore(projects);
    const p = await store.create("用了缓存");
    const asset = (id: string, path: string) => ({ id, kind: "audio" as const, name: `${id}.wav`, path, duration: 1_000_000, hasAudio: true, role: "voice" as const, tags: [] });
    // an older step used the talking-head result; the project now uses the enhanced voice (and one that is gone)
    await store.edit(p.id, [{ type: "addAssets", assets: [asset("ast_t", talking)] }], { author: "user", label: "加对口型" });
    await store.edit(p.id, [{ type: "removeAsset", assetId: "ast_t" }, { type: "addAssets", assets: [asset("ast_e", enhanced), asset("ast_gone", join(cache, "enhanced", "k2", "gone.wav"))] }], { author: "user", label: "换成增强的" });
    await store.create("没用缓存");
    const before = readdirSync(store.projectDir(p.id)).map((f) => `${f}:${statSync(join(store.projectDir(p.id), f)).mtimeMs}`);

    const refs = await cacheReferences(projects, cache);
    expect(new Set(refs.map((r) => r.projectId))).toEqual(new Set([p.id]));
    const byPath = new Map(refs.map((r) => [r.path, r]));
    expect(byPath.get(enhanced)).toMatchObject({ folder: "enhanced", historyOnly: false, exists: true, projectName: "用了缓存" });
    expect(byPath.get(enhanced)!.at).toMatch(/^assets\[\d+\]\.path$/);
    expect(byPath.get(join(cache, "enhanced", "k2", "gone.wav"))).toMatchObject({ exists: false });
    expect(byPath.get(talking), "撤销能把它拿回来：也算").toMatchObject({ folder: "talking", historyOnly: true });

    expect(readdirSync(store.projectDir(p.id)).map((f) => `${f}:${statSync(join(store.projectDir(p.id), f)).mtimeMs}`), "只读").toEqual(before);
  });
});
