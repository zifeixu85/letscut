import { vi } from "vitest";
// app data and a 剪映 drafts folder of our own in a temp dir (set before any module reads them)
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-jianying-cloud-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  process.env.AICUT_JIANYING_DRAFTS = `${root}/drafts`;
  return { root, drafts: `${root}/drafts` };
});
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fontLike, listDrafts, readDraft } from "../src/jianying/draft.ts";
import { registerExportRoutes } from "../src/server/exports.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { DATA_ROOT } from "../src/server/config.ts";

// A draft opened from a 剪映 云小组 lives in a hidden .cloud_cache_<n>/ folder and keeps its timeline in
// draft_content.json. It is listed with the others and can be imported; any draft folder can be picked by hand. Nothing
// in a draft folder is ever written. Everything here is a made-up drafts folder, never the real one.

const CLOUD = join(env.drafts, ".cloud_cache_123", "三人对话");
const LOCAL = join(env.drafts, "本地草稿");
const PLACED = join(env.drafts, ".cloud_cache_123", "摆放");
const TEXTS_FIRST = join(env.drafts, ".cloud_cache_123", "文字在前");
let clip: string;

const draft = (path: string) => ({
  canvas_config: { width: 720, height: 1280, ratio: "9:16" }, fps: 30, duration: 2_000_000,
  tracks: [
    { type: "video", segments: [{ material_id: "v1", target_timerange: { start: 0, duration: 2_000_000 }, source_timerange: { start: 0, duration: 2_000_000 }, extra_material_refs: ["tr1", "an1", "an0"] }] },
    { type: "text", segments: [{ material_id: "t1", target_timerange: { start: 0, duration: 1_000_000 }, extra_material_refs: ["fx1"] }] },
    { type: "text", segments: [{ material_id: "tt1", target_timerange: { start: 0, duration: 1_000_000 } }] },
    { type: "sticker", segments: [{ material_id: "s1", target_timerange: { start: 0, duration: 1_000_000 } }] },
  ],
  materials: {
    videos: [{ id: "v1", path, type: "video", duration: 2_000_000, width: 320, height: 240, material_name: "clip.mp4" }],
    texts: [{ id: "t1", type: "subtitle", content: JSON.stringify({ text: "大家好" }) }],
    text_templates: [{ id: "tt1" }], stickers: [{ id: "s1" }], transitions: [{ id: "tr1" }], effects: [{ id: "fx1", type: "text_effect" }],
    material_animations: [{ id: "an1", animations: [{ type: "in" }] }, { id: "an0", animations: [] }],
  },
});

/** every file of a folder with its content hash, to show nothing in it was written */
async function fingerprint(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else out[p] = `${createHash("sha1").update(await readFile(p)).digest("hex")}@${(await stat(p)).mtimeMs}`;
    }
  };
  await walk(dir);
  return out;
}

/** a draft laid out like a real 云小组 one: a cropped band as the main picture on a white canvas, a tilted
 * picture and a cut-out person on top */
const placed = (dir: string) => ({
  canvas_config: { width: 720, height: 1280, ratio: "9:16" }, fps: 30, duration: 2_000_000,
  tracks: [
    { type: "video", segments: [{ material_id: "band", target_timerange: { start: 0, duration: 2_000_000 }, source_timerange: { start: 0, duration: 2_000_000 }, clip: { scale: { x: 1.07, y: 1.07 }, transform: { x: 0, y: 0 }, alpha: 0.5 }, extra_material_refs: ["cw"] }] },
    { type: "video", segments: [{ material_id: "pic", target_timerange: { start: 0, duration: 2_000_000 }, source_timerange: { start: 0, duration: 2_000_000 }, clip: { scale: { x: 0.5, y: 0.5 }, rotation: 354.39, transform: { x: -0.5, y: 0.6 }, flip: { horizontal: true } } }] },
    { type: "video", segments: [{ material_id: "person", target_timerange: { start: 0, duration: 2_000_000 }, source_timerange: { start: 0, duration: 2_000_000 }, clip: { scale: { x: 0.4, y: 0.4 }, transform: { x: 0, y: 0.1 } } }] },
    { type: "text", segments: [{ material_id: "title", target_timerange: { start: 0, duration: 2_000_000 }, clip: { scale: { x: 1, y: 1 }, transform: { x: 0.326, y: 0.76 } } }] },
    { type: "text", segments: [{ material_id: "two", target_timerange: { start: 0, duration: 2_000_000 }, clip: { scale: { x: 0.82, y: 0.82 }, transform: { x: 0.315, y: 0.51 } } }] },
  ],
  materials: {
    videos: [
      { id: "band", path: `${dir}/video/clip.mp4`, type: "video", duration: 2_000_000, width: 320, height: 240, crop: { upper_left_y: 0.25, upper_right_y: 0.25, lower_left_y: 0.75, lower_right_y: 0.75 } },
      { id: "pic", path: `${dir}/video/clip.mp4`, type: "video", duration: 2_000_000, width: 320, height: 240 },
      { id: "person", path: `${dir}/video/person.mp4`, type: "video", duration: 2_000_000, width: 320, height: 240, matting: { flag: 3, path: `${dir}/matting/x` } },
    ],
    canvases: [{ id: "cw", type: "canvas_color", color: "#FFFFFF" }],
    texts: [
      { id: "title", type: "text", font_path: "/x/HYZongYiTiJ.ttf", content: JSON.stringify({ text: "你知道吗", styles: [{ size: 23, fill: { content: { solid: { color: [1, 0.8, 0.2] } } }, strokes: [{ width: 0.08, content: { solid: { color: [0, 0, 0] } } }] }] }) },
      { id: "two", type: "text", font_title: "轻吟体", alignment: 0, line_spacing: 0.8, content: JSON.stringify({ text: "主厨的招牌菜\n都是怎么来的？", styles: [{ size: 14, fill: { content: { solid: { color: [1, 1, 1] } } } }] }) },
    ],
  },
});

/** texts listed before the pictures, a first picture track whose file is gone, and text values past our ranges */
const textsFirst = (dir: string) => {
  const seg = (id: string) => ({ material_id: id, target_timerange: { start: 0, duration: 2_000_000 }, source_timerange: { start: 0, duration: 2_000_000 }, clip: { scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 } } });
  const text = (id: string, extra: Record<string, unknown>) => ({ id, type: "text", content: JSON.stringify({ text: "1", styles: [{ size: 1, fill: { content: { solid: { color: [1, 1, 1] } } } }] }), ...extra });
  return {
    canvas_config: { width: 1920, height: 1080, ratio: "16:9" }, fps: 30, duration: 2_000_000,
    tracks: [
      { type: "video", segments: [seg("gone")] },
      { type: "text", segments: [seg("wide")] },
      { type: "text", segments: [seg("tall")] },
      { type: "video", segments: [seg("main")] },
      { type: "video", segments: [seg("over")] },
    ],
    materials: {
      videos: ["gone", "main", "over"].map((id) => ({ id, path: id === "gone" ? `${dir}/video/gone.mp4` : `${dir}/video/clip.mp4`, type: "video", duration: 2_000_000, width: 320, height: 240, ...(id === "over" ? { matting: { flag: 3 } } : {}) })),
      texts: [text("wide", { letter_spacing: 1.5 }), text("tall", { line_spacing: 2.5 })],
    },
  };
};

let services: Services;
let app: Hono;
const importDraft = async (folder: string) => {
  const r = await app.request("http://127.0.0.1:4719/api/jianying/import", { method: "POST", headers: { "content-type": "application/json", "x-aicut-client": "1" }, body: JSON.stringify({ folder }) });
  return { status: r.status, body: (await r.json()) as { projectId?: string; warnings?: string[]; copied?: number; error?: string } };
};

beforeAll(async () => {
  await mkdir(join(CLOUD, "video"), { recursive: true });
  await mkdir(join(LOCAL, "video"), { recursive: true });
  await mkdir(join(env.drafts, ".cloud_cache_123", "还没下载完"), { recursive: true });
  await mkdir(join(env.root, "不是草稿"), { recursive: true });
  clip = join(CLOUD, "video", "clip.mp4");
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25", "-t", "2", "-an", "-c:v", "mpeg4", "-q:v", "5", clip]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25", "-t", "2", "-an", "-c:v", "mpeg4", "-q:v", "5", join(LOCAL, "video", "clip.mp4")]);
  await writeFile(join(CLOUD, "draft_content.json"), JSON.stringify(draft("##_draftpath_placeholder_ABCD-1234_##/video/clip.mp4")));
  await writeFile(join(CLOUD, "draft_meta_info.json"), JSON.stringify({ draft_name: "三人对话", tm_duration: 2_000_000 }));
  await writeFile(join(CLOUD, "draft_cover.jpg"), "jpg");
  await writeFile(join(CLOUD, ".locked"), "");
  await writeFile(join(LOCAL, "draft_info.json"), JSON.stringify(draft(join(LOCAL, "video", "clip.mp4"))));
  await writeFile(join(LOCAL, "cover.png"), "png");
  await mkdir(join(PLACED, "video"), { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25", "-t", "2", "-an", "-c:v", "mpeg4", "-q:v", "5", join(PLACED, "video", "clip.mp4")]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25", "-t", "2", "-an", "-c:v", "mpeg4", "-q:v", "5", join(PLACED, "video", "person.mp4")]);
  await writeFile(join(PLACED, "draft_content.json"), JSON.stringify(placed("##_draftpath_placeholder_X_##")));
  await mkdir(join(TEXTS_FIRST, "video"), { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25", "-t", "2", "-an", "-c:v", "mpeg4", "-q:v", "5", join(TEXTS_FIRST, "video", "clip.mp4")]);
  await writeFile(join(TEXTS_FIRST, "draft_content.json"), JSON.stringify(textsFirst("##_draftpath_placeholder_Y_##")));
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = new Hono();
  registerExportRoutes(app, services);
});

afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

describe("drafts from a 剪映 云小组", () => {
  it("are listed with the others, marked, with their length and cover", async () => {
    const list = await listDrafts(env.drafts);
    const cloud = list.find((d) => d.folder === CLOUD);
    expect(cloud).toMatchObject({ name: "三人对话", cloud: true, duration: 2_000_000, readable: true, cover: join(CLOUD, "draft_cover.jpg") });
    expect(list.find((d) => d.folder === LOCAL)).toMatchObject({ cloud: false, cover: join(LOCAL, "cover.png") });
    // a cloud folder still downloading (no timeline file yet) is not offered
    expect(list.some((d) => d.name === "还没下载完")).toBe(false);
  });

  it("are read from draft_content.json, their media found in the draft folder", async () => {
    const d = await readDraft(CLOUD);
    expect(d).toMatchObject({ name: "三人对话", width: 720, height: 1280 });
    expect(d.assets.map((a) => a.path)).toEqual([clip]);
    expect(d.tracks.map((t) => t.kind)).toEqual(["video", "caption"]);
    // subtitles wrap by the caption style, so no line keeps a box of its own
    expect(d.tracks[1]!.clips.every((c) => c.style && !("width" in c.style))).toBe(true);
  });

  it("say what does not come over, once, by kind", async () => {
    const { warnings } = await readDraft(CLOUD);
    expect(warnings).toEqual(["剪映里的文字模板 1 个、花字 1 个、贴纸 1 个、转场 1 个、动画 1 个没有带过来"]);
  });
});

describe("opening a draft folder by hand", () => {
  it("says plainly when a folder is not a draft", async () => {
    const r = await importDraft(join(env.root, "不是草稿"));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/不是剪映草稿/);
  });

  it("says to pick one draft when the folder holds several", async () => {
    const r = await importDraft(join(env.drafts, ".cloud_cache_123"));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/\d 份草稿/);
  });

  it("brings a cloud draft's media into the project and leaves every file of the draft as it was", async () => {
    const before = await fingerprint(CLOUD);
    const r = await importDraft(CLOUD);
    expect(r.status).toBe(200);
    expect(r.body.copied).toBe(1);
    const p = await services.store.get(r.body.projectId!);
    const asset = p.assets[0]!;
    expect(asset.path.startsWith(services.store.projectDir(p.id))).toBe(true);
    expect(await readFile(asset.path)).toEqual(await readFile(clip));
    expect(await fingerprint(CLOUD)).toEqual(before);
    expect(existsSync(join(CLOUD, ".locked"))).toBe(true);
  });

  it("leaves a draft in 剪映's own folder pointing at its files, as before", async () => {
    const r = await importDraft(LOCAL);
    expect(r.status).toBe(200);
    expect(r.body.copied ?? 0).toBe(0);
    const p = await services.store.get(r.body.projectId!);
    expect(p.assets[0]!.path).toBe(join(LOCAL, "video", "clip.mp4"));
  });
});

// The draft must look in our editor as it does in 剪映 (sizes, places, crops, canvas, cut-outs)
describe("a draft laid out as in 剪映", () => {
  const canvas = { width: 720, height: 1280 };

  it("keeps each picture's size: 剪映 scales from the picture fitted into the canvas, we from 40 % of its width", async () => {
    const d = await readDraft(PLACED);
    const [main, pic, person] = d.tracks;
    expect(main!.kind).toBe("video");
    expect(pic!.kind).toBe("overlay");
    // 320×240 fitted into 720×1280 is 720 wide; half of that is 360, which is 1.25 × our 288
    expect(pic!.clips[0]!.transform!.scale).toBeCloseTo(1.25, 3);
    expect(person!.clips[0]!.transform!.scale).toBeCloseTo(1, 3);
    // the main picture is fitted like 剪映 does: its scale stays
    expect(main!.clips[0]!.transform!.scale).toBeCloseTo(1.07, 3);
    expect(main!.clips[0]!.transform!.opacity).toBe(0.5);
    // centre: 剪映 counts -1..1 with up positive, we a fraction of the canvas with down positive
    expect(pic!.clips[0]!.transform).toMatchObject({ x: -0.25, y: -0.3 });
    void canvas;
  });

  it("turns a picture the way 剪映 does, the short way round", async () => {
    const { tracks } = await readDraft(PLACED);
    expect(tracks[1]!.clips[0]!.transform!.rotation).toBeCloseTo(-5.61, 2);
  });

  it("crops to the same part of the picture", async () => {
    const m = (await readDraft(PLACED)).tracks[0]!.clips[0]!.mask!;
    expect(m).toMatchObject({ shape: "rect", cx: 0.5, cy: 0.5, border: 0, shadow: 0 });
    // the middle half of a 320×240 frame: 320×120
    expect(m.aspect).toBeCloseTo(320 / 120, 3);
    expect(m.zoom).toBeCloseTo(1, 3);
  });

  it("brings the canvas colour, and says what it cannot show", async () => {
    const d = await readDraft(PLACED);
    expect(d.background).toBe("#FFFFFF");
    expect(d.warnings.join()).toContain("镜像翻转 1 个");
  });

  it("knows which pictures 剪映 cut out", async () => {
    const d = await readDraft(PLACED);
    const person = d.tracks[2]!.clips[0]!;
    expect(d.cutouts).toEqual([person.assetId]);
  });

  it("puts later 剪映 tracks above earlier ones, and the canvas colour on the project", async () => {
    const r = await importDraft(PLACED);
    expect(r.status).toBe(200);

    const p = await services.store.get(r.body.projectId!);
    expect(p.settings.background).toBe("#FFFFFF");
    const overlays = p.tracks.filter((t) => t.kind === "overlay" && t.clips.length);
    // tracks are kept top first: the person (剪映's last track) above the tilted picture
    expect(overlays.map((t) => t.clips[0]!.transform!.scale.toFixed(2))).toEqual(["1.00", "1.25"]);
  });
});

describe("a 剪映 text as ours", () => {
  it("keeps size, colour, stroke and where it stands, in a box as wide as its words", async () => {
    const t = (await readDraft(PLACED)).tracks.find((x) => x.clips[0]?.text === "你知道吗")!.clips[0]!;
    expect(t.style).toMatchObject({ color: "#FFCC33", strokeColor: "#000000", strokeWidth: 4, font: "Noto Sans SC Variable", bold: true, align: "center" });
    // 剪映 draws 4.17 px per size unit on a 720-wide canvas (measured); ours is size × 720 / 1080 px
    expect(t.style!.size! * (720 / 1080)).toBeCloseTo(23 * 4.17, -0.5);
    // four characters at its size, a little room and the stroke, so it stays on one line as in 剪映
    const px = t.style!.size! * (720 / 1080);
    expect(t.style!.width! * 720).toBeGreaterThan(4 * px);
    expect(t.style!.width! * 720).toBeLessThan(4.5 * px);
    // centre 0.326 of the half width to the right; 剪映's y is the centre, ours the bottom edge
    expect(t.transform).toMatchObject({ x: 0.163 });
    expect(t.style!.y).toBeGreaterThan((1 - 0.76) / 2);
    // what it does not have is said, or it would take the subtitle style's
    expect(t.style).toMatchObject({ lineHeight: null, background: null, effect: null, letterSpacing: 0 });
  });

  it("lines up a left-aligned text in its own box, with its line height and its two lines", async () => {
    const t = (await readDraft(PLACED)).tracks.find((x) => x.clips[0]?.text?.startsWith("主厨"))!.clips[0]!;
    expect(t.text).toBe("主厨的招牌菜\n都是怎么来的？");
    expect(t.style).toMatchObject({ align: "left", bold: false, lineHeight: 1.8 });
    // eight characters at the text's size, a little room, as a fraction of 720
    expect(t.style!.width).toBeGreaterThan(0.3);
    expect(t.style!.width).toBeLessThan(0.7);
  });
});

describe("a draft with texts first, a missing picture and values past our ranges", () => {
  it("takes the first picture track that has pictures as the main one", async () => {
    const d = await readDraft(TEXTS_FIRST);
    expect(d.tracks.map((t) => t.kind)).toEqual(["text", "text", "video", "overlay"]);
  });

  it("leaves a video 剪映 cut out in some places only as it is (our cut-out would reach all its clips), and says so", async () => {
    const d = await readDraft(TEXTS_FIRST);
    expect(d.cutouts ?? []).toEqual([]);
    expect(d.warnings.join()).toContain("只在部分片段抠像的视频 1 个的抠像");
  });

  it("keeps text values inside what a project holds, so the import does not fail", async () => {
    const d = await readDraft(TEXTS_FIRST);
    const [wide, tall] = d.tracks.map((t) => t.clips[0]!.style!);
    expect(wide!.letterSpacing).toBe(1);
    expect(tall!.lineHeight).toBe(3);
    expect(wide!.width).toBeGreaterThanOrEqual(0.05);
    const r = await importDraft(TEXTS_FIRST);
    expect(r.status).toBe(200);
  });

  it("puts the pictures below the texts added before them", async () => {
    const r = await importDraft(TEXTS_FIRST);
    const p = await services.store.get(r.body.projectId!);
    const kinds = p.tracks.filter((t) => t.clips.length).map((t) => t.kind);
    expect(kinds).toEqual(["text", "text", "overlay", "video"]);
  });
});

describe("a 剪映 font name", () => {
  it("is matched to the closest font here, 行楷 before 楷", () => {
    expect(fontLike("方正行楷", undefined).font).toBe("Xingkai SC");
    expect(fontLike(undefined, "/x/FZXingKai.ttf").font).toBe("Xingkai SC");
    expect(fontLike("华文楷体", undefined).font).toBe("Kaiti SC");
  });
});
