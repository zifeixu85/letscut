import { describe, expect, it } from "vitest";
import { COVER_TRACK, Cover, edgeStrip, isCoverTrack } from "../src/core/cover.ts";
import { US, projectDuration, type Asset, type Project } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";

// 双语成片: a cover over the subtitles burned into the picture, an object on the timeline
const footage: Asset = { id: "a1", kind: "video", name: "1.mp4", path: "/tmp/1.mp4", duration: 60 * US, width: 1080, height: 1920, hasAudio: true, role: "footage", tags: [] };
const base = (): Project => applyOps(createProject("遮挡", { width: 1080, height: 1920 }), [
  { type: "addAssets", assets: [footage] },
  { type: "addClip", trackKind: "video", clip: { id: "v1", assetId: "a1", start: 0, duration: 60 * US } },
]);
const band = { x: 0, y: 0.7, w: 1, h: 0.06, fill: { mode: "solid" as const, color: "#000000" } };

describe("a cover", () => {
  it("covers the whole video by default, on its own track right above the main picture", () => {
    const p = applyOps(base(), [{ type: "addCover", cover: band, id: "c1" }]);
    const t = p.tracks.find(isCoverTrack)!;
    expect(t.id).toBe(COVER_TRACK);
    expect(t.clips[0]).toMatchObject({ id: "c1", start: 0, duration: 60 * US, label: "遮挡", cover: band });
    const i = p.tracks.indexOf(t);
    expect(p.tracks[i + 1]!.kind).toBe("video");
  });

  it("sits under a picture-in-picture added later and under texts and subtitles", () => {
    const p = applyOps(base(), [
      { type: "addCover", cover: band },
      { type: "addClip", trackKind: "overlay", clip: { assetId: "a1", start: 0, duration: 5 * US } },
      { type: "addClip", trackKind: "text", clip: { text: "标题", start: 0, duration: 5 * US } },
    ]);
    const at = (pred: (k: string, id: string) => boolean) => p.tracks.findIndex((t) => pred(t.kind, t.id));
    const cover = at((_, id) => id === COVER_TRACK);
    expect(at((k, id) => k === "overlay" && id !== COVER_TRACK)).toBeLessThan(cover);
    expect(at((k) => k === "text")).toBeLessThan(cover);
  });

  it("goes on a second cover track when two cover the same time", () => {
    const p = applyOps(base(), [{ type: "addCover", cover: band }, { type: "addCover", cover: { ...band, y: 0.1 }, start: 2 * US, duration: 3 * US }]);
    const covers = p.tracks.filter(isCoverTrack);
    expect(covers.map((t) => t.id)).toEqual([`${COVER_TRACK}_2`, COVER_TRACK]);
    expect(covers[0]!.clips[0]).toMatchObject({ start: 2 * US, duration: 3 * US });
  });

  it("never makes the video longer, and needs a video to lie on", () => {
    const p = applyOps(base(), [{ type: "addCover", cover: band, start: 50 * US, duration: 30 * US }]);
    expect(projectDuration(p)).toBe(60 * US);
    expect(() => applyOps(createProject("空"), [{ type: "addCover", cover: band }])).toThrow(/先放上视频/);
  });

  it("keeps covers and other clips apart", () => {
    const p = applyOps(base(), [{ type: "addCover", cover: band, id: "c1" }]);
    expect(() => applyOps(p, [{ type: "addClip", trackKind: "overlay", clip: { start: 0, duration: US, cover: band } }])).toThrow(/addCover/);
    // a picture dropped on the cover track goes on a track of its own
    const q = applyOps(p, [{ type: "addClip", trackId: COVER_TRACK, clip: { id: "pic", assetId: "a1", start: 0, duration: US } }]);
    expect(q.tracks.find((t) => t.id === COVER_TRACK)!.clips.map((c) => c.id)).toEqual(["c1"]);
    expect(() => applyOps(q, [{ type: "moveClip", clipId: "pic", trackId: COVER_TRACK, start: 0 }])).toThrow(/遮挡轨道/);
  });

  it("is moved, resized and refilled with an ordinary clip edit", () => {
    const p = applyOps(base(), [{ type: "addCover", cover: band, id: "c1" }, { type: "updateClip", clipId: "c1", patch: { cover: { ...band, y: 0.72, fill: { mode: "edge", side: "top" } } } }]);
    expect(p.tracks.find(isCoverTrack)!.clips[0]!.cover).toEqual({ ...band, y: 0.72, fill: { mode: "edge", side: "top" } });
  });

  it("stays inside the picture", () => {
    expect(Cover.safeParse({ ...band, y: 0.97 }).success).toBe(false);
    expect(Cover.safeParse({ ...band, fill: { mode: "solid", color: "black" } }).success).toBe(false);
  });

  it("reads its edge colour just outside the side, or just inside at the canvas edge", () => {
    const canvas = { width: 1080, height: 1920 };
    expect(edgeStrip({ x: 0, y: 1344, w: 1080, h: 115 }, "top", canvas)).toEqual({ x: 0, y: 1340, w: 1080, h: 4 });
    expect(edgeStrip({ x: 0, y: 1805, w: 1080, h: 115 }, "bottom", canvas)).toEqual({ x: 0, y: 1916, w: 1080, h: 4 });
  });
});
