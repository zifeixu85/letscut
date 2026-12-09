import { vi } from "vitest";
const env = vi.hoisted(() => {
  // the build for other people / the open-source code, picked at run time the way core/edition does
  process.env.AICUT_EDITION = "share";
  process.env.AICUT_JIANYING_RUNNING = "0";
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-edition-codec-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  return { root };
});
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { US } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { codecAvailable, codecKind, EncryptedDraftError, readDraftJson } from "../src/jianying/codec.ts";
import { buildDraftInfo, exportDraft, listDrafts, readDraft, SIDE_CAR } from "../src/jianying/draft.ts";
// @ts-expect-error plain ESM build helper without types
import { shareEdition } from "../scripts/share-edition.mjs";

// Exporting drafts is open source; reading and writing encrypted drafts stays in the commercial
// build. The open build writes plain drafts, never loads the codec bridge, and says what an encrypted draft is.
const LOCKED = "这个草稿已被加密，这个版本打不开。";
let draftsRoot = "";
let app = "";
beforeAll(async () => {
  draftsRoot = join(env.root, "drafts");
  app = join(env.root, "Editor.app");
  await mkdir(draftsRoot, { recursive: true });
  await mkdir(join(app, "Contents"), { recursive: true });
  await writeFile(join(app, "Contents", "Info.plist"), "<plist><dict>\n<key>CFBundleShortVersionString</key>\n<string>11.6.0</string>\n</dict></plist>");
});
afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

const bundle = async (plugins: unknown[]) => {
  const file = join(env.root, `${plugins.length ? "share" : "own"}.mjs`);
  await build({
    entryPoints: ["src/server/index.ts"], outfile: file, bundle: true, platform: "node", format: "esm", target: "node22",
    external: ["bufferutil", "utf-8-validate"], logLevel: "silent", plugins: plugins as never[],
  });
  return readFile(file, "utf8");
};

describe("the open build's server bundle", () => {
  it("carries no draft codec: it says an encrypted draft is one it cannot open (the bridge's own names: private/tests)", async () => {
    const js = await bundle([shareEdition()]);
    // esbuild writes text outside ASCII as \u escapes
    expect(js).toContain(LOCKED.replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`));
  }, 60_000);
});

const project = () => applyOps(createProject("公开版导出", { width: 1080, height: 1920 }), [
  { type: "addClip", trackKind: "text", clip: { id: "t", text: "标题", start: 0, duration: 2 * US } },
  { type: "addClip", trackKind: "caption", clip: { id: "c", text: "一句字幕", start: 0, duration: 2 * US } },
]);

describe("the open build at run time", () => {
  it("has no codec", async () => {
    expect(codecKind).toBe("none");
    expect(await codecAvailable()).toBe(false);
  });

  it("writes a plain draft, the same one as before, and says nothing about it", async () => {
    const p = project();
    const r = await exportDraft(p, { draftsRoot, app, mode: "new" });
    const info = await readFile(join(r.folder, "draft_info.json"), "utf8");
    const meta = await readFile(join(r.folder, "draft_meta_info.json"), "utf8");
    expect(info[0]).toBe("{");
    expect(meta[0]).toBe("{");
    const written = JSON.parse(info) as Record<string, unknown> & { tracks: Array<{ type: string; segments: unknown[] }>; materials: Record<string, unknown[]> };
    const expected = buildDraftInfo(p, r.draftId, r.folder, "11.6.0") as typeof written;
    expect(Object.keys(written).sort()).toEqual(Object.keys(expected).sort());
    expect(written.tracks.map((t) => [t.type, t.segments.length])).toEqual(expected.tracks.map((t) => [t.type, t.segments.length]));
    expect(Object.fromEntries(Object.entries(written.materials).map(([k, v]) => [k, v.length]))).toEqual(Object.fromEntries(Object.entries(expected.materials).map(([k, v]) => [k, v.length])));
    expect(r.notes.join()).not.toMatch(/明文|编解码/);
  });

  it("opens its own plain draft again", async () => {
    const r = await exportDraft(project(), { draftsRoot, app, mode: "new", name: "再打开" });
    const d = await readDraft(r.folder);
    expect(d.tracks.flatMap((t) => t.clips).map((c) => c.text).sort()).toEqual(["一句字幕", "标题"]);
  });

  it("says an encrypted draft is one, in the list and on opening, without crashing", async () => {
    const folder = join(draftsRoot, "加密的");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "draft_info.json"), Buffer.from([0x8f, 0x12, 0x00, 0x41, 0x99, 0x10]));
    await writeFile(join(folder, "draft_meta_info.json"), Buffer.from([0x8f, 0x12, 0x00]));
    await expect(readDraftJson(join(folder, "draft_info.json"))).rejects.toBeInstanceOf(EncryptedDraftError);
    await expect(readDraft(folder)).rejects.toThrow(LOCKED);
    const listed = (await listDrafts(draftsRoot)).find((d) => d.name === "加密的")!;
    expect(listed).toMatchObject({ format: "encrypted", readable: false, unreadable: LOCKED });
  });

  it("opens an encrypted draft it exported itself from its own copy of the project", async () => {
    const r = await exportDraft(project(), { draftsRoot, app, mode: "new", name: "导出后被加密" });
    // the editor opened it and saved it encrypted
    await writeFile(join(r.folder, "draft_info.json"), Buffer.from([0x8f, 0x12, 0x00, 0x41]));
    const listed = (await listDrafts(draftsRoot)).find((d) => d.name === "导出后被加密")!;
    expect(listed).toMatchObject({ format: "encrypted", fromAicut: true, readable: true });
    expect(listed.unreadable).toBeUndefined();
    const d = await readDraft(r.folder);
    expect(d.project?.name).toBe("公开版导出");
    await expect(readFile(join(r.folder, SIDE_CAR), "utf8")).resolves.toContain("公开版导出");
  });
});
