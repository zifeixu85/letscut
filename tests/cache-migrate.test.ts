import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keepForProject } from "../src/server/base/project-media.ts";
import { migrateCacheRefs } from "../src/server/cache-migrate.ts";
import { cacheReferences } from "../src/server/cache-refs.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 生成的文件搬出缓存、收进项目自己的目录（server-base.md 10.5）：增强后的声音、对口型视频（花钱的）
 * 以前直接从缓存放进项目，清缓存就会把它们从项目里拿走。
 */

let home: string;
beforeAll(async () => { home = await mkdtemp(join(tmpdir(), "aicut-cache-migrate-")); });
afterAll(() => rm(home, { recursive: true, force: true }));

let n = 0;
const fresh = () => {
  const root = join(home, `h${n++}`);
  const cache = join(root, "cache");
  mkdirSync(cache, { recursive: true });
  return { root, cache, store: new ProjectStore(join(root, "projects")) };
};
const put = (file: string, body: string) => { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, body); return file; };
const asset = (id: string, path: string) => ({ id, kind: "audio" as const, name: `${id}.wav`, path, duration: 1_000_000, hasAudio: true, role: "voice" as const, tags: [] });

describe("keepForProject", () => {
  it("缓存里的文件：放到项目的 media 下、保持在缓存里的位置；同一块盘是硬链接；再要一次给同一个路径", async () => {
    const { cache, store } = fresh();
    const p = await store.create("收进来");
    const src = put(join(cache, "enhanced", "k1", "voice.wav"), "增强后的声音");
    const kept = await keepForProject(src, store.projectDir(p.id), "enhanced", cache);
    expect(kept).toBe(join(store.projectDir(p.id), "media", "enhanced", "k1", "voice.wav"));
    expect(statSync(kept).ino, "硬链接，不多占空间").toBe(statSync(src).ino);
    expect(await keepForProject(src, store.projectDir(p.id), "enhanced", cache)).toBe(kept);
  });

  it("同名的另一个文件编号；已经在项目里的原样；缓存外的放 media/<kind>/", async () => {
    const { root, cache, store } = fresh();
    const p = await store.create("重名");
    const dir = store.projectDir(p.id);
    const a = put(join(cache, "talking", "x.mp4"), "第一段");
    const kept = await keepForProject(a, dir, "talking", cache);
    // the cache file changed meanwhile (made again): the project keeps the first, the new one is numbered
    await rm(a);
    put(a, "重新生成的第二段");
    const again = await keepForProject(a, dir, "talking", cache);
    expect(again).toBe(join(dir, "media", "talking", "x-2.mp4"));
    expect(readFileSync(kept, "utf8")).toBe("第一段");
    expect(await keepForProject(kept, dir, "talking", cache)).toBe(kept);
    const outside = put(join(root, "elsewhere", "y.wav"), "别处");
    expect(await keepForProject(outside, dir, "voice", cache)).toBe(join(dir, "media", "voice", "y.wav"));
  });
});

describe("老项目迁移", () => {
  it("项目和撤销快照里指到缓存的路径都改成项目自己的；内容一样；已经不在的列出来不报错；再跑一次什么都不动", async () => {
    const { cache, store } = fresh();
    const p = await store.create("老项目");
    const talking = put(join(cache, "talking", "s2v-1.mp4"), "花钱做的对口型");
    const enhanced = put(join(cache, "enhanced", "k1", "voice.wav"), "增强后的声音");
    const gone = join(cache, "enhanced", "k2", "gone.wav");
    await store.edit(p.id, [{ type: "addAssets", assets: [asset("ast_t", talking)] }], { author: "user", label: "加对口型" });
    // the ProRes copy for 剪映 (altPath) is made only when exporting there: never made, it is not in the cache either
    const never = join(cache, "enhanced", "k1", "voice.mov");
    await store.edit(p.id, [{ type: "removeAsset", assetId: "ast_t" }, { type: "addAssets", assets: [{ ...asset("ast_e", enhanced), altPath: never }, asset("ast_gone", gone)] }], { author: "user", label: "换成增强的" });
    const other = await store.create("没用缓存");

    const r = await migrateCacheRefs(store, cache);
    expect(r.projects).toBe(1);
    expect(r.moved.map((m) => m.from).sort()).toEqual([enhanced, talking].sort());
    expect(r.missing).toEqual(expect.arrayContaining([
      { projectId: p.id, path: gone, at: expect.stringMatching(/^assets\[\d+\]\.path$/) },
      { projectId: p.id, path: never, at: expect.stringMatching(/\.altPath$/), to: join(store.projectDir(p.id), "media", "enhanced", "k1", "voice.mov") },
    ]));
    expect(r.missing).toHaveLength(2);
    expect(r.failed).toEqual([]);
    expect(r.remaining).toBe(0);

    const media = join(store.projectDir(p.id), "media");
    const now = await store.get(p.id);
    expect(now.assets.find((a) => a.id === "ast_e")!.path).toBe(join(media, "enhanced", "k1", "voice.wav"));
    expect(now.assets.find((a) => a.id === "ast_gone")!.path, "不在了的原样留着").toBe(gone);
    expect(now.assets.find((a) => a.id === "ast_e")!.altPath, "还没生成的剪映副本：以后生成在项目目录里").toBe(join(media, "enhanced", "k1", "voice.mov"));
    expect(readFileSync(join(media, "enhanced", "k1", "voice.wav"), "utf8")).toBe("增强后的声音");
    // the undo snapshot points at the project's own copy too: undo does not bring the cache path back
    await store.undo(p.id);
    expect((await store.get(p.id)).assets.find((a) => a.id === "ast_t")!.path).toBe(join(media, "talking", "s2v-1.mp4"));
    // read again from disk: the same
    const reread = new ProjectStore(join(store.projectDir(p.id), ".."));
    expect((await reread.get(p.id)).assets.find((a) => a.id === "ast_t")!.path).toBe(join(media, "talking", "s2v-1.mp4"));
    expect(existsSync(join(store.projectDir(other.id), "media"))).toBe(false);

    // cleaning the cache now takes nothing out of the project
    await rm(join(cache, "talking"), { recursive: true });
    expect(readFileSync(join(media, "talking", "s2v-1.mp4"), "utf8")).toBe("花钱做的对口型");

    const again = await migrateCacheRefs(store, cache);
    expect(again.moved).toEqual([]);
    expect((await cacheReferences(join(store.projectDir(p.id), ".."), cache)).filter((x) => x.exists)).toEqual([]);
  });
});
