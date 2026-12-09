import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../src/server/config.ts";

/**
 * 录屏台的悬浮条窗口（src/desktop/recording-bar.cjs）：开的时候应用自己的窗口让开，关、加载失败、页面崩了都让它们回来；
 * 点 Dock 图标时窗口还藏着、悬浮条已经不在，也叫回来。Electron 换成替身窗口，只看谁显示、谁藏着。
 * 真窗口的样子（透明、置顶、不入镜）要在应用里手验，见 docs/requests/recording.md 补丁 11。
 */
const require = createRequire(import.meta.url);
const file = join(process.env.AICUT_WIRING_ROOT ?? REPO_ROOT, "src/desktop/recording-bar.cjs");

class FakeWindow extends EventEmitter {
  static all: FakeWindow[] = [];
  visible: boolean;
  destroyed = false;
  url = "";
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  readonly webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {} });
  constructor(o: { show?: boolean; width?: number; height?: number; x?: number; y?: number } = {}) {
    super();
    this.visible = o.show ?? true;
    this.bounds = { x: o.x ?? 0, y: o.y ?? 0, width: o.width ?? 0, height: o.height ?? 0 };
    FakeWindow.all.push(this);
  }
  static getAllWindows() { return FakeWindow.all.filter((w) => !w.destroyed); }
  isVisible() { return this.visible; }
  isDestroyed() { return this.destroyed; }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  focus() {}
  close() { if (this.destroyed) return; this.destroyed = true; this.visible = false; this.emit("closed"); }
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  setContentProtection() {}
  getBounds() { return this.bounds; }
  setBounds(b: typeof this.bounds) { this.bounds = b; }
  loadURL(u: string) { this.url = u; return Promise.resolve(); }
}

const screen = {
  getCursorScreenPoint: () => ({ x: 10, y: 10 }),
  getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
  getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
};

function setup() {
  FakeWindow.all = [];
  const logs: string[] = [];
  const { createRecordingBar } = require(file) as { createRecordingBar: (o: unknown) => { open: () => void; close: () => void; fit: (s: unknown) => void; activate: () => boolean; window: () => FakeWindow | null } };
  const bar = createRecordingBar({ BrowserWindow: FakeWindow, screen, preload: "/p.cjs", url: "http://127.0.0.1:1/?wb=record&view=bar", log: (m: string) => logs.push(m) });
  const main = new FakeWindow();
  return { bar, main, logs };
}

describe("录屏台的悬浮条窗口", () => {
  it("开：主窗口让开，悬浮条开在屏幕底部中间；关：主窗口回来", () => {
    const { bar, main } = setup();
    bar.open();
    expect(main.isVisible()).toBe(false);
    const w = bar.window()!;
    expect(w.url).toContain("view=bar");
    expect(w.bounds.y + w.bounds.height).toBeLessThanOrEqual(900);
    bar.close();
    expect(main.isVisible()).toBe(true);
    expect(bar.window()).toBeNull();
  });

  it("页面加载失败：关掉悬浮条，主窗口回来（子框架失败、被拦下的跳转不算）", () => {
    const { bar, main, logs } = setup();
    bar.open();
    const w = bar.window()!;
    w.webContents.emit("did-fail-load", {}, -3, "ERR_ABORTED", "x", true);
    w.webContents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", "x", false);
    expect(main.isVisible()).toBe(false);
    w.webContents.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", "x", true);
    expect(w.isDestroyed()).toBe(true);
    expect(main.isVisible()).toBe(true);
    expect(logs.join("\n")).toContain("ERR_CONNECTION_REFUSED");
  });

  it("页面崩了：关掉悬浮条，主窗口回来", () => {
    const { bar, main } = setup();
    bar.open();
    bar.window()!.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    expect(main.isVisible()).toBe(true);
    expect(bar.window()).toBeNull();
  });

  it("点 Dock 图标：悬浮条在就只把它叫到前面；不在了而主窗口还藏着，就叫回主窗口", () => {
    const { bar, main } = setup();
    expect(bar.activate()).toBe(false);
    bar.open();
    const w = bar.window()!;
    w.hide();
    expect(bar.activate()).toBe(true);
    expect(w.isVisible()).toBe(true);
    expect(main.isVisible()).toBe(false);
    // the bar went away without its closed event coming back (destroyed from outside)
    w.destroyed = true;
    expect(bar.activate()).toBe(true);
    expect(main.isVisible()).toBe(true);
  });

  it("按页面报的大小改窗口：底边中点不动，往上长", () => {
    const { bar } = setup();
    bar.open();
    const w = bar.window()!;
    const before = w.getBounds();
    bar.fit({ width: 900, height: 300 });
    const after = w.getBounds();
    expect(after.y + after.height).toBe(before.y + before.height);
    expect(after.x + after.width / 2).toBe(before.x + before.width / 2);
    expect(after.height).toBe(300);
  });
});
