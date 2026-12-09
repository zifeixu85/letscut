import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// AI 调用换成假的：按顺序回答，记下提示词和参数
const calls = vi.hoisted(() => ({ prompts: [] as string[], opts: [] as unknown[], answers: [] as unknown[] }));
vi.mock("../src/server/structured.ts", () => ({
  runStructured: async (prompt: string, _schema: unknown, opts: unknown) => {
    calls.prompts.push(prompt);
    calls.opts.push(opts);
    const a = calls.answers.shift();
    if (a instanceof Error) throw a;
    return a;
  },
}));
import { polishNarration } from "../src/server/motion/film-copy.ts";
import { writeVibeScript, type VibeDirection } from "../src/server/motion/film-ai.ts";

const reset = (answers: unknown[]) => { calls.prompts = []; calls.opts = []; calls.answers = answers; };
const shot = (narration: string, lines: string[] = []) => ({ narration, lines, role: "铺垫" });

describe("念一遍（每句判顺不顺、说理由，不顺的必须改；改完再判一次，还不顺留原句标出来）", () => {
  it("不顺的改掉、画面字跟着对上；改了还不顺的留原句并标出来；顺的、对不上镜号的、空的都不动；用低思考", async () => {
    reset([
      { shots: [
        { index: 1, smooth: true, problem: "", why: "", narration: "飞机回来满身弹孔，装甲该补哪？", lines: ["装甲该补哪"] },
        { index: 2, smooth: false, problem: "一句塞两件事", why: "起床和收入挤在一句", narration: "有人五点起床赚了钱。也有人同样早起，却没赚到。", lines: ["五点起床", "没赚到"] },
        { index: 3, smooth: false, problem: "意思绕", why: "听不懂", narration: "发动机那里中了弹的，大多没飞回来。", lines: ["发动机"] },
        { index: 4, smooth: false, problem: "书面语", why: "", narration: "", lines: [] },
        { index: 9, smooth: false, problem: "意思绕", why: "", narration: "不存在的一镜", lines: [] },
      ] },
      // 改完再判：第 2 镜顺了，第 3 镜还是绕
      { shots: [{ index: 2, smooth: true, problem: "", why: "" }, { index: 3, smooth: false, problem: "意思绕", why: "还是要想一下" }] },
    ]);
    const before = [shot("飞机回来满身弹孔，装甲该补哪？", ["装甲该补哪"]), shot("他五点起床赚了钱，也有人同点起床收入没涨。", ["五点起床"]), shot("发动机没弹孔，不代表挨打也能回来。"), shot("它最初来自灵长类大脑的研究。")];
    const r = await polishNarration("幸存者偏差", before);
    expect(r.shots[0]).toBe(before[0]);
    expect(r.shots[1]).toMatchObject({ narration: "有人五点起床赚了钱。也有人同样早起，却没赚到。", lines: ["五点起床", "没赚到"], role: "铺垫" });
    expect(r.shots[2]).toBe(before[2]); // 改了还不顺：留原句
    expect(r.shots[3]).toBe(before[3]); // AI 没给改写：留原句
    expect(r.changes).toEqual([{ index: 2, before: before[1]!.narration, after: r.shots[1]!.narration, problem: "一句塞两件事", why: "起床和收入挤在一句" }]);
    expect(r.stiff).toEqual([{ index: 3, narration: before[2]!.narration, problem: "意思绕", why: "听不懂" }]);
    expect(calls.prompts[0]).toContain("判「顺 / 不顺」");
    expect(calls.prompts[0]).toContain("两句接不上");
    expect(calls.prompts[1]).toContain("只判，不改");
    expect(calls.prompts[1]).toContain("发动机那里中了弹的");
    expect(calls.opts).toEqual([expect.objectContaining({ effort: "low" }), expect.objectContaining({ effort: "low" })]);
  });

  it("全顺的不再判第二次", async () => {
    reset([{ shots: [{ index: 1, smooth: true, problem: "", why: "", narration: "冰为什么浮？", lines: [] }] }]);
    const r = await polishNarration("冰", [shot("冰为什么浮？")]);
    expect(r.changes).toEqual([]);
    expect(calls.prompts).toHaveLength(1);
  });
});

describe("写分镜要几镜：不超过回答能装下的 12 镜（要 240 秒时提示要「40 镜左右」，回答却最多 12 镜）", () => {
  const d = { name: "早餐店先验证什么", oneLine: "先试卖再开店", protagonist: "一张菜单", firstTwoSeconds: "问先试什么", beats: "案例 → 概念 → 例子", aspect: "16:9", look: "", music: { bpm: 96, root: "C", scale: "major", progression: [1, 6, 4, 5], palette: "warm", seed: 11 }, mood: "轻快", why: "" } as unknown as VibeDirection;
  const one = { core: "先验证最拿不准的", takeaway: "少花钱先试", example: "早餐店" };
  const asks = async (seconds: number) => {
    reset([{ shots: [] }]);
    await writeVibeScript("一堂五步法", one, d, { seconds }).catch(() => undefined);
    return calls.prompts[0] ?? "";
  };
  it("asks for at most 12 shots however long, as before when it fits", async () => {
    expect(await asks(300)).toContain("分 12 镜左右");
    expect(await asks(240)).toContain("分 12 镜左右");
    expect(await asks(60)).toContain("分 10 镜左右");
    expect(await asks(20)).toContain("分 6 镜左右");
  });
});

describe("写分镜：第四版的路子写进提示词；炫的两镜和每镜的悬念标出来；写完念一遍", () => {
  const d = { name: "飞机装甲该补哪", oneLine: "先选飞机补哪里", protagonist: "一架飞机", firstTwoSeconds: "问装甲补哪", beats: "案例 → 翻过来 → 概念 → 例子 → 用法", aspect: "9:16", music: { bpm: 96 }, mood: "紧张", emotion: "判断错再翻过来" } as unknown as VibeDirection;
  const one = { core: "只看留下来的会看错", takeaway: "先问没成功的有多少", example: "二战返航飞机的弹孔" };
  const s = (narration: string, flair: boolean) => ({ role: "铺垫", lines: [narration.slice(0, 6)], narration, picture: "飞机", beats: [{ action: "推近", line: "", new: "飞机" }], energy: 0.5, flair, hook: flair ? "该补哪" : "" });

  it("提示词里有文案和画面规矩；返回带 flair、hook，旁白是念过的", async () => {
    reset([
      { shots: [s("飞机回来满身弹孔，装甲该补哪？", true), s("他五点起床赚了钱，也有人同点起床收入没涨。", false), s("下次先问照做没成功的有多少。", false)] },
      { shots: [
        { index: 1, smooth: true, problem: "", why: "", narration: "飞机回来满身弹孔，装甲该补哪？", lines: [] },
        { index: 2, smooth: false, problem: "搭配不对", why: "同点念着别扭", narration: "有人五点起床赚了钱，也有人没赚到。", lines: ["五点起床"] },
        { index: 3, smooth: false, problem: "书面语", why: "照做没成功拗口", narration: "下次先问：照着做没成的有多少？", lines: [] },
      ] },
      { shots: [{ index: 2, smooth: true, problem: "", why: "" }, { index: 3, smooth: false, problem: "书面语", why: "还是拗口" }] },
    ]);
    const changes: unknown[] = [];
    const out = await writeVibeScript("幸存者偏差", one, d, { onPolish: (r) => changes.push(...r.changes) });
    expect(calls.prompts[0]).toContain("先让观众跟着下一个错的判断");
    expect(calls.prompts[0]).toContain("没有反直觉的点，就用一个观众见过的具体现象开头");
    expect(calls.prompts[0]).toContain("科幻色彩和炫的动效只放两镜");
    expect(out.map((x) => x.flair)).toEqual([true, false, false]);
    expect(out[0]!.hook).toBe("该补哪");
    expect(out[1]!.narration).toBe("有人五点起床赚了钱，也有人没赚到。");
    expect(changes).toHaveLength(1);
    expect(out[2]).toMatchObject({ narration: "下次先问照做没成功的有多少。", stiff: "书面语：照做没成功拗口" }); // 改了还不顺：留原句、标出来
    expect(calls.prompts[0]).toContain("翻过来之前的镜头里，不许出现答案");
    expect(calls.prompts[0]).toContain("概念的名字和来源最多占一镜");
  });

  it("念一遍出错了不让分镜失败：留原句；失败的原因和用时交出去，也记进项目目录（分镜会话 11-12：失败时什么都不留，查不出那 4 分钟）", async () => {
    reset([{ shots: [s("飞机回来满身弹孔，装甲该补哪？", true), s("哪里弹孔多就补哪里？", false), s("下次先问一句。", false)] }, new Error("AI 超时")]);
    const dir = await mkdtemp(join(tmpdir(), "aicut-polish-log-"));
    const reports: Array<{ error?: string; ms?: number }> = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await writeVibeScript("幸存者偏差", one, d, { usage: { projectDir: dir, label: "分镜：写分镜：飞机" }, onPolish: (r) => reports.push(r) });
    errors.mockRestore();
    expect(out[1]!.narration).toBe("哪里弹孔多就补哪里？");
    expect(reports).toEqual([expect.objectContaining({ error: "AI 超时", ms: expect.any(Number) })]);
    const lines = (await readFile(join(dir, "motion-log.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toEqual([expect.objectContaining({ step: "念一遍", ok: false, error: "AI 超时", label: "分镜：写分镜：飞机", ms: expect.any(Number) })]);
    await rm(dir, { recursive: true, force: true });
  });
});
