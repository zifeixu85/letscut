import { describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "../src/core/generate/models.ts";
import { optionRows } from "../src/core/generate/options.ts";
import type { GenItem, GenTake } from "../src/core/generate/plan.ts";
import type { Limits, PlanItemView, PlanView } from "../src/web/generate/api.ts";
import type { Project } from "../src/core/model.ts";
import { onTimeline } from "../src/web/generate/locate.ts";
import { plansSnapshot, putPlan, refreshPlans } from "../src/web/generate/store.ts";
import { dockBadge, taskRow, taskRows, voiceRow } from "../src/web/generate/tasks.ts";

// the list of cards is asked for here, and answered when a test says so
const asked: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
vi.mock("../src/web/generate/api.ts", () => ({ genApi: { plans: () => new Promise((resolve, reject) => { asked.push({ resolve, reject }); }) } }));
// the editor's store reads the page address when loaded; the list of cards only needs it inside React
vi.mock("../src/web/lib/store.ts", () => ({ useEditor: () => "" }));

const p = (name: string, values: unknown[], def: unknown) => ({ name, values, default: def });
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const R = ["16:9", "9:16", "1:1", "4:3", "3:4"];
const wan: ModelInfo = { key: "wan3.0", kind: "video", name: "万相 3.0", creditsPerSecond: { "480p": 3.5, "720p": 7, "1080p": 15 },
  params: [p("resolution", ["480p", "720p", "1080p"], "720p"), p("duration", range(2, 30), 5), p("aspect_ratio", ["adaptive", ...R], "adaptive"), p("audio", [true, false], true)] };
const veo: ModelInfo = { key: "veo-3.1-lite", kind: "video", name: "Veo 3.1 Lite", creditsPerSecond: { "720p·false": 2.5, "720p·true": 4, "1080p·false": 4, "1080p·true": 7 },
  params: [p("resolution", ["720p", "1080p"], "720p"), p("audio", [true, false], true), p("duration", [4, 6, 8], 4), p("aspect_ratio", ["16:9", "9:16"], "16:9")] };
const turbo: ModelInfo = { key: "minimax-h3-max-turbo", kind: "video", name: "MiniMax H3 Max Turbo", creditsPerSecond: { "480p": 2.5, "768p": 3.5 },
  params: [p("resolution", ["480p", "768p"], "768p"), p("duration", range(5, 15), 5), p("aspect_ratio", [...R, "21:9"], "16:9")] };
const flare: ModelInfo = { key: "evolink-image", kind: "image", name: "GPT Image 2.5 Flare", params: [p("resolution", ["1K", "2K", "4K"], "1K"), p("quality", ["low", "medium", "high"], "medium")] };

const row = (rows: ReturnType<typeof optionRows>, key: string) => rows.find((r) => r.key === key)!;
const shown = (rows: ReturnType<typeof optionRows>, key: string) => row(rows, key).choices.map((c) => `${c.label}${c.off ? "×" : ""}`);

describe("the standard options of an item", () => {
  it("shows the usual clarity, seconds, ratio and sound for a model that has them all", () => {
    const rows = optionRows("video", wan, { resolution: "480p", duration: 5, aspect_ratio: "9:16", audio: false });
    expect(shown(rows, "resolution")).toEqual(["480p", "720p", "1080p"]);
    expect(shown(rows, "duration")).toEqual(["3 秒", "5 秒", "8 秒", "10 秒", "15 秒"]);
    expect(shown(rows, "aspect_ratio")).toEqual(["9:16", "16:9", "1:1"]);
    expect(row(rows, "audio").choices.map((c) => c.label)).toEqual(["无声", "有声"]);
    expect(rows.some((r) => r.changed)).toBe(false);
  });

  it("after switching models only the rows that differ change: what the model lacks is struck out, a few lengths shown as they are", () => {
    const rows = optionRows("video", veo, { resolution: "720p", duration: 6, aspect_ratio: "9:16", audio: false }, wan);
    expect(shown(rows, "resolution")).toEqual(["480p×", "720p", "1080p"]);
    expect(shown(rows, "duration")).toEqual(["4 秒", "6 秒", "8 秒"]);
    expect(shown(rows, "aspect_ratio")).toEqual(["9:16", "16:9", "1:1×"]);
    expect(rows.filter((r) => r.changed).map((r) => r.key)).toEqual(["resolution", "duration", "aspect_ratio"]);
    // sound is there on both models: unchanged, but this one charges for it
    expect(row(rows, "audio").changed).toBeUndefined();
    expect(row(rows, "audio").choices[1]).toMatchObject({ label: "有声", extra: "+1.5/秒" });
  });

  it("adds a model's own clarity, and says when it cannot make sound", () => {
    const rows = optionRows("video", turbo, { resolution: "480p", duration: 5, aspect_ratio: "9:16" }, wan);
    expect(shown(rows, "resolution")).toEqual(["480p", "720p×", "768p", "1080p×"]);
    expect(shown(rows, "duration")).toEqual(["3 秒×", "5 秒", "8 秒", "10 秒", "15 秒"]);
    expect(row(rows, "audio")).toMatchObject({ text: "这个模型不能带声音", choices: [], changed: true });
  });

  it("pictures: the model's clarity and quality, the usual ratios", () => {
    const rows = optionRows("image", flare, { resolution: "1K", quality: "medium", size: "9:16" });
    expect(shown(rows, "resolution")).toEqual(["1K", "2K", "4K"]);
    expect(shown(rows, "quality")).toEqual(["低", "中", "高"]);
    expect(shown(rows, "size")).toEqual(["9:16", "16:9", "1:1", "3:4", "4:3"]);
  });
});

// ---------- the task list ----------

let seq = 0;
const take = (n: number, status: GenTake["status"], more: Partial<GenTake> = {}): GenTake => ({ id: `gtk_${++seq}`, n, status, credits: 14, at: "2026-10-30T06:00:00.000Z", ...more });
function item(results: GenTake[], more: Partial<GenItem> & { placed?: PlanItemView["placed"] } = {}): PlanItemView {
  const { placed = [], ...rest } = more;
  return {
    id: `gi_${++seq}`, label: "深夜城市空镜", kind: "video", prompt: "夜景", model: "wan3.0", modelName: "万相 3.0", params: { resolution: "480p", duration: 4 }, takes: 1, credits: 14, status: results.length ? "approved" : "pending", results,
    versions: results.filter((t) => t.status !== "failed").map((t) => ({ takeId: t.id, n: t.n, status: t.status, itemId: "x", ...(t.assetId ? { assetId: t.assetId } : {}) })), placed, ...rest,
  };
}
function plan(status: PlanView["status"], items: PlanItemView[], more: Partial<PlanView> = {}): PlanView {
  return { id: `gp_${++seq}`, projectId: "prj_t", title: "开头两段空镜 + 封面", createdAt: `2026-10-30T06:${String(seq % 60).padStart(2, "0")}:00.000Z`, by: "claude", surface: "app", items, approvals: [], status, waiting: 0, spent: 0, ...more };
}

describe("the dock's task list", () => {
  it("says in a line what each task is and where it stands", () => {
    const wait = taskRow(plan("pending", [item([]), item([]), item([])], { waiting: 48.5 }), {});
    // what it costs stands at the end of the line on its own, not in the words under the title
    expect(wait).toMatchObject({ tone: "wait", state: "等你确认", count: "3 条", price: "48.5 积分", finished: false });
    expect(wait.meta).toMatch(/^AI \d\d:\d\d 提议$/);

    const running = take(2, "running", { jobId: "job_a" });
    expect(taskRow(plan("running", [item([running])]), { job_a: { status: "running", progress: 0.62 } })).toMatchObject({ tone: "run", state: "62%", meta: "万相 3.0 · 480p · 第 2 版" });
    expect(taskRow(plan("running", [item([take(1, "queued")])]), {}).state).toBe("排队");

    const placed = take(2, "done", { assetId: "ast_2", doneAt: "2026-10-30T06:30:00.000Z" });
    const both = item([take(1, "done", { assetId: "ast_1" }), placed], { placed: [{ takeId: placed.id, clipId: "clp_1", start: 11 }] });
    expect(taskRow(plan("done", [both], { spent: 28 }), {})).toMatchObject({ tone: "ok", state: "好了", count: "2 版", meta: "第 2 版已放在 00:11 · 28 积分", thumb: { kind: "video", assetId: "ast_1" } });
    expect(taskRow(plan("done", [item([take(1, "done", { assetId: "ast_3" })])], { spent: 17.5 }), {})).toMatchObject({ tone: "muted", state: "在素材里" });
    expect(taskRow(plan("done", [item([take(1, "failed", { error: "内容审核没过", code: "failed" })])]), {})).toMatchObject({ tone: "bad", state: "失败", meta: "内容审核没过 · 没扣费" });
    expect(taskRow(plan("declined", [item([], { status: "declined" })]), {})).toMatchObject({ tone: "muted", state: "没生成", finished: true });
    // a one-item card from the older tools says what it makes in its title; the row needs only the name
    expect(taskRow(plan("pending", [item([])], { title: "AI 生成音乐：全片配乐" }), {}).title).toBe("全片配乐");
  });

  it("adds the paid voiceovers once made, one row per turn, among the finished ones by time", () => {
    const vo = { id: "turn_1", at: "2026-10-30T09:00:00.000Z", count: 5, yuan: 0.18, assetIds: ["a1", "a2"], label: "今天聊聊深夜还在改稿的人" };
    expect(voiceRow(vo, { start: 0, end: 38.4 })).toMatchObject({ title: "AI 配音：今天聊聊深夜还在改稿的人", meta: "你的声音 · 5 句，配音轨 00:00–00:38 · 花了 ¥0.18", state: "好了", count: "5 句", finished: true, voice: { assetIds: ["a1", "a2"] } });
    expect(voiceRow(vo, null).meta).toBe("你的声音 · 5 句，不在时间线上了 · 花了 ¥0.18");
    // voiced through the platform: billed in credits (配音中心), or both in one turn
    expect(voiceRow({ ...vo, yuan: 0, credits: 12 }, null).meta).toBe("你的声音 · 5 句，不在时间线上了 · 花了 12 积分");
    expect(voiceRow({ ...vo, yuan: 0.04, credits: 3.5 }, null).meta).toBe("你的声音 · 5 句，不在时间线上了 · 花了 3.5 积分 + ¥0.04");
    // the voice it was read in: its name, how many when several, 你的声音 for older records (only 我的声音 cost money then)
    expect(voiceRow({ ...vo, voices: ["小雅"] }, null).meta).toBe("小雅 · 5 句，不在时间线上了 · 花了 ¥0.18");
    expect(voiceRow({ ...vo, voices: ["小雅", "云健"] }, null).meta).toBe("2 种声音 · 5 句，不在时间线上了 · 花了 ¥0.18");
    expect(voiceRow({ ...vo, voices: [""] }, null).meta).toBe("你的声音 · 5 句，不在时间线上了 · 花了 ¥0.18");
    const older = plan("done", [item([take(1, "done", { assetId: "a" })])], { createdAt: "2026-10-30T08:00:00.000Z" });
    const newer = plan("done", [item([take(1, "done", { assetId: "b" })])], { createdAt: "2026-10-30T10:00:00.000Z" });
    const waiting = plan("pending", [item([])], { createdAt: "2026-10-30T07:00:00.000Z" });
    const ids = taskRows([older, newer, waiting], {}, [vo]).map((r) => r.planId);
    expect(ids).toEqual([waiting.id, newer.id, "vo:turn_1", older.id]);
  });

  it("puts what waits for the user first, then what is being made, then the finished ones", () => {
    const done = plan("done", [item([take(1, "done", { assetId: "a" })])]);
    const running = plan("running", [item([take(1, "running")])]);
    const waiting = plan("pending", [item([])]);
    expect(taskRows([done, running, waiting], {}).map((r) => r.planId)).toEqual([waiting.id, running.id, done.id]);
    const many = Array.from({ length: 25 }, () => plan("done", [item([take(1, "done", { assetId: "a" })])]));
    expect(taskRows(many, {})).toHaveLength(20);
  });

  it("gives the round button its numbers: cards waiting, versions being made, their progress, and a finished one not seen yet", () => {
    const plans = [
      plan("pending", [item([])]),
      plan("running", [item([take(1, "running", { jobId: "j1" }), take(2, "queued")])]),
      plan("done", [item([take(1, "done", { assetId: "a", doneAt: "2026-10-30T07:00:00.000Z" })])]),
    ];
    const b = dockBadge(plans, { j1: { status: "running", progress: 0.5 } }, "2026-10-30T06:59:00.000Z");
    expect(b).toEqual({ waiting: 1, running: 2, progress: 0.25, fresh: true });
    expect(dockBadge(plans, {}, "2026-10-30T07:01:00.000Z").fresh).toBe(false);
  });
});

describe("the cards shared by the dock and the chat", () => {
  const limits: Limits = { perCard: 200, perDay: 600, spentToday: 0 };

  it("never lets an answer to a request sent before an action undo what the action did", async () => {
    const waiting = plan("pending", [item([])]);
    const approved = { ...waiting, status: "running" as const };
    const poll = refreshPlans("prj_race");
    putPlan("prj_race", approved, limits, null);
    const fresh = refreshPlans("prj_race", true);
    // asked again, not handed the request already on its way
    expect(asked).toHaveLength(2);
    asked[0]!.resolve({ plans: [waiting], limits, allowance: null });
    await poll;
    expect(plansSnapshot("prj_race").plans[0]!.status).toBe("running");
    asked[1]!.resolve({ plans: [approved], limits, allowance: null });
    await fresh;
    expect(plansSnapshot("prj_race")).toMatchObject({ loaded: true, plans: [{ status: "running" }] });
  });

  it("a first load that fails is not taken for an empty list", async () => {
    asked.length = 0;
    const first = refreshPlans("prj_down");
    asked[0]!.reject(new Error("服务没启动"));
    await first;
    expect(plansSnapshot("prj_down")).toMatchObject({ loaded: false, error: "服务没启动" });
    const again = refreshPlans("prj_down");
    asked[1]!.resolve({ plans: [plan("done", [item([take(1, "done", { assetId: "a" })])])], limits, allowance: null });
    await again;
    expect(plansSnapshot("prj_down")).toMatchObject({ loaded: true, plans: [{ status: "done" }] });
    expect(plansSnapshot("prj_down").error).toBeUndefined();
  });
});

describe("finding what was made", () => {
  it("finds every clip showing a version, a copy fitted to the edit too, and starts at the first", () => {
    const project = {
      assets: [{ id: "v1" }, { id: "fitted", derivedFrom: { assetId: "v1" } }, { id: "other" }],
      tracks: [
        { clips: [{ id: "c_late", assetId: "v1", start: 9_000_000 }, { id: "c_other", assetId: "other", start: 0 }] },
        { clips: [{ id: "c_fitted", assetId: "fitted", start: 2_000_000 }] },
      ],
    } as unknown as Project;
    expect(onTimeline(project, ["v1"])).toEqual({ clipIds: ["c_fitted", "c_late"], start: 2_000_000 });
    expect(onTimeline(project, ["gone"])).toBeNull();
  });
});

