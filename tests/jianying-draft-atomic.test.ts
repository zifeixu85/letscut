import { vi } from "vitest";
// everything in temp folders of its own: the drafts root, 剪映 counted as closed, and the Trash (moveToTrash uses ~/.Trash)
const env = vi.hoisted(() => {
  const root = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-draft-atomic-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  process.env.AICUT_JIANYING_DRAFTS = `${root}/drafts`;
  process.env.AICUT_JIANYING_RUNNING = "0";
  process.env.HOME = `${root}/user`;
  return { root, drafts: `${root}/drafts`, trash: `${root}/user/.Trash` };
});

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { US, type Asset } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { PRODUCT } from "../src/core/product.ts";
import { createProject } from "../src/core/project.ts";
import { readDraftJson } from "../src/jianying/codec.ts";
import { exportDraft, registerPendingDrafts, SIDE_CAR } from "../src/jianying/draft.ts";

/**
 * 剪映草稿整份写好再放进草稿目录：先写进草稿目录里一个隐藏文件夹，写完
 * 改名进去，再登记 root_meta_info.json；中途退出时草稿目录里什么都不多。更新上次的草稿时，新的写完才把旧的移到废纸篓。
 * 只用测试自己的草稿目录和废纸篓。
 */

const hidden = async () => (await readdir(env.drafts)).filter((n) => n.startsWith("."));
const asset: Asset = { id: "a", kind: "video", name: "a.mp4", path: "/tmp/a.mp4", duration: 2 * US, width: 1280, height: 720, fps: 30, hasAudio: true, role: "footage", tags: [] };
const project = () => applyOps(createProject("原子写", { width: 1280, height: 720, fps: 30 }), [
  { type: "addAssets", assets: [asset] },
  { type: "addClip", trackKind: "video", clip: { id: "c", assetId: "a", start: 0, duration: 2 * US } },
]);
const rootMeta = async () => JSON.parse(await readFile(join(env.drafts, "root_meta_info.json"), "utf8")) as { all_draft_store: Array<{ draft_fold_path: string }> };

beforeAll(async () => {
  await mkdir(env.drafts, { recursive: true });
  await writeFile(join(env.drafts, "root_meta_info.json"), JSON.stringify({ all_draft_store: [], draft_ids: 0, root_path: env.drafts }));
});
afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

/** a draft folder as the app leaves it: the sidecar (with its name and version) and the draft file */
const fakeDraft = async (dir: string, name: string, version: number) => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, SIDE_CAR), JSON.stringify({ projectId: "prj_fake", version, exportedAt: new Date().toISOString(), draftId: `D${version}`, name, project: project() }));
  await writeFile(join(dir, "draft_info.json"), "{}");
};
const versionIn = async (dir: string) => (JSON.parse(await readFile(join(dir, SIDE_CAR), "utf8")) as { version: number }).version;
/** any export into the drafts root: what the last run left is settled first */
const anotherExport = () => exportDraft({ ...project(), id: `prj_${Math.random().toString(36).slice(2, 8)}` }, { draftsRoot: env.drafts, app: join(env.root, "no-app"), name: `别的 ${Math.random().toString(36).slice(2, 6)}`, mode: "new" });
const DEAD = 999999;

describe("更新上次的草稿时，在哪一步退出都不会两头都没有", () => {
  it("退出点 1（新的还在写，旧的没动）：隐藏的半成品删掉，旧草稿原样在", async () => {
    await fakeDraft(join(env.drafts, "退出一"), "退出一", 1);
    await fakeDraft(join(env.drafts, `.aicut-writing-${DEAD}-aaaaaaa1`), "退出一", 2);
    await anotherExport();
    expect(await versionIn(join(env.drafts, "退出一"))).toBe(1);
    expect(existsSync(join(env.drafts, `.aicut-writing-${DEAD}-aaaaaaa1`))).toBe(false);
  });

  it("退出点 2（旧的已改成隐藏名，新的还没放进去）：旧草稿放回原名，半成品删掉，等于什么都没发生", async () => {
    await fakeDraft(join(env.drafts, `.aicut-replaced-${DEAD}-aaaaaaa2`), "退出二", 1);
    await fakeDraft(join(env.drafts, `.aicut-writing-${DEAD}-aaaaaaa3`), "退出二", 2);
    await anotherExport();
    expect(await versionIn(join(env.drafts, "退出二"))).toBe(1);
    expect((await hidden()).filter((n) => n.includes(String(DEAD)))).toEqual([]);
  });

  it("退出点 3（新的已放进去，旧的还在隐藏名下）：旧的按原名移到废纸篓，新的留着", async () => {
    await fakeDraft(join(env.drafts, "退出三"), "退出三", 2);
    await fakeDraft(join(env.drafts, `.aicut-replaced-${DEAD}-aaaaaaa4`), "退出三", 1);
    await anotherExport();
    expect(await versionIn(join(env.drafts, "退出三"))).toBe(2);
    expect(existsSync(join(env.drafts, `.aicut-replaced-${DEAD}-aaaaaaa4`))).toBe(false);
    expect(await versionIn(join(env.trash, "退出三"))).toBe(1);
  });
});

describe("剪映草稿整份写好再放进去", () => {
  it.each([
    ["空名称", ""],
    ["全是非法字符", '/\\:*?"<>|'],
    ["只有空白", "   "],
    ["父目录", ".."],
  ])("%s时用本版产品名作为草稿名", async (label, name) => {
    const draftsRoot = join(env.drafts, label);
    await mkdir(draftsRoot);
    const r = await exportDraft(project(), { draftsRoot, app: join(env.root, "no-app"), name, mode: "new" });
    expect(r.folder).toBe(join(draftsRoot, `${PRODUCT.name}草稿`));
  });

  it("导出完：草稿文件夹完整、登记了，草稿目录里没有留下隐藏的半成品", async () => {
    const p = project();
    const r = await exportDraft(p, { draftsRoot: env.drafts, app: join(env.root, "no-app"), name: "原子写" });
    expect(r.folder).toBe(join(env.drafts, "原子写"));
    for (const f of ["draft_info.json", "draft_meta_info.json", SIDE_CAR, "Timelines/project.json"]) expect(existsSync(join(r.folder, f)), f).toBe(true);
    expect(await hidden()).toEqual([]);
    expect(r.registered).toBe(true);
    expect((await rootMeta()).all_draft_store.map((e) => e.draft_fold_path)).toContain(r.folder);
    // the draft says where it is: its final folder, not the hidden one it was written in
    // (encrypted when this Mac has the 剪映 codec helper: read the way the app reads it)
    expect(((await readDraftJson(join(r.folder, "draft_meta_info.json"))) as { draft_fold_path: string }).draft_fold_path).toBe(r.folder);
  });

  it("上次被关掉留下的隐藏半成品：不登记，下次导出时删掉；这个进程自己正在写的不碰", async () => {
    const dead = join(env.drafts, ".aicut-writing-999999-abcdef12");
    const mine = join(env.drafts, `.aicut-writing-${process.pid}-12345678`);
    for (const d of [dead, mine]) {
      await mkdir(d, { recursive: true });
      await writeFile(join(d, SIDE_CAR), JSON.stringify({ projectId: "x", version: 1, exportedAt: new Date().toISOString(), draftId: "D", project: project() }));
      await writeFile(join(d, "draft_info.json"), "{}");
    }
    expect(await registerPendingDrafts(env.drafts)).toEqual([]);
    await exportDraft(project(), { draftsRoot: env.drafts, app: join(env.root, "no-app"), name: "第二个", mode: "new" });
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(mine)).toBe(true);
    expect((await rootMeta()).all_draft_store.map((e) => e.draft_fold_path).some((f) => f.includes(".aicut-writing"))).toBe(false);
    await rm(mine, { recursive: true, force: true });
  });

  it("更新上次导出的草稿：新的写完才把旧的移到废纸篓，草稿还在原来的名字下", async () => {
    const p = { ...project(), id: "prj_same" };
    const first = await exportDraft(p, { draftsRoot: env.drafts, app: join(env.root, "no-app"), name: "更新" });
    const second = await exportDraft({ ...p, version: p.version + 1 }, { draftsRoot: env.drafts, app: join(env.root, "no-app"), name: "更新" });
    expect(second.updated).toBe(true);
    expect(second.folder).toBe(first.folder);
    expect(JSON.parse(await readFile(join(second.folder, SIDE_CAR), "utf8")).version).toBe(p.version + 1);
    expect(await readdir(env.trash)).toContain("更新");
    expect(await hidden()).toEqual([]);
  });
});
