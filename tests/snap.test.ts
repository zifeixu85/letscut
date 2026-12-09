import { describe, expect, it } from "vitest";
import { snapEdge, snapLines, snapMove } from "../src/web/preview/snap.ts";

// Text layers drag like pictures, with snapping and guide lines
describe("snapping a dragged layer", () => {
  const canvas = { width: 720, height: 1280 };
  const lines = snapLines(canvas, [{ x: 100, y: 200, w: 300, h: 100 }]);

  it("offers the canvas edges and centre lines and the other layers' edges and centres", () => {
    expect(lines.x).toEqual([0, 360, 720, 100, 250, 400]);
    expect(lines.y).toEqual([0, 640, 1280, 200, 250, 300]);
  });

  it("puts a box's centre on the canvas centre line when it comes close, and says which line", () => {
    const r = snapMove({ x: 257, y: 900, w: 200, h: 60 }, lines, 6);
    expect(r.dx).toBe(3);
    expect(r.guides.x).toEqual([360]);
    expect(r.dy).toBe(0);
    expect(r.guides.y).toEqual([]);
  });

  it("lines a box's top up with another layer's top", () => {
    const r = snapMove({ x: 500, y: 197, w: 100, h: 40 }, lines, 6);
    expect(r.dy).toBe(3);
    expect(r.guides.y).toEqual([200]);
  });

  it("leaves a box alone when nothing is close", () => {
    expect(snapMove({ x: 500, y: 700, w: 100, h: 40 }, lines, 6)).toEqual({ dx: 0, dy: 0, guides: { x: [], y: [] } });
  });

  it("shows one line where two lines all but coincide (a layer centred on the canvas)", () => {
    const close = snapLines(canvas, [{ x: 210.2, y: 100, w: 300, h: 50 }]);
    const r = snapMove({ x: 257, y: 900, w: 200, h: 60 }, close, 6);
    expect(r.guides.x).toHaveLength(1);
  });

  it("snaps a dragged edge of a text box", () => {
    expect(snapEdge(716, lines.x, 6)).toEqual({ at: 720, guide: 720 });
    expect(snapEdge(600, lines.x, 6)).toEqual({ at: 600, guide: null });
  });
});
