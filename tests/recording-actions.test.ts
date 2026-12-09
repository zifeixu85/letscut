import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { actionFrame, checkSpans, mergeSpans, PageAction, sortActions } from "../src/core/recording/actions.ts";
import { pageTarget } from "../src/server/recording/recorder.ts";
import "../src/server/recording/tools.ts";
import { toolCatalog } from "../src/server/tools.ts";

let dir = "";
let page = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "aicut-rec-actions-"));
  page = join(dir, "讲稿 v1.html");
  await writeFile(page, "<!doctype html><title>x</title>");
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe("录网页的脚本", () => {
  it("动作按时间排，同一时刻保留原来的先后", () => {
    const a = sortActions([{ kind: "next", at: 2 }, { kind: "go", at: 1, page: 3 }, { kind: "prev", at: 1 }]);
    expect(a.map((x) => x.kind)).toEqual(["go", "prev", "next"]);
  });

  it("落在两帧之间的动作算到后一帧，正好在帧上的就是那一帧", () => {
    expect(actionFrame(1, 30)).toBe(30);
    expect(actionFrame(1.01, 30)).toBe(31);
    expect(actionFrame(0.1, 30)).toBe(3);
  });

  it("脚本只认几种动作，页码从 1 数", () => {
    expect(PageAction.safeParse({ kind: "go", at: 1, page: 0 }).success).toBe(false);
    expect(PageAction.safeParse({ kind: "eval", at: 1, js: "alert(1)" }).success).toBe(false);
    expect(PageAction.safeParse({ kind: "key", at: 1, key: "ArrowRight" }).success).toBe(true);
  });

  it("交回来的分段要首尾相接、总数对", () => {
    expect(checkSpans([{ kind: "frames", from: 0, to: 10 }, { kind: "hold", from: 10, to: 30 }], 30)).toBeNull();
    expect(checkSpans([{ kind: "frames", from: 0, to: 10 }, { kind: "hold", from: 11, to: 30 }], 30)).toContain("不连续");
    expect(checkSpans([{ kind: "frames", from: 0, to: 10 }], 30)).toContain("应为 30");
  });

  it("相邻的逐帧段并成一段，定格段各自留着", () => {
    expect(mergeSpans([{ kind: "frames", from: 0, to: 5 }, { kind: "frames", from: 5, to: 9 }, { kind: "hold", from: 9, to: 20 }, { kind: "hold", from: 20, to: 30 }]))
      .toEqual([{ kind: "frames", from: 0, to: 9 }, { kind: "hold", from: 9, to: 20 }, { kind: "hold", from: 20, to: 30 }]);
  });
});

describe("要录的页面", () => {
  it("本机路径和 file:// 网址都行；网址里的 ?参数 和 #页码 带上；页面只能读自己所在的文件夹", () => {
    expect(pageTarget(page)).toEqual({ url: pathToFileURL(page).href, root: dir });
    const t = pageTarget(`${pathToFileURL(page).href}?audience#/2`);
    expect(t.url).toBe(`${pathToFileURL(page).href}?audience#/2`);
    expect(t.root).toBe(dir);
  });

  it("网址原样用；相对路径、不存在的文件直接说清楚", () => {
    expect(pageTarget("https://example.com/deck#/3")).toEqual({ url: "https://example.com/deck#/3" });
    expect(() => pageTarget("deck.html")).toThrow("完整路径");
    expect(() => pageTarget(join(dir, "没有.html"))).toThrow("找不到");
  });
});

describe("AI 对话里的工具", () => {
  it("读结构和照脚本录两个工具都在，录制要给项目、网址、时长和动作", () => {
    const tools = toolCatalog();
    const rec = tools.find((t) => t.name === "record_page");
    expect(tools.some((t) => t.name === "read_web_deck")).toBe(true);
    expect(tools.some((t) => t.name === "plan_deck_flips")).toBe(true);
    expect(rec?.inputSchema.required).toEqual(expect.arrayContaining(["projectId", "url", "seconds", "actions"]));
  });
});

describe("时间线上的讲话", () => {
  it("按时间线时间取句子：剪掉的不在，静音的轨不算，几段按时间排", async () => {
    const { spokenOnTimeline } = await import("../src/core/recording/spoken.ts");
    const S = 1_000_000;
    const words = [
      { start: 0, end: 0.5 * S, text: "大家好。" },
      { start: 1 * S, end: 1.5 * S, text: "这一句剪掉了。" },
      { start: 2 * S, end: 2.5 * S, text: "我们开始。" },
    ];
    const clip = (id: string, start: number, inP: number, duration: number) => ({ id, assetId: "a1", start, in: inP, duration, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 });
    const p = {
      assets: [{ id: "a1", words }],
      tracks: [
        { kind: "voice", muted: false, clips: [clip("c1", 0, 0, 0.9 * S), clip("c2", 1 * S, 2 * S, 1 * S)] },
        { kind: "voice", muted: true, clips: [clip("c3", 10 * S, 0, 3 * S)] },
      ],
    } as never;
    expect(spokenOnTimeline(p)).toEqual([{ start: 0, end: 0.5, text: "大家好。" }, { start: 1, end: 1.5, text: "我们开始。" }]);
  });
});

describe("讲话切成短句", () => {
  it("句末标点、停顿超过 0.35 秒、或者长过 6 秒都断开", async () => {
    const { shortLines } = await import("../src/core/recording/spoken.ts");
    const S = 1_000_000;
    const w = (a: number, b: number, text: string) => ({ start: a * S, end: b * S, text });
    const lines = shortLines([w(0, 1, "今天"), w(1, 2, "讲交付。"), w(2.1, 3, "先说"), w(3.6, 4, "定义"), ...Array.from({ length: 8 }, (_, i) => w(4 + i, 5 + i, "字"))]);
    expect(lines.map((l) => l.text)).toEqual(["今天讲交付。", "先说", "定义字字字字字", "字字字"]);
  });
});
