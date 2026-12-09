import { describe, expect, it } from "vitest";
import { vi } from "vitest";

// AI 调用换成假的：按顺序回答，记下提示词
const calls = vi.hoisted(() => ({ prompts: [] as string[], schemas: [] as unknown[], answers: [] as unknown[] }));
vi.mock("../src/server/structured.ts", () => ({
  runStructured: async (prompt: string, schema: unknown) => {
    calls.prompts.push(prompt);
    calls.schemas.push(schema);
    const a = calls.answers.shift();
    if (a instanceof Error) throw a;
    return a;
  },
}));
import { z } from "zod";
import { READ_RATE } from "../src/core/storyboard/model.ts";
import { proposeVibeDirections, writeVibeScript, type VibeDirection } from "../src/server/motion/film-ai.ts";
import { writeVibeOutline, writeVibePart, type OutlinePart } from "../src/server/motion/film-parts.ts";

// 分镜的分段长片：写大纲、写一段

const reset = (answers: unknown[]) => { calls.prompts = []; calls.schemas = []; calls.answers = answers; };
/** the fields of the answer a call asked for */
const fields = (i: number): string[] => Object.keys((calls.schemas[i] as z.ZodObject).shape);
const d = { name: "早餐店先验证什么", oneLine: "先试卖再开店", protagonist: "一张菜单", firstTwoSeconds: "问先试什么", beats: "案例 → 五步 → 用法", aspect: "16:9", look: "", music: { bpm: 96, root: "C", scale: "major", progression: [1, 6, 4, 5], palette: "warm", seed: 11 }, mood: "轻快", why: "" } as unknown as VibeDirection;
const one = { core: "把拿不准的变成待验证的假设", takeaway: "先写下最拿不准的一件事", example: "一家假设的早餐店" };
const part = (title: string, seconds: number): OutlinePart => ({ title, goal: `讲清${title}`, seconds, bridge: `菜单走到${title}`, takeaway: `${title}要先验证` });
const OUTLINE = [part("开头", 30), part("需求", 50), part("解决方案", 50), part("商业模式", 50), part("用起来", 40)];
const shot = (narration: string, line = narration.slice(0, 6)) => ({ role: "铺垫", lines: [line], narration, picture: "菜单在柜台上", beats: [{ action: "推近", line: "", new: "菜单" }], energy: 0.5, flair: false, hook: "" });
/** 念一遍：全顺 */
const smooth = (n: number) => ({ shots: Array.from({ length: n }, (_, i) => ({ index: i + 1, smooth: true, problem: "", why: "", narration: "", lines: [] })) });

describe("写大纲", () => {
  it("asks for 3–8 parts adding up to the film, the hook first and the takeaway last, one protagonist; the user's own wishes first", async () => {
    reset([{ parts: [{ title: "开头", goal: "早餐店先试什么", seconds: 30, bridge: "菜单落在柜台", takeaway: "先别装修" }, ...["需求", "方案", "模式"].map((t) => ({ title: t, goal: `讲${t}`, seconds: 60, bridge: "", takeaway: "" }))] }]);
    const out = await writeVibeOutline("一堂五步法", one, d, { seconds: 240, userBrief: "不配音，只要字幕" });
    const p = calls.prompts[0]!;
    expect(p).toContain("约 4 分钟（约 240 秒）的长片");
    expect(p).toContain("分 3–8 段");
    expect(p).toContain("第一段：开头的案例或现象，和全片要回答的问题");
    expect(p).toContain("最后一段：全片的落点");
    expect(p).toContain("同一个主角、同一个世界贯穿全片");
    expect(p.indexOf("不配音，只要字幕")).toBeLessThan(p.indexOf("分 3–8 段"));
    expect(out.map((x) => x.title)).toEqual(["开头", "需求", "方案", "模式"]);
    // the lengths scaled to the whole film: 30 + 3 × 60 = 210 → 240
    expect(out.reduce((t, x) => t + x.seconds, 0)).toBeGreaterThanOrEqual(238);
    expect(out.reduce((t, x) => t + x.seconds, 0)).toBeLessThanOrEqual(242);
    expect(out[0]).toMatchObject({ bridge: "菜单落在柜台", takeaway: "先别装修" });
  });

  it("fewer than three parts is not an outline; more than eight keeps eight; each part stays 10–120 seconds; names are cut short", async () => {
    reset([{ parts: [{ title: "一", goal: "", seconds: 100, bridge: "", takeaway: "" }, { title: "二", goal: "", seconds: 100, bridge: "", takeaway: "" }] }]);
    await expect(writeVibeOutline("题", one, d, { seconds: 200 })).rejects.toThrow("AI 写的大纲少于三段");
    reset([{ parts: Array.from({ length: 10 }, (_, i) => ({ title: `很长很长很长很长的第${i + 1}段名字`, goal: "g", seconds: i === 0 ? 2 : 500, bridge: "", takeaway: "" })) }]);
    const out = await writeVibeOutline("题", one, d, { seconds: 360 });
    expect(out).toHaveLength(8);
    expect(out.every((x) => x.seconds >= 10 && x.seconds <= 120)).toBe(true);
    expect(out.every((x) => x.title.length <= 12)).toBe(true);
  });
});

describe("写一段", () => {
  it("the first part opens the film: its label on the first shot, the 3-second hook, at most 12 shots asked", async () => {
    reset([{ shots: [shot("早餐店开张前，先试什么？", "01 / 开头"), shot("菜单上三样，哪样先卖？"), shot("先写下最拿不准的一件事。")] }, smooth(3)]);
    const out = await writeVibePart("一堂五步法", one, d, OUTLINE, 0);
    const p = calls.prompts[0]!;
    expect(p).toContain("这是一条分 5 段的长片，全片大纲：\n1. 开头（约 30 秒）");
    expect(p).toContain("5. 用起来（约 40 秒）");
    expect(p).toContain("现在只写第 1 段「开头」的分镜，约 30 秒，分 5 镜左右（最多 12 镜）");
    expect(p).toContain("第一镜画面上的字第一行写「01 / 开头」");
    expect(p).toContain("开头 3 秒就是钩子");
    expect(p).not.toContain("上一段最后两镜");
    expect(out).toHaveLength(3);
    expect(out[0]!.lines[0]).toBe("01 / 开头");
  });

  it("a middle part takes up the part before it (its last two shots), does not open again, has its own landing and leaves a pull to the next", async () => {
    reset([{ shots: [shot("菜单翻到第二页。"), shot("谁在早上七点最急？")] }, smooth(2)]);
    const prev = [shot("先写下最拿不准的一件事。"), shot("那最拿不准的是什么？")];
    await writeVibePart("一堂五步法", one, d, OUTLINE, 1, { prev });
    const p = calls.prompts[0]!;
    expect(p).toContain("现在只写第 2 段「需求」");
    expect(p).toContain("「02 / 需求」");
    expect(p).toContain("开头：菜单走到需求");
    expect(p).toContain("上一段最后两镜");
    expect(p).toContain("那最拿不准的是什么？");
    expect(p).toContain("不再重新开场");
    expect(p).toContain("落点之后留一个往下一段走的悬念");
    expect(p).not.toContain("开头 3 秒就是钩子");
  });

  it("the last part lands the film with a use to take away; a part longer than 12 shots asked for is held to 12; more shots back are cut", async () => {
    const long = [...OUTLINE.slice(0, 4), part("用起来", 120)];
    reset([{ shots: Array.from({ length: 14 }, (_, i) => shot(`第 ${i + 1} 镜的旁白。`)) }, smooth(12)]);
    const out = await writeVibePart("一堂五步法", one, d, long, 4);
    const p = calls.prompts[0]!;
    expect(p).toContain("分 12 镜左右（最多 12 镜）");
    expect(p).toContain("这是全片的落点：最后一镜给一个能带走的用法");
    expect(out).toHaveLength(12);
  });

  it("with books asked for (the storyboard's ledger): its words go in after the part before it, the answer has a said that is handed back; without, prompt and answer are as before", async () => {
    const books = { metaphors: ["把菜单比作问卷"] };
    const answer = z.object({ metaphors: z.array(z.string()) });
    let got: unknown;
    reset([{ shots: [shot("菜单翻到第二页。"), shot("谁在早上七点最急？")], said: books }, smooth(2)]);
    await writeVibePart("一堂五步法", one, d, OUTLINE, 1, { prev: [shot("上一段的最后一镜。")], said: { text: "已经讲过的：把预算比作油箱", answer, onAnswer: (x) => { got = x; } } });
    const p = calls.prompts[0]!;
    expect(p.indexOf("已经讲过的：把预算比作油箱")).toBeGreaterThan(p.indexOf("上一段的最后一镜。"));
    expect(p.indexOf("已经讲过的：把预算比作油箱")).toBeLessThan(p.indexOf("第一镜画面上的字第一行写"));
    expect(p).toContain('只回答 JSON：{ "shots": [...], "said": {...} }。');
    expect(fields(0)).toEqual(["shots", "said"]);
    expect((calls.schemas[0] as z.ZodObject).shape.said).toBe(answer);
    expect(got).toEqual(books);
    reset([{ shots: [shot("菜单翻到第二页。"), shot("谁在早上七点最急？")] }, smooth(2)]);
    await writeVibePart("一堂五步法", one, d, OUTLINE, 1, { prev: [shot("上一段的最后一镜。")] });
    expect(calls.prompts[0]).toContain('只回答 JSON：{ "shots": [...] }。');
    expect(calls.prompts[0]).not.toContain("said");
    expect(fields(0)).toEqual(["shots"]);
  });

  it("counts how long the narration reads at the storyboard's one reading rate, a part as a whole film", async () => {
    reset([{ shots: [shot("菜单翻到第二页。"), shot("谁在早上七点最急？")] }, smooth(2)]);
    await writeVibePart("一堂五步法", one, d, OUTLINE, 1);
    expect(calls.prompts[0]).toContain(`这一段旁白读完不超过 40 秒（一秒约 ${READ_RATE} 个字）`);
    reset([new Error("只看提示词")]);
    await writeVibeScript("一堂五步法", one, d, { seconds: 60 }).catch(() => undefined);
    expect(calls.prompts[0]).toContain(`全片旁白读完不超过 48 秒（一秒约 ${READ_RATE} 个字）`);
  });

  it("is said in Chinese when the AI wrote too little or the part is not in the outline", async () => {
    reset([{ shots: [shot("只有一镜。")] }]);
    await expect(writeVibePart("题", one, d, OUTLINE, 2)).rejects.toThrow("AI 写的第 3 段少于两镜");
    await expect(writeVibePart("题", one, d, OUTLINE, 9)).rejects.toThrow("大纲里没有这一段");
  });
});

describe("出方向：长片多一句", () => {
  it("says how long and that it will be told in parts; a short film's prompt is as before", async () => {
    reset([new Error("只看提示词")]);
    await proposeVibeDirections("一堂五步法", { long: { seconds: 240 } }).catch(() => undefined);
    expect(calls.prompts[0]).toContain("长度：这条片子约 4 分钟（约 240 秒），会先分 3–8 段");
    reset([new Error("只看提示词")]);
    await proposeVibeDirections("一堂五步法").catch(() => undefined);
    expect(calls.prompts[0]).not.toContain("会先分 3–8 段");
  });
});
