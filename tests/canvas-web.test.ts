import { describe, expect, it } from "vitest";
import { applyCanvasEdit, emptyCanvas, type CanvasItem } from "../src/core/canvas/model.ts";
import { MOVE_BURST_MS, MoveBurst, captionOf, cardsForAssets, kindOfAsset, newId, sizeOfAsset } from "../src/web/canvas/place.ts";

/** 画布界面的纯函数（src/web/canvas/place.ts）：新卡多大、放哪，连着挪并成一步的键 */

const AT = "2026-11-11T10:00:00.000Z";
const asset = (id: string, kind: "video" | "image" | "audio", width?: number, height?: number) => ({ id, kind, width, height, name: `${id}.file` });

describe("新卡的样子", () => {
  it("种类跟着素材走", () => {
    expect(kindOfAsset({ kind: "image" })).toBe("image");
    expect(kindOfAsset({ kind: "audio" })).toBe("audio");
    expect(kindOfAsset({ kind: "video" })).toBe("video");
  });

  it("宽 240，高按比例；不知道比例按 16:9；竖的不高过 360；声音是一条", () => {
    expect(sizeOfAsset(asset("a", "video", 1920, 1080))).toEqual({ w: 240, h: 135 });
    expect(sizeOfAsset(asset("a", "image"))).toEqual({ w: 240, h: 135 });
    expect(sizeOfAsset(asset("a", "video", 1080, 1920))).toEqual({ w: 203, h: 360 });
    expect(sizeOfAsset(asset("a", "audio"))).toEqual({ w: 240, h: 64 });
  });

  it("名字和来路：AI 做的、你上传的；文本卡叫文本", () => {
    const base: CanvasItem = { id: "x", kind: "image", x: 0, y: 0, w: 1, h: 1, from: [], by: "user", at: AT };
    expect(captionOf({ ...base, media: "m" }, "冰.jpg")).toEqual({ name: "冰.jpg", origin: "你上传的" });
    expect(captionOf({ ...base, media: "m", text: "冰块特写" }, "冰.jpg")).toEqual({ name: "冰块特写", origin: "你上传的" });
    expect(captionOf({ ...base, by: "ai" }, undefined)).toEqual({ name: "素材", origin: "AI 做的" });
    expect(captionOf({ ...base, kind: "text", text: "一句话" }, undefined).name).toBe("文本");
  });
});

describe("cardsForAssets：拖进来的素材放成一排", () => {
  it("从落点往右排，隔 48（中间放得下加号）；id 不重", () => {
    const cards = cardsForAssets(emptyCanvas(), [asset("a", "image", 1920, 1080), asset("b", "audio")], { x: 100, y: 50 }, AT);
    expect(cards.map((c) => [c.kind, c.x, c.y, c.media])).toEqual([["image", 100, 50, "a"], ["audio", 388, 50, "b"]]);
    expect(new Set(cards.map((c) => c.id)).size).toBe(2);
  });

  it("六张一排，第七张换行", () => {
    const list = Array.from({ length: 7 }, (_, i) => asset(`m${i}`, "image", 1920, 1080));
    const cards = cardsForAssets(emptyCanvas(), list, { x: 0, y: 0 }, AT);
    expect(cards[6]).toMatchObject({ x: 0, y: 175 });
  });

  it("已经在画布上的素材不放第二张", () => {
    const c = applyCanvasEdit(emptyCanvas(), { put: [{ id: "x", kind: "image", x: 0, y: 0, w: 1, h: 1, media: "a", from: [], by: "user", at: AT }] });
    expect(cardsForAssets(c, [asset("a", "image"), asset("b", "image")], { x: 0, y: 0 }, AT).map((i) => i.media)).toEqual(["b"]);
  });

  it("newId 不和已有的卡、组撞", () => {
    const c = applyCanvasEdit(emptyCanvas(), { put: [{ id: "c_1", kind: "text", x: 0, y: 0, w: 1, h: 1, from: [], by: "user", at: AT }] });
    for (let i = 0; i < 50; i++) expect(newId(c)).not.toBe("c_1");
  });
});

describe("MoveBurst：连着挪的几下一个键", () => {
  it("20 秒内同一个键；停久了、或中间做了别的就换一个", () => {
    let t = 0;
    const b = new MoveBurst(() => t);
    const first = b.next();
    t += 5_000;
    expect(b.next()).toBe(first);
    t += MOVE_BURST_MS + 1;
    const second = b.next();
    expect(second).not.toBe(first);
    b.reset();
    expect(b.next()).not.toBe(second);
    expect(first.startsWith("canvas-move:")).toBe(true);
  });
});
