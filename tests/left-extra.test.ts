import { beforeEach, describe, expect, it, vi } from "vitest";
// the editor's store reads the page address when it loads
vi.hoisted(() => { Object.assign(globalThis, { location: new URL("http://127.0.0.1:4719/") }); });
import { useEditor } from "../src/web/lib/store.ts";
import { closeLeftExtra, isLeftExtra, useLeftExtra } from "../src/web/preview/leftExtra.ts";

// 转场、包装、数字人 sit behind the ⋯ of the left panel: one comes out as a tab until it is closed.
describe("the tab behind the ⋯", () => {
  const go = (t: Parameters<ReturnType<typeof useEditor.getState>["setLeftTab"]>[0]) => useEditor.getState().setLeftTab(t);
  const extra = () => useLeftExtra.getState().extra;
  const tab = () => useEditor.getState().leftTab;

  beforeEach(() => {
    go("transcript");
    useLeftExtra.setState({ extra: null, plain: "transcript" });
  });

  it("knows which tabs are behind it", () => {
    expect(["transitions", "package", "digital"].every((t) => isLeftExtra(t as never))).toBe(true);
    expect(["transcript", "media", "audio", "captions"].some((t) => isLeftExtra(t as never))).toBe(false);
  });

  it("comes out however it is opened, one at a time", () => {
    go("digital");
    expect(extra()).toBe("digital");
    go("package");
    expect(extra()).toBe("package");
  });

  it("stays in the row while the user works in another tab", () => {
    go("package");
    go("media");
    expect(extra()).toBe("package");
    expect(tab()).toBe("media");
  });

  it("closed, it goes back to the tab the user was in", () => {
    go("media");
    go("digital");
    closeLeftExtra();
    expect(extra()).toBeNull();
    expect(tab()).toBe("media");
  });

  it("closed from another tab, that tab stays", () => {
    go("digital");
    go("captions");
    closeLeftExtra();
    expect(extra()).toBeNull();
    expect(tab()).toBe("captions");
  });
});
