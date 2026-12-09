import { describe, expect, it } from "vitest";
import type { ModelInfo } from "../src/core/generate/models.ts";
import { alternatives, priceOf, recommend, type Need, type Offer, type Records } from "../src/core/generate/recommend.ts";

// part of the account's catalog (ai-platform media catalog, 接入协议 4.4 / 4.4b), as /api/generation/models lists it
const p = (name: string, values: unknown[], def: unknown) => ({ name, values, default: def });
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const R = ["16:9", "9:16", "1:1", "4:3", "3:4"];
const VIDEO: ModelInfo[] = [
  { key: "wan3.0", kind: "video", name: "万相 3.0", modes: ["text", "image"], creditsPerSecond: { "480p": 3.5, "720p": 7, "1080p": 15 },
    params: [p("resolution", ["480p", "720p", "1080p"], "720p"), p("duration", range(2, 30), 5), p("aspect_ratio", ["adaptive", ...R], "adaptive"), p("audio", [true, false], true)] },
  { key: "seedance-2.5", kind: "video", name: "Seedance 2.5", modes: ["text", "image"], creditsPerSecond: { "480p": 15, "720p": 30, "1080p": 70 },
    params: [p("resolution", ["480p", "720p", "1080p"], "720p"), p("duration", range(4, 30), 5), p("aspect_ratio", [...R, "21:9", "adaptive"], "adaptive"), p("audio", [true, false], true)] },
  { key: "seedance-2.0-mini", kind: "video", name: "Seedance 2.0 Mini", modes: ["text", "image"], creditsPerSecond: { "480p": 4.5, "720p": 9 },
    params: [p("resolution", ["480p", "720p"], "720p"), p("duration", range(4, 15), 5), p("aspect_ratio", [...R, "21:9", "adaptive"], "adaptive"), p("audio", [true, false], true)] },
  { key: "kling-o3", kind: "video", name: "可灵 O3", modes: ["text", "image"], creditsPerSecond: { "720p·false": 8, "720p·true": 10, "1080p·false": 10, "1080p·true": 12 },
    params: [p("resolution", ["720p", "1080p"], "720p"), p("audio", [false, true], false), p("duration", range(3, 15), 5), p("aspect_ratio", ["16:9", "9:16", "1:1"], "16:9")] },
  { key: "minimax-h3-max-turbo", kind: "video", name: "MiniMax H3 Max Turbo", modes: ["text", "image"], creditsPerSecond: { "480p": 2.5, "768p": 3.5 },
    params: [p("resolution", ["768p", "480p"], "768p"), p("duration", range(5, 15), 5), p("aspect_ratio", [...R, "21:9"], "16:9")] },
  { key: "veo-3.1-lite", kind: "video", name: "Veo 3.1 Lite", modes: ["text", "image"], creditsPerSecond: { "720p·false": 2.5, "720p·true": 4, "1080p·false": 4, "1080p·true": 7 },
    params: [p("resolution", ["720p", "1080p"], "720p"), p("audio", [true, false], true), p("duration", [4, 6, 8], 4), p("aspect_ratio", ["16:9", "9:16"], "16:9")] },
  { key: "veo-3.1-fast", kind: "video", name: "Veo 3.1 Fast", modes: ["text", "image"], creditsPerSecond: { "720p·false": 7, "720p·true": 9, "1080p·false": 9, "1080p·true": 10 },
    params: [p("resolution", ["720p", "1080p"], "720p"), p("audio", [true, false], true), p("duration", [4, 6, 8], 4), p("aspect_ratio", ["16:9", "9:16"], "16:9")] },
  { key: "studio-x", kind: "video", name: "新模型", params: [p("resolution", ["720p"], "720p"), p("duration", range(5, 10), 5)] },
];
const IMAGE: ModelInfo[] = [
  { key: "evolink-image", kind: "image", name: "GPT Image 2.5 Flare", creditsPerTier: { "1K·medium": 0.66 }, params: [p("resolution", ["1K", "2K", "4K"], "1K"), p("quality", ["low", "medium", "high"], "medium")] },
  { key: "seedream-5-pro", kind: "image", name: "Seedream 5.0 Pro", creditsPerImage: 3.2, params: [p("resolution", ["1K", "1.5K", "2K"], "1K")] },
];
const ALL = [...VIDEO, ...IMAGE];
const portrait = { width: 1080, height: 1920 };
const video = (stage: Need["stage"], params: Need["params"] = { duration: 5 }, more: Partial<Need> = {}): Need => ({ kind: "video", stage, params, ...more });
const advise = (need: Need, records?: Records, models = ALL) => recommend(need, models, { canvas: portrait, purpose: need.kind === "video" ? "seedance-2.5" : "evolink-image", ...(records ? { records } : {}) });
const keys = (list: Offer[]) => list.map((o) => o.model);

describe("recommending a model", () => {
  it("drafts on 万相 3.0 480p, the other drafts cheapest first, each at this item's price", () => {
    const a = advise(video("draft"));
    expect(a.pick).toMatchObject({ model: "wan3.0", tier: "draft", credits: 17.5, params: { resolution: "480p", duration: 5, aspect_ratio: "9:16", audio: false } });
    expect(a.pick!.why).toContain("草稿档");
    // MiniMax Turbo 480p 5 s = 12.5 · Veo Lite 720p silent, 5 s snapped to 6 = 15 · Mini 480p = 22.5
    expect(a.draft.map((o) => [o.model, o.credits])).toEqual([["minimax-h3-max-turbo", 12.5], ["veo-3.1-lite", 15], ["seedance-2.0-mini", 22.5]]);
    expect(a.draft[1]!.notes.join()).toContain("按 6 秒生成");
    expect(a.draft[0]!.tags).toEqual(expect.arrayContaining(["5–15 秒", "不带声音", "快"]));
    expect(a.draft[1]!.tags).toEqual(expect.arrayContaining(["只有 4 / 6 / 8 秒", "有声加价", "境外"]));
    expect(a.pick!.tags).toEqual(expect.arrayContaining(["2–30 秒", "有声不加价"]));
  });

  it("finals on Seedance 2.5 720p, then the others at 720p by price; a model we know nothing about goes with the finals", () => {
    const a = advise(video("final"));
    expect(a.pick).toMatchObject({ model: "seedance-2.5", tier: "final", credits: 150, params: { resolution: "720p" } });
    expect(a.pick!.why).toContain("定稿档");
    expect(a.pick!.tags).toContain("平台默认");
    // 万相 3.0 720p 35 · 可灵 O3 silent 40 · Veo Fast 6 s 42 · the new model (no prices in the table) last
    expect(a.final.map((o) => [o.model, o.credits])).toEqual([["wan3.0", 35], ["kling-o3", 40], ["veo-3.1-fast", 42], ["studio-x", null]]);
    expect(keys(a.draft)).toContain("wan3.0");
  });

  it("never proposes an overseas model when stills of the user's footage go with the item, but still offers it", () => {
    const noWan = ALL.filter((m) => m.key !== "wan3.0" && m.key !== "minimax-h3-max-turbo");
    expect(advise(video("draft"), undefined, noWan).pick!.model).toBe("veo-3.1-lite");
    const a = advise(video("draft", { duration: 5 }, { stills: true, frames: true }), undefined, noWan);
    expect(a.pick!.model).toBe("seedance-2.0-mini");
    expect(a.pick!.why).toContain("默认的模型这个账号没有");
    const veo = a.draft.find((o) => o.model === "veo-3.1-lite")!;
    expect(veo).toMatchObject({ overseas: true, avoid: "用到你的画面时不推荐：画面会出境" });
    // offered after every model that can do it
    expect(keys(a.draft).at(-1)).toBe("veo-3.1-lite");
  });

  it("does not propose a model that is too short, cannot start from a frame or cannot make sound", () => {
    const long = advise(video("draft", { duration: 20 }));
    expect(long.pick!.model).toBe("wan3.0");
    expect(long.draft.find((o) => o.model === "veo-3.1-lite")!.avoid).toBe("最长只能 8 秒");
    expect(long.draft.find((o) => o.model === "seedance-2.0-mini")!.avoid).toBe("最长只能 15 秒");

    const textOnly = ALL.map((m) => (m.key === "wan3.0" ? { ...m, modes: ["text"] } : m));
    const framed = advise(video("draft", { duration: 5 }, { stills: true, frames: true }), undefined, textOnly);
    expect(framed.pick!.model).toBe("minimax-h3-max-turbo");
    expect(framed.pick!.why).toContain("万相 3.0 不行（不能用首尾帧）");

    const sound = advise(video("final", { duration: 5, audio: true }));
    // 可灵 O3 charges for sound: 10 a second
    expect(sound.final.find((o) => o.model === "kling-o3")).toMatchObject({ credits: 50, params: { audio: true } });
    expect(advise(video("draft", { duration: 5, audio: true })).draft.find((o) => o.model === "minimax-h3-max-turbo")!.avoid).toBe("不能带声音");
  });

  it("fits a ratio the model does not have and says so", () => {
    const a = advise(video("draft", { duration: 4, aspect_ratio: "4:3" }));
    expect(a.draft.find((o) => o.model === "veo-3.1-lite")!.notes.join()).toContain("没有 4:3 画幅，按 16:9 生成后再铺满裁切");
  });

  it("pictures: Chinese text goes to Seedream 5.0 Pro, others to the account's default, priced about", () => {
    const text = advise({ kind: "image", stage: "draft", params: {}, text: true });
    expect(text.pick).toMatchObject({ model: "seedream-5-pro", credits: 3.2, approx: true });
    expect(text.pick!.why).toMatch(/^带中文字的图/);
    expect(keys(text.other)).toEqual(["evolink-image"]);
    const plain = advise({ kind: "image", stage: "draft", params: {} });
    expect(plain.pick).toMatchObject({ model: "evolink-image", credits: 0.66, params: { resolution: "1K", quality: "medium", size: "9:16" } });
  });

  it("learns from the user's record: per need when there is one, kept far more often goes first", () => {
    const records: Records = {
      "seedance-2.0-mini": { made: 4, used: 4, tiers: { draft: { made: 4, used: 4, by: { scenery: { made: 3, used: 3 } } } } },
      "wan3.0": { made: 5, used: 1, tiers: { draft: { made: 5, used: 1 } } },
    };
    const a = advise(video("draft", { duration: 5 }, { use: "scenery" }), records);
    expect(a.pick!.model).toBe("seedance-2.0-mini");
    expect(a.pick!.why).toContain("空镜用它做过 3 版，留下 3 版");
    expect(a.pick!.record).toEqual({ made: 3, used: 3, use: "scenery" });
    // the default, kept once in five, goes to the end of the usable ones
    expect(keys(a.draft).indexOf("wan3.0")).toBeGreaterThan(keys(a.draft).indexOf("minimax-h3-max-turbo"));

    const own = advise(video("draft"), { "wan3.0": { made: 5, used: 0, tiers: { draft: { made: 5, used: 0 } } } });
    expect(own.pick!.model).toBe("wan3.0");
    expect(own.pick!.why).toContain("可以换一个试试");
    // two tries are not a record yet
    expect(advise(video("draft"), { "seedance-2.0-mini": { made: 2, used: 2, tiers: { draft: { made: 2, used: 2 } } } }).pick!.model).toBe("wan3.0");
    // drafts kept say nothing about finals: Seedance 2.5 stays the final
    const drafts: Records = { "wan3.0": { made: 8, used: 6, tiers: { draft: { made: 8, used: 6 } } } };
    expect(advise(video("final"), drafts).pick!.model).toBe("seedance-2.5");
    expect(advise(video("final"), drafts).final.find((o) => o.model === "wan3.0")!.record).toBeUndefined();
    expect(advise(video("final"), { "wan3.0": { made: 4, used: 4, tiers: { final: { made: 4, used: 4 } } } }).pick!.model).toBe("wan3.0");
  });

  it("names a cheaper one of the same tier and the other tier's first for the AI", () => {
    expect(alternatives(advise(video("draft"))).map((o) => [o.model, o.tier])).toEqual([["minimax-h3-max-turbo", "draft"], ["seedance-2.5", "final"]]);
    expect(alternatives(advise(video("final"))).map((o) => [o.model, o.tier])).toEqual([["wan3.0", "final"], ["minimax-h3-max-turbo", "draft"]]);
  });

  it("music: one price per request, and what the platform says about it", () => {
    const suno: ModelInfo = { key: "suno-v6", kind: "music", name: "Suno V6", creditsPerCall: 12, outputsPerCall: 2, exactDuration: false, commercial: true, params: [{ name: "duration", values: [], min: 10, max: 360 }] };
    const a = recommend({ kind: "music", stage: "draft", params: {} }, [suno], { canvas: portrait, purpose: "suno-v6" });
    expect(a.pick).toMatchObject({ model: "suno-v6", credits: 12 });
    expect(a.pick!.tags).toEqual(expect.arrayContaining(["一次 2 首", "时长只是参考", "可商用", "平台默认"]));
  });

  it("prices from the platform's table: per second with or without sound, per tier, per picture", () => {
    expect(priceOf(VIDEO[3]!, "video", { resolution: "1080p", audio: true, duration: 4 })).toEqual({ credits: 48 });
    expect(priceOf(VIDEO[0]!, "video", { resolution: "720p", audio: true, duration: 3 })).toEqual({ credits: 21 });
    expect(priceOf(IMAGE[0]!, "image", { resolution: "1K", quality: "medium" })).toEqual({ credits: 0.66, approx: true });
    expect(priceOf(IMAGE[0]!, "image", { resolution: "4K", quality: "high" })).toEqual({ credits: null });
  });
});
