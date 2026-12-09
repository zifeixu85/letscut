import { describe, expect, it } from "vitest";
import { clipWindow, mapTime, reviewChanges } from "../src/core/change-review.ts";
import { swapOps } from "../src/core/change-swap.ts";
import { findClip, projectDuration, US, type Asset, type Project } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";

const media = (id: string, name: string, extra: Partial<Asset> = {}): Asset => ({
  id, kind: "video", name, path: `/tmp/${name}`, duration: 20 * US, width: 1920, height: 1080, fps: 30, hasAudio: false, role: "footage", tags: [], ...extra,
});
const talk = media("a1", "talk.mp4", {
  hasAudio: true,
  words: [
    { start: 4_000_000, end: 5_000_000, text: "大家好" },
    { start: 5_200_000, end: 6_000_000, text: "嗯那个" },
    { start: 6_000_000, end: 6_800_000, text: "就是说" },
    { start: 8_000_000, end: 9_000_000, text: "今天聊剪辑" },
  ],
});
const oldGraphic = media("g1", "数字揭晓.webm", { role: "graphic", duration: 4 * US });
const newGraphic = media("g2", "粒子数字.webm", { role: "graphic", duration: 4 * US });

/** The project before the turn: a recording, a graphic, a 3D title at the bottom right and two caption lines. */
function before(): Project {
  return applyOps(createProject("测试"), [
    { type: "addAssets", assets: [talk, oldGraphic] },
    { type: "addClip", trackKind: "video", clip: { id: "v1", assetId: "a1", start: 0, duration: 20 * US } },
    { type: "addClip", trackKind: "overlay", clip: { id: "g", assetId: "g1", start: 0, duration: 4 * US, label: "数字揭晓" } },
    { type: "addClip", trackKind: "text", clip: { id: "t", start: 13 * US, duration: 4 * US, text: "立体字", transform: { x: 0.3, y: 0.3, scale: 1, rotation: 0, opacity: 1 } } },
    { type: "addClip", trackKind: "caption", clip: { id: "cap1", start: 1 * US, duration: 2 * US, text: "第一句" } },
    { type: "addClip", trackKind: "caption", clip: { id: "cap2", start: 9 * US, duration: 2 * US, text: "第二句" } },
  ]);
}

/** One 自由探索 turn: the graphic replaced, the title moved to the top left, a caption added, 2 s of filler cut. */
function edited(p: Project): Project {
  return applyOps(p, [
    { type: "addAssets", assets: [newGraphic] },
    { type: "removeClips", clipIds: ["g"] },
    { type: "addClip", trackKind: "overlay", clip: { id: "g-new", assetId: "g2", start: 0, duration: 4 * US, label: "粒子数字" } },
    { type: "updateClip", clipId: "t", patch: { transform: { x: -0.3, y: -0.3, scale: 1, rotation: 0, opacity: 1 } } },
    { type: "addClip", trackKind: "caption", clip: { id: "cap3", start: 16 * US, duration: 1_500_000, text: "最后一句" } },
    { type: "cutSource", assetId: "a1", ranges: [{ start: 5_100_000, end: 7_100_000 }] },
  ]);
}

describe("change review: what a turn changed, in words", () => {
  const b = before();
  const a = edited(b);
  const changes = reviewChanges(b, a);

  it("names each place with its time, its track and what happened", () => {
    expect(changes.map((c) => c.summary)).toEqual([
      "00:00–00:04 动态图形：「数字揭晓」换成「粒子数字」",
      "00:05 剪掉 2秒：「嗯那个就是说」",
      "00:11–00:15 文字：「立体字」从右下挪到左上",
      "00:14–00:16 字幕：加了一行「最后一句」",
    ]);
    expect(changes.map((c) => c.kind)).toEqual(["replace", "cut", "move", "add"]);
  });

  it("marks what was there before the turn: its original is kept", () => {
    expect(changes.map((c) => c.original)).toEqual([true, true, true, false]);
    expect(changes.every((c) => c.alone)).toBe(true);
  });

  it("does not count clips that only moved up with a cut", () => {
    // the second caption line rode along with the cut (09:00 → 07:00) and is not a change
    expect(changes.some((c) => c.before.includes("cap2") || c.after.includes("cap2"))).toBe(false);
  });

  it("does not count a voice clip the cut shortened, even by a sliver more", () => {
    const withVoice = applyOps(b, [{ type: "addClip", trackKind: "voice", clip: { id: "vo", start: 4 * US, duration: 3_150_000 } }]);
    const cut = edited(withVoice);
    const trimmed = applyOps(cut, [{ type: "updateClip", clipId: "vo", patch: { duration: 1_100_000 } }]);
    expect(reviewChanges(withVoice, trimmed).some((c) => c.before.includes("vo"))).toBe(false);
  });

  it("follows the recording from one version to the other", () => {
    expect(mapTime(b, a, 13 * US)).toBe(11 * US);
    expect(mapTime(b, a, 6 * US)).toBe(5_100_000);
    expect(mapTime(a, b, 11 * US)).toBe(13 * US);
    expect(mapTime(b, a, 2 * US)).toBe(2 * US);
  });

  it("shows a second either side, no longer than the cap", () => {
    const cut = changes.find((c) => c.kind === "cut")!;
    const w = clipWindow(cut, { before: projectDuration(b), after: projectDuration(a) });
    expect(w.before).toEqual({ start: 4_100_000, end: 8_100_000 });
    expect(w.after).toEqual({ start: 4_100_000, end: 6_100_000 });
  });
});

describe("change review: one place switched back on its own", () => {
  const b = before();
  const a = edited(b);
  const changes = reviewChanges(b, a);
  const pick = (kind: string) => changes.find((c) => c.kind === kind)!;

  it("puts the replaced graphic back and leaves the rest of the turn", () => {
    const s = swapOps(pick("replace"), b, a, a, "original");
    const p = applyOps(a, s.ops);
    expect(findClip(p, "g")?.clip.assetId).toBe("g1");
    expect(findClip(p, "g-new")).toBeNull();
    expect(findClip(p, "t")?.clip.transform?.x).toBe(-0.3);
    expect(projectDuration(p)).toBe(projectDuration(a));
    expect(s.changedLater).toBe(false);
    // and back to the edited version
    const again = applyOps(p, swapOps(pick("replace"), b, a, p, "edited").ops);
    expect(findClip(again, "g-new")?.clip.assetId).toBe("g2");
    expect(findClip(again, "g")).toBeNull();
  });

  it("moves the title back to where it was, at its place after the cut", () => {
    const p = applyOps(a, swapOps(pick("move"), b, a, a, "original").ops);
    const t = findClip(p, "t")!.clip;
    expect(t.transform?.x).toBe(0.3);
    expect(t.start).toBe(11 * US);
  });

  it("puts the cut words back and what follows moves with them", () => {
    const p = applyOps(a, swapOps(pick("cut"), b, a, a, "original").ops);
    expect(projectDuration(p)).toBe(projectDuration(b));
    expect(findClip(p, "t")!.clip.start).toBe(13 * US);
    expect(findClip(p, "g-new")).not.toBeNull();
    // cutting it again
    const again = applyOps(p, swapOps(pick("cut"), b, a, p, "edited").ops);
    expect(projectDuration(again)).toBe(projectDuration(a));
  });

  it("takes an added caption away", () => {
    const p = applyOps(a, swapOps(pick("add"), b, a, a, "original").ops);
    expect(findClip(p, "cap3")).toBeNull();
    expect(findClip(p, "cap2")).not.toBeNull();
  });

  it("says when the place was changed again after the turn", () => {
    const later = applyOps(a, [{ type: "updateClip", clipId: "t", patch: { text: "立体字！" } }]);
    expect(swapOps(pick("move"), b, a, later, "original").changedLater).toBe(true);
    expect(swapOps(pick("replace"), b, a, later, "original").changedLater).toBe(false);
  });
});

describe("change review: captions and settings", () => {
  it("makes a new template and many changed lines one place", () => {
    const b = before();
    const a = applyOps(b, [{ type: "setCaptionTemplate", id: "karaoke" }, { type: "updateClip", clipId: "cap1", patch: { text: "第一句话" } }]);
    const changes = reviewChanges(b, a);
    expect(changes).toHaveLength(1);
    expect(changes[0]!.kind).toBe("captions");
    expect(changes[0]!.summary).toMatch(/字幕：换成「.+」模板，改了 1 行/);
    const back = applyOps(a, swapOps(changes[0]!, b, a, a, "original").ops);
    expect(back.settings.captionTemplate).toBe(b.settings.captionTemplate);
    expect(findClip(back, "cap1")!.clip.text).toBe("第一句");
  });

  it("describes a canvas change and switches it back", () => {
    const b = before();
    const a = applyOps(b, [{ type: "updateSettings", patch: { width: 1080, height: 1920 } }]);
    const [c] = reviewChanges(b, a);
    expect(c!.summary).toBe("画布：16:9 → 9:16");
    const back = applyOps(a, swapOps(c!, b, a, a, "original").ops);
    expect([back.settings.width, back.settings.height]).toEqual([1920, 1080]);
    expect(back.settings.captionStyle.y).toBe(b.settings.captionStyle.y);
  });

  it("describes a zoom on the recording itself", () => {
    const b = before();
    const a = applyOps(b, [
      { type: "splitClip", clipId: "v1", at: 10 * US },
      { type: "updateClip", clipId: "v1", patch: { transform: { x: 0, y: 0, scale: 1.2, rotation: 0, opacity: 1 } } },
    ]);
    const changes = reviewChanges(b, a);
    expect(changes.map((c) => c.summary)).toEqual(["00:00–00:10 主画面：放大到 120%"]);
    const back = applyOps(a, swapOps(changes[0]!, b, a, a, "original").ops);
    expect(findClip(back, "v1")!.clip.transform).toBeUndefined();
  });
});
