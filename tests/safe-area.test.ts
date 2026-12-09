import { describe, expect, it } from "vitest";
import { CaptionAdvice } from "../src/server/captions-ai.ts";
import { CAPTION_TEMPLATES } from "../src/core/captions.ts";
import { layoutFindings } from "../src/core/checkup/layout.ts";
import type { Box, TextSample } from "../src/core/checkup/model.ts";
import { captionYFor, keepPlacementSafe, platformZones, raiseCaptions, safeCaptionY, safeTextY, SAFE_CAPTION_Y } from "../src/core/safe-area.ts";
import { TextStyle, type Project } from "../src/core/model.ts";
import { applyOps, type OpInput } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { defaultCaptionY } from "../src/core/visuals/formats.ts";

const tall = { width: 1080, height: 1920 };
const wide = { width: 1920, height: 1080 };
const S = 1_000_000;

/** Where a block of `lines` lines of text lands: `y` is its bottom edge (fraction of the height). */
function drawn(size: { width: number; height: number }, y: number, px: number, lines = 2, key = "c"): TextSample {
  const bottom = y * size.height;
  const rect: Box = [size.width * 0.06, bottom - lines * px * 1.3, size.width * 0.94, bottom];
  return { t: 1, from: "caption", key, text: "一句放在画面里的字幕", rect };
}
const kinds = (p: Project, samples: TextSample[]) => layoutFindings(samples, p.settings).map((f) => f.kind);
const onlyPlatform = (k: string[]) => k.filter((x) => x === "platform" || x === "caption-low");

describe("竖屏新项目按规范放", () => {
  it("a new vertical project's captions sit clear of the platform area, in every template", () => {
    const p = createProject("竖屏", tall);
    expect(p.settings.captionStyle.y).toBe(SAFE_CAPTION_Y["9:16"]);
    for (const tpl of CAPTION_TEMPLATES) {
      const next = applyOps(p, [{ type: "setCaptionTemplate", id: tpl.id }]);
      const style = TextStyle.parse(next.settings.captionStyle);
      expect(onlyPlatform(kinds(next, [drawn(tall, style.y, style.size)])), tpl.id).toEqual([]);
    }
  });

  it("a project that turns vertical later takes the vertical position, unless someone moved the captions", () => {
    const turned = applyOps(createProject("先横后竖"), [{ type: "updateSettings", patch: tall }]);
    expect(turned.settings.captionStyle.y).toBe(captionYFor(tall));
    const back = applyOps(turned, [{ type: "updateSettings", patch: wide }]);
    expect(back.settings.captionStyle.y).toBe(captionYFor(wide));
    const moved = applyOps(createProject("手动"), [{ type: "setCaptionStyle", style: { y: 0.9 } }, { type: "updateSettings", patch: tall }]);
    expect(moved.settings.captionStyle.y).toBe(0.9);
  });

  it("a project made before this keeps its position until its canvas changes", () => {
    const old = applyOps(createProject("旧竖屏", tall), [{ type: "setCaptionStyle", style: { y: 0.82 } }]);
    expect(applyOps(old, [{ type: "updateSettings", patch: { fps: 25 } }]).settings.captionStyle.y).toBe(0.82);
  });

  it("other shapes are left as they were", () => {
    expect(createProject("横屏", wide).settings.captionStyle.y).toBe(0.82);
    expect(createProject("默认").settings.captionStyle.y).toBe(0.82);
  });
});

describe("一份规范", () => {
  it("the size versions read the same numbers", () => {
    expect(defaultCaptionY("9:16", 0.86, "16:9")).toBe(SAFE_CAPTION_Y["9:16"]);
    expect(defaultCaptionY("1:1", 0.82, "16:9")).toBe(SAFE_CAPTION_Y["1:1"]);
    expect(defaultCaptionY("16:9", 0.7, "16:9")).toBe(0.7);
  });

  it("the safe position is above the bottom area with room to spare", () => {
    const bottom = platformZones(tall).find((z) => z.name === "底部文案区")!;
    expect(SAFE_CAPTION_Y["9:16"]! * tall.height).toBeLessThan(bottom.box[1]);
  });
});

describe("AI 给的位置", () => {
  it("a position inside the platform area comes back to the safe one", () => {
    expect(safeCaptionY(tall, 0.9)).toBe(SAFE_CAPTION_Y["9:16"]);
    expect(safeCaptionY(tall, 0.7)).toBe(0.7);
    expect(safeCaptionY(tall, 0.05)).toBeGreaterThan(0.07);
    expect(safeCaptionY(wide, 0.92)).toBe(0.92);
    const advice = CaptionAdvice.parse({ picks: [{ id: "classic", reason: "稳" }], position: 0.85, positionReason: "避开手", burnedInSubtitles: false, keywords: true });
    const y = safeCaptionY(tall, advice.position);
    expect(onlyPlatform(kinds(createProject("竖屏", tall), [drawn(tall, y, 64)]))).toEqual([]);
  });

  const p = applyOps(createProject("竖屏", tall), [
    { type: "addClip", trackKind: "caption", clip: { id: "c1", start: 0, duration: S, text: "一句" } },
    { type: "addClip", trackKind: "text", clip: { id: "t1", start: 0, duration: S, text: "标题" } },
    { type: "addClip", trackKind: "text", clip: { id: "t2", start: 2 * S, duration: S, text: "标题", transform: { x: 0, y: 0.1, scale: 1, rotation: 0, opacity: 1 } } },
  ]);

  it("caption style, new text and moved text put by the AI land in the safe area, and it says so", () => {
    const ops = [
      { type: "setCaptionStyle", style: { y: 0.9 } },
      { type: "addClip", trackKind: "text", clip: { start: 3 * S, duration: S, text: "新", style: { y: 0.95 } } },
      { type: "updateClip", clipId: "t1", patch: { style: { y: 0.93 } } },
      { type: "updateClip", clipId: "t2", patch: { transform: { y: 0.5 } } },
    ] as OpInput[];
    const r = keepPlacementSafe(p, ops);
    expect(r.moved).toHaveLength(4);
    const next = applyOps(p, r.ops);
    expect(next.settings.captionStyle.y).toBe(SAFE_CAPTION_Y["9:16"]);
    const texts = next.tracks.filter((t) => t.kind === "text").flatMap((t) => t.clips);
    for (const c of texts) expect((c.style?.y ?? 0.45) + (c.transform?.y ?? 0)).toBeLessThanOrEqual(SAFE_CAPTION_Y["9:16"]! + 1e-9);
  });

  it("positions already safe, other ops and other shapes pass untouched", () => {
    const safe = [{ type: "setCaptionStyle", style: { y: 0.7, size: 80 } }, { type: "updateClip", clipId: "c1", patch: { text: "改字" } }] as OpInput[];
    expect(keepPlacementSafe(p, safe)).toEqual({ ops: safe, moved: [] });
    const w = createProject("横屏", wide);
    const low = [{ type: "setCaptionStyle", style: { y: 0.93 } }] as OpInput[];
    expect(keepPlacementSafe(w, low)).toEqual({ ops: low, moved: [] });
  });

  it("a malformed op from the AI is left for the store to refuse", () => {
    const bad = [{ type: "setCaptionStyle" }, { type: "addClip", trackKind: "text" }, { type: "updateClip", clipId: "t1" }, { type: "updateSettings" }] as unknown as OpInput[];
    expect(keepPlacementSafe(p, bad)).toEqual({ ops: bad, moved: [] });
  });

  it("a batch that turns the canvas vertical counts as vertical", () => {
    const w = createProject("横屏", wide);
    const ops = [{ type: "updateSettings", patch: tall }, { type: "setCaptionStyle", style: { y: 0.9 } }] as OpInput[];
    expect(applyOps(w, keepPlacementSafe(w, ops).ops).settings.captionStyle.y).toBe(SAFE_CAPTION_Y["9:16"]);
  });

  it("text pushed into the right-hand buttons is brought back", () => {
    const ops = [{ type: "updateClip", clipId: "t1", patch: { transform: { x: 0.4, y: 0 } } }] as OpInput[];
    const r = keepPlacementSafe(p, ops);
    expect(r.moved).toHaveLength(1);
    const c = applyOps(p, r.ops).tracks.flatMap((t) => t.clips).find((x) => x.id === "t1")!;
    expect(c.transform!.x).toBeLessThan(0.4);
  });

  it("the safe limits for text keep it off the status bar too", () => {
    expect(safeTextY(tall, 0.02)).toBeGreaterThan(0.07);
    expect(safeTextY(tall, 0.5)).toBe(0.5);
  });
});

describe("抬高字幕", () => {
  it("moves the captions and the lines that have their own position, in one step", () => {
    const p = applyOps(createProject("旧竖屏", tall), [
      { type: "setCaptionStyle", style: { y: 0.82 } },
      { type: "addClip", trackKind: "caption", clip: { id: "a", start: 0, duration: S, text: "一" } },
      { type: "addClip", trackKind: "caption", clip: { id: "b", start: S, duration: S, text: "二", style: { y: 0.9 } } },
      { type: "addClip", trackKind: "caption", clip: { id: "c", start: 2 * S, duration: S, text: "三", transform: { x: 0, y: 0.05, scale: 1, rotation: 0, opacity: 1 } } },
      { type: "addClip", trackKind: "caption", clip: { id: "d", start: 3 * S, duration: S, text: "四", style: { y: 0.5 } } },
    ]);
    const next = applyOps(p, raiseCaptions(p));
    const y = SAFE_CAPTION_Y["9:16"];
    expect(next.settings.captionStyle.y).toBe(y);
    const by = new Map(next.tracks.flatMap((t) => t.clips).map((c) => [c.id, c]));
    expect(by.get("b")!.style!.y).toBe(y);
    expect(by.get("c")!.transform!.y).toBe(0);
    expect(by.get("d")!.style!.y).toBe(0.5);
  });
});
