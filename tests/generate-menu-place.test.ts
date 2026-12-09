import { afterAll, describe, expect, it } from "vitest";
import { placeIn, visibleBox } from "../src/web/generate/menu-place.ts";

/**
 * 模型下拉往哪边开（画布和生成坞共用一个下拉）：下面放得下就往下；放不下、上面地方更大就往上。
 * 能看见的范围是视口，再被每个会裁切的祖先（滚动的面板、画布的 React Flow 容器）裁一刀。
 */

describe("where the model list opens", () => {
  const view = { top: 0, bottom: 800 };
  it("opens below when it fits there", () => {
    expect(placeIn({ top: 100, bottom: 130 }, view, 340, false)).toEqual({ up: false });
  });
  it("in a panel that may scroll it opens below, as before: the panel scrolls to show it", () => {
    expect(placeIn({ top: 600, bottom: 630 }, view, 340, true)).toEqual({ up: false });
  });
  it("where nothing may scroll (the canvas) it opens above when there is more room there", () => {
    expect(placeIn({ top: 600, bottom: 630 }, view, 340, false)).toEqual({ up: true });
  });
  it("cut to the room on the side it opens, never shorter than 120", () => {
    expect(placeIn({ top: 380, bottom: 410 }, { top: 60, bottom: 520 }, 340, false)).toEqual({ up: true, maxHeight: 312 });
    expect(placeIn({ top: 200, bottom: 230 }, { top: 60, bottom: 520 }, 340, false)).toEqual({ up: false, maxHeight: 282 });
    expect(placeIn({ top: 150, bottom: 180 }, { top: 60, bottom: 260 }, 340, false)).toEqual({ up: true, maxHeight: 120 });
  });
});

describe("what can show it", () => {
  const before = { window: globalThis.window, getComputedStyle: globalThis.getComputedStyle };
  afterAll(() => { Object.assign(globalThis, before); });
  it("is the viewport cut by every ancestor that clips", () => {
    const box = (overflowY: string, top: number, bottom: number, parent: unknown = null) => ({ style: { overflowY }, parentElement: parent, getBoundingClientRect: () => ({ top, bottom }) });
    Object.assign(globalThis, { window: { innerHeight: 900 }, getComputedStyle: (el: { style: unknown }) => el.style });
    const page = box("visible", 0, 2000);
    const flow = box("hidden", 80, 700, page);
    const node = box("visible", 300, 500, flow);
    const button = box("visible", 400, 430, node);
    expect(visibleBox(button as unknown as Element)).toEqual({ top: 80, bottom: 700, scrolls: false });
    const panel = box("auto", 100, 600, page);
    expect(visibleBox(box("visible", 300, 330, panel) as unknown as Element)).toEqual({ top: 100, bottom: 600, scrolls: true });
  });
});
