import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-clip-disabled-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  // no web build: captions go through the ASS path, which needs no browser
  process.env.AICUT_WEB_DIST = `${root}/no-web`;
  return { root };
});
import { readdir, readFile, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { US, projectDuration, type Asset, type Project } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { playable } from "../src/core/playable.ts";
import { createProject } from "../src/core/project.ts";
import { buildDraftInfo, switchedOff } from "../src/jianying/draft.ts";
import { EXPORTS_DIR } from "../src/server/config.ts";
import { FFMPEG, probe } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { renderProject } from "../src/server/render.ts";
import { ProjectStore } from "../src/server/store.ts";
import { skipWithout } from "./local-tools.ts";

// 剪映's 停用片段 (V): a switched-off clip stays in place but is not played, shown or exported
let blue = "", red = "", tone = "";
beforeAll(async () => {
  await mkdir(env.root, { recursive: true });
  blue = join(env.root, "blue.mp4");
  red = join(env.root, "red.png");
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x2040C0:s=320x568:r=10:d=3", "-c:v", "mpeg4", "-q:v", "2", blue]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0xE02020:s=320x568", "-frames:v", "1", red]);
  tone = join(env.root, "tone.m4a");
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "aac", tone]);
});
afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

const project = async (): Promise<Project> => {
  const main = { ...(await probe(blue, "footage")), id: "main", name: "blue.mp4" } as Asset;
  const pic = { ...(await probe(red, "image")), id: "pic", name: "red.png" } as Asset;
  return applyOps(createProject("停用", { width: 320, height: 568 }), [
    { type: "addAssets", assets: [main, pic] },
    { type: "addClip", trackKind: "video", clip: { id: "v", assetId: "main", start: 0, duration: 3 * US } },
    // a red picture over the whole frame
    { type: "addClip", trackKind: "overlay", clip: { id: "o", assetId: "pic", start: 0, duration: 3 * US, transform: { x: 0, y: 0, scale: 3, rotation: 0, opacity: 1 } } },
    { type: "addClip", trackKind: "caption", clip: { id: "c", start: 0, duration: 3 * US, text: "停用的字幕" } },
  ]);
};

/** The colour in the middle of the exported frame at 1.5 s. */
async function middle(file: string): Promise<number[]> {
  const out = join(env.root, `px-${Math.random().toString(36).slice(2)}.rgb`);
  await run(FFMPEG, ["-y", "-v", "error", "-ss", "1.5", "-i", file, "-frames:v", "1", "-vf", "crop=8:8:(iw-8)/2:(ih-8)/2,scale=1:1:flags=area,format=rgb24", "-f", "rawvideo", out]);
  return [...(await readFile(out))];
}

describe("a switched-off clip", () => {
  it("is switched off and back on with one edit each, and one undo brings it back", async () => {
    const store = new ProjectStore(join(env.root, "home", "projects"));
    const p = await store.create("撤销");
    await store.edit(p.id, [{ type: "addClip", trackKind: "text", clip: { id: "t", text: "字", start: 0, duration: US } }], { author: "user", label: "加字" });
    await store.edit(p.id, [{ type: "setClipsDisabled", clipIds: ["t"], disabled: true }], { author: "user", label: "停用片段" });
    expect((await store.get(p.id)).tracks.flatMap((t) => t.clips).find((c) => c.id === "t")!.disabled).toBe(true);
    await store.undo(p.id);
    expect((await store.get(p.id)).tracks.flatMap((t) => t.clips).find((c) => c.id === "t")!.disabled).toBeUndefined();
    await store.edit(p.id, [{ type: "setClipsDisabled", clipIds: ["t"], disabled: true }, { type: "setClipsDisabled", clipIds: ["t"], disabled: false }], { author: "user", label: "停用又启用" });
    expect("disabled" in (await store.get(p.id)).tracks.flatMap((t) => t.clips).find((c) => c.id === "t")!).toBe(false);
  });

  it("is left out of what plays, and the video keeps its length", async () => {
    const p = applyOps(await project(), [{ type: "setClipsDisabled", clipIds: ["o", "c"], disabled: true }]);
    const q = playable(p);
    expect(q.tracks.flatMap((t) => t.clips).map((c) => c.id)).toEqual(["v"]);
    expect(projectDuration(p)).toBe(3 * US);
    // nothing switched off: the very same project
    const all = await project();
    expect(playable(all)).toBe(all);
  });

  it.skipIf(skipWithout("subtitles"))("is not in the export, picture or caption, and is back once switched on", async () => {
    const off = applyOps(await project(), [{ type: "setClipsDisabled", clipIds: ["o", "c"], disabled: true }]);
    const a = await renderProject(off, { quality: "preview", output: join(env.root, "off.mp4") } as never);
    const [r, g, b] = await middle(a.path);
    // the blue under the switched-off red picture shows
    expect(b).toBeGreaterThan(150);
    expect(r).toBeLessThan(90);
    const ass = (await readdir(join(EXPORTS_DIR, off.id))).filter((f) => f.endsWith(".ass"));
    const text = (await Promise.all(ass.map((f) => readFile(join(EXPORTS_DIR, off.id, f), "utf8")))).join("");
    expect(text).not.toContain("停用的字幕");
    const on = applyOps(off, [{ type: "setClipsDisabled", clipIds: ["o", "c"], disabled: false }]);
    const back = await middle((await renderProject(on, { quality: "preview", output: join(env.root, "on.mp4") } as never)).path);
    expect(back[0]).toBeGreaterThan(180);
    expect(back[2]).toBeLessThan(90);
  }, 60_000);

  it("goes into a 剪映 draft switched off (visible: false) when it is a picture or a text", async () => {
    const p = applyOps(await project(), [{ type: "setClipsDisabled", clipIds: ["o", "c"], disabled: true }]);
    const d = buildDraftInfo(p, "D", "/tmp/d", "5.9.0") as { tracks: Array<{ name: string; segments: Array<{ visible: boolean }> }> };
    // 剪映 11.6 writes every picture and text track as "mixed": told apart by name here
    const visible = Object.fromEntries(d.tracks.map((t) => [t.name, t.segments.map((s) => s.visible)]));
    expect(visible).toMatchObject({ 主画面: [true], 画中画: [false], 字幕: [false] });
  });

  it("is left out of a 剪映 draft when it is sound, and the export says so", async () => {
    const voice = { ...(await probe(tone, "voice")), id: "voice", name: "tone.m4a" } as Asset;
    const p = applyOps(await project(), [
      { type: "addAssets", assets: [voice] },
      { type: "addClip", trackKind: "voice", clip: { id: "a", assetId: "voice", start: 0, duration: US } },
      { type: "setClipsDisabled", clipIds: ["a", "o"], disabled: true },
    ]);
    const r = switchedOff(p);
    expect(r.project.tracks.flatMap((t) => t.clips).map((c) => c.id)).not.toContain("a");
    expect(r.project.tracks.flatMap((t) => t.clips).map((c) => c.id)).toContain("o");
    expect(r.notes.join()).toMatch(/停用的声音/);
  });
});

// 转场专题 be5e665: a transition can be switched off on its own; whatever is made from the timeline then cuts plainly
describe("a switched-off transition", () => {
  const cut = async (disabled: boolean): Promise<Project> => {
    const main = { ...(await probe(blue, "footage")), id: "main", name: "blue.mp4" } as Asset;
    return applyOps(createProject("停用转场", { width: 320, height: 568 }), [
      { type: "addAssets", assets: [main] },
      { type: "addClip", trackKind: "video", clip: { id: "a", assetId: "main", start: 0, duration: 1.5 * US } },
      { type: "addClip", trackKind: "video", clip: { id: "b", assetId: "main", start: 1.5 * US, in: 1.5 * US, duration: 1.5 * US } },
      // 闪白: white right on the cut while it plays
      { type: "updateClip", clipId: "a", patch: { transition: { type: "dip-white", duration: US, disabled } } },
    ]);
  };

  it("is taken off what plays, the clips and the other transitions staying as they are", async () => {
    const on = await cut(false);
    expect(playable(on)).toBe(on);
    const off = await cut(true);
    const clips = playable(off).tracks.flatMap((t) => t.clips);
    expect(clips.map((c) => c.id)).toEqual(["a", "b"]);
    expect(clips.find((c) => c.id === "a")).not.toHaveProperty("transition");
    // the project itself keeps it, switched off
    expect(off.tracks.flatMap((t) => t.clips).find((c) => c.id === "a")?.transition).toMatchObject({ type: "dip-white", disabled: true });
    expect(projectDuration(playable(off))).toBe(projectDuration(off));
  });

  it.skipIf(skipWithout("subtitles"))("is not in the export: the cut stays blue, and turns white once it is switched back on", async () => {
    const plain = await middle((await renderProject(await cut(true), { quality: "preview", output: join(env.root, "cut-off.mp4") } as never)).path);
    expect(plain[2]).toBeGreaterThan(150);
    expect(plain[0]).toBeLessThan(90);
    const flash = await middle((await renderProject(await cut(false), { quality: "preview", output: join(env.root, "cut-on.mp4") } as never)).path);
    // near the top of the flash (10 fps): every channel high, where the plain cut has almost no red
    expect(Math.min(...flash)).toBeGreaterThan(160);
  }, 60_000);
});
