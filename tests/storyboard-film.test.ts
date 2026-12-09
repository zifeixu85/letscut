import { PRODUCT } from "../src/core/product.ts";
import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-storyboard-film-test-${process.pid}`;
});

// ---------- long films (parts.ts LONG_FILMS): closed as shipped, opened by the tests that start or grow a long film ----------
const longFilms = vi.hoisted(() => ({ open: false }));
vi.mock("../src/core/storyboard/parts.ts", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/core/storyboard/parts.ts")>();
  return { ...orig, get LONG_FILMS() { return longFilms.open; } };
});

// ---------- the user's local AI answers as a script would; what it was asked is kept ----------
const asked: Array<{ kind: string; prompt: string }> = [];
/** how many script answers come back too short (three shots) */
let short = 0;
/** the next sentence rewrites every shot (a big change) */
let reviseMany = false;
/** while set, the directions wait to be written (stopped by the signal, as the real one is) */
let holdDirections: Promise<void> | null = null;
/** the next answer of the AI fails (the local AI did not answer) */
let failNext = false;
/** the next answer of the AI ends as a run cut off by the write's 20-minute limit ends (process.ts abortError) */
let timeoutNext = false;
/** the next answers of the AI (of this kind, or "any") go quiet: StalledError, as src/server/structured.ts throws it */
let stallNext: { kind: string; times: number } | null = null;
/** a long film: the part (1 起) whose writing fails once */
let failPart: number | null = null;
/** a long film's one-sentence change: the parts the AI picks, and (outline: change) the outline it writes back (from: the part it was, 0 new) */
let pickAnswer: { parts: number[]; outline: "keep" | "change"; what: string } = { parts: [2], outline: "keep", what: "第 2 段讲具体一点" };
let reoutlineAnswer: Array<{ from: number; title: string; seconds: number }> = [];
/** the whole length the user asked for in a one-sentence change of a short film (0: not said) */
let reviseSeconds = 0;
/** how many shots each part of a long film is written with */
let partShots = 3;
/** a long film's part being changed (1 起) fails once */
let failRevisePart: number | null = null;
/** the books a part hands in with its shots, as the AI writes them (nothing used, nothing asked: empty) */
const NO_BOOKS = { metaphors: [], props: [], numbers: [], opens: [], closes: [] };
/** a long film's books: what part n (1 起) hands in (null: an answer without books), and words its first shot says too */
let partBooks: Record<number, { said: unknown; words?: string }> = {};
/** a part changed by a sentence: the books it hands in, and words its second shot says too */
let reviseBooks: { said: unknown; words?: string } | null = null;
/** a long film's outline: four parts */
const OUTLINE_ANSWER = { parts: ["开头", "散射", "日落", "用起来"].map((title, i) => ({ title, goal: `讲清${title}`, seconds: [40, 70, 70, 60][i], bridge: `光点走到${title}`, takeaway: `${title}记住一句` })) };
const vshot = (role: string, narration: string, picture: string, line: string, energy = 0.5) => ({
  role, lines: [line], narration, picture, energy,
  beats: [{ action: `${picture}：推近`, line, new: "新画面" }, { action: "镜头平移到下一处", line: "", new: "一个动作" }],
});
const SCRIPT = [
  vshot("钩子", "天空明明可以是任何颜色，为什么偏偏是蓝的？", "夜蓝底，一个大问号，点变成太阳", "为什么是蓝的", 0.3),
  vshot("铺垫", "阳光是一把彩色弹珠，混在一起就是白光。", "白光射入，散成七色弹珠", "七色弹珠", 0.5),
  vshot("反差", "紫光更短，天为什么不是紫的？", "光谱柱从紫到红排开", "为什么不是紫", 0.9),
  vshot("落点", "天是蓝的，因为空气更爱弹开蓝光。", "大字结论逐字出现", "空气更爱蓝光", 0.8),
];
const BIGGER = vshot("落点", "天是蓝的，因为空气更爱弹开蓝光。", "大字结论，「蓝光」两个字放大一倍", "空气更爱蓝光", 0.8);
vi.mock("../src/server/structured.ts", () => ({
  runStructured: async (prompt: string, _schema: unknown, opts?: { signal?: AbortSignal }) => {
    const kind = prompt.includes("先认出这句话要改哪几段") ? "pick" : prompt.includes("改这条长片的大纲") ? "reoutline" : prompt.includes("现在只改第") ? "revise-part"
      : prompt.includes("再写 3 个创意方向") ? "directions" : prompt.includes("写这条片子的分镜") ? "script"
      : prompt.includes("先写大纲") ? "outline" : prompt.includes("现在只写第") ? "part"
      : prompt.includes("按这句话改整条分镜") ? "revise-all" : prompt.includes("别的镜头不动") ? "revise-one" : "other";
    asked.push({ kind, prompt });
    if (failNext) { failNext = false; throw new Error("本机 AI 没有回话"); }
    if (timeoutNext) { timeoutNext = false; throw Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" }); }
    if (stallNext && stallNext.times > 0 && (stallNext.kind === "any" || stallNext.kind === kind)) {
      stallNext.times--;
      throw Object.assign(new Error("本机 AI 超过 5 分钟没有动静"), { name: "StalledError" });
    }
    if (kind === "directions" && holdDirections) {
      const held = holdDirections;
      await new Promise<void>((r) => { void held.then(r); opts?.signal?.addEventListener("abort", () => r(), { once: true }); });
      if (opts?.signal?.aborted) throw new Error("This operation was aborted");
    }
    const sound = { palette: "pluck", bpm: 96, root: "D", scale: "minor", progression: [1, 6, 3, 7], mood: "安静的拨弦" };
    if (kind === "directions") return {
      oneThing: { core: "空气把蓝光弹得最散", takeaway: "天是蓝的，因为空气更爱弹开蓝光", example: "一把彩色弹珠" },
      directions: [
        { name: "弹珠台", oneLine: "阳光是彩色弹珠，空气是钉子", protagonist: "一颗蓝弹珠", emotion: "好奇 → 反差 → 落点", firstTwoSeconds: "大问号", beats: "钩子 → 弹珠 → 反差 → 结论", aspect: "16:9", style: {}, sound, why: "最好懂" },
        { name: "抬头 40 秒", oneLine: "整条用真实的天空", protagonist: "一个光点", emotion: "熟悉 → 惊奇", firstTwoSeconds: "抬头", beats: "抬头 → 揭开", aspect: "9:16", style: {}, sound, why: "身边的惊奇" },
        { name: "如果空气换一种", oneLine: "三个平行世界", protagonist: "一粒空气", emotion: "秩序 → 打破", firstTwoSeconds: "三种天", beats: "三种天 → 回到蓝天", aspect: "9:16", style: {}, sound, why: "大胆版" },
      ],
    };
    if (kind === "script") {
      // the AI now and then writes only three shots: the first answer after `short` is set
      if (short > 0) { short--; return { shots: SCRIPT.slice(0, 3) }; }
      return { shots: SCRIPT };
    }
    if (kind === "outline") return OUTLINE_ANSWER;
    if (kind === "part") {
      const [, n, title] = /现在只写第 (\d+) 段「(.+?)」/.exec(prompt)!;
      if (failPart === Number(n)) { failPart = null; throw new Error("本机 AI 没有回话"); }
      // each part opens strong (0.7), lands at 0.6, 0.5 in between: the music evens that out by part
      const books = partBooks[Number(n)];
      return {
        shots: Array.from({ length: partShots }, (_, i) => i + 1).map((k) => ({ ...vshot(k === partShots ? "落点" : "铺垫", `第${n}段${title}，第${k}镜的旁白。${k === 1 ? books?.words ?? "" : ""}`, `${title}的第${k}个画面`, k === 1 ? `0${n} / ${title}` : `${title}${k}`, k === 1 ? 0.7 : k === partShots ? 0.6 : 0.5), flair: false, hook: "" })),
        ...(books?.said === null ? {} : { said: books?.said ?? NO_BOOKS }),
      };
    }
    if (kind === "pick") return pickAnswer;
    if (kind === "reoutline") return { parts: reoutlineAnswer.map((x) => ({ from: x.from, title: x.title, goal: `讲清${x.title}`, seconds: x.seconds, bridge: `光点走到${x.title}`, takeaway: `${x.title}记住一句` })), note: "大纲改了" };
    if (kind === "revise-part") {
      // the part as it is, copied back with its second shot said another way
      const [, n] = /现在只改第 (\d+) 段/.exec(prompt)!;
      if (failRevisePart === Number(n)) { failRevisePart = null; throw new Error("本机 AI 没有回话"); }
      const now = JSON.parse(/这一段现在的分镜（JSON）：\n(.+)\n/.exec(prompt)![1]!) as Array<Record<string, unknown>>;
      return { shots: now.map(({ n: _n, ...v }, k) => (k === 1 ? { ...v, narration: `第${n}段改过的第2镜。${reviseBooks?.words ?? ""}`, lines: ["改过"] } : v)), note: `第 ${n} 段第 2 镜说得更具体`, changed: [2], said: reviseBooks?.said ?? NO_BOOKS };
    }
    if (kind === "revise-one") return { shot: BIGGER, note: "把蓝光两个字放大" };
    if (kind === "revise-all" && reviseMany) return { shots: SCRIPT.map((x) => ({ ...x, narration: `${x.narration}真的。`, lines: x.lines.map((l) => `${l}！`) })), note: "整条换了说法", changed: [1, 2, 3, 4], seconds: reviseSeconds };
    if (kind === "revise-all") return { shots: [{ ...SCRIPT[0]!, narration: "你抬头看到的蓝，其实是空气挑出来的。", lines: ["空气挑的蓝"] }, ...SCRIPT.slice(1, 3), BIGGER], note: "开头改成更抓人的一句", changed: [1], seconds: reviseSeconds };
    return {};
  },
}));

// ---------- export stands in as a finished file with a checkup ----------
const exported: string[] = [];
/** while set, the export waits to finish (the app closing halfway through an export) */
let holdRender: Promise<void> | null = null;
/** the next export fails with this */
let failRender: string | null = null;
vi.mock("../src/server/exports.ts", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/server/exports.ts")>();
  return {
    ...orig,
    renderJob: async (services: import("../src/server/services.ts").Services, projectId: string) => {
      exported.push(projectId);
      const held = holdRender;
      const fail = failRender;
      failRender = null;
      return { ...services.jobs.start(projectId, "render", "导出成片", async () => {
        if (held) await held;
        if (fail) throw new Error(fail);
        return { path: `/tmp/${projectId}.mp4`, qa: { ok: true, checks: [] }, checkup: { ok: true, must: [], suggest: [{ level: "suggest", kind: "idle", title: "空转", detail: "0:12 起 3 秒没有新东西", count: 1, times: [12] }], covered: [], skipped: [], numbers: [{ name: "音效密度", value: "每分钟 20 个", reference: "2–53" }] } };
      }), budgetMs: 1000 };
    },
  };
});

import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { musicGrid } from "../src/core/motion/music.ts";
import { MusicSpec } from "../src/core/motion/music.ts";
import { directionFrom, halfBeat, restoreDirections, shelveDirections, shotFromVibe, stageOf, transitionId, vibeOf, withChat, writtenFor, type Storyboard } from "../src/core/storyboard/model.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { filmSource, setTransition } from "../src/workbenches/storyboard/film.ts";
import { planFilm } from "../src/workbenches/storyboard/plan.ts";
/** pick a transition as the page does (the change, then the export it sets off) */
const setTransitionNow = (id: string, t: string) => setTransition(services, id, t);
import { animateJob, askJob, boardView, chooseEarlierJob, chooseJob, directionsJob, filmJob, NeedsChoice, NeedsOk, OthersOnTimeline, restoreVersionJob, retryJob, soundJob, startFilm } from "../src/workbenches/storyboard/flow.ts";
import { notLongYet, othersAsk, othersLine, tooLong } from "../src/core/storyboard/model.ts";
import { othersOn } from "../src/workbenches/storyboard/timeline.ts";
import { editOneShot } from "../src/workbenches/storyboard/actions.ts";

/** the stills put on the shots in the background after a board is written or changed */
const stilled = async (id: string) => {
  const v = await boardView(services, id);
  if (v.stillsJob) await waitDone(v.stillsJob);
};
/** the first shot's still made in the background for each of the 3 directions */
const sampled = async (id: string) => {
  const v = await boardView(services, id);
  if (v.samplingJob) await waitDone(v.samplingJob);
};
import { shotOnTimeline } from "../src/workbenches/storyboard/place.ts";
import { expectOf, forgetTimings, recordTiming } from "../src/workbenches/storyboard/timings.ts";
import { workbenchDir } from "../src/server/workbenches.ts";
import { clearQueuedAfterFailure } from "../src/workbenches/storyboard/stills.ts";
import { FILM_INTERRUPTED } from "../src/workbenches/storyboard/film.ts";
import { stepLog } from "../src/workbenches/storyboard/steplog.ts";
import { boards } from "../src/server/storyboard/store.ts";
import { cleanName } from "../src/workbenches/storyboard/vibe.ts";
import { Hono } from "hono";
import { callTool } from "../src/server/tools.ts";
import { registerRoutes } from "../src/workbenches/storyboard/routes.ts";
import "../src/workbenches/storyboard/tools.ts";
import { register as registerStoryboard } from "../src/workbenches/storyboard/server.ts";
import { createBoard } from "../src/workbenches/storyboard/ai.ts";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { TaskDisk } from "../src/server/base/tasks/store.ts";
import { INTERRUPTED_TEXT, type TaskView } from "../src/server/base/tasks/types.ts";
import { WRITE_RETRYING, WRITE_STALLED_TWICE } from "../src/core/storyboard/tasks.ts";

vi.setConfig({ testTimeout: 60_000 });

let services: Services;
/** while set, the board's shots wait to be animated */
let hold: Promise<void> | null = null;
/** while set, the stills wait to be drawn (the directions' too) */
let holdStill: Promise<void> | null = null;
/** what each still was asked for (renderVibeStill) */
const stills: Array<{ shotId: string; index: number; size: string; script0: string; style: string; userBrief?: string; captions?: boolean }> = [];
/** the shots (by their picture) whose still comes back with a hard fault */
const faulty = new Set<string>();
const made: string[] = [];
let drawnCount = 0;
const vibes: Array<{ shotId: string; size: string; index: number; bars: number; chars: number; offset: number; reviewer?: false; effort?: string; force?: boolean; previous?: string }> = [];
/** what the shots of the board were drawn with (the openings of the directions left out) */
const boardVibes = () => vibes.filter((v) => !v.shotId.startsWith("opening-"));
const tone = async (file: string, seconds: number, freq = 220) => {
  await mkdir(join(file, ".."), { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=48000`, "-t", seconds.toFixed(3), file]);
  return file;
};

beforeAll(async () => {
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  boards().bind(services.store);
  const dir = join(DATA_ROOT, "fake");
  filmSource.systemVoice = async () => "测试声音";
  // a voice that reads 4.5 characters a second: every character gets its share of the time
  filmSource.voice = async (text) => {
    const chars = Array.from(text);
    const seconds = Math.round((chars.length / 4.5) * 100) / 100;
    const file = await tone(join(dir, `voice-${Buffer.from(text).toString("hex").slice(0, 24)}.wav`), seconds);
    const step = seconds / chars.length;
    return { file, seconds, text, voice: "测试声音", chars: chars.map((_, k) => ({ start: k * step, end: (k + 1) * step })) };
  };
  filmSource.music = async (_spec, seconds) => tone(join(dir, `music-${Math.round(seconds * 1000)}.wav`), seconds, 110);
  filmSource.sfxFile = async (id) => tone(join(dir, `sfx-${id}.wav`), 0.3, 880);
  filmSource.speechGap = async () => 20;
  filmSource.code = async (svc, spec) => {
    made.push(`${spec.index}@${spec.seconds}`);
    // the number taken at once: three shots are drawn at a time
    const n = ++drawnCount;
    const file = join(dir, `shot-${spec.shotId}-${n}.mp4`);
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `testsrc=size=192x108:rate=${spec.fps}`, "-t", String(spec.seconds), "-c:v", "mpeg4", "-q:v", "8", file]);
    const id = `ast_shot_${n}`;
    await svc.store.edit(spec.projectId, [{ type: "addAssets", assets: [{ id, kind: "video", name: `第${spec.index}镜.mp4`, path: file, duration: Math.round(spec.seconds * 1e6), width: 192, height: 108, fps: spec.fps, hasAudio: false, role: "graphic", tags: ["分镜", ...(spec.storyboardId ? [`shot:${spec.storyboardId}/${spec.shotId}`] : [])] }] }], { author: "system", label: "测试镜头" });
    return { shotId: spec.shotId, assetId: id, seconds: spec.seconds, review: { findings: [{ what: "字有一点靠下", kind: "observed" as const }] } };
  };
  // the code-animation session's renderVibeStill: one image a shot, none (with a reason) for a hard fault
  const png = join(dir, "still.png");
  await mkdir(dir, { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=192x108", "-frames:v", "1", png]);
  filmSource.still = async (svc, x) => {
    if (holdStill) await holdStill;
    const shot = x.script[x.index]!;
    stills.push({ shotId: x.shotId, index: x.index, size: `${x.size.width}x${x.size.height}`, script0: JSON.stringify(shot), style: JSON.stringify(x.style ?? null), ...(x.userBrief ? { userBrief: x.userBrief } : {}), ...(x.captions !== undefined ? { captions: x.captions } : {}) });
    const seconds = +(x.bars * x.grid.bar).toFixed(3);
    if (faulty.has(shot.picture)) return { at: 1, seconds, problems: ["「冻后变大」右边超出画面 40 像素 → 缩小字号"], reason: "有字出了画面", reused: false };
    const id = `ast_still_${stills.length}`;
    await svc.store.edit(x.projectId, [{ type: "addAssets", assets: [{ id, kind: "image", name: `第${x.index + 1}镜·示意图.png`, path: png, duration: 1e6, width: 192, height: 108, hasAudio: false, role: "image", tags: ["示意图"] }] }], { author: "system", label: "测试示意图" });
    return { assetId: id, image: png, at: 1, seconds, problems: [], reused: false };
  };
  // the code-animation session's renderVibeShot: the same picture, plus the shot's own effects and, for the first, the opening check
  filmSource.vibe = () => async (svc, x) => {
    if (hold) {
      x.onProgress?.(0.3, "复查小样", { round: 2, of: 3, step: "review" });
      // held, until let go or stopped (the real one stops writing, checking and rendering at once)
      const held = hold;
      await new Promise<void>((r) => { void held.then(r); x.signal?.addEventListener("abort", () => r(), { once: true }); });
      if (x.signal?.aborted) throw new Error("停下了");
    }
    const shot = x.script[x.index]!;
    const seconds = +(x.bars * x.grid.bar).toFixed(3);
    const result = await filmSource.code(svc, { projectId: x.projectId, storyboardId: x.storyboardId, shotId: x.shotId, index: x.index + 1, method: "code", seconds, width: x.size.width, height: x.size.height, fps: x.fps ?? 30, picture: shot.picture, narration: shot.narration });
    vibes.push({ shotId: x.shotId, size: `${x.size.width}x${x.size.height}`, index: x.index, bars: x.bars, chars: x.voice.chars.length, offset: x.voice.offset, ...(x.reviewer === false ? { reviewer: false as const } : {}), ...(x.effort ? { effort: x.effort } : {}), ...(x.force ? { force: true } : {}), ...(x.previous ? { previous: x.previous.assetId } : {}) });
    return {
      result,
      sfx: [...(x.index > 0 ? [{ at: 0, id: "whoosh" as const, why: "换镜" }] : []), { at: 0.51, id: "tick" as const, why: "数字跳", exact: true }],
      ...(x.index === 0 ? { hook: { guess: "冰为什么会浮", stay: 7, why: "开头就是问题", ok: true, problem: "" } } : {}),
    };
  };
});

afterAll(async () => {
  await rm(DATA_ROOT, { recursive: true, force: true });
});

const waitDone = async (jobId: string) => {
  const done = await services.jobs.wait(jobId, 60_000);
  if (done.status === "error") throw new Error(done.message ?? "job failed");
  return done;
};

describe("三步的数据", () => {
  it("knows the stage from the data", () => {
    const b = { shots: [], producing: false, compose: { at: undefined }, film: undefined } as unknown as Storyboard;
    expect(stageOf(b)).toBe("direction");
    expect(stageOf({ ...b, shots: [shotFromVibe(SCRIPT[0]!)] })).toBe("board");
    expect(stageOf({ ...b, shots: [shotFromVibe(SCRIPT[0]!)], producing: true })).toBe("film");
  });

  it("turns a VibeShot into a shot and back", () => {
    const s = shotFromVibe(SCRIPT[2]!);
    expect(s.method).toBe("code");
    expect(s.mood).toBe("反差");
    expect(vibeOf(s)).toEqual({ ...SCRIPT[2], beats: SCRIPT[2]!.beats });
  });

  it("drops the labels the AI puts in front of a direction's name", () => {
    expect(cleanName("推荐｜冰块的行李箱")).toBe("冰块的行李箱");
    expect(cleanName("大胆版：水分子的撑场舞")).toBe("水分子的撑场舞");
    expect(cleanName("弹珠台")).toBe("弹珠台");
  });

  it("keeps the chat short", () => {
    let b = { chat: [] } as unknown as Storyboard;
    for (let i = 0; i < 90; i++) b = withChat(b, { who: "me", text: `第 ${i} 句` });
    expect(b.chat).toHaveLength(80);
    expect(b.chat.at(-1)!.text).toBe("第 89 句");
  });

  it("times each shot to half bars, with one more bar at the end", () => {
    const music = MusicSpec.parse({ bpm: 96, root: "D", scale: "minor", progression: [1, 6, 3, 7], palette: "pluck", seed: 1 });
    const shots = SCRIPT.map((v) => shotFromVibe(v));
    const voices = shots.map((s) => ({ file: "x", seconds: Array.from(s.narration).length / 4.5, text: s.narration, voice: "v", chars: [] }));
    const plan = planFilm(shots, voices, music);
    const bar = musicGrid(music, 1).bar;
    for (const p of plan.planned) {
      expect(Number.isInteger(p.bars * 2)).toBe(true);
      expect(p.seconds).toBeCloseTo(p.bars * bar, 3);
      // the voice fits inside its shot
      expect(p.seconds).toBeGreaterThan(p.voice!.seconds);
    }
    expect(plan.planned[1]!.start).toBeCloseTo(plan.planned[0]!.seconds, 3);
    const end = plan.planned.at(-1)!;
    expect(plan.total).toBeCloseTo(end.start + end.seconds + bar, 3);
  });
});

describe("一句话 → 方向 → 分镜 → 成片", () => {
  let id = "";

  it("starts from one sentence and comes back with 3 directions", async () => {
    const r = await startFilm(services, { topic: "给初中生讲为什么天空是蓝的", notes: "不要公式" });
    id = r.board.id;
    await waitDone(r.job.id);
    const b = await boardView(services, id);
    expect(b.stage).toBe("direction");
    expect(b.directions.map((d) => d.name)).toEqual(["弹珠台", "抬头 40 秒", "如果空气换一种"]);
    expect(b.oneThing?.core).toContain("蓝光");
    // the user's own words go to the AI first
    expect(asked.find((a) => a.kind === "directions")!.prompt).toContain("不要公式");
    expect(b.chat[0]).toMatchObject({ who: "me" });
    expect(b.chat.at(-1)).toMatchObject({ who: "ai" });
    expect(b.chat.at(-1)!.did.length).toBeGreaterThan(0);
  });

  it("keeps a direction whose words run long, cut to size (Codex wrote 600+ characters of beats, 11-11)", async () => {
    const real = (await boards().get(id)).directions[0]!;
    const d = directionFrom({ ...real, beats: "节拍".repeat(400), why: "因为".repeat(300) });
    expect(d.beats).toHaveLength(600);
    expect(d.why).toHaveLength(400);
    expect(d.name).toBe(real.name);
    expect(d.style).toEqual(real.style);
  });

  it("writes each direction's storyboard and puts a still of its first shot on the card, animating nothing", async () => {
    await sampled(id);
    const b = await boards().get(id);
    expect(Object.keys(b.scripts).sort()).toEqual(["0", "1", "2"]);
    expect(Object.keys(b.samples).sort()).toEqual(["0", "1", "2"]);
    expect(asked.filter((a) => a.kind === "script")).toHaveLength(3);
    // only the first shot of each, each in its own picture size; no animation at all
    const openings = stills.filter((v) => v.shotId.startsWith("opening-"));
    expect(openings.map((v) => v.shotId).sort()).toEqual(["opening-0", "opening-1", "opening-2"]);
    expect(openings.every((v) => v.index === 0 && v.captions === false)).toBe(true);
    expect(vibes).toHaveLength(0);
    for (const s of Object.values(b.samples)) expect(s).toMatchObject({ still: true, assetId: expect.stringMatching(/^ast_still_/) });
    const size = (i: number) => openings.find((v) => v.shotId === `opening-${i}`)!.size;
    expect([size(0), size(1), size(2)]).toEqual(["1920x1080", "1080x1920", "1080x1920"]);
    // the board is still open: nothing is claimed
    expect((await boardView(services, id)).running).toBe(false);
    // each step written down with its time (where a slow run spent it)
    const steps = (await readFile(join(await boards().filesDir(id), "steps.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { at: string; step: string; direction?: number });
    for (const step of ["方向：写分镜开始", "方向：写分镜完", "方向：第 1 镜示意图开始", "方向：第 1 镜示意图出完"]) {
      expect(steps.filter((x) => x.step === step).map((x) => x.direction).sort()).toEqual([1, 2, 3]);
    }
    expect(steps.every((x) => !Number.isNaN(Date.parse(x.at)))).toBe(true);
  });

  it("writes a direction's storyboard again when it comes back too short to be a film", async () => {
    const { writeDirectionScript } = await import("../src/workbenches/storyboard/vibe.ts");
    short = 1;
    const before = asked.filter((a) => a.kind === "script").length;
    const script = await writeDirectionScript(services, await boards().get(id), 0);
    expect(asked.filter((a) => a.kind === "script").length).toBe(before + 2);
    expect(asked.filter((a) => a.kind === "script").at(-1)!.prompt).toContain("至少 4 镜");
    expect(script).toHaveLength(4);
  });

  it("asks for 3 new directions without the ones shown", async () => {
    await waitDone((await directionsJob(services, await boards().get(id), { more: true })).id);
    expect(asked.filter((a) => a.kind === "directions").at(-1)!.prompt).toContain("不要用：弹珠台、抬头 40 秒、如果空气换一种");
    // new directions: the old scripts and openings are dropped and made again
    await sampled(id);
    const b = await boards().get(id);
    expect(Object.keys(b.samples)).toHaveLength(3);
    // 3 with the first directions, 2 for the one that came back short, 3 with the new directions
    expect(asked.filter((a) => a.kind === "script")).toHaveLength(8);
  });

  it("writes the board for the chosen direction, the picture size following it", async () => {
    const scripts = asked.filter((a) => a.kind === "script").length;
    vibes.length = 0;
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    // the direction's storyboard was written with its opening: choosing it asks the AI nothing again
    expect(asked.filter((a) => a.kind === "script")).toHaveLength(scripts);
    const b = await boardView(services, id);
    expect(b.stage).toBe("board");
    expect(b.shots).toHaveLength(4);
    expect(b.turn).toBe(3);
    expect(b.landing).toBe(4);
    expect(b.brief.ratio).toBe("16:9");
    expect(b.music?.bpm).toBe(96);
    const p = await services.store.get(b.projectId);
    expect([p.settings.width, p.settings.height]).toEqual([1920, 1080]);
    expect(b.chat.at(-1)!.text).toContain("第 3 镜出意外");
  });

  it("puts a still on every shot right after the board is written, and animates nothing until 生成成品", async () => {
    stills.length = 0;
    await stilled(id);
    const b = await boardView(services, id);
    expect(b.shots.every((s) => s.frame.status === "ok" && s.frame.assetId?.startsWith("ast_still_") && s.frame.key)).toBe(true);
    expect(stills.map((v) => v.index).sort()).toEqual([0, 1, 2, 3]);
    expect(boardVibes()).toHaveLength(0);
    expect(b.shots.every((s) => s.clip.status === "none")).toBe(true);
    expect(b.chat.at(-1)!.did).toContain("每镜先出一张示意图，点「生成成品」才做成动画");
    // the first shot's still is asked for exactly as the direction's was: the motion side's draft is the same page
    const opening = stills.find((v) => v.shotId === "opening-0");
    const first = stills.find((v) => v.index === 0 && !v.shotId.startsWith("opening-"))!;
    expect(first).toMatchObject({ script0: opening?.script0 ?? first.script0, size: "1920x1080", style: opening?.style ?? first.style, captions: false });
    // stills are no film: the board stays open for changes
    expect(b.stage).toBe("board");
    expect(b.running).toBe(false);
    // the board and its picture size, then all the stills (the images too): one undo step each
    expect((await services.store.history(b.projectId)).undo.slice(0, 2).map((t) => t.label)).toEqual(["分镜：出示意图", "分镜：按「弹珠台」写分镜"]);
    // nothing to put a still on: no job
    expect((await boardView(services, id)).stillsJob).toBeUndefined();
  });

  it("changes one shot from one sentence, leaving the others", async () => {
    const before = await boards().get(id);
    const last = before.shots[3]!;
    await waitDone((await askJob(services, id, "蓝光两个字再大一点", last.id)).id);
    const b = await boards().get(id);
    expect(b.shots[3]!.picture).toContain("放大一倍");
    expect(b.shots.slice(0, 3).map((s) => s.picture)).toEqual(before.shots.slice(0, 3).map((s) => s.picture));
    expect(b.chat.at(-2)).toMatchObject({ who: "me", text: "第 4 镜：蓝光两个字再大一点" });
    expect(b.chat.at(-1)!.did).toContain("改了第 4 镜，其余没动");
    // only the changed shot gets a still again
    stills.length = 0;
    await stilled(id);
    expect(stills.map((v) => v.index)).toEqual([3]);
    expect(boardVibes()).toHaveLength(0);
  });

  it("makes the film as a project: picture, music, effects, a silent voice track and captions", async () => {
    made.length = 0;
    const steps = (await services.store.history((await boards().get(id)).projectId)).undo.length;
    const job = await filmJob(services, id);
    await waitDone(job.id);
    const b = await boardView(services, id);
    // the whole film (imports, clips, captions, the export) is one undo step
    const h = (await services.store.history(b.projectId)).undo;
    expect(h.length - steps).toBe(1);
    expect(h[0]!.label).toBe("分镜：生成成品");
    expect(b.stage).toBe("film");
    expect(b.producing).toBe(false);
    // the film animates every shot (from its still's page on the motion side)
    expect(made).toHaveLength(4);
    expect(boardVibes().map((v) => v.index).sort()).toEqual([0, 1, 2, 3]);
    // the first film: every shot with the default thinking (only shots made again think low)
    expect(boardVibes().filter((v) => v.effort || v.force)).toEqual([]);
    expect(b.shots.every((s) => s.clip.effort === undefined)).toBe(true);
    // the stills stay where they were
    expect(b.shots.every((s) => s.frame.assetId?.startsWith("ast_still_"))).toBe(true);
    const p = await services.store.get(b.projectId);
    const kind = (k: string) => p.tracks.filter((t) => t.kind === k);
    const video = kind("video").flatMap((t) => t.clips);
    // one clip a shot, plus the held last frame for the closing bar
    expect(video.length).toBeGreaterThanOrEqual(4);
    const music = kind("music").flatMap((t) => t.clips);
    expect(music).toHaveLength(1);
    expect(music[0]!.start).toBe(0);
    expect(music[0]!.duration / 1e6).toBeCloseTo(b.film!.seconds, 1);
    // the shot's own effects (an exact one stays where the page put it) and a whoosh at every cut after the first
    expect(kind("sfx").flatMap((t) => t.clips).length).toBe(7);
    expect(b.film!.sfx).toBe(7);
    expect(b.film!.hook).toMatchObject({ guess: "冰为什么会浮", ok: true });
    // renderVibeShot got half bars, the voice's character times and the 0.25 s lead
    expect(vibes.every((v) => Number.isInteger(v.bars * 2) && v.chars > 0 && v.offset === 0.25)).toBe(true);
    // music only (the default): the voice is there for timing, its track silent
    const voice = kind("voice");
    expect(voice.length).toBeGreaterThan(0);
    expect(voice.every((t) => t.muted)).toBe(true);
    const caps = kind("caption").flatMap((t) => t.clips).sort((x, y) => x.start - y.start);
    expect(caps.length).toBeGreaterThan(0);
    expect(caps[0]!.start).toBe(0);
    expect(caps.map((c) => c.text).join("")).toContain("天空明明可以是任何颜色");
    // every shot is whole half-bars long
    for (const s of b.shots) expect(Number.isInteger(s.bars! * 2)).toBe(true);
    expect(b.film!.checkup?.suggest[0]).toContain("空转");
    expect(b.compose.exported?.path).toBe(`/tmp/${b.projectId}.mp4`);
    expect(b.chat.at(-1)!.text).toContain("成片好了");
    expect(b.chat.at(-1)!.did.join("\n")).toContain("旁白用本机声音");
  });

  it("makes nothing again for an unchanged board", async () => {
    made.length = 0;
    await waitDone((await filmJob(services, id)).id);
    expect(made).toHaveLength(0);
  });

  it("keeps the board in the project: the film is one undo step with the timeline, each picture and voice marked with its shot", async () => {
    const b = await boards().get(id);
    const p = await services.store.get(b.projectId);
    expect(p.storyboard).toMatchObject({ id, name: b.name });
    expect(p.storyboard).not.toHaveProperty("projectId");
    // the second film took the first one's place: one picture a shot, each marked with the shot it was made for
    const video = p.tracks.filter((t) => t.kind === "video").flatMap((t) => t.clips);
    for (const s of b.shots) expect(video.filter((c) => c.shotId === s.id && !c.label?.includes("停住"))).toHaveLength(1);
    const shots = new Set(b.shots.map((s) => s.id));
    expect(p.tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips).every((c) => shots.has(c.shotId ?? ""))).toBe(true);
    // undo back past 「分镜：生成成品」: the timeline and the board go back together, to the first film
    const second = b.compose.clipIds;
    const steps = (await services.store.history(b.projectId)).undo.findIndex((t) => t.label === "分镜：生成成品") + 1;
    expect(steps).toBe(1);
    for (let k = 0; k < steps; k++) await services.store.undo(b.projectId);
    const back = await boards().get(id);
    const was = new Set((await services.store.get(b.projectId)).tracks.flatMap((t) => t.clips.map((c) => c.id)));
    expect(back.compose.clipIds.some((x) => second.includes(x))).toBe(false);
    expect(back.compose.clipIds.every((x) => was.has(x))).toBe(true);
    expect(second.some((x) => was.has(x))).toBe(false);
    for (let k = 0; k < steps; k++) await services.store.redo(b.projectId);
    expect((await boards().get(id)).compose.clipIds).toEqual(second);
  });

  it("redoes only the shots a sentence changed", async () => {
    await waitDone((await askJob(services, id, "开头更抓人")).id);
    const b = await boards().get(id);
    expect(b.shots[0]!.narration).toBe("你抬头看到的蓝，其实是空气挑出来的。");
    // the changed shot's still is out again; nothing is animated before 生成成品
    made.length = 0;
    stills.length = 0;
    await stilled(id);
    expect(stills.map((v) => v.index)).toEqual([0]);
    expect(made).toHaveLength(0);
    vibes.length = 0;
    await waitDone((await filmJob(services, id)).id);
    expect(made.map((m) => m.split("@")[0])).toEqual(["1"]);
    // a shot animated before and changed since is made again with low thinking, from scratch (its words changed)
    expect(boardVibes()).toMatchObject([{ index: 0, effort: "low" }]);
    expect(boardVibes()[0]!.previous).toBeUndefined();
    expect((await boards().get(id)).shots[0]!.clip.effort).toBe("low");
  });

  it("switches to music + voice without drawing anything again", async () => {
    made.length = 0;
    const before = exported.length;
    const r = await soundJob(services, id, "voice");
    await waitDone(r.job!.id);
    const b = await boards().get(id);
    expect(b.compose.sound).toBe("voice");
    expect(b.film!.sound).toBe("voice");
    const p = await services.store.get(b.projectId);
    expect(p.tracks.filter((t) => t.kind === "voice").some((t) => !t.muted)).toBe(true);
    // the music sits under the voice (the measured gap decides; here the stand-in says 20 dB, so it is raised 6 dB)
    expect(p.tracks.find((t) => t.kind === "music")!.clips[0]!.volume).toBeCloseTo(1.995, 2);
    expect(made).toHaveLength(0);
    expect(exported.length).toBe(before + 1);
  });
});

describe("在剪辑台的项目里做分镜（分镜看法、左侧对话）", () => {
  const app = new Hono();
  let pid = "";
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(`/api/projects/${pid}/storyboard${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
    return (await r.json()) as Record<string, unknown> & { error?: string; job?: { id: string }; storyboard?: { id: string; projectId: string; stage: string; directions: unknown[]; shots: unknown[] } | null };
  };

  beforeAll(async () => {
    registerRoutes(app, services);
    pid = (await services.store.create("首页一句话", { width: 1920, height: 1080, fps: 30 })).id;
  });

  it("has no storyboard until one is started, then starts it in this project", async () => {
    expect((await call("GET", "")).storyboard).toBeNull();
    // the chat's AI looking first gets an answer, not an error
    expect(await callTool("storyboard_get", { projectId: pid }, { author: "codex", services, surface: "app" })).toMatchObject({ storyboard: null });
    const before = (await services.store.list()).length;
    const r = await call("POST", "/start", { topic: "给初中生讲为什么天空是蓝的" });
    await waitDone(r.job!.id);
    // no new project: the storyboard lives in the one open in the editor
    expect((await services.store.list()).length).toBe(before);
    const v = (await call("GET", "")).storyboard!;
    expect(v.projectId).toBe(pid);
    expect(v.stage).toBe("direction");
    expect(v.directions).toHaveLength(3);
    await sampled(v.id);
  });

  it("does not start a second storyboard in the same project", async () => {
    expect((await call("POST", "/start", { topic: "再来一个" })).error).toContain("已经有分镜");
  });

  it("goes on by project: choose, then the tools find it by project too", async () => {
    await waitDone((await call("POST", "/choose", { index: 0 })).job!.id);
    const v = (await call("GET", "")).storyboard!;
    expect(v.stage).toBe("board");
    await stilled(v.id);
    const got = (await callTool("storyboard_get", { projectId: pid }, { author: "codex", services, surface: "app" })) as { projectId: string; stage: string; page: string; shots: unknown[] };
    expect(got.projectId).toBe(pid);
    expect(got.stage).toContain("board");
    expect(got.shots).toHaveLength(4);
    // the link opens the editor on this project, in its 分镜 view
    expect(got.page).toContain(`project=${pid}`);
    expect(got.page).toContain("view=storyboard");
  });

  it("asks the tool to start in the current project and refuses a second one", async () => {
    await expect(callTool("storyboard_start", { projectId: pid, topic: "又一个想法" }, { author: "codex", services, surface: "app" })).rejects.toThrow("已经有分镜");
  });
});

describe("右边点了、对话里又说一次：接上同一件事，不重做（在哪边选都算选了）", () => {
  let id = "";

  beforeAll(async () => {
    const pid = (await services.store.create("两边都点", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
  });

  it("joins 换三个 already under way", async () => {
    const b = await boards().get(id);
    const first = await directionsJob(services, b, { more: true });
    expect((await boardView(services, id)).writingFor).toBe("directions");
    const again = await directionsJob(services, b, { more: true });
    expect(again.id).toBe(first.id);
    await waitDone(first.id);
    await sampled(id);
  });

  it("joins the direction being written, and does not write it again once written", async () => {
    const b = await boards().get(id);
    const scripts = asked.filter((a) => a.kind === "script").length;
    const first = await chooseJob(services, b, 1);
    expect(await boardView(services, id)).toMatchObject({ writingFor: "choose", choosing: 1 });
    // the chat's AI picks the same one a moment later: the same job
    expect((await chooseJob(services, b, 1)).id).toBe(first.id);
    await waitDone(first.id);
    await stilled(id);
    const written = await boards().get(id);
    expect(written.chosen).toBe(1);
    // later still (the AI was busy): nothing is written again
    const late = (await callTool("storyboard_choose", { projectId: written.projectId, n: 2 }, { author: "codex", services, surface: "app" })) as { result?: unknown; board: { stage: string } };
    expect(late.board.stage).toContain("board");
    expect((await boards().get(id)).rev).toBe(written.rev);
    expect(asked.filter((a) => a.kind === "script")).toHaveLength(scripts);
    // another direction is a real change: written for it
    const other = await chooseJob(services, await boards().get(id), 0);
    expect(other.id).not.toBe(first.id);
    await waitDone(other.id);
    expect((await boards().get(id)).chosen).toBe(0);
    await stilled(id);
  });

  it("picked again from the other side once written (a real project, 11-11): the board stays, the stills go on", async () => {
    let release = () => {};
    holdStill = new Promise<void>((r) => { release = r; });
    try {
      // picked on the right; written; the stills being drawn
      const first = await chooseJob(services, await boards().get(id), 2);
      await waitDone(first.id);
      const job = (await boardView(services, id)).stillsJob!;
      expect(services.jobs.get(job)?.status).toBe("running");
      // what the page shows meanwhile: three shots at a time 正在出示意图, the rest 排队
      const working = async () => (await boards().get(id)).shots.filter((s) => s.frame.status === "working").length;
      await expect.poll(working, { timeout: 30_000 }).toBe(3);
      expect((await boards().get(id)).shots.filter((s) => s.frame.status === "waiting")).toHaveLength(1);
      const written = await boards().get(id);
      const scripts = asked.filter((a) => a.kind === "script").length;
      // 11 minutes later the same one in the chat (the AI's tool), and once more on the right (the page's route)
      const late = (await callTool("storyboard_choose", { projectId: written.projectId, n: 3 }, { author: "codex", services, surface: "app" })) as { result?: { already?: boolean } };
      expect(late.result?.already).toBe(true);
      const app = new Hono();
      registerRoutes(app, services);
      const r = await app.request(`/api/projects/${written.projectId}/storyboard/choose`, { method: "POST", body: JSON.stringify({ index: 2 }), headers: { "content-type": "application/json" } });
      expect(r.status).toBe(200);
      // nothing written again, the stills not restarted
      expect((await boards().get(id)).rev).toBe(written.rev);
      expect(asked.filter((a) => a.kind === "script")).toHaveLength(scripts);
      expect((await boardView(services, id)).stillsJob).toBe(job);
      expect(services.jobs.get(job)?.status).toBe("running");
    } finally {
      holdStill = null;
      release();
    }
    await stilled(id);
    expect((await boards().get(id)).shots.every((s) => s.frame.status === "ok")).toBe(true);
  });

  it("while the film is made: each shot its round and step, the film how far and about how long", async () => {
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    try {
      const job = await filmJob(services, id);
      const held = async () => Object.values((await boardView(services, id)).now ?? {}).filter((x) => x.round === 2 && x.of === 3 && x.step === "review").length;
      await expect.poll(held, { timeout: 30_000 }).toBe(3);
      const v = await boardView(services, id);
      expect(v.running).toBe(true);
      expect(v.pace).toMatchObject({ total: 4, working: 3 });
      expect(v.pace!.done + v.pace!.working).toBeLessThanOrEqual(4);
      expect(v.pace!.etaSeconds).toBeGreaterThan(0);
      const told = (await callTool("storyboard_get", { projectId: v.projectId }, { author: "codex", services, surface: "app" })) as { progress?: string };
      expect(told.progress).toMatch(/^动画 \d\/4 镜做好，3 镜在做，大约还要 \d+ 分钟$/);
      release();
      await waitDone(job.id);
    } finally {
      hold = null;
      release();
    }
  });

  it("switching to another direction says first what is lost, and goes on only once the user agreed", async () => {
    const before = await boards().get(id);
    const made = before.shots.filter((x) => x.clip.assetId).length;
    expect(made).toBeGreaterThan(0);
    const pid = before.projectId;
    // the chat's AI: nothing happens, it gets the words to ask with
    const ask = (await callTool("storyboard_choose", { projectId: pid, n: 1 }, { author: "codex", services, surface: "app" })) as { needsOk?: string };
    expect(ask.needsOk).toContain(`换成「${before.directions[0]!.name}」会按它重写分镜，已经画好的 ${made} 镜画面不再用`);
    expect((await boards().get(id)).rev).toBe(before.rev);
    // the page without the user's OK: refused, with the same words
    const app = new Hono();
    registerRoutes(app, services);
    const refused = await app.request(`/api/projects/${pid}/storyboard/choose`, { method: "POST", body: JSON.stringify({ index: 0 }), headers: { "content-type": "application/json" } });
    expect(((await refused.json()) as { error?: string }).error).toContain(`已经画好的 ${made} 镜画面不再用`);
    expect((await boards().get(id)).rev).toBe(before.rev);
    // agreed: written for it
    const agreed = (await callTool("storyboard_choose", { projectId: pid, n: 1, replace: true }, { author: "codex", services, surface: "app" })) as { board: { direction?: { name: string } } };
    expect(agreed.board.direction?.name).toBe(before.directions[0]!.name);
    expect((await boards().get(id)).chosen).toBe(0);
    await stilled(id);
  });

  it("knows a board written for a direction without memory, also an old one without its name", () => {
    const shots = [{}] as Storyboard["shots"];
    const directions = [{ name: "甲" }, { name: "乙" }] as Storyboard["directions"];
    expect(writtenFor({ chosen: 1, chosenName: "乙", directions, shots }, 1)).toBe(true);
    // 换三个 after it: the same place holds another direction now
    expect(writtenFor({ chosen: 1, chosenName: "旧的", directions, shots }, 1)).toBe(false);
    // before 11-11 the name was not kept
    expect(writtenFor({ chosen: 1, directions, shots }, 1)).toBe(true);
    expect(writtenFor({ chosen: 1, directions, shots: [] }, 1)).toBe(false);
    expect(writtenFor({ chosen: 0, directions, shots }, 1)).toBe(false);
  });

  it("joins the film being made", async () => {
    const first = await filmJob(services, id);
    expect((await filmJob(services, id)).id).toBe(first.id);
    await waitDone(first.id);
  });
});

describe("示意图和单独做一镜的动画（设计稿）", () => {
  const app = new Hono();
  let id = "";
  let pid = "";
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(`/api/projects/${pid}/storyboard${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
    return (await r.json()) as Record<string, unknown> & { error?: string; job?: { id: string }; stopped?: boolean };
  };
  const shot = async (n: number) => (await boards().get(id)).shots[n - 1]!;

  beforeAll(async () => {
    registerRoutes(app, services);
    pid = (await services.store.create("示意图", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    // the third shot's still has a hard fault (a word off the screen)
    faulty.add(SCRIPT[2]!.picture);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
  });

  afterAll(() => faulty.clear());

  it("puts no image on a shot whose still has a hard fault: the card says why, and it is not tried again for the same words", async () => {
    const s = await shot(3);
    expect(s.frame).toMatchObject({ status: "failed", error: "有字出了画面" });
    expect(s.frame.assetId).toBeUndefined();
    // opening the board again (the page reads it) does not try it again
    stills.length = 0;
    await call("GET", "");
    await stilled(id);
    expect(stills).toHaveLength(0);
  });

  it("an edit by hand gets that shot's still again, the others keep theirs; one ⌘Z takes back both", async () => {
    stills.length = 0;
    const s = await shot(2);
    const before = s.frame.assetId;
    const pid0 = (await boards().get(id)).projectId;
    const r = await call("PATCH", `/shots/${s.id}`, { lines: ["一把彩色弹珠"] });
    expect(r.error).toBeUndefined();
    await stilled(id);
    expect(stills.map((v) => v.index)).toEqual([1]);
    expect((await shot(2)).frame).toMatchObject({ status: "ok", assetId: expect.not.stringMatching(before ?? "-") });
    // the new still is the picture redone: the edit's mark goes, so the AI is not told the picture is still to be redone
    expect((await shot(2)).stale).not.toContain("frame");
    // the edit and its still are one step
    expect((await services.store.history(pid0)).undo[0]!.label).toBe("分镜：改第 2 镜");
    await services.store.undo(pid0);
    expect(await shot(2)).toMatchObject({ lines: s.lines, frame: { assetId: before } });
    await services.store.redo(pid0);
    // the narration alone (the captions) is not on the still: no new one
    stills.length = 0;
    await call("PATCH", `/shots/${s.id}`, { narration: "阳光像一把彩色弹珠。" });
    await stilled(id);
    expect(stills).toHaveLength(0);
  });

  it("edits while the stills are out: each shot ends with the still for its words now, none for words since gone", async () => {
    let release = () => {};
    holdStill = new Promise<void>((r) => { release = r; });
    try {
      stills.length = 0;
      const one = await shot(1);
      const two = await shot(2);
      // shot 1 changed: its still is being drawn (held); changed again meanwhile, and shot 2 too
      await call("PATCH", `/shots/${one.id}`, { lines: ["好友有多少"] });
      const job = (await boardView(services, id)).stillsJob!;
      expect(job).toBeTruthy();
      await expect.poll(async () => (await shot(1)).frame.status, { timeout: 15_000 }).toBe("working");
      await call("PATCH", `/shots/${one.id}`, { lines: ["好友到底有多少"] });
      await call("PATCH", `/shots/${two.id}`, { lines: ["弹珠"] });
      // one job: the edits are picked up by the one already out
      expect((await boardView(services, id)).stillsJob).toBe(job);
      // shot 2's still is for its old words: not shown as its picture until drawn again
      expect((await boardView(services, id)).staleStills).toContain(two.id);
    } finally {
      holdStill = null;
      release();
    }
    await stilled(id);
    const b = await boardView(services, id);
    expect(b.staleStills).toBeUndefined();
    expect((await shot(1)).frame.status).toBe("ok");
    expect((await shot(2)).frame.status).toBe("ok");
    // shot 1 drawn for its first words (thrown away) and its last; shot 2 once
    expect(stills.filter((v) => v.index === 0)).toHaveLength(2);
    expect(stills.filter((v) => v.index === 1)).toHaveLength(1);
    expect(JSON.parse(stills.filter((v) => v.index === 0).at(-1)!.script0).lines).toEqual(["好友到底有多少"]);
  });

  it("an edit by hand stops that shot's own animation (it was for the old words)", async () => {
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    try {
      const s = await shot(1);
      const job = await animateJob(services, id, s.id);
      await expect.poll(async () => (await boardView(services, id)).now?.[s.id]?.step, { timeout: 30_000 }).toBe("review");
      const edited = call("PATCH", `/shots/${s.id}`, { narration: "你有多少个真朋友？" });
      // the animation stops before the edit lands
      await expect.poll(() => services.jobs.get(job.id)?.status, { timeout: 15_000 }).toBe("error");
      release();
      expect((await edited).error).toBeUndefined();
      const after = await shot(1);
      expect(after.narration).toBe("你有多少个真朋友？");
      expect(after.clip.status).toBe("none");
      expect((await boardView(services, id)).animating).toBeUndefined();
    } finally {
      hold = null;
      release();
    }
  });

  it("animates one shot on its own: the others keep their stills, the film then uses it as it is", async () => {
    vibes.length = 0;
    const s = await shot(2);
    const r = await call("POST", `/shots/${s.id}/animate`);
    expect(r.job?.id).toBeTruthy();
    expect((await boardView(services, id)).animating).toEqual([s.id]);
    await waitDone(r.job!.id);
    const b = await boards().get(id);
    expect(b.shots[1]!.clip).toMatchObject({ status: "ok", assetId: expect.stringMatching(/^ast_shot_/) });
    expect(b.shots.filter((x) => x.clip.status === "ok")).toHaveLength(1);
    expect(boardVibes().map((v) => v.index)).toEqual([1]);
    // timed as the film would time it: its voice read, its bars whole halves
    expect(boardVibes()[0]!.chars).toBeGreaterThan(0);
    expect(Number.isInteger(b.shots[1]!.bars! * 2)).toBe(true);
    // the still is kept under it; the others not touched
    expect(b.shots[1]!.frame.status).toBe("ok");
    expect((await boardView(services, id)).animating).toBeUndefined();
    // a single shot is its own undo step
    expect((await services.store.history(b.projectId)).undo[0]!.label).toBe("分镜：做第 2 镜的动画");
  });

  it("stops one shot's animation: it goes back to its still", async () => {
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    try {
      const s = await shot(4);
      const job = await animateJob(services, id, s.id);
      await expect.poll(async () => (await boardView(services, id)).now?.[s.id]?.step, { timeout: 30_000 }).toBe("review");
      // clicked twice: the same job
      expect((await animateJob(services, id, s.id)).id).toBe(job.id);
      expect((await call("POST", "/stop", { shotId: s.id })).stopped).toBe(true);
      release();
      await services.jobs.wait(job.id, 60_000);
      const after = await shot(4);
      expect(after.clip.status).toBe("none");
      expect(after.frame.status).toBe("ok");
    } finally {
      hold = null;
      release();
    }
  });

  it("the film joins a shot being animated on its own and makes every other shot once", async () => {
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    vibes.length = 0;
    try {
      const s = await shot(1);
      const single = await animateJob(services, id, s.id);
      await expect.poll(async () => (await boardView(services, id)).now?.[s.id]?.step, { timeout: 30_000 }).toBe("review");
      const film = await filmJob(services, id);
      // the shot clicked again while the film is made: the film
      expect((await animateJob(services, id, s.id)).id).toBe(film.id);
      release();
      hold = null;
      await waitDone(single.id);
      await waitDone(film.id);
      // shot 2 was made on its own before: used as it is; shot 1 made once (by its own job), 3 and 4 by the film
      expect(boardVibes().map((v) => v.index).sort()).toEqual([0, 2, 3]);
      expect((await boards().get(id)).film).toBeTruthy();
    } finally {
      hold = null;
      release();
    }
  });
});

describe("单独做的动画说做到哪了（AI 重做第 2、3 镜半小时，对话里只看到「正在等待任务」）", () => {
  it("one sentence on the chat's status line, 动画 n/2 on the page, the same to the AI", async () => {
    const app = new Hono();
    registerRoutes(app, services);
    const pid = (await services.store.create("说进度", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    const shot = async (n: number) => (await boards().get(id)).shots[n - 1]!;
    const tool = async (name: string, input: Record<string, unknown>) => callTool(name, { projectId: pid, ...input }, { author: "codex", services, surface: "app" });
    let release = () => {};
    hold = new Promise<void>((x) => { release = x; });
    try {
      const a = await shot(2), c = await shot(4);
      const ja = await animateJob(services, id, a.id);
      await expect.poll(async () => (await boardView(services, id)).now?.[a.id]?.step, { timeout: 30_000 }).toBe("review");
      // one shot: its round and step, how long so far, about how long still
      await expect.poll(() => services.jobs.get(ja.id)!.message).toMatch(/^正在做第 2 镜的动画 · 第 2\/3 轮 · 自己检查 · 刚开始 · 大约还要 \d+ 分钟$/);
      expect((await boardView(services, id)).singles).toMatchObject({ shots: [2], done: 0, total: 1 });
      // a second one set off while the first runs: one batch; both jobs say both shots at once (not at their next 15-second tick)
      const t = (await tool("storyboard_animate_shot", { shotId: c.id })) as { job: { jobId: string }; next: string };
      await expect.poll(async () => (await boardView(services, id)).now?.[c.id]?.step, { timeout: 30_000 }).toBe("review");
      for (const j of [ja.id, t.job.jobId]) await expect.poll(() => services.jobs.get(j)!.message).toMatch(/^正在做第 2、4 镜的动画 · 0\/2 做好 · 第 [24] 镜第 2\/3 轮 · 自己检查 · (刚开始|已经 \d+ 分钟) · 大约还要 \d+ 分钟$/);
      const v = await boardView(services, id);
      expect(v.singles).toMatchObject({ shots: [2, 4], done: 0, total: 2 });
      expect(v.singles!.etaSeconds).toBeGreaterThanOrEqual(60);
      // the AI: say first what is made and about how long, then wait 5 minutes at a time, saying how far in between
      expect(t.next).toMatch(/先跟用户说一句.*大约还要多久.*可以先去干别的.*wait_job（timeout 300）.*不要不说话连着调/);
      expect(((await tool("storyboard_get", {})) as { progress?: string }).progress).toMatch(/^做第 2、4 镜的动画 · 0\/2 做好/);
      // one stopped: it leaves the batch; the other goes on and says so
      expect((await (await app.request(`/api/projects/${pid}/storyboard/stop`, { method: "POST", body: JSON.stringify({ shotId: c.id }), headers: { "content-type": "application/json" } })).json() as { stopped?: boolean }).stopped).toBe(true);
      await services.jobs.wait(t.job.jobId, 60_000);
      await expect.poll(() => services.jobs.get(ja.id)!.message).toMatch(/^正在做第 2 镜的动画 · 第 2\/3 轮/);
      release();
      await waitDone(ja.id);
      expect((await boardView(services, id)).singles).toBeUndefined();
      // in the board's step log: when each started and how it ended
      const log = (await readFile(join(await boards().filesDir(id), "steps.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { step: string; shot?: number }).filter((x) => x.step.startsWith("单镜动画"));
      expect(log.map((x) => `${x.step}${x.shot}`)).toEqual(["单镜动画：开始2", "单镜动画：开始4", "单镜动画：停下4", "单镜动画：做完2"]);
    } finally {
      hold = null;
      release();
    }
  });
});

describe("单做一镜低思考、更细地再做、换上时间线", () => {
  const app = new Hono();
  let id = "";
  let pid = "";
  const shot = async (n: number) => (await boards().get(id)).shots[n - 1]!;
  const tool = async <T,>(name: string, input: Record<string, unknown>) => (await callTool(name, { projectId: pid, ...input }, { author: "codex", services, surface: "app" })) as T;
  const patch = async (shotId: string, body: Record<string, unknown>) => {
    const r = await app.request(`/api/projects/${pid}/storyboard/shots/${shotId}`, { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    expect(r.status).toBe(200);
    await stilled(id);
  };
  const clips = async (kind: string) => (await services.store.get(pid)).tracks.filter((t) => t.kind === kind).flatMap((t) => t.clips);
  const span = async (n: number) => shotOnTimeline(await boards().get(id), await services.store.get(pid), (await shot(n)).id)!;
  const asset = async (assetId: string | undefined) => (await services.store.get(pid)).assets.find((a) => a.id === assetId)!;
  type Placed = { placed: Array<{ shot: number; longer: number; voice: boolean; already?: boolean }>; notes: string[] };
  /**
   * This Mac's recent shot times, as the test says them: the stand-in shots above are counted when they take a second
   * or more (a busy machine), and then the estimate would be about how busy the machine was, not low against default.
   */
  const shotTimes = async (low: number[], fine: number[]) => {
    const file = join(workbenchDir("storyboard"), "timings.json");
    const was = (await readFile(file, "utf8").then(JSON.parse).catch(() => ({}))) as Record<string, number[]>;
    await writeFile(file, JSON.stringify({ ...was, "shot-low": low, "shot-fine": fine }));
    forgetTimings();
  };

  beforeAll(async () => {
    registerRoutes(app, services);
    pid = (await services.store.create("低思考", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
  });

  it("animates a shot on its own with low thinking; 用更细的再做一次 makes it again from scratch with the default", async () => {
    vibes.length = 0;
    const s = await shot(2);
    await waitDone((await animateJob(services, id, s.id)).id);
    expect(boardVibes()).toMatchObject([{ index: 1, effort: "low" }]);
    expect((await shot(2)).clip.effort).toBe("low");
    // what the page says it takes: low and default thinking apart, from this Mac's own times (about 3.4 against 11
    // minutes, the code-animation session's 11-12 runs)
    await shotTimes([190, 220], [600, 700]);
    const v = await boardView(services, id);
    expect(v.expectShot.low).toEqual({ lo: 171, hi: 242 });
    expect(v.expectShot.fine).toEqual({ lo: 540, hi: 770 });
    expect(v.expectShot.low.hi).toBeLessThan(v.expectShot.fine.lo);
    // asked again while up to date: nothing is made
    vibes.length = 0;
    await waitDone((await animateJob(services, id, s.id)).id);
    expect(boardVibes()).toEqual([]);
    // finer: default thinking, from scratch (not the last page re-rendered), its own undo step
    const r = await tool<{ job: { jobId: string } }>("storyboard_animate_shot", { shotId: s.id, fine: true });
    await waitDone(r.job.jobId);
    expect(boardVibes()).toHaveLength(1);
    expect(boardVibes()[0]).toMatchObject({ index: 1, force: true });
    expect(boardVibes()[0]!.effort).toBeUndefined();
    expect(boardVibes()[0]!.previous).toBeUndefined();
    const after = await shot(2);
    expect(after.clip).toMatchObject({ status: "ok", n: 2 });
    expect(after.clip.effort).toBeUndefined();
    expect((await services.store.history(pid)).undo[0]!.label).toBe("分镜：更细地重做第 2 镜的动画");
  });

  it("puts a shot made again on the timeline: what comes after moves by the difference, its voice and captions follow its new line; one undo step", async () => {
    await waitDone((await filmJob(services, id)).id);
    const s2 = await shot(2);
    // not made again yet: said why
    await expect(tool("storyboard_place_shot", { shotIds: [s2.id] })).resolves.toMatchObject({ placed: [{ shot: 2, already: true }] });
    const before = await span(2);
    const next0 = (await span(3)).start;
    const sfx0 = new Map((await clips("sfx")).map((c) => [c.id, c.start]));
    const total0 = (await boards().get(id)).film!.seconds;
    const oldLine = s2.narration;
    // shot 2 said at length by hand: its animation is to be made again, and put there by the tool, not by hand
    const line = "阳光其实是一把彩色的弹珠，红橙黄绿青蓝紫混在一起，一路撞进空气里，散得到处都是，最后变成了白光。";
    await patch(s2.id, { narration: line });
    await expect(tool("storyboard_place_shot", { shotIds: [s2.id] })).rejects.toThrow("动画还要重做");
    await waitDone((await animateJob(services, id, s2.id)).id);
    const made = await shot(2);
    expect(made.clip.effort).toBe("low");
    const anim = await asset(made.clip.assetId);
    const r = await tool<Placed>("storyboard_place_shot", { shotIds: [s2.id] });
    const delta = anim.duration - (before.end - before.start);
    expect(delta).toBeGreaterThan(0);
    expect(r.placed).toEqual([{ shot: 2, longer: Math.round((delta / 1e6) * 100) / 100, voice: true }]);
    // the shot is its new animation, whole, where it was
    const now = await span(2);
    expect(now.clips.map((c) => c.assetId)).toEqual([anim.id]);
    expect(now.start).toBe(before.start);
    expect(now.end - now.start).toBe(anim.duration);
    // the next shot and every effect after it moved by the difference
    expect((await span(3)).start).toBe(next0 + delta);
    for (const c of await clips("sfx")) {
      const was = sfx0.get(c.id);
      if (was !== undefined && was >= before.end) expect(c.start).toBe(was + delta);
    }
    // the new line is read and captioned; the old one is gone from the timeline
    const voice = (await clips("voice")).find((c) => c.shotId === s2.id)!;
    expect((await asset(voice.assetId)).words!.map((w) => w.text).join("")).toBe(line);
    const caps = (await clips("caption")).filter((c) => c.start >= now.start && c.start < now.end).map((c) => c.text!.replace(/\s/g, ""));
    expect(caps.length).toBeGreaterThan(0);
    expect(caps.every((t) => line.replace(/[，。]/g, "").includes(t.replace(/[，。]/g, "")))).toBe(true);
    expect((await clips("caption")).some((c) => c.text && oldLine.startsWith(c.text))).toBe(false);
    expect((await boards().get(id)).film!.seconds).toBeCloseTo(total0 + delta / 1e6, 0);
    // one undo step takes it all back; done again it is the same
    const h = await services.store.history(pid);
    expect(h.undo[0]!.label).toBe("分镜：第 2 镜换上时间线");
    await services.store.undo(pid);
    expect((await span(2)).end).toBe(before.end);
    expect((await span(3)).start).toBe(next0);
    await services.store.redo(pid);
    expect((await span(3)).start).toBe(next0 + delta);
    await expect(tool("storyboard_place_shot", { shotIds: [s2.id] })).resolves.toMatchObject({ placed: [{ shot: 2, already: true }] });
  });

  it("a shorter one closes up what comes after; the last shot keeps its held last frame, now from the new animation", async () => {
    // shot 2 said in a few words: shorter, the rest closes up (the fake voice names its file by the first 4 characters: not those of a line used before)
    const s2 = await shot(2);
    const before = await span(2);
    const next0 = (await span(3)).start;
    await patch(s2.id, { narration: "白光里藏着彩虹。" });
    await waitDone((await animateJob(services, id, s2.id)).id);
    const anim = await asset((await shot(2)).clip.assetId);
    await tool<Placed>("storyboard_place_shot", { shotIds: [s2.id] });
    const delta = anim.duration - (before.end - before.start);
    expect(delta).toBeLessThan(0);
    expect((await span(3)).start).toBe(next0 + delta);
    // the last shot said at length: its animation is longer, the held last frame stays as long and shows the new one's
    const s4 = await shot(4);
    const last = await span(4);
    expect(last.hold).toBeTruthy();
    const holdLen = last.hold!.duration;
    await patch(s4.id, { narration: "所以天是蓝的，因为空气里那些小小的分子，最爱把蓝光弹得满天都是，抬头就看见了。" });
    await waitDone((await animateJob(services, id, s4.id)).id);
    const anim4 = await asset((await shot(4)).clip.assetId);
    const r = await tool<Placed>("storyboard_place_shot", { shotIds: [s4.id] });
    expect(r.placed[0]!.longer).toBeGreaterThan(0);
    const now = await span(4);
    expect(now.clips[0]!.assetId).toBe(anim4.id);
    expect(now.hold).toBeTruthy();
    expect(now.hold!.duration).toBe(holdLen);
    expect((await asset(now.hold!.assetId)).path).toContain(`-hold-${anim4.id}`);
    expect(now.end - now.start).toBe(anim4.duration + holdLen);
  });

  it("times low and default thinking apart, from this Mac's real runs (a stand-in under a second is not one)", async () => {
    // under load the stand-in shots above can take a second or more and be counted: compare with what is there
    const fine = await expectOf("shot-fine");
    const low = await expectOf("shot-low");
    await recordTiming("shot-low", 0.4);
    expect(await expectOf("shot-low")).toEqual(low);
    await recordTiming("shot-low", 200);
    expect((await expectOf("shot-low")).hi).toBeGreaterThanOrEqual(220);
    expect(await expectOf("shot-fine")).toEqual(fine);
    expect((await boardView(services, id)).expectShot.low).toEqual(await expectOf("shot-low"));
  });
});

describe("示意图出到一半 App 关了", () => {
  // a run cut off now resumes when the app starts (see 八-5 below); these marks have no task behind them (an older version left them)
  it("marks left with no task behind them: drawn when the board is read", async () => {
    const app = new Hono();
    registerRoutes(app, services);
    const pid = (await services.store.create("接着出", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    await waitDone(r.job.id);
    await sampled(r.board.id);
    await waitDone((await chooseJob(services, await boards().get(r.board.id), 0)).id);
    await stilled(r.board.id);
    // as the app left it: two shots still waiting for their still
    await boards().update(r.board.id, (cur) => ({ ...cur, shots: cur.shots.map((s, i) => (i < 2 ? { ...s, frame: { status: "waiting" as const } } : s)) }));
    stills.length = 0;
    const got = (await (await app.request(`/api/projects/${pid}/storyboard`)).json()) as { storyboard: { stillsJob?: string } };
    expect(got.storyboard.stillsJob).toBeTruthy();
    await stilled(r.board.id);
    expect(stills.map((v) => v.index).sort()).toEqual([0, 1]);
    expect((await boards().get(r.board.id)).shots.every((s) => s.frame.status === "ok")).toBe(true);
  });
});

describe("等方向：大约多久、久了重新想（说完一句话那一屏太空）", () => {
  it("says when the writing started and about how long it takes here, and 重新想 starts it again without calling it a failure", async () => {
    const pid = (await services.store.create("等方向", { width: 1920, height: 1080, fps: 30 })).id;
    let release = () => {};
    holdDirections = new Promise<void>((r) => { release = r; });
    try {
      const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
      const v = await boardView(services, r.board.id);
      expect(v.writingFor).toBe("directions");
      expect(Date.parse(v.writingSince!)).toBeLessThanOrEqual(Date.now());
      // the directions written earlier in this file took under a second (stand-ins): not counted, the usual 1–3 minutes
      expect(v.expect).toEqual({ lo: 60, hi: 180 });
      const chat = (await boards().get(r.board.id)).chat.length;
      const again = await retryJob(services, r.board.id);
      expect(again.id).not.toBe(r.job.id);
      expect(services.jobs.get(r.job.id)?.status).toBe("error");
      const w = await boardView(services, r.board.id);
      expect(w.writingJob).toBe(again.id);
      expect(Date.parse(w.writingSince!)).toBeGreaterThanOrEqual(Date.parse(v.writingSince!));
      // stopped by the user: not told in the chat as a failure
      expect((await boards().get(r.board.id)).chat.length).toBe(chat);
      holdDirections = null;
      release();
      await waitDone(again.id);
      const b = await boardView(services, r.board.id);
      expect(b.directions).toHaveLength(3);
      expect(b.writingSince).toBeUndefined();
      expect(b.expect).toBeUndefined();
      await sampled(r.board.id);
    } finally {
      holdDirections = null;
      release();
    }
  });

  it("has nothing to start again when nothing is being written", async () => {
    const pid = (await services.store.create("没在写", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    await waitDone(r.job.id);
    await expect(retryJob(services, r.board.id)).rejects.toThrow("没有在写");
    await sampled(r.board.id);
  });
});

describe("画幅照用户选的（选了横屏，三个方向却出了竖、横、竖）", () => {
  const start = async (name: string, size: { width: number; height: number }, meta?: "footage") => {
    const pid = (await services.store.create(name, { ...size, fps: 30 })).id;
    if (meta) await services.setMeta(pid, { canvas: meta });
    return pid;
  };
  const go = async (pid: string) => {
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    await waitDone(r.job.id);
    await sampled(r.board.id);
    return r.board.id;
  };
  const aspects = async (id: string) => (await boards().get(id)).directions.map((d) => d.aspect);
  const openingSizes = () => stills.filter((v) => v.shotId.startsWith("opening-")).map((v) => v.size);

  it("a landscape project: all three directions, their stills, the board's stills and the animations are landscape; 换三个 too", async () => {
    const pid = await start("横屏", { width: 1920, height: 1080 });
    stills.length = 0;
    const id = await go(pid);
    // the AI wrote 16:9, 9:16, 9:16: the user's own size wins
    expect(await aspects(id)).toEqual(["16:9", "16:9", "16:9"]);
    expect(asked.filter((a) => a.kind === "directions").at(-1)!.prompt).toContain("三个方向都用这个画幅");
    expect(openingSizes()).toEqual(["1920x1080", "1920x1080", "1920x1080"]);
    expect((await boardView(services, id)).aspectFixed).toBe("16:9");
    // picking the second (written as portrait by the AI before): the project stays landscape
    stills.length = 0;
    vibes.length = 0;
    await waitDone((await chooseJob(services, await boards().get(id), 1)).id);
    await stilled(id);
    const p = await services.store.get(pid);
    expect([p.settings.width, p.settings.height]).toEqual([1920, 1080]);
    expect((await boards().get(id)).brief.ratio).toBe("16:9");
    expect(stills.every((v) => v.size === "1920x1080")).toBe(true);
    await waitDone((await animateJob(services, id, (await boards().get(id)).shots[0]!.id)).id);
    expect(boardVibes().every((v) => v.size === "1920x1080")).toBe(true);
    // 换三个: landscape again
    await waitDone((await directionsJob(services, await boards().get(id), { more: true })).id);
    expect(await aspects(id)).toEqual(["16:9", "16:9", "16:9"]);
    await sampled(id);
  });

  it("自动 with nothing to follow: each direction picks its own, and the project follows the one picked", async () => {
    const pid = await start("自动", { width: 1920, height: 1080 }, "footage");
    const id = await go(pid);
    expect(await aspects(id)).toEqual(["16:9", "9:16", "9:16"]);
    expect(asked.filter((a) => a.kind === "directions").at(-1)!.prompt).not.toContain("三个方向都用这个画幅");
    expect((await boardView(services, id)).aspectFixed).toBeUndefined();
    await waitDone((await chooseJob(services, await boards().get(id), 1)).id);
    const p = await services.store.get(pid);
    expect([p.settings.width, p.settings.height]).toEqual([1080, 1920]);
    await stilled(id);
  });

  it("自动 with footage: the size follows the footage, and so do the directions", async () => {
    const pid = await start("自动带素材", { width: 1080, height: 1920 }, "footage");
    await services.store.edit(pid, [{ type: "addAssets", assets: [{ id: "ast_footage", kind: "image", name: "竖拍.jpg", path: "/tmp/none.jpg", duration: 1e6, width: 1080, height: 1920, hasAudio: false, role: "footage" }] }], { author: "user", label: "素材" });
    const id = await go(pid);
    expect(await aspects(id)).toEqual(["9:16", "9:16", "9:16"]);
    expect((await boardView(services, id)).aspectFixed).toBe("9:16");
  });
});

describe("换三个以后旧的留着（旧的还能不能看到）", () => {
  it("keeps the last three batches, newest first, with their storyboards and stills; older ones dropped and counted", () => {
    const d = (name: string) => ({ name }) as Storyboard["directions"][number];
    let b = { directions: [d("甲")], oneThing: undefined, scripts: { "0": [] }, samples: { "0": { assetId: "a1", still: true, seconds: 3 } }, directionsAt: "t1", earlier: [], earlierDropped: 0 } as unknown as Storyboard;
    const next = (names: string[], at: string) => ({ ...b, ...shelveDirections(b, at), directions: names.map(d), directionsAt: at, scripts: {}, samples: {} }) as Storyboard;
    b = next(["乙"], "t2");
    expect(b.earlier.map((x) => x.directions[0]!.name)).toEqual(["甲"]);
    expect(b.earlier[0]).toMatchObject({ at: "t1", samples: { "0": { assetId: "a1" } } });
    b = next(["丙"], "t3");
    b = next(["丁"], "t4");
    b = next(["戊"], "t5");
    expect(b.earlier.map((x) => x.directions[0]!.name)).toEqual(["丁", "丙", "乙"]);
    expect(b.earlierDropped).toBe(1);
    // picked from the second batch back: it comes back, the current one goes in front
    const back = restoreDirections(b, 1, "t6");
    expect(back.directions.map((x) => x.name)).toEqual(["丙"]);
    expect(back.directionsAt).toBe("t3");
    expect(back.earlier.map((x) => x.directions[0]!.name)).toEqual(["戊", "丁", "乙"]);
    expect(back.earlierDropped).toBe(1);
  });

  it("换三个 folds the three before under the new ones; picking one of them writes its board from what was written, the same way", async () => {
    const pid = (await services.store.create("旧的留着", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    const first = await boards().get(id);
    await waitDone((await directionsJob(services, first, { more: true })).id);
    await sampled(id);
    const b = await boards().get(id);
    expect(b.earlier).toHaveLength(1);
    expect(b.earlier[0]!.directions.map((d) => d.name)).toEqual(first.directions.map((d) => d.name));
    expect(Object.keys(b.earlier[0]!.samples)).toHaveLength(3);
    expect(b.earlier[0]!.at).toBe(first.directionsAt);
    // the AI is told about them too
    const told = (await callTool("storyboard_get", { projectId: pid }, { author: "codex", services, surface: "app" })) as { earlier?: Array<{ earlier: number; directions: Array<{ name: string }> }> };
    expect(told.earlier?.[0]?.directions.map((d) => d.name)).toEqual(first.directions.map((d) => d.name));
    // picked from them: no new storyboard written by the AI (it was written while picking)
    const scripts = asked.filter((a) => a.kind === "script").length;
    await waitDone((await chooseEarlierJob(services, b, 0, 2)).id);
    const after = await boards().get(id);
    expect(after.chosenName).toBe(first.directions[2]!.name);
    expect(after.directions.map((d) => d.name)).toEqual(first.directions.map((d) => d.name));
    expect(after.earlier[0]!.directions.map((d) => d.name)).toEqual(b.directions.map((d) => d.name));
    expect(after.shots.length).toBeGreaterThan(0);
    expect(asked.filter((a) => a.kind === "script")).toHaveLength(scripts);
    await stilled(id);
  });

  it("picking an earlier one while the current three's stills are still coming asks first, as switching does", async () => {
    const pid = (await services.store.create("先问", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    let release = () => {};
    holdStill = new Promise<void>((x) => { release = x; });
    try {
      await waitDone((await directionsJob(services, await boards().get(id), { more: true })).id);
      expect((await boardView(services, id)).samplingJob).toBeTruthy();
      const b = await boards().get(id);
      await expect(chooseEarlierJob(services, b, 0, 0)).rejects.toThrow(NeedsOk);
      await expect(chooseEarlierJob(services, b, 0, 0)).rejects.toThrow("会停下它们");
      // the page's route: the same words
      const app = new Hono();
      registerRoutes(app, services);
      const refused = await app.request(`/api/projects/${pid}/storyboard/choose`, { method: "POST", body: JSON.stringify({ index: 0, batch: 0 }), headers: { "content-type": "application/json" } });
      expect(((await refused.json()) as { error?: string }).error).toContain("示意图还在出");
      expect((await boards().get(id)).rev).toBe(b.rev);
      // agreed: the stills stop, the earlier one is written
      release();
      holdStill = null;
      await waitDone((await chooseEarlierJob(services, await boards().get(id), 0, 0, { replace: true })).id);
      expect((await boards().get(id)).chosenName).toBe(b.earlier[0]!.directions[0]!.name);
    } finally {
      holdStill = null;
      release();
    }
    await stilled(id);
  });
});

describe("成片没做出来要看得见（点了生成成品等了半小时「没有反应」）", () => {
  it("a step that fails leaves where and why on the board, in the chat and in steps.jsonl; 接着做 goes on without animating again", async () => {
    const pid = (await services.store.create("停在配乐", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    // the installed app had no Tone.js: the music step failed at once, after every shot was animated
    const music = filmSource.music;
    const said: Array<{ projectId: string; text: string }> = [];
    services.chatNote = async (projectId, text) => { said.push({ projectId, text }); };
    filmSource.music = async () => { throw new Error(`这台电脑上的 ${PRODUCT.name} 没有带 Tone.js，合成不了声音`); };
    vibes.length = 0;
    try {
      const job = await filmJob(services, id);
      const done = await services.jobs.wait(job.id, 60_000);
      expect(done.status).toBe("error");
      expect(done.message).toContain("停在「配乐」");
    } finally {
      filmSource.music = music;
      services.chatNote = null;
    }
    expect(boardVibes()).toHaveLength(4);
    const b = await boardView(services, id);
    expect(b.producing).toBe(false);
    expect(b.filmError).toMatchObject({ step: "配乐", message: expect.stringContaining("没有带 Tone.js") });
    expect(b.chat.at(-1)!.text).toBe(`成片没做出来：停在「配乐」这一步，这台电脑上的 ${PRODUCT.name} 没有带 Tone.js，合成不了声音。做好的动画都留着，点「接着做」从这一步接着来，不重做动画。`);
    expect(said).toEqual([{ projectId: pid, text: b.chat.at(-1)!.text }]);
    // the AI is told too
    const told = (await callTool("storyboard_get", { projectId: pid }, { author: "codex", services, surface: "app" })) as { filmError?: { step: string; say: string } };
    expect(told.filmError).toMatchObject({ step: "配乐", say: b.chat.at(-1)!.text });
    // each step of the film written down with its time
    const steps = (await readFile(join(await boards().filesDir(id), "steps.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { step: string; error?: string });
    expect(steps.filter((x) => x.step.startsWith("成片：")).map((x) => x.step)).toEqual(["成片：做每镜的动画开始", "成片：每镜的动画都好了", "成片：配乐开始", "成片：没做出来"]);
    expect(steps.at(-1)).toMatchObject({ step: "成片：没做出来", where: "配乐", error: expect.stringContaining("Tone.js") });
    // 接着做: the animations are used as they are, the film comes out, the failure is gone
    vibes.length = 0;
    await waitDone((await filmJob(services, id)).id);
    expect(boardVibes()).toHaveLength(0);
    const after = await boardView(services, id);
    expect(after.filmError).toBeUndefined();
    expect(after.film).toBeTruthy();
    expect(after.compose.exported?.path).toBeTruthy();
    const all = (await readFile(join(await boards().filesDir(id), "steps.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { step: string; made?: number });
    expect(all.filter((x) => x.step.startsWith("成片：")).slice(-6).map((x) => x.step)).toEqual(["成片：做每镜的动画开始", "成片：每镜的动画都好了", "成片：配乐开始", "成片：放进时间线开始", "成片：导出成片开始", "成片：做好了"]);
    expect(all.at(-1)).toMatchObject({ made: 0 });
  });

  it("a film the user stops is not called a failure", async () => {
    const pid = (await services.store.create("自己停下", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    let release = () => {};
    hold = new Promise<void>((x) => { release = x; });
    try {
      const job = await filmJob(services, id);
      await expect.poll(async () => Object.keys((await boardView(services, id)).now ?? {}).length, { timeout: 30_000 }).toBeGreaterThan(0);
      const app = new Hono();
      registerRoutes(app, services);
      await app.request(`/api/projects/${pid}/storyboard/stop`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
      release();
      await services.jobs.wait(job.id, 60_000);
    } finally {
      hold = null;
      release();
    }
    const b = await boardView(services, id);
    expect(b.filmError).toBeUndefined();
    expect(b.chat.at(-1)!.text).not.toContain("没做出来");
  });
});

describe("生成成品前时间线上已经手放了这些镜头（成片没出来时让 AI 先放上去、加了字幕）", () => {
  /** a board whose film stopped at the music, then its shots put on the timeline by hand as the AI did on a real project */
  const placedByHand = async (name: string) => {
    const pid = (await services.store.create(name, { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    const music = filmSource.music;
    filmSource.music = async () => { throw new Error(`这台电脑上的 ${PRODUCT.name} 没有带 Tone.js，合成不了声音`); };
    try { await services.jobs.wait((await filmJob(services, id)).id, 60_000); } finally { filmSource.music = music; }
    const b = await boards().get(id);
    const p = await services.store.get(pid);
    // shot 2 was changed and animated again afterwards: by hand the older animation of it was put there
    const older = `ast_older_${id}`;
    const now2 = p.assets.find((a) => a.id === b.shots[1]!.clip.assetId)!;
    // the older animation was a second shorter than the one made since
    const olderDuration = now2.duration - 1_000_000;
    const ops: Parameters<typeof services.store.edit>[1] = [{ type: "addAssets", assets: [{ ...now2, id: older, name: "第2镜·旧动画.mp4", path: `${now2.path}.older.mp4`, duration: olderDuration }] }];
    let t = 0;
    b.shots.forEach((s, i) => {
      // as long as the animation itself (as the AI put them)
      const d = i === 1 ? olderDuration : p.assets.find((a) => a.id === s.clip.assetId)!.duration;
      ops.push({ type: "addClip", trackKind: "video", clip: { id: `clp_hand_v${i}`, assetId: i === 1 ? older : s.clip.assetId!, start: t, duration: d } });
      ops.push({ type: "addClip", trackKind: "text", clip: { id: `clp_hand_t${i}`, start: t, duration: d, text: s.narration } });
      t += d;
    });
    const tune = await tone(join(DATA_ROOT, "fake", "their-music.wav"), 12, 330);
    ops.push({ type: "addAssets", assets: [{ id: `ast_their_music_${id}`, kind: "audio", name: "他们放的音乐.wav", path: tune, duration: 12e6, hasAudio: true, role: "music", tags: [] }] });
    ops.push({ type: "addClip", trackKind: "music", clip: { id: `clp_hand_m_${id}`, assetId: `ast_their_music_${id}`, start: 0, duration: 12e6 } });
    await services.store.edit(pid, ops, { author: "claude", label: "按分镜顺序放上 4 镜动画" });
    return { pid, id };
  };
  const clips = async (pid: string, kind: string) => (await services.store.get(pid)).tracks.filter((t) => t.kind === kind).flatMap((t) => t.clips);

  it("asks first, on the page and to the AI, saying how many shots are there", async () => {
    const { pid, id } = await placedByHand("手放了先问");
    expect((await boardView(services, id)).onTimeline).toEqual({ shots: 4, total: 4, captions: 4, music: true });
    await expect(filmJob(services, id)).rejects.toThrow(NeedsChoice);
    await expect(filmJob(services, id)).rejects.toThrow("时间线上已经有这 4 镜了。");
    const told = (await callTool("storyboard_produce", { projectId: pid }, { author: "codex", services, surface: "app" })) as { needsChoice?: string };
    expect(told.needsChoice).toContain("在上面补配乐、音效、字幕");
    const app = new Hono();
    registerRoutes(app, services);
    const refused = await app.request(`/api/projects/${pid}/storyboard/film`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    expect(((await refused.json()) as { error?: string }).error).toBe("时间线上已经有这 4 镜了。");
    // nothing started
    expect((await boardView(services, id)).running).toBe(false);
  });

  it("在已有的上面补: the pictures stay where they were (the older animation swapped for the new), no second captions or music, the effects and voice where each shot is", async () => {
    const { pid, id } = await placedByHand("在上面补");
    const before = new Map((await services.store.get(pid)).tracks.flatMap((t) => t.clips).map((c) => [c.id, c]));
    vibes.length = 0;
    await waitDone((await filmJob(services, id, { placed: "keep" })).id);
    expect(boardVibes()).toHaveLength(0);
    const b = await boards().get(id);
    const video = await clips(pid, "video");
    expect(video.map((c) => c.id).sort()).toEqual(["clp_hand_v0", "clp_hand_v1", "clp_hand_v2", "clp_hand_v3"]);
    const v = (k: number) => video.find((c) => c.id === `clp_hand_v${k}`)!;
    expect(v(1).assetId).toBe(b.shots[1]!.clip.assetId);
    // the newer animation of shot 2 is a second longer: it plays in full, shots 3 and 4 (and their captions) move a second on
    const fresh2 = (await services.store.get(pid)).assets.find((a) => a.id === b.shots[1]!.clip.assetId)!.duration;
    expect(v(1).duration).toBe(fresh2);
    expect(v(1).start).toBe(before.get("clp_hand_v1")!.start);
    expect(v(2).start).toBe(before.get("clp_hand_v2")!.start + 1_000_000);
    expect(v(3).start).toBe(before.get("clp_hand_v3")!.start + 1_000_000);
    expect(v(2).start).toBe(v(1).start + v(1).duration);
    const text = await clips(pid, "text");
    expect(text.find((c) => c.id === "clp_hand_t1")!.start).toBe(before.get("clp_hand_t1")!.start);
    expect(text.find((c) => c.id === "clp_hand_t2")!.start).toBe(before.get("clp_hand_t2")!.start + 1_000_000);
    // the default transition between shots (叠化, half a beat at 96 bpm), none after the last
    expect([0, 1, 2].map((k) => (v(k) as { transition?: unknown }).transition)).toEqual(Array(3).fill({ type: "fade", duration: 312_500 }));
    expect((v(3) as { transition?: unknown }).transition).toBeUndefined();
    // their captions stay, none made again; their music stays, none added
    expect(await clips(pid, "caption")).toHaveLength(0);
    expect((await clips(pid, "text")).map((c) => c.id).sort()).toEqual(["clp_hand_t0", "clp_hand_t1", "clp_hand_t2", "clp_hand_t3"]);
    expect((await clips(pid, "music")).map((c) => c.id)).toEqual([`clp_hand_m_${id}`]);
    // effects and the (silent) voice are added, at each shot's place
    expect((await clips(pid, "sfx")).length).toBeGreaterThan(0);
    const voice = await clips(pid, "voice");
    expect(voice).toHaveLength(4);
    const starts = voice.map((c) => c.start).sort((x, y) => x - y);
    expect(starts[1]).toBe(v(1).start + 250_000);
    expect(starts[2]).toBe(v(2).start + 250_000);
    // what was put by hand is part of the film now; the film says what it did
    expect(b.compose.clipIds).toEqual(expect.arrayContaining(["clp_hand_v0", "clp_hand_t0"]));
    expect(b.film!.notes.join("\n")).toContain("手放的 4 镜画面留在原处，其中 1 镜换成了新做的动画");
    expect(b.film!.notes.join("\n")).toContain("已经有音乐，没再加配乐");
    expect(b.compose.exported?.path).toBeTruthy();
    // asked once: the next film goes on as usual (its clips are the film's own now)
    expect((await boardView(services, id)).onTimeline).toBeUndefined();
  });

  it("另起重排: the shots and captions put by hand are taken away and the film laid out again; their music is not doubled", async () => {
    const { pid, id } = await placedByHand("另起重排");
    await waitDone((await filmJob(services, id, { placed: "fresh" })).id);
    const video = await clips(pid, "video");
    expect(video.some((c) => c.id.startsWith("clp_hand_"))).toBe(false);
    expect(video.filter((c) => !c.label?.includes("停住"))).toHaveLength(4);
    expect((await clips(pid, "text")).filter((c) => c.id.startsWith("clp_hand_"))).toHaveLength(0);
    expect((await clips(pid, "caption")).length).toBeGreaterThan(0);
    expect((await clips(pid, "music")).map((c) => c.id)).toEqual([`clp_hand_m_${id}`]);
    expect((await boards().get(id)).film!.notes.join("\n")).toContain("拿掉了时间线上手放的 4 段画面、4 条字幕");
  });

  // 转场会话 11-12 (3d84cd6 review): clips laid out again must not keep the transitions they carried
  const FADE = { type: "fade", duration: 312_500 };
  const tr = (c: { transition?: unknown } | undefined) => (c as { transition?: { type: string; disabled?: boolean } } | undefined)?.transition;

  it("在上面补 with a held frame added by hand after a shot: the clip before it no longer dissolves into its own still; the still carries the cut", async () => {
    const { pid, id } = await placedByHand("静帧转场");
    const b = await boards().get(id);
    const p = await services.store.get(pid);
    const v1 = p.tracks.flatMap((t) => t.clips).find((c) => c.id === "clp_hand_v1")!;
    // shot 2 ends on a held frame of its own (the last second), and its moving part still carries a 叠化 from before
    const holdFile = join(DATA_ROOT, "fake", `hold-${id}.png`);
    await copyFile(join(DATA_ROOT, "fake", "still.png"), holdFile);
    await services.store.edit(pid, [
      { type: "addAssets", assets: [{ id: `ast_hold_${id}`, kind: "image", name: "第2镜·停住.png", path: holdFile, duration: 1e6, width: 192, height: 108, hasAudio: false, role: "image", tags: [`shot:${id}/${b.shots[1]!.id}`] }] },
      { type: "updateClip", clipId: v1.id, patch: { duration: v1.duration - 1e6, transition: FADE } },
      { type: "addClip", trackKind: "video", clip: { id: "clp_hand_v1_hold", assetId: `ast_hold_${id}`, start: v1.start + v1.duration - 1e6, duration: 1e6, transition: { type: "dip-black", duration: 312_500 } } },
    ], { author: "claude", label: "第 2 镜最后停一秒" });
    await waitDone((await filmJob(services, id, { placed: "keep" })).id);
    const video = await clips(pid, "video");
    const v = (cid: string) => video.find((c) => c.id === cid);
    expect(tr(v("clp_hand_v1"))).toBeUndefined();
    expect(tr(v("clp_hand_v1_hold"))).toEqual(FADE);
    expect(v("clp_hand_v1_hold")!.start).toBe(v("clp_hand_v1")!.start + v("clp_hand_v1")!.duration);
    expect([0, 2].map((k) => tr(v(`clp_hand_v${k}`)))).toEqual([FADE, FADE]);
    expect(tr(v("clp_hand_v3"))).toBeUndefined();
  });

  it("在上面补 after 硬切 was picked: the 叠化 the clips carried from before is gone, every one", async () => {
    const { pid, id } = await placedByHand("改成硬切");
    await services.store.edit(pid, [0, 1, 2, 3].map((k) => ({ type: "updateClip" as const, clipId: `clp_hand_v${k}`, patch: { transition: FADE } })), { author: "claude", label: "以前的叠化" });
    await boards().update(id, (cur) => ({ ...cur, compose: { ...cur.compose, transition: "cut", transitionChosen: true } }));
    await waitDone((await filmJob(services, id, { placed: "keep" })).id);
    expect((await clips(pid, "video")).map(tr)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("shots moved by hand into another order: no transition after the shot last on the timeline (not the last of the board); picking another one follows it too", async () => {
    const { pid, id } = await placedByHand("调过顺序");
    const p = await services.store.get(pid);
    const at = (cid: string) => p.tracks.flatMap((t) => t.clips).find((c) => c.id === cid)!;
    const [v2, v3] = [at("clp_hand_v2"), at("clp_hand_v3")];
    // shot 4 before shot 3 on the timeline
    await services.store.edit(pid, [
      { type: "removeClips", clipIds: [v2.id, v3.id] },
      { type: "addClip", trackKind: "video", clip: { ...v3, start: v2.start } },
      { type: "addClip", trackKind: "video", clip: { ...v2, start: v2.start + v3.duration } },
    ], { author: "claude", label: "第 4 镜挪到第 3 镜前面" });
    await waitDone((await filmJob(services, id, { placed: "keep" })).id);
    const v = async (k: number) => (await clips(pid, "video")).find((c) => c.id === `clp_hand_v${k}`);
    expect(tr(await v(2))).toBeUndefined();
    expect(tr(await v(3))).toEqual(FADE);
    expect([tr(await v(0)), tr(await v(1))]).toEqual([FADE, FADE]);
    await callTool("storyboard_transition", { projectId: pid, transition: "dip-black" }, { author: "codex", services, surface: "app" });
    expect(await Promise.all([0, 1, 3, 2].map(async (k) => tr(await v(k))?.type))).toEqual(["dip-black", "dip-black", "dip-black", undefined]);
  });
});

describe("生成成品前时间线上有另一条片子（对话 AI 绕开分镜另做了 4 分 40 秒，成品直接叠在了它上面）", () => {
  /** a board with its stills, and beside it the chat's own film: three motion graphics on the overlay track, its music, an effect, a caption */
  const withOther = async (name: string) => {
    const pid = (await services.store.create(name, { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    const p = await services.store.get(pid);
    const pic = p.assets.find((a) => a.kind === "image")!;
    const tune = await tone(join(DATA_ROOT, "fake", "their-film-music.wav"), 30, 330);
    const ops: Parameters<typeof services.store.edit>[1] = [{ type: "addAssets", assets: [
      // a file of its own (an asset of the same file would be the same asset)
      { ...pic, id: `ast_their_pic_${id}`, name: "科幻教学 01.png", path: `${pic.path}.theirs-${id}.png`, duration: 30e6, tags: [] },
      { id: `ast_their_tune_${id}`, kind: "audio", name: "轨道实验室.wav", path: tune, duration: 30e6, hasAudio: true, role: "music", tags: [] },
    ] }];
    for (let k = 0; k < 3; k++) ops.push({ type: "addClip", trackKind: "overlay", clip: { id: `clp_their_g${k}`, assetId: `ast_their_pic_${id}`, start: k * 10e6, duration: 10e6, label: "AI 动态图形" } });
    ops.push({ type: "addClip", trackKind: "music", clip: { id: "clp_their_m", assetId: `ast_their_tune_${id}`, start: 0, duration: 30e6 } });
    ops.push({ type: "addClip", trackKind: "sfx", clip: { id: "clp_their_s", assetId: `ast_their_tune_${id}`, start: 1e6, duration: 300_000 } });
    ops.push({ type: "addClip", trackKind: "text", clip: { id: "clp_their_t", start: 0, duration: 4e6, text: "科学创业：先验证" } });
    await services.store.edit(pid, ops, { author: "codex", label: "科幻教学 01–03" });
    return { pid, id };
  };
  const ids = async (pid: string, kind: string) => (await services.store.get(pid)).tracks.filter((t) => t.kind === kind).flatMap((t) => t.clips.map((c) => c.id));
  const THEIRS = ["clp_their_g0", "clp_their_g1", "clp_their_g2", "clp_their_m", "clp_their_s", "clp_their_t"];

  it("says on the board and to the AI that the timeline's film is not from it, and asks first on the page, the route and the tool; nothing starts", async () => {
    const { pid, id } = await withOther("另一条片子先问");
    const v = await boardView(services, id);
    expect(v.elsewhere).toEqual({ pictures: 3, seconds: 30 });
    expect(othersLine(v.elsewhere!)).toBe("时间线上现在这条（30 秒，3 段画面）不是从这份分镜做的。");
    await expect(filmJob(services, id)).rejects.toThrow(OthersOnTimeline);
    await expect(filmJob(services, id)).rejects.toThrow(othersAsk({ pictures: 3, seconds: 30 }));
    // the AI: told what the timeline holds, and to stop and ask (also in 一镜到底)
    const seen = (await callTool("storyboard_get", { projectId: pid }, { author: "codex", services, surface: "app" })) as { elsewhere?: { say: string } };
    expect(seen.elsewhere?.say).toBe(othersLine({ pictures: 3, seconds: 30 }));
    const told = (await callTool("storyboard_produce", { projectId: pid }, { author: "codex", services, surface: "app" })) as { needsChoice?: string };
    expect(told.needsChoice).toContain("成品放上去会和它叠在一起");
    expect(told.needsChoice).toContain("换掉时间线上的");
    expect(told.needsChoice).toContain("不替用户选");
    const app = new Hono();
    registerRoutes(app, services);
    const refused = await app.request(`/api/projects/${pid}/storyboard/film`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    expect(((await refused.json()) as { error?: string }).error).toBe(othersAsk({ pictures: 3, seconds: 30 }));
    // nothing was laid on top of it, nothing started
    expect((await boardView(services, id)).running).toBe(false);
    expect(await ids(pid, "video")).toEqual([]);
    expect(await ids(pid, "overlay")).toEqual(["clp_their_g0", "clp_their_g1", "clp_their_g2"]);
  });

  it("换掉时间线上的: the other film goes in the same undo step as the film, the film lays its own music, and one undo brings the other film back", async () => {
    const { pid, id } = await withOther("换掉另一条片子");
    const r = (await callTool("storyboard_produce", { projectId: pid, others: "replace" }, { author: "codex", services, surface: "app" })) as { job?: { jobId: string }; result?: unknown };
    const job = r.job?.jobId;
    if (job) await waitDone(job);
    const b = await boards().get(id);
    const all = (await services.store.get(pid)).tracks.flatMap((t) => t.clips.map((c) => c.id));
    expect(all.filter((x) => THEIRS.includes(x))).toEqual([]);
    // the film's own pictures are on the main track; nothing of the other film is left on the overlay track
    expect((await ids(pid, "video")).filter((x) => b.compose.clipIds.includes(x)).length).toBeGreaterThanOrEqual(b.shots.length);
    expect(await ids(pid, "overlay")).toEqual([]);
    // the music is the film's own now (theirs gone, so not counted as music put there by hand)
    const music = (await services.store.get(pid)).tracks.filter((t) => t.kind === "music").flatMap((t) => t.clips);
    expect(music.map((c) => c.label)).toEqual(["背景音乐"]);
    expect(b.film!.notes.join("\n")).toContain("拿掉了时间线上不是这份分镜做的 6 段（可以撤销）");
    expect(b.film!.notes.join("\n")).not.toContain("已经有音乐");
    expect((await boardView(services, id)).elsewhere).toBeUndefined();
    // one undo: the film and the taking away are one step
    await services.store.undo(pid);
    const back = (await services.store.get(pid)).tracks.flatMap((t) => t.clips.map((c) => c.id));
    expect(back.filter((x) => THEIRS.includes(x)).sort()).toEqual([...THEIRS].sort());
    expect(back.filter((x) => b.compose.clipIds.includes(x))).toEqual([]);
  });

  it("counts only pictures that are not the storyboard's: its film, its tagged shots, clips that know their shot, captions word for word, and music alone are not another film", () => {
    const b = { id: "sb_x", shots: [{ id: "shot_1", narration: "天是蓝的。" }], compose: { clipIds: ["c_film"] } } as Parameters<typeof othersOn>[0];
    const p = (extra: Array<{ kind: string; clips: Array<Record<string, unknown>> }>) => ({
      assets: [{ id: "a_tag", tags: ["shot:sb_x/shot_1"] }, { id: "a_free", tags: [] }],
      tracks: [
        { kind: "video", clips: [{ id: "c_film", assetId: "a_free", start: 0, duration: 1e6 }, { id: "c_hand", assetId: "a_tag", start: 1e6, duration: 1e6 }, { id: "c_held", assetId: "a_free", start: 2e6, duration: 1e6, shotId: "shot_1" }] },
        { kind: "text", clips: [{ id: "c_cap", start: 0, duration: 1e6, text: "天是蓝的。" }] },
        { kind: "music", clips: [{ id: "c_music", assetId: "a_free", start: 0, duration: 9e6 }] },
        ...extra,
      ],
    }) as unknown as Parameters<typeof othersOn>[1];
    expect(othersOn(b, p([]))).toBeNull();
    const o = othersOn(b, p([{ kind: "overlay", clips: [{ id: "c_other", assetId: "a_free", start: 5e6, duration: 2.55e6 }] }]));
    expect(o).toEqual({ pictures: 1, seconds: 7.6, clipIds: ["c_music", "c_other"] });
  });
});

describe("一镜到底：分镜写好以后应用自己接着生成成品（14:09 写好时对话那一轮早结束了，没人往下走）", () => {
  /** a board whose three directions are out, the chosen one not written yet (as when picked at once) */
  const picked = async (name: string) => {
    const pid = (await services.store.create(name, { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await boards().update(id, (cur) => ({ ...cur, scripts: {} }));
    return { pid, id };
  };
  /** the chat's own film on the overlay track (not from this storyboard) */
  const otherFilm = async (pid: string) => {
    const pic = (await services.store.get(pid)).assets.find((a) => a.kind === "image")!;
    await services.store.edit(pid, [
      { type: "addAssets", assets: [{ ...pic, id: `ast_auto_other_${pid}`, name: "科幻教学 01.png", path: `${pic.path}.auto-other-${pid}.png`, duration: 20e6, tags: [] }] },
      { type: "addClip", trackKind: "overlay", clip: { id: `clp_auto_other_${pid}`, assetId: `ast_auto_other_${pid}`, start: 0, duration: 20e6 } },
    ], { author: "codex", label: "科幻教学 01" });
  };
  /** the film that started by itself, done */
  const filmed = async (id: string) => {
    await vi.waitFor(async () => expect((await boardView(services, id)).filmJob ?? (await boards().get(id)).film).toBeTruthy(), { timeout: 30_000 });
    const v = await boardView(services, id);
    if (v.filmJob) await waitDone(v.filmJob);
    return boards().get(id);
  };

  it("storyboard_choose then: produce writes the storyboard and the film starts by itself, no storyboard_produce; the board's chat says so", async () => {
    const { pid, id } = await picked("一镜到底接着生成");
    const r = (await callTool("storyboard_choose", { projectId: pid, n: 1, then: "produce" }, { author: "codex", services, surface: "app" })) as { job?: { jobId: string } };
    if (r.job) await waitDone(r.job.jobId);
    const b = await filmed(id);
    expect(b.film).toBeTruthy();
    expect(b.compose.exported?.path).toBeTruthy();
    expect(b.autoFilm).toBeUndefined();
    expect(b.chat.map((c) => c.text)).toContain("分镜写好了，接着生成成品。");
  });

  it("without then nothing follows: the storyboard is written and waits for 生成成品", async () => {
    const { id } = await picked("不带 then 不接着做");
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    const v = await boardView(services, id);
    expect(v.filmJob).toBeUndefined();
    expect(v.film).toBeUndefined();
    expect(v.autoFilm).toBeUndefined();
  });

  it("another film on the timeline: it stops there for the user (never laid over it), says what to choose, and the AI is told to ask; a change by the user hands the board back", async () => {
    const { pid, id } = await picked("一镜到底碰到另一条片子");
    await otherFilm(pid);
    await waitDone((await chooseJob(services, await boards().get(id), 0, { then: "produce" })).id);
    await vi.waitFor(async () => expect((await boards().get(id)).autoFilm?.waiting).toBe("others"), { timeout: 30_000 });
    const b = await boards().get(id);
    expect(b.chat.at(-1)?.text).toContain("分镜写好了。时间线上已经有另一条片子（20 秒，1 段画面）");
    expect(b.chat.at(-1)?.text).toContain("换掉时间线上的，或者取消");
    const v = await boardView(services, id);
    expect(v.filmJob).toBeUndefined();
    expect(v.film).toBeUndefined();
    expect((await services.store.get(pid)).tracks.filter((t) => t.kind === "video").flatMap((t) => t.clips)).toEqual([]);
    const seen = (await callTool("storyboard_get", { projectId: pid }, { author: "codex", services, surface: "app" })) as { autoFilm?: { waiting?: string; next: string } };
    expect(seen.autoFilm?.waiting).toBe("others");
    expect(seen.autoFilm?.next).toContain("停下来问用户");
    // the user changes a shot by hand: the board is theirs again, nothing follows any more
    await stilled(id);
    await editOneShot(id, b.shots[0]!.id, { narration: "天空明明可以是任何颜色。" });
    expect((await boards().get(id)).autoFilm).toBeUndefined();
  });

  it("a write that failed and is tried again later (重试) still goes on to the film: the task keeps then", async () => {
    const { id } = await picked("重试以后也接着生成");
    failNext = true;
    const job = await chooseJob(services, await boards().get(id), 0, { then: "produce" });
    const failed = await services.jobs.runner.wait(job.id, 60_000);
    expect(failed.status).toBe("error");
    expect((await boardView(services, id)).filmJob).toBeUndefined();
    const again = await services.jobs.runner.wait(services.jobs.runner.retry(job.id).id, 60_000);
    expect(again.status).toBe("done");
    const b = await filmed(id);
    expect(b.film).toBeTruthy();
    expect(b.autoFilm).toBeUndefined();
  });

  it("once the user stops the film that started by itself and says something, the rewrite does not go on to the film again", async () => {
    const { id } = await picked("说了一句就交回给用户");
    await waitDone((await chooseJob(services, await boards().get(id), 0, { then: "produce" })).id);
    // stopped at once by hand, as the user would (the film had started by itself)
    const started = await vi.waitFor(async () => { const f = (await boardView(services, id)).filmJob; expect(f).toBeTruthy(); return f!; }, { timeout: 30_000 });
    services.jobs.runner.cancel(started);
    await services.jobs.runner.wait(started, 60_000);
    await waitDone((await askJob(services, id, "开头更抓人")).id);
    await stilled(id);
    expect((await boardView(services, id)).filmJob).toBeUndefined();
    expect((await boards().get(id)).autoFilm).toBeUndefined();
  });
});

describe("分镜一条现在最多约 90 秒（长片做出来之前，要 3—6 分钟时说清楚）", () => {
  const scriptAsked = () => asked.filter((a) => a.kind === "script").at(-1)?.prompt ?? "";

  it("asked for 4 minutes: written at 90 s; the board's chat and the AI's result say so in the same words", async () => {
    const pid = (await services.store.create("要四分钟", { width: 1920, height: 1080, fps: 30 })).id;
    const r = (await callTool("storyboard_start", { projectId: pid, topic: "科学创业入门", seconds: 240 }, { author: "codex", services, surface: "app" })) as { note?: string; job?: { jobId: string } };
    expect(r.note).toBe("你要的约 240 秒，分镜一条现在最多约 90 秒（12 镜），先按 90 秒写；更长的片子要等分段长片做出来。");
    if (r.job) await waitDone(r.job.jobId);
    const b = (await boards().byProject(pid))!;
    expect(b.brief.seconds).toBe(90);
    expect(b.chat.map((c) => c.text)).toContain(tooLong(240));
    await sampled(b.id);
    await boards().update(b.id, (cur) => ({ ...cur, scripts: {} }));
    await waitDone((await chooseJob(services, await boards().get(b.id), 0)).id);
    expect(scriptAsked()).toContain("总长大约 90 秒");
    await stilled(b.id);
  });

  it("a board asked longer before is written at 90 s too; within the limit nothing is said", async () => {
    const pid = (await services.store.create("以前要过五分钟", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid, seconds: 75 });
    await waitDone(r.job.id);
    expect((await boards().get(r.board.id)).brief.seconds).toBe(75);
    expect((await boards().get(r.board.id)).chat.some((c) => c.text.includes("分镜一条现在最多"))).toBe(false);
    await sampled(r.board.id);
    // as a board made before the limit: asked for five minutes
    await boards().update(r.board.id, (cur) => ({ ...cur, scripts: {}, brief: { ...cur.brief, seconds: 300 } }));
    await waitDone((await chooseJob(services, await boards().get(r.board.id), 0)).id);
    expect(scriptAsked()).toContain("总长大约 90 秒");
    await stilled(r.board.id);
  });
});

/** a long board (marked long when it was started, as it will be once the limit is lifted): directions out, each direction's outline and first part written while picking */
const longBoard = async (name: string, seconds = 240) => {
  const pid = (await services.store.create(name, { width: 1920, height: 1080, fps: 30 })).id;
  const made = await createBoard(services, { topic: "为什么天空是蓝的", projectId: pid });
  const b = await boards().create(withChat({ ...made, brief: { ...made.brief, seconds, long: true } }, { who: "me", text: "为什么天空是蓝的，讲 4 分钟" }));
  await waitDone((await directionsJob(services, b)).id);
  await sampled(b.id);
  return { pid, id: b.id };
};
/** what the AI was asked since `from`, of one kind */
const ofKind = (from: number, kind: string) => asked.slice(from).filter((a) => a.kind === kind);
/** a long board with all its parts written and every still drawn */
const writtenLong = async (name: string) => {
  const { pid, id } = await longBoard(name);
  await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
  await stilled(id);
  return { pid, id, before: await boards().get(id) };
};

describe("分段长片：写大纲、一段一段写", () => {

  it("the directions are told how long; while picking each direction writes its outline and first part only, not a whole script", async () => {
    const from = asked.length;
    const { id } = await longBoard("长片挑方向");
    expect(ofKind(from, "directions")[0]!.prompt).toContain("会先分 3–8 段");
    expect(ofKind(from, "outline")).toHaveLength(3);
    expect(ofKind(from, "part")).toHaveLength(3);
    expect(ofKind(from, "script")).toHaveLength(0);
    const b = await boards().get(id);
    expect(Object.keys(b.outlines).sort()).toEqual(["0", "1", "2"]);
    expect(b.outlines["0"]!.map((p) => p.title)).toEqual(["开头", "散射", "日落", "用起来"]);
    expect(b.scripts["0"]!.map((v) => v.lines[0])).toEqual(["01 / 开头", "开头2", "开头3"]);
    expect(Object.keys(b.samples).sort()).toEqual(["0", "1", "2"]);
  });

  it("choosing goes on part by part after the first, each after the part before it; every shot carries its part; the chat says when all are written", async () => {
    const { id } = await longBoard("长片一段一段写");
    const from = asked.length;
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    // the outline and first part written while picking are used: parts 2, 3, 4 written now, in order
    expect(ofKind(from, "outline")).toHaveLength(0);
    const parts = ofKind(from, "part");
    expect(parts.map((a) => /现在只写第 (\d+) 段/.exec(a.prompt)![1])).toEqual(["2", "3", "4"]);
    // each takes up the part before it: its last shots go with it
    expect(parts[0]!.prompt).toContain("上一段最后两镜");
    expect(parts[0]!.prompt).toContain("第1段开头，第3镜的旁白。");
    expect(parts[2]!.prompt).toContain("第3段日落，第3镜的旁白。");
    const b = await boards().get(id);
    expect(b.parts.map((p) => p.title)).toEqual(["开头", "散射", "日落", "用起来"]);
    expect(b.shots).toHaveLength(12);
    expect(b.shots.map((s) => b.parts.findIndex((p) => p.id === s.partId))).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
    expect(b.shots[3]!.lines[0]).toBe("02 / 散射");
    expect(writtenFor(b, 0)).toBe(true);
    expect(b.chat.at(-1)!.text).toMatch(/^按「弹珠台」写好了 4 段、12 镜/);
    await stilled(id);
    expect((await boards().get(id)).shots.every((s) => s.frame.status === "ok")).toBe(true);
  });

  it("a part that is not written leaves the parts before it and says which; 重试 writes only the parts not written yet", async () => {
    const { id } = await longBoard("长片某段没写成");
    failPart = 3;
    const job = await chooseJob(services, await boards().get(id), 0);
    const failed = await services.jobs.runner.wait(job.id, 60_000);
    expect(failed).toMatchObject({ status: "error", canRetry: true });
    expect(failed.message).toContain("第 3 段");
    const b = await boards().get(id);
    expect(b.parts).toHaveLength(4);
    expect(b.shots.map((s) => b.parts.findIndex((p) => p.id === s.partId))).toEqual([0, 0, 0, 1, 1, 1]);
    expect(writtenFor(b, 0)).toBe(false);
    expect(b.chat.at(-1)!.text).toContain("写好的段留着，点一下重试从没写成的那一段接着写");
    const from = asked.length;
    const again = await services.jobs.runner.wait(services.jobs.runner.retry(job.id).id, 60_000);
    expect(again.status).toBe("done");
    expect(ofKind(from, "part").map((a) => /现在只写第 (\d+) 段/.exec(a.prompt)![1])).toEqual(["3", "4"]);
    expect((await boards().get(id)).shots).toHaveLength(12);
    await stilled(id);
  });

  it("the local AI going quiet in a part: tried once more from that part, the parts written stay", async () => {
    const { id } = await longBoard("长片某段没动静");
    const from = asked.length;
    stallNext = { kind: "part", times: 1 };
    try {
      expect((await services.jobs.runner.wait((await chooseJob(services, await boards().get(id), 0)).id, 60_000)).status).toBe("done");
    } finally {
      stallNext = null;
    }
    // part 2 went quiet and was asked again; 3 and 4 once each
    expect(ofKind(from, "part").map((a) => /现在只写第 (\d+) 段/.exec(a.prompt)![1])).toEqual(["2", "2", "3", "4"]);
    expect((await boards().get(id)).shots).toHaveLength(12);
    await stilled(id);
  });

  it("一镜到底 (then: produce): the film starts once the last part is written", async () => {
    const { pid, id } = await longBoard("长片写好接着生成");
    // 12 caption lines would set the local AI picking their emphasis in the background (6 or more): not in a test
    await services.setMeta(pid, { aiEmphasis: true });
    await waitDone((await chooseJob(services, await boards().get(id), 0, { then: "produce" })).id);
    await vi.waitFor(async () => expect((await boardView(services, id)).filmJob ?? (await boards().get(id)).film).toBeTruthy(), { timeout: 30_000 });
    const v = await boardView(services, id);
    if (v.filmJob) await waitDone(v.filmJob);
    const b = await boards().get(id);
    expect(b.film).toBeTruthy();
    expect(b.shots).toHaveLength(12);
    expect(b.shots.every((s) => s.clip.status === "ok")).toBe(true);
  });

  it("a board asked long before it was marked (an older one) is written as a short film: one script, no outline", async () => {
    const pid = (await services.store.create("老的长要求", { width: 1920, height: 1080, fps: 30 })).id;
    const made = await createBoard(services, { topic: "为什么天空是蓝的", projectId: pid });
    const b = await boards().create(withChat({ ...made, brief: { ...made.brief, seconds: 240 } }, { who: "me", text: "为什么天空是蓝的" }));
    const from = asked.length;
    await waitDone((await directionsJob(services, b)).id);
    await sampled(b.id);
    await waitDone((await chooseJob(services, await boards().get(b.id), 0)).id);
    expect(ofKind(from, "outline")).toHaveLength(0);
    expect(ofKind(from, "part")).toHaveLength(0);
    expect((await boards().get(b.id)).parts).toEqual([]);
    expect(ofKind(from, "script")[0]!.prompt).toContain("总长大约 90 秒");
    await stilled(b.id);
  });
});

describe("分段长片：一句话改先认段，只重写那几段", () => {
  /** a long board with its four parts written (three shots each) and every still drawn */
  const written = writtenLong;
  /** the change said, written back, its stills drawn */
  const change = async (id: string, text: string, shotId?: string) => {
    await waitDone((await askJob(services, id, text, shotId)).id);
    await stilled(id);
    return boards().get(id);
  };
  const ofPart = (b: Storyboard, k: number) => b.shots.filter((s) => s.partId === b.parts[k]!.id);
  const partNo = (a: { prompt: string }, re: RegExp) => re.exec(a.prompt)![1];
  afterEach(() => {
    pickAnswer = { parts: [2], outline: "keep", what: "第 2 段讲具体一点" };
    reoutlineAnswer = [];
    failRevisePart = null;
  });

  it("a change to one part: the parts are picked first, only that part is written again, from the part before it to the one after; the rest not touched, what was made kept", async () => {
    const { id, before } = await written("长片改一段");
    const from = asked.length;
    const b = await change(id, "第 2 段讲得具体一点");
    expect(ofKind(from, "pick")).toHaveLength(1);
    expect(ofKind(from, "revise-part")).toHaveLength(1);
    expect(ofKind(from, "revise-all")).toHaveLength(0);
    expect(ofKind(from, "part")).toHaveLength(0);
    // the AI picking the parts sees the outline and the first two shots of each part
    const pick = ofKind(from, "pick")[0]!.prompt;
    expect(pick).toContain("1. 开头（约 40 秒）");
    expect(pick).toContain("第4段用起来，第2镜的旁白。");
    expect(pick).not.toContain("第4段用起来，第3镜的旁白。");
    expect(pick).toContain("第 2 段讲得具体一点");
    // the part is written again knowing the last two shots before it and the first one after it
    const part = ofKind(from, "revise-part")[0]!.prompt;
    expect(partNo(ofKind(from, "revise-part")[0]!, /现在只改第 (\d+) 段/)).toBe("2");
    expect(part).toContain("第1段开头，第3镜的旁白。");
    expect(part).toContain("第3段日落，第1镜的旁白。");
    expect(part).not.toContain("第4段用起来，第1镜的旁白。");
    // parts 1, 3, 4: not a word changed, their stills kept
    for (const k of [0, 2, 3]) expect(ofPart(b, k)).toEqual(ofPart(before, k));
    // part 2: the shots copied back keep what was made; the one said another way is new, drawn again
    const [s1, s2, s3] = ofPart(b, 1);
    const [b1, b2, b3] = ofPart(before, 1);
    expect([s1!.id, s3!.id]).toEqual([b1!.id, b3!.id]);
    expect(s1!.frame).toEqual(b1!.frame);
    expect(s2!.id).not.toBe(b2!.id);
    expect(s2!.narration).toBe("第2段改过的第2镜。");
    expect(s2!.frame.status).toBe("ok");
    expect(b.parts).toEqual(before.parts);
    expect(b.versions).toHaveLength(before.versions.length);
    expect(b.chat.at(-1)!.did).toContain("改了第 2 段，其余没动");
  });

  it("adding a part: the outline is changed first, the new part written as a part is (after the one before it); the parts after it renumbered on their first shot", async () => {
    const { id, before } = await written("长片加一段");
    pickAnswer = { parts: [], outline: "change", what: "散射后面加一段讲晚霞" };
    reoutlineAnswer = [{ from: 1, title: "开头", seconds: 40 }, { from: 2, title: "散射", seconds: 70 }, { from: 0, title: "晚霞", seconds: 50 }, { from: 3, title: "日落", seconds: 70 }, { from: 4, title: "用起来", seconds: 60 }];
    const from = asked.length;
    const b = await change(id, "散射后面加一段，讲晚霞为什么是红的");
    expect(ofKind(from, "reoutline")).toHaveLength(1);
    expect(ofKind(from, "reoutline")[0]!.prompt).toContain("散射后面加一段");
    expect(ofKind(from, "revise-part")).toHaveLength(0);
    const parts = ofKind(from, "part");
    expect(parts.map((a) => partNo(a, /现在只写第 (\d+) 段「(.+?)」/))).toEqual(["3"]);
    expect(parts[0]!.prompt).toContain("现在只写第 3 段「晚霞」");
    expect(parts[0]!.prompt).toContain("第2段散射，第3镜的旁白。");
    expect(b.parts.map((p) => p.title)).toEqual(["开头", "散射", "晚霞", "日落", "用起来"]);
    // the parts kept keep their ids, so their shots stay theirs
    expect(b.parts.filter((p) => p.title !== "晚霞").map((p) => p.id)).toEqual(before.parts.map((p) => p.id));
    expect(b.shots.map((s) => b.parts.findIndex((p) => p.id === s.partId))).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4]);
    expect(ofPart(b, 2)[0]!.lines[0]).toBe("03 / 晚霞");
    for (const k of [0, 1]) expect(ofPart(b, k)).toEqual(ofPart(before, k));
    // 日落 is the fourth part now: its first shot says so (drawn again), the rest of it as it was
    expect(ofPart(b, 3)[0]!.lines[0]).toBe("04 / 日落");
    expect(ofPart(b, 3)[0]!.id).toBe(ofPart(before, 2)[0]!.id);
    expect(ofPart(b, 3).slice(1)).toEqual(ofPart(before, 2).slice(1));
    expect(ofPart(b, 4)[0]!.lines[0]).toBe("05 / 用起来");
    expect(b.chat.at(-1)!.did).toContain("加了一段「晚霞」");
    expect(b.versions).toHaveLength(before.versions.length);
  });

  it("taking a part out: its shots go, the parts after it renumbered, nothing written", async () => {
    const { id, before } = await written("长片删一段");
    pickAnswer = { parts: [], outline: "change", what: "日落那段不要了" };
    reoutlineAnswer = [{ from: 1, title: "开头", seconds: 40 }, { from: 2, title: "散射", seconds: 70 }, { from: 4, title: "用起来", seconds: 60 }];
    const from = asked.length;
    const b = await change(id, "日落那段不要了");
    expect(ofKind(from, "part")).toHaveLength(0);
    expect(ofKind(from, "revise-part")).toHaveLength(0);
    expect(b.parts.map((p) => p.title)).toEqual(["开头", "散射", "用起来"]);
    expect(b.shots).toHaveLength(9);
    expect(ofPart(b, 2)[0]!.lines[0]).toBe("03 / 用起来");
    expect(ofPart(b, 2).slice(1)).toEqual(ofPart(before, 3).slice(1));
    expect(b.chat.at(-1)!.did).toContain("删了「日落」这一段");
  });

  it("a change to more than half the parts: the board before is kept as an earlier version; each part written again knows the part before it as changed", async () => {
    const { id, before } = await written("长片大改");
    pickAnswer = { parts: [1, 2, 3], outline: "keep", what: "前三段都换个说法" };
    const from = asked.length;
    const b = await change(id, "前三段都换个说法");
    const parts = ofKind(from, "revise-part");
    expect(parts.map((a) => partNo(a, /现在只改第 (\d+) 段/))).toEqual(["1", "2", "3"]);
    // part 2 goes on from part 1 as it is now
    expect(parts[1]!.prompt).toContain("第1段改过的第2镜。");
    expect(b.versions).toHaveLength(before.versions.length + 1);
    expect(b.versions[0]!.parts).toEqual(before.parts);
    expect(b.versions[0]!.shots.map((s) => s.id)).toEqual(before.shots.map((s) => s.id));
    expect(b.chat.at(-1)!.did.some((d) => d.includes("之前的分镜"))).toBe(true);
    expect(ofPart(b, 3)).toEqual(ofPart(before, 3));
  });

  it("one shot (shotId) is changed as before, the AI seeing its part and one shot either side", async () => {
    const { id, before } = await written("长片改一镜");
    const target = ofPart(before, 2)[1]!;
    const from = asked.length;
    const b = await change(id, "这一镜蓝光两个字放大", target.id);
    expect(ofKind(from, "pick")).toHaveLength(0);
    const one = ofKind(from, "revise-one");
    expect(one).toHaveLength(1);
    expect(one[0]!.prompt).toContain("这一镜在第 3 段「日落」");
    expect(one[0]!.prompt).toContain("第2段散射，第3镜的旁白。");
    expect(one[0]!.prompt).toContain("第4段用起来，第1镜的旁白。");
    expect(one[0]!.prompt).not.toContain("第1段开头，第1镜的旁白。");
    expect(one[0]!.prompt).toContain("只改第 8 镜");
    expect(b.shots.filter((s) => s.id !== target.id)).toEqual(before.shots.filter((s) => s.id !== target.id));
    expect(b.shots.find((s) => s.id === target.id)!.picture).toContain("「蓝光」两个字放大一倍");
  });

  it("a part that is not written again leaves the board as it was; 重试 does the change again", async () => {
    const { id, before } = await written("长片改到一半");
    pickAnswer = { parts: [2, 3], outline: "keep", what: "第 2、3 段讲具体一点" };
    failRevisePart = 3;
    const job = await askJob(services, id, "第 2、3 段讲具体一点");
    const failed = await services.jobs.runner.wait(job.id, 60_000);
    expect(failed).toMatchObject({ status: "error", canRetry: true });
    const mid = await boards().get(id);
    expect(mid.shots).toEqual(before.shots);
    expect(mid.parts).toEqual(before.parts);
    const from = asked.length;
    expect((await services.jobs.runner.wait(services.jobs.runner.retry(job.id).id, 60_000)).status).toBe("done");
    expect(ofKind(from, "revise-part").map((a) => partNo(a, /现在只改第 (\d+) 段/))).toEqual(["2", "3"]);
    await stilled(id);
    const b = await boards().get(id);
    expect(ofPart(b, 1)[1]!.narration).toBe("第2段改过的第2镜。");
    expect(ofPart(b, 2)[1]!.narration).toBe("第3段改过的第2镜。");
  });
});

describe("分段长片：已讲账本，一段一段带下去", () => {
  const WHY_NOT_PURPLE = { ref: "", text: "天为什么不是紫的？" };
  const TIMES = "蓝光比红光散得多几倍";
  afterEach(() => {
    partBooks = {};
    reviseBooks = null;
    pickAnswer = { parts: [2], outline: "keep", what: "第 2 段讲具体一点" };
  });
  /** part 1 asks a question; part 2 gives a number (and lists one it never said); part 3 answers part 2's question; part 4 says the number differently, uses part 1's metaphor again and leaves part 1's question open */
  const books = () => {
    partBooks = {
      1: { said: { ...NO_BOOKS, metaphors: ["把阳光比作一把弹珠"], props: ["光点"], opens: [WHY_NOT_PURPLE] } },
      2: { words: "蓝光散得是红光的 5.9 倍。", said: { ...NO_BOOKS, metaphors: ["把空气比作钉子板"], props: ["光点", "钉子板"], numbers: [{ ref: "", what: TIMES, value: "5.9 倍" }, { ref: "", what: "没说出来的数", value: "42 个" }], opens: [{ ref: "", text: "日落为什么是红的？" }] } },
      3: { said: { ...NO_BOOKS, closes: ["Q2"] } },
      4: { words: "记住，蓝光散得是红光的 4 倍。", said: { ...NO_BOOKS, metaphors: ["把阳光比作一把弹珠"], numbers: [{ ref: "N1", what: TIMES, value: "4 倍" }] } },
    };
  };

  it("each part hands in what it said; the next is told the metaphors used, the numbers given and the questions still open; the last is told to answer them all; the chat says what does not add up", async () => {
    books();
    const from = asked.length;
    const { id } = await writtenLong("长片已讲账本");
    const parts = ofKind(from, "part").filter((a) => a.prompt.includes("「弹珠台」"));
    const at = (n: number) => parts.find((a) => a.prompt.includes(`现在只写第 ${n} 段`))!.prompt;
    expect(at(1)).toContain("这是第一段，前面没有账。");
    expect(at(1)).toContain("写完把这一段的账记进 said");
    // part 2 knows part 1's metaphor and question
    expect(at(2)).toContain("用过的比喻：把阳光比作一把弹珠。");
    expect(at(2)).toContain("出场过的东西：光点。");
    expect(at(2)).toContain("报过的数字：没有。");
    expect(at(2)).toContain("还没回答的问题：Q1 第 1 段问的「天为什么不是紫的？」。这一段讲到的就回答");
    // part 3: part 2's number as N1 (the one it never said is not on the books), part 2's question as Q2
    expect(at(3)).toContain(`报过的数字：N1 ${TIMES}：5.9 倍。`);
    expect(at(3)).not.toContain("42 个");
    expect(at(3)).toContain("Q2 第 2 段问的「日落为什么是红的？」");
    // the last part: part 3 answered Q2, part 1's question is still open and has to be answered here
    expect(at(4)).toContain("还没回答的问题：Q1 第 1 段问的「天为什么不是紫的？」。这是最后一段：还没回答的每一个都要在这一段回答掉");
    expect(at(4)).not.toContain("日落为什么是红的");
    const b = await boards().get(id);
    expect(b.parts.map((p) => p.said?.metaphors)).toEqual([["把阳光比作一把弹珠"], ["把空气比作钉子板"], [], ["把阳光比作一把弹珠"]]);
    expect(b.parts[1]!.said!.numbers.map((x) => x.value)).toEqual(["5.9 倍"]);
    // part 4 named part 2's number: the same entry on the books
    expect(b.parts[3]!.said!.numbers[0]!.id).toBe(b.parts[1]!.said!.numbers[0]!.id);
    expect(b.parts[2]!.said!.closes).toEqual([b.parts[1]!.said!.opens[0]!.id]);
    const said = b.chat.at(-1)!;
    expect(said.text).toMatch(/^按「弹珠台」写好了 4 段/);
    expect(said.did).toEqual(expect.arrayContaining([
      `前后核对：「${TIMES}」第 2 段说 5.9 倍，第 4 段说 4 倍，前后不一样`,
      "前后核对：比喻「把阳光比作一把弹珠」第 1 段和第 4 段都用了",
      "前后核对：第 1 段问的「天为什么不是紫的？」到最后没回答",
    ]));
  });

  it("a part changed by a sentence is told the books of the parts before it and its own; its books are replaced, the others kept, and the check is done again", async () => {
    books();
    const { id, before } = await writtenLong("长片改一段的账");
    pickAnswer = { parts: [4], outline: "keep", what: "最后一段把数字说对、回答紫光" };
    reviseBooks = { words: "所以还是那 5.9 倍。", said: { ...NO_BOOKS, metaphors: ["把天空比作一面筛子"], numbers: [{ ref: "N1", what: TIMES, value: "5.9 倍" }], closes: ["Q1"] } };
    const from = asked.length;
    await waitDone((await askJob(services, id, "最后一段把数字说对，也回答一下为什么不是紫的")).id);
    const p = ofKind(from, "revise-part")[0]!.prompt;
    expect(p).toContain(`报过的数字：N1 ${TIMES}：5.9 倍。`);
    expect(p).toContain("还没回答的问题：Q1 第 1 段问的「天为什么不是紫的？」。这是最后一段");
    // its own books: the metaphor it used; its number is the same entry as part 2's, listed once
    expect(p).toContain("这一段原来记的账（后面的段可能接着用）：比喻 把阳光比作一把弹珠；数字 没有；问题 没有。");
    expect(p).toMatch(/"said": \{\.\.\.\} \}。$/);
    const b = await boards().get(id);
    expect(b.parts.slice(0, 3).map((x) => x.said)).toEqual(before.parts.slice(0, 3).map((x) => x.said));
    expect(b.parts[3]!.said).toMatchObject({ metaphors: ["把天空比作一面筛子"], numbers: [{ value: "5.9 倍" }], closes: [before.parts[0]!.said!.opens[0]!.id] });
    expect(b.chat.at(-1)!.did!.filter((x) => x.startsWith("前后核对"))).toEqual([]);
    await stilled(id);
  });

  it("a part whose answer has no books has none; the next parts still get the books there are; a question is not called unanswered when a part after it kept no books", async () => {
    partBooks = { 1: { said: { ...NO_BOOKS, opens: [WHY_NOT_PURPLE] } }, 2: { said: null } };
    const from = asked.length;
    const { id } = await writtenLong("长片没交账");
    expect(ofKind(from, "part").find((a) => a.prompt.includes("「弹珠台」") && a.prompt.includes("现在只写第 3 段"))!.prompt).toContain("Q1 第 1 段问的「天为什么不是紫的？」");
    const b = await boards().get(id);
    expect(b.parts.map((x) => Boolean(x.said))).toEqual([true, false, true, true]);
    // part 2 may have answered it without saying so
    expect(b.chat.at(-1)!.did!.filter((x) => x.startsWith("前后核对"))).toEqual([]);
  });

  it("empty books still count: a question no part answers is said at the end", async () => {
    partBooks = { 1: { said: { ...NO_BOOKS, opens: [WHY_NOT_PURPLE] } } };
    const { id } = await writtenLong("长片问题没回答");
    expect((await boards().get(id)).chat.at(-1)!.did).toContain("前后核对：第 1 段问的「天为什么不是紫的？」到最后没回答");
  });
});

describe("分段长片：成品还是一段整片的音乐，按段起落", () => {
  const music = MusicSpec.parse({ bpm: 96, root: "D", scale: "minor", progression: [1, 6, 3, 7], palette: "pluck", seed: 1 });
  const bar = musicGrid(music, 1).bar;
  /** three parts of three shots, as a long film's parts are written (6.5 bars a part when laid end to end) */
  const partOf = (n: number, title: string) => [1, 2, 3].map((k) => ({ ...shotFromVibe(vshot(k === 3 ? "落点" : "铺垫", `第${n}段${title}，第${k}镜的旁白。`, `${title}的第${k}个画面`, k === 1 ? `0${n} / ${title}` : `${title}${k}`)), partId: `part_${n}` }));

  it("the parts meet on a bar line: a part's last shot is rounded up to the next whole bar, nothing else moves; a short film as before", () => {
    const long = [...partOf(1, "开头"), ...partOf(2, "散射"), ...partOf(3, "日落")];
    const short = long.map(({ partId: _p, ...s }) => s);
    const was = planFilm(short, [], music);
    const now = planFilm(long, [], music);
    // laid end to end the parts end on half bars
    expect(was.planned.slice(0, 3).reduce((t, p) => t + p.bars, 0) % 1).toBe(0.5);
    for (const [i, p] of now.planned.entries()) {
      const seam = i < long.length - 1 && long[i + 1]!.partId !== long[i]!.partId;
      expect(p.bars - was.planned[i]!.bars).toBe(seam ? 0.5 : 0);
    }
    for (const k of [3, 6]) expect(now.planned[k]!.start / bar).toBeCloseTo(Math.round(now.planned[k]!.start / bar), 3);
    expect(Number.isInteger(now.planned.slice(0, 3).reduce((t, p) => t + p.bars, 0))).toBe(true);
    // the film's last part ends where it ends, the music has its one more bar after it
    expect(now.planned.at(-1)!.bars).toBe(was.planned.at(-1)!.bars);
    expect(now.total).toBeCloseTo(now.planned.reduce((t, p) => t + p.seconds, 0) + bar, 3);
  });

  it("a film of 40 shots in four parts: on the timeline in order, each part starting on a bar, the music as long as the film, lower where a part starts and fullest where it lands", async () => {
    partShots = 10;
    const heard: Array<{ seconds: number; energy: number[] }> = [];
    const original = filmSource.music;
    filmSource.music = async (spec, seconds, energy, signal) => {
      heard.push({ seconds, energy: [...energy] });
      return original(spec, seconds, energy, signal);
    };
    try {
      const { pid, id } = await longBoard("长片四十镜");
      await services.setMeta(pid, { aiEmphasis: true });
      await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
      await stilled(id);
      const b = await boards().get(id);
      expect(b.shots).toHaveLength(40);
      await waitDone((await filmJob(services, id)).id);
      const done = await boards().get(id);
      expect(done.film).toBeTruthy();
      const mine = new Set(done.compose.clipIds);
      const p = await services.store.get(pid);
      const video = p.tracks.filter((x) => x.kind === "video").flatMap((x) => x.clips).filter((c) => mine.has(c.id)).sort((x, y) => x.start - y.start);
      // each shot's first clip, in the board's order
      const firsts = video.filter((c, i) => video.findIndex((x) => x.shotId === c.shotId) === i);
      expect(firsts.map((c) => c.shotId)).toEqual(done.shots.map((s) => s.id));
      const startOf = (shotId: string) => firsts.find((c) => c.shotId === shotId)!.start / 1e6;
      const groups = done.parts.map((part) => done.shots.filter((s) => s.partId === part.id));
      expect(groups.map((g) => g.length)).toEqual([10, 10, 10, 10]);
      for (const g of groups) expect(startOf(g[0]!.id) / bar).toBeCloseTo(Math.round(startOf(g[0]!.id) / bar), 3);
      // one music clip as long as the film and its one bar more
      const end = Math.max(...video.map((c) => (c.start + c.duration) / 1e6));
      const tune = p.tracks.filter((x) => x.kind === "music").flatMap((x) => x.clips);
      expect(tune).toHaveLength(1);
      expect(tune[0]!.duration / 1e6).toBeGreaterThanOrEqual(end - 0.01);
      expect(tune[0]!.duration / 1e6).toBeLessThanOrEqual(end + bar + 0.01);
      // the music's bars: a part after the first starts low; the bar where each part lands is the part's fullest
      const e = heard.at(-1)!.energy;
      const barOf = (shotId: string) => Math.round(startOf(shotId) / bar);
      expect(e[barOf(groups[0]![0]!.id)]).toBe(0.7);
      for (const g of groups.slice(1)) expect(e[barOf(g[0]!.id)]).toBe(0.4);
      for (const g of groups) expect(e[barOf(g.at(-1)!.id)]).toBe(0.7);
    } finally {
      filmSource.music = original;
      partShots = 3;
    }
  }, 240_000);
});

describe("分段长片开着：开分镜收到 6 分钟，短片一句话改成长片", () => {
  /** a short board (four shots) written and every still drawn */
  const writtenShort = async (name: string) => {
    const pid = (await services.store.create(name, { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    await waitDone(r.job.id);
    await sampled(r.board.id);
    await waitDone((await chooseJob(services, await boards().get(r.board.id), 0)).id);
    await stilled(r.board.id);
    return { id: r.board.id, before: await boards().get(r.board.id) };
  };
  const ask = async (id: string, text: string) => {
    await waitDone((await askJob(services, id, text)).id);
    await stilled(id);
    return boards().get(id);
  };
  const partNo = (a: { prompt: string }) => /现在只写第 (\d+) 段/.exec(a.prompt)![1];
  afterEach(() => {
    longFilms.open = false;
    reviseSeconds = 0;
    failPart = null;
  });

  it("closed as shipped until the storyboard page shows a long film by parts", async () => {
    const shipped = await vi.importActual<typeof import("../src/core/storyboard/parts.ts")>("../src/core/storyboard/parts.ts");
    expect(shipped.LONG_FILMS).toBe(false);
  });

  it("open: asked for 4 minutes a board is a long film of 240 s; asked 10 minutes it is 6 and the AI's result says so; within 90 s it is short", async () => {
    longFilms.open = true;
    const start = async (name: string, seconds: number) => {
      const pid = (await services.store.create(name, { width: 1920, height: 1080, fps: 30 })).id;
      const r = (await callTool("storyboard_start", { projectId: pid, topic: "科学创业入门", seconds }, { author: "codex", services, surface: "app" })) as { note?: string; job?: { jobId: string } };
      if (r.job) await waitDone(r.job.jobId);
      const b = (await boards().byProject(pid))!;
      await sampled(b.id);
      return { note: r.note, b };
    };
    const four = await start("开着要四分钟", 240);
    expect(four.note).toBeUndefined();
    expect(four.b.brief).toMatchObject({ seconds: 240, long: true });
    expect(four.b.chat.some((c) => c.text.includes("最长"))).toBe(false);
    // while picking, each direction writes its outline and its first part, as a long film does
    expect(Object.keys((await boards().get(four.b.id)).outlines)).toHaveLength(3);
    const ten = await start("开着要十分钟", 600);
    expect(ten.note).toBe("你要的约 600 秒，分镜一条最长约 6 分钟（最多 8 段），先按 6 分钟写。");
    expect(ten.b.brief).toMatchObject({ seconds: 360, long: true });
    expect(ten.b.chat.map((c) => c.text)).toContain(tooLong(600));
    const short = await start("开着要七十五秒", 75);
    expect(short.note).toBeUndefined();
    expect(short.b.brief.seconds).toBe(75);
    expect(short.b.brief.long).toBeUndefined();
  });

  it("open: a short film asked for 4 minutes is written again as a long film — an outline at that length, its shots as part 1 (what was made kept), the other parts new; one step, the short one kept as an earlier version that comes back short", async () => {
    longFilms.open = true;
    const { id, before } = await writtenShort("短片改成长片");
    reviseSeconds = 240;
    const from = asked.length;
    const b = await ask(id, "做成 4 分钟的，分段讲");
    expect(ofKind(from, "revise-all")).toHaveLength(1);
    expect(ofKind(from, "outline")).toHaveLength(1);
    expect(ofKind(from, "outline")[0]!.prompt).toContain("约 240 秒");
    expect(ofKind(from, "outline")[0]!.prompt).toContain("做成 4 分钟的，分段讲");
    // part 1 is the short film's shots changed, the rest written part by part, each going on from the one before
    const first = ofKind(from, "revise-part");
    expect(first).toHaveLength(1);
    expect(first[0]!.prompt).toContain("现在只改第 1 段「开头」");
    expect(first[0]!.prompt).toContain("收成长片的第 1 段「开头」");
    expect(first[0]!.prompt).toContain("天是蓝的，因为空气更爱弹开蓝光。");
    const parts = ofKind(from, "part");
    expect(parts.map(partNo)).toEqual(["2", "3", "4"]);
    expect(parts[0]!.prompt).toContain("天是蓝的，因为空气更爱弹开蓝光。");
    expect(b.parts.map((p) => p.title)).toEqual(["开头", "散射", "日落", "用起来"]);
    expect(b.brief).toMatchObject({ seconds: 240, long: true });
    expect(b.shots.map((s) => b.parts.findIndex((p) => p.id === s.partId))).toEqual([0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
    // the short film's shots copied back into part 1 keep what was made; the one said another way is new
    const one = b.shots.slice(0, 4);
    expect([one[0]!.id, one[2]!.id, one[3]!.id]).toEqual([before.shots[0]!.id, before.shots[2]!.id, before.shots[3]!.id]);
    expect(one[0]!.frame).toEqual(before.shots[0]!.frame);
    expect(one[1]!.id).not.toBe(before.shots[1]!.id);
    expect(b.shots.every((s) => s.frame.status === "ok")).toBe(true);
    expect(b.versions[0]).toMatchObject({ why: "改成长片", parts: [] });
    expect(b.versions[0]!.shots.map((s) => s.id)).toEqual(before.shots.map((s) => s.id));
    expect(b.chat.at(-1)!.text).toBe("改成了约 4 分钟的长片，分 4 段：开头、散射、日落、用起来。");
    expect(b.chat.at(-1)!.did).toEqual(expect.arrayContaining(["第 1 段用原来的镜头改，后面 3 段新写", "原来的短片收进了「之前的分镜」，随时能换回来"]));
    // the short one comes back short; the long one back long
    const back = await restoreVersionJob(services, id, 0);
    expect(back.parts).toEqual([]);
    expect(back.brief.long).toBeUndefined();
    expect(back.brief.seconds).toBeUndefined();
    expect(back.shots.map((s) => s.id)).toEqual(before.shots.map((s) => s.id));
    await stilled(id);
    const again = await restoreVersionJob(services, id, 0);
    expect(again.parts.map((p) => p.title)).toEqual(["开头", "散射", "日落", "用起来"]);
    expect(again.brief).toMatchObject({ seconds: 240, long: true });
    await stilled(id);
  });

  it("open: a part that fails leaves the short film as it was; 重试 grows it again", async () => {
    longFilms.open = true;
    const { id, before } = await writtenShort("短片改长中途失败");
    reviseSeconds = 240;
    failPart = 3;
    const job = await askJob(services, id, "做成 4 分钟的");
    expect(await services.jobs.runner.wait(job.id, 60_000)).toMatchObject({ status: "error", canRetry: true });
    const mid = await boards().get(id);
    expect(mid.shots).toEqual(before.shots);
    expect(mid.parts).toEqual([]);
    expect(mid.brief.long).toBeUndefined();
    expect((await services.jobs.runner.wait(services.jobs.runner.retry(job.id).id, 60_000)).status).toBe("done");
    await stilled(id);
    const b = await boards().get(id);
    expect(b.parts).toHaveLength(4);
    expect(b.brief.long).toBe(true);
  });

  it("closed (as shipped): asked for 4 minutes a short film is changed as a short one and the chat says why; open, a length within 90 s is a short change too", async () => {
    const { id } = await writtenShort("关着要四分钟");
    reviseSeconds = 240;
    let from = asked.length;
    const b = await ask(id, "做成 4 分钟的");
    expect(ofKind(from, "revise-all")).toHaveLength(1);
    expect(ofKind(from, "outline")).toHaveLength(0);
    expect(ofKind(from, "revise-all")[0]!.prompt).toContain("全片现在约");
    expect(b.parts).toEqual([]);
    expect(b.brief.long).toBeUndefined();
    expect(b.chat.at(-1)!.did).toContain(notLongYet(240));
    expect(notLongYet(240)).toBe("你要的约 240 秒：分镜一条现在最多约 90 秒（12 镜），这次在这个长度里改；更长的片子要等分段长片做出来。");
    longFilms.open = true;
    reviseSeconds = 80;
    from = asked.length;
    const c = await ask(id, "长一点");
    expect(ofKind(from, "outline")).toHaveLength(0);
    expect(c.parts).toEqual([]);
    expect(c.chat.at(-1)!.did).not.toContain(notLongYet(80));
  });
});

describe("分段长片：给对话 AI 看的分镜", () => {
  const as = { author: "codex" as const, get services() { return services; }, surface: "app" as const };
  afterEach(() => {
    partShots = 3;
    pickAnswer = { parts: [2], outline: "keep", what: "第 2 段讲具体一点" };
  });

  it("a long film is shown to the AI as its outline and one short line a shot, the picture only for the part asked; short enough at 40 shots", async () => {
    partShots = 10;
    const { pid, id } = await writtenLong("长片给 AI 看");
    // pictures as long as real ones are
    await boards().update(id, (cur) => ({ ...cur, shots: cur.shots.map((s) => ({ ...s, picture: `${s.picture}，${"镜头慢慢推近，光点在空气里弹开，".repeat(25)}` })) }));
    const all = (await callTool("storyboard_get", { projectId: pid }, as)) as Record<string, unknown>;
    const outline = all.outline as Array<Record<string, unknown>>;
    expect(outline.map((o) => o.title)).toEqual(["开头", "散射", "日落", "用起来"]);
    expect(outline[1]).toMatchObject({ part: 2, goal: "讲清散射", shots: 10, stills: 10, clips: 0, working: 0 });
    const shots = all.shots as Array<Record<string, unknown>>;
    expect(shots).toHaveLength(40);
    expect(shots[10]).toMatchObject({ n: 11, part: 2, lines: ["02 / 散射"], narration: "第2段散射，第1镜的旁白。" });
    expect(shots.every((s) => s.picture === undefined)).toBe(true);
    expect(JSON.stringify(all).length).toBeLessThan(12_000);
    expect(String(all.next)).toContain("storyboard_get 带 part");
    // one part: its shots in full, the others not there
    const two = (await callTool("storyboard_get", { projectId: pid, part: 2 }, as)) as Record<string, unknown>;
    const full = two.shots as Array<Record<string, unknown>>;
    expect(full.map((s) => s.n)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(String(full[0]!.picture)).toContain("散射的第1个画面");
    expect((two.outline as unknown[]).length).toBe(4);
    expect(JSON.stringify(two).length).toBeLessThan(12_000);
    await expect(callTool("storyboard_get", { projectId: pid, part: 9 }, as)).rejects.toThrow("没有第 9 段");
  });

  it("a short film is shown as before: every shot in full, no outline", async () => {
    const pid = (await services.store.create("短片给 AI 看", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    await waitDone(r.job.id);
    await sampled(r.board.id);
    await waitDone((await chooseJob(services, await boards().get(r.board.id), 0)).id);
    await stilled(r.board.id);
    const v = (await callTool("storyboard_get", { projectId: pid }, as)) as Record<string, unknown>;
    expect(v.outline).toBeUndefined();
    expect((v.shots as Array<Record<string, unknown>>)[0]!.picture).toBeTruthy();
    await expect(callTool("storyboard_get", { projectId: pid, part: 1 }, as)).rejects.toThrow("没有分段");
  });

  it("storyboard_ask with a part changes only that part, the parts not picked by the AI first", async () => {
    const { pid, id, before } = await writtenLong("长片按段改");
    const from = asked.length;
    await callTool("storyboard_ask", { projectId: pid, text: "讲得更具体一点", part: 3 }, as);
    await stilled(id);
    expect(ofKind(from, "pick")).toHaveLength(0);
    expect(ofKind(from, "revise-part").map((a) => /现在只改第 (\d+) 段/.exec(a.prompt)![1])).toEqual(["3"]);
    const b = await boards().get(id);
    expect(b.chat.filter((c) => c.who === "me").at(-1)!.text).toBe("第 3 段：讲得更具体一点");
    expect(b.shots.filter((s) => s.partId !== b.parts[2]!.id)).toEqual(before.shots.filter((s) => s.partId !== before.parts[2]!.id));
    await expect(callTool("storyboard_ask", { projectId: pid, text: "改", part: 7 }, as)).rejects.toThrow("没有第 7 段");
  });
});

describe("镜头之间默认加转场（不同的片段拼在一起不连贯）", () => {
  it("knows which transition a board uses: the user's, the one an old film was made with, or 叠化 by default", () => {
    const c = { sound: "music", captions: true, music: "none", transition: "cut", clipIds: [] } as unknown as Storyboard["compose"];
    expect(transitionId({ compose: c, film: undefined })).toBe("fade");
    expect(transitionId({ compose: c, film: { seconds: 60 } as Storyboard["film"] })).toBe("cut");
    expect(transitionId({ compose: { ...c, transition: "dip-black", transitionChosen: true }, film: undefined })).toBe("dip-black");
    expect(halfBeat(96)).toBe(312_500);
    expect(halfBeat(84)).toBe(357_143);
  });

  const filmed = async (name: string) => {
    const pid = (await services.store.create(name, { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    await waitDone((await filmJob(services, id)).id);
    return { pid, id };
  };
  const cuts = async (pid: string, id: string) => {
    const b = await boards().get(id);
    const mine = new Set(b.compose.clipIds);
    return (await services.store.get(pid)).tracks.filter((t) => t.kind === "video").flatMap((t) => t.clips).filter((c) => mine.has(c.id))
      .sort((x, y) => x.start - y.start).map((c) => (c as { transition?: { type: string } }).transition?.type ?? "-");
  };

  it("a new film has 叠化 between its shots, half a beat long, none after the last; the board remembers it", async () => {
    const { pid, id } = await filmed("默认转场");
    // four shots, the last one also holds its last frame: 叠化 after shots 1–3, none on the last shot's two clips
    expect(await cuts(pid, id)).toEqual(["fade", "fade", "fade", "-", "-"]);
    expect((await boards().get(id)).compose.transition).toBe("fade");
  });

  it("an old film made with hard cuts stays so when made again", async () => {
    const { pid, id } = await filmed("旧项目");
    await boards().update(id, (cur) => ({ ...cur, compose: { ...cur.compose, transition: "cut", transitionChosen: undefined } }));
    await waitDone((await filmJob(services, id)).id);
    expect(await cuts(pid, id)).toEqual(["-", "-", "-", "-", "-"]);
  });

  it("picking another transition changes only the cuts of the film and exports it again, nothing drawn again", async () => {
    const { pid, id } = await filmed("换转场");
    made.length = 0;
    const exports = exported.length;
    const app = new Hono();
    registerRoutes(app, services);
    const r = (await (await app.request(`/api/projects/${pid}/storyboard/transition`, { method: "POST", body: JSON.stringify({ transition: "dip-black" }), headers: { "content-type": "application/json" } })).json()) as { job?: { id: string }; transition: string };
    expect(r.transition).toBe("dip-black");
    await waitDone(r.job!.id);
    expect(await cuts(pid, id)).toEqual(["dip-black", "dip-black", "dip-black", "-", "-"]);
    expect(exported.length).toBe(exports + 1);
    expect(made).toHaveLength(0);
    // 硬切 takes them off; the AI can do the same
    await callTool("storyboard_transition", { projectId: pid, transition: "cut" }, { author: "codex", services, surface: "app" });
    await expect.poll(() => cuts(pid, id)).toEqual(["-", "-", "-", "-", "-"]);
    expect((await boards().get(id)).compose).toMatchObject({ transition: "cut", transitionChosen: true });
  });

  it("picking another transition clears one left on a shot's earlier clip (before its held frame), not only the last clip's", async () => {
    const { pid, id } = await filmed("清掉旧的");
    const b = await boards().get(id);
    const mine = new Set(b.compose.clipIds);
    const last = b.shots.at(-1)!.id;
    // the last shot's moving part (before its held frame) carries a 叠化 left from before
    const moving = (await services.store.get(pid)).tracks.filter((t) => t.kind === "video").flatMap((t) => t.clips).filter((c) => mine.has(c.id) && c.shotId === last).sort((x, y) => x.start - y.start)[0]!;
    await services.store.edit(pid, [{ type: "updateClip", clipId: moving.id, patch: { transition: { type: "fade", duration: 312_500 } } }], { author: "claude", label: "旧的叠化" });
    expect(await cuts(pid, id)).toEqual(["fade", "fade", "fade", "fade", "-"]);
    const r = await setTransitionNow(id, "dip-black");
    if (r.job) await waitDone(r.job.id);
    expect(await cuts(pid, id)).toEqual(["dip-black", "dip-black", "dip-black", "-", "-"]);
  });

  it("a transition the user switched off (停用) stays off when the film is made again and when another transition is picked", async () => {
    const { pid, id } = await filmed("停用转场");
    const b = await boards().get(id);
    const mine = new Set(b.compose.clipIds);
    const video = async () => (await services.store.get(pid)).tracks.filter((t) => t.kind === "video").flatMap((t) => t.clips).filter((c) => mine.has(c.id) || (c.shotId && b.shots.some((s) => s.id === c.shotId))).sort((x, y) => x.start - y.start);
    const first = (await video())[0]!;
    await services.store.edit(pid, [{ type: "updateClip", clipId: first.id, patch: { transition: { type: "fade", duration: 312_500, disabled: true } } }], { author: "user", label: "停用转场" });
    const offs = async () => (await video()).map((c) => (c.transition ? `${c.transition.type}${c.transition.disabled ? "（停用）" : ""}` : "-"));
    await waitDone((await filmJob(services, id)).id);
    expect(await offs()).toEqual(["fade（停用）", "fade", "fade", "-", "-"]);
    const r = await setTransitionNow(id, "dip-black");
    if (r.job) await waitDone(r.job.id);
    expect(await offs()).toEqual(["dip-black（停用）", "dip-black", "dip-black", "-", "-"]);
  });
});

describe("之前的分镜：换方向、大改之前留一版，能换回来", () => {
  it("a direction change keeps the board before; it comes back with its animations, the current one kept; one undo step", async () => {
    const pid = (await services.store.create("之前的分镜", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    const first = await boards().get(id);
    await waitDone((await animateJob(services, id, first.shots[0]!.id)).id);
    const animated = (await boards().get(id)).shots[0]!.clip.assetId!;
    // another direction: the board for the first one is kept, with its stills and the animation made
    await waitDone((await chooseJob(services, await boards().get(id), 1, { replace: true })).id);
    await stilled(id);
    let b = await boardView(services, id);
    expect(b.chosenName).toBe(b.directions[1]!.name);
    expect(b.versions).toHaveLength(1);
    expect(b.versions[0]).toMatchObject({ why: "换方向", chosenName: first.directions[0]!.name });
    expect(b.versions[0]!.shots[0]!.clip).toMatchObject({ status: "ok", assetId: animated });
    expect(b.versions[0]!.shots.every((s) => s.frame.status === "ok")).toBe(true);
    // the AI sees them
    const told = (await callTool("storyboard_get", { projectId: pid }, { author: "codex", services, surface: "app" })) as { versions?: Array<{ version: number; direction?: string; progress: string }> };
    expect(told.versions?.[0]).toMatchObject({ version: 1, direction: first.directions[0]!.name, progress: "动画做了 1 镜" });
    // back to it (the page's route): its shots as they were, the second direction's kept in its place
    const app = new Hono();
    registerRoutes(app, services);
    const steps = (await services.store.history(pid)).undo.length;
    const res = await app.request(`/api/projects/${pid}/storyboard/versions/0/restore`, { method: "POST" });
    expect(res.status).toBe(200);
    b = await boardView(services, id);
    expect(b.chosenName).toBe(first.directions[0]!.name);
    expect(b.shots.map((s) => s.id)).toEqual(first.shots.map((s) => s.id));
    expect(b.shots[0]!.clip.assetId).toBe(animated);
    expect(b.versions.map((v) => v.why)).toEqual(["换回之前那一版"]);
    expect(b.versions[0]!.chosenName).toBe(b.directions[1]!.name);
    const h = (await services.store.history(pid)).undo;
    expect(h.length - steps).toBe(1);
    expect(h[0]!.label).toBe(`分镜：换回之前那一版（「${first.directions[0]!.name}」）`);
    // the film uses the animation made back then
    vibes.length = 0;
    await waitDone((await filmJob(services, id)).id);
    expect(boardVibes().map((v) => v.index).sort()).toEqual([1, 2, 3]);
    // ⌘Z takes the film back, then the restore
    await services.store.undo(pid);
    await services.store.undo(pid);
    expect((await boards().get(id)).chosenName).toBe(b.directions[1]!.name);
  });

  it("a sentence that rewrites many shots keeps the board before; changing one or two does not", async () => {
    const pid = (await services.store.create("大改留一版", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    // one shot: a small change
    await waitDone((await askJob(services, id, "开头更抓人")).id);
    expect((await boards().get(id)).versions).toHaveLength(0);
    await stilled(id);
    const before = await boards().get(id);
    reviseMany = true;
    try {
      await waitDone((await askJob(services, id, "整条换个说法")).id);
    } finally {
      reviseMany = false;
    }
    const b = await boards().get(id);
    expect(b.versions).toHaveLength(1);
    expect(b.versions[0]).toMatchObject({ why: "大改" });
    expect(b.versions[0]!.shots.map((s) => s.narration)).toEqual(before.shots.map((s) => s.narration));
    expect(b.chat.at(-1)!.did).toContain("改动多，原来那一版收进了「之前的分镜」，随时能换回来");
    await stilled(id);
  });
});

describe("状态写不回去时不再悄悄吞掉（server-base.md 八：界面一直卡在错的状态）", () => {
  const ready = async (name: string) => {
    const app = new Hono();
    registerRoutes(app, services);
    const pid = (await services.store.create(name, { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    return { app, pid, id };
  };
  /** the board's next write with this label fails (the disk busy, the store in the middle of something) */
  const failOnce = (label: string) => {
    const store = boards();
    const real = store.update.bind(store);
    let left = 1;
    return vi.spyOn(store, "update").mockImplementation(async (id, fn, meta = {}) => {
      if (left > 0 && meta.label === label) { left--; throw new Error("磁盘忙"); }
      return real(id, fn, meta);
    });
  };

  it("八-1: a film that does not come out ends as a failed task with 重试; the board is never left marked 正在生成成品 (making is the task's state)", async () => {
    const { id } = await ready("清掉正在生成");
    const music = filmSource.music;
    filmSource.music = async () => { throw new Error("合成不了声音"); };
    let done;
    try {
      done = await services.jobs.runner.wait((await filmJob(services, id)).id, 60_000);
    } finally {
      filmSource.music = music;
    }
    expect(done).toMatchObject({ status: "error", canRetry: true });
    expect((await boards().get(id)).producing).toBeFalsy();
    const v = await boardView(services, id);
    expect(v.running).toBe(false);
    expect(v.filmError).toMatchObject({ step: "配乐" });
  });

  it("八-1: a board still marked 正在生成成品 with nothing being made is read as not making: cut off midway it says 上次没做完, and it can be changed", async () => {
    const { app, pid, id } = await ready("上次没做完");
    // as the app left it: closed in the middle of the music
    await stepLog(id, "成片：配乐开始");
    await boards().update(id, (cur) => ({ ...cur, producing: true }));
    const v = await boardView(services, id);
    expect(v.producing).toBe(false);
    expect(v.stage).not.toBe("film");
    expect(v.filmError).toMatchObject({ step: "配乐", message: FILM_INTERRUPTED });
    // the one sentence every task cut off by a restart says (src/core/tasks.ts)
    expect(FILM_INTERRUPTED).toBe(INTERRUPTED_TEXT);
    expect((await boards().get(id)).producing).toBe(false);
    const s = (await boards().get(id)).shots[0]!;
    const r = await app.request(`/api/projects/${pid}/storyboard/shots/${s.id}`, { method: "PATCH", body: JSON.stringify({ narration: "能改了。" }), headers: { "content-type": "application/json" } });
    expect(r.status).toBe(200);
    // stopped by the user (the log says so): not called 没做完
    await stepLog(id, "成片：停下");
    await boards().update(id, (cur) => ({ ...cur, producing: true, filmError: undefined }));
    const after = await boardView(services, id);
    expect(after.producing).toBe(false);
    expect(after.filmError).toBeUndefined();
  });

  it("八-3: after a still fails for good, the shots marked queued are cleared even when that write fails once", async () => {
    const { id } = await ready("清掉排队");
    await boards().update(id, (cur) => ({ ...cur, shots: cur.shots.map((s, i) => (i < 2 ? { ...s, frame: { status: "waiting" as const } } : s)) }));
    const spy = failOnce("分镜：出示意图");
    try {
      await clearQueuedAfterFailure(id);
    } finally {
      spy.mockRestore();
    }
    expect((await boards().get(id)).shots.filter((s) => s.frame.status === "waiting" || s.frame.status === "working")).toEqual([]);
    // failing both times: said in the log, drawn when the board is read next; nothing thrown at the job
    await boards().update(id, (cur) => ({ ...cur, shots: cur.shots.map((s, i) => (i < 1 ? { ...s, frame: { status: "waiting" as const } } : s)) }));
    await expect(clearQueuedAfterFailure(id, async () => { throw new Error("磁盘忙"); })).resolves.toBeUndefined();
  });

  it("八-4: when 「…没做成」 cannot be written in the board's chat, the job ends with that sentence", async () => {
    const { id } = await ready("没做成那句");
    failNext = true;
    const spy = failOnce("分镜：按你的话改没做成");
    try {
      const done = await services.jobs.wait((await askJob(services, id, "开头更抓人")).id, 60_000);
      expect(done.status).toBe("error");
      expect(done.message).toBe("按你的话改没做成：本机 AI 没有回话。再说一次或点一下重试。");
    } finally {
      failNext = false;
      spy.mockRestore();
    }
  });
});

describe("后台任务在共享的运行器上（task-runner.md 八-5）：重启以后、点两次", () => {
  /** the app as it starts again: a runner on the same tasks folder, the storyboard registered on it, the same projects */
  const boot = (dir: string) => {
    const runner = new TaskRunner({ dir });
    const svc = new Services(services.store, new Jobs(runner));
    registerStoryboard(new Hono(), svc);
    return { runner, svc };
  };
  /** what the disk holds when the app was closed halfway through a task */
  const cutOff = async (dir: string, kind: string, topic: string, input: unknown, label: string, ref?: string) => {
    const at = new Date().toISOString();
    const id = `job_cut_${kind.replace(/\W/g, "")}_${Math.random().toString(36).slice(2, 8)}`;
    await new TaskDisk(dir).save({ view: { id, kind, topic, label, status: "running", progress: 0.4, createdAt: at, startedAt: at, canCancel: true, canRetry: false, rev: 3, ...(ref ? { ref } : {}) }, input });
    return id;
  };
  /** everything still waiting or running on a topic, seen through */
  const settleAll = (runner: TaskRunner, topic: string) => Promise.all(runner.list(topic).filter((t) => t.status === "queued" || t.status === "running").map((t) => runner.wait(t.id, 60_000)));
  const tasksDir = (name: string) => join(DATA_ROOT, "restart-tasks", name);
  const ready = async (name: string) => {
    const pid = (await services.store.create(name, { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    return { pid, id };
  };

  it("the AI writing the directions when the app was closed says 上次没做完 (it was silently gone), and 重试 writes them", async () => {
    const pid = (await services.store.create("重启时在写方向", { width: 1920, height: 1080, fps: 30 })).id;
    const made = await createBoard(services, { topic: "为什么天空是蓝的", projectId: pid });
    const b = await boards().create(withChat(made, { who: "me", text: "为什么天空是蓝的" }));
    const dir = tasksDir("write");
    const cut = await cutOff(dir, "storyboard.write", pid, { boardId: b.id, do: "directions" }, "分镜：出方向", `board:${b.id}`);
    const { runner, svc } = boot(dir);
    await runner.recover();
    expect(runner.get(cut)).toMatchObject({ status: "interrupted", message: INTERRUPTED_TEXT, canRetry: true });
    // said where it lasts longer than the task does (the runner forgets it after half an hour)
    await vi.waitFor(async () => expect((await boards().get(b.id)).chat.at(-1)?.text).toContain(INTERRUPTED_TEXT), { timeout: 10_000 });
    expect((await boardView(svc, b.id)).writingJob).toBeUndefined();
    const again = await runner.wait(runner.retry(cut).id, 60_000);
    expect(again.status).toBe("done");
    expect((await boards().get(b.id)).directions).toHaveLength(3);
    await settleAll(runner, pid);
  });

  it("stills being drawn when the app was closed go on when it starts, without the page opening the board", async () => {
    const { pid, id } = await ready("重启时在出示意图");
    await boards().update(id, (cur) => ({ ...cur, shots: cur.shots.map((s, i) => (i < 2 ? { ...s, frame: { status: "waiting" as const } } : s)) }));
    const dir = tasksDir("stills");
    const cut = await cutOff(dir, "storyboard.stills", pid, { boardId: id }, "分镜：出示意图", `board:${id}`);
    stills.length = 0;
    const { runner } = boot(dir);
    expect(await runner.recover()).toBe(1);
    expect((await runner.wait(cut, 60_000)).status).toBe("done");
    expect(stills.map((v) => v.index).sort()).toEqual([0, 1]);
    expect((await boards().get(id)).shots.every((s) => s.frame.status === "ok")).toBe(true);
  });

  it("a film cut off by the app closing says where it stopped and 上次没做完, its shots are not left 在做, and 重试 finishes it", async () => {
    const { pid, id } = await ready("重启时在生成成品");
    await stepLog(id, "成片：配乐开始");
    await boards().update(id, (cur) => ({ ...cur, shots: cur.shots.map((s, i) => (i === 0 ? { ...s, clip: { ...s.clip, status: "working" as const } } : s)) }));
    const dir = tasksDir("film");
    const cut = await cutOff(dir, "storyboard.film", pid, { boardId: id }, "分镜：生成成品", `board:${id}`);
    const { runner, svc } = boot(dir);
    await runner.recover();
    expect(runner.get(cut)).toMatchObject({ status: "interrupted", message: INTERRUPTED_TEXT, canRetry: true });
    await vi.waitFor(async () => expect((await boards().get(id)).filmError).toMatchObject({ step: "配乐", message: INTERRUPTED_TEXT }), { timeout: 10_000 });
    expect((await boards().get(id)).shots[0]!.clip.status).not.toBe("working");
    const v = await boardView(svc, id);
    expect(v.running).toBe(false);
    expect(v.filmJob).toBeUndefined();
    const again = await runner.wait(runner.retry(cut).id, 60_000);
    expect(again.status).toBe("done");
    const after = await boards().get(id);
    expect(after.film).toBeTruthy();
    expect(after.filmError).toBeUndefined();
    await settleAll(runner, pid);
  });

  it("one shot being animated on its own when the app was closed goes back to its still, says 上次没做完, and 重试 makes it", async () => {
    const { pid, id } = await ready("重启时在做一镜");
    const shotId = (await boards().get(id)).shots[1]!.id;
    await boards().update(id, (cur) => ({ ...cur, shots: cur.shots.map((s) => (s.id === shotId ? { ...s, clip: { ...s.clip, status: "working" as const } } : s)) }));
    const dir = tasksDir("shot");
    const cut = await cutOff(dir, "storyboard.shot", pid, { boardId: id, shotId }, "分镜：做第 2 镜的动画", `shot:${shotId}`);
    const { runner, svc } = boot(dir);
    await runner.recover();
    expect(runner.get(cut)).toMatchObject({ status: "interrupted", message: INTERRUPTED_TEXT, canRetry: true, ref: `shot:${shotId}` });
    await vi.waitFor(async () => expect((await boards().get(id)).shots[1]!.clip.status).toBe("none"), { timeout: 10_000 });
    expect((await boardView(svc, id)).animating).toBeUndefined();
    const again = await runner.wait(runner.retry(cut).id, 60_000);
    expect(again.status).toBe("done");
    expect((await boards().get(id)).shots[1]!.clip).toMatchObject({ status: "ok", assetId: expect.stringMatching(/^ast_shot_/) });
    await settleAll(runner, pid);
  });

  it("the export after 换转场 cut off by the app closing: the film card says it still plays the film from before the change, 上次没做完, and 重试 exports it (it said nothing)", async () => {
    const { pid, id } = await ready("重启时在换转场后导出");
    await waitDone((await filmJob(services, id)).id);
    const before = (await boards().get(id)).compose.exported!;
    // the transition is changed (the timeline has it at once), its export starts, and the app closes while it renders
    let release = () => {};
    holdRender = new Promise<void>((r) => { release = r; });
    let job = "";
    try {
      job = (await setTransitionNow(id, "dip-black")).job!.id;
      // the old app's task is gone with it: stopped here, so it writes nothing on the board
      services.jobs.runner.cancel(job);
    } finally {
      holdRender = null;
      release();
    }
    expect((await services.jobs.runner.wait(job, 60_000)).status).toBe("cancelled");
    const dir = tasksDir("export");
    const cut = await cutOff(dir, "storyboard.export", pid, { boardId: id, label: "分镜：换转场后导出" }, "分镜：换转场后导出");
    const { runner, svc } = boot(dir);
    await runner.recover();
    expect(runner.get(cut)).toMatchObject({ status: "interrupted", message: INTERRUPTED_TEXT, canRetry: true });
    const v = await boardView(svc, id);
    expect(v.running).toBe(false);
    // the film on the card is the one exported before the change; the timeline already has the new transition
    expect(v.compose.exported).toEqual(before);
    expect(v.compose.transition).toBe("dip-black");
    expect(v.unexported).toMatchObject({ what: "转场", text: INTERRUPTED_TEXT });
    // 重试 on the card: exported again as the timeline is now, nothing drawn again
    made.length = 0;
    const app = new Hono();
    registerRoutes(app, svc);
    const r = (await (await app.request(`/api/projects/${pid}/storyboard/reexport`, { method: "POST" })).json()) as { job: { id: string } };
    expect((await runner.wait(r.job.id, 60_000)).status).toBe("done");
    expect(made).toHaveLength(0);
    const after = await boardView(svc, id);
    expect(after.unexported).toBeUndefined();
    expect(after.compose.unexported).toBeUndefined();
    expect(after.compose.exported!.at).not.toBe(before.at);
    await settleAll(runner, pid);
  });

  it("the export after 换声音 that fails says why on the film card and 重试 exports it; ⌘Z takes the change and the note back together", async () => {
    const { pid, id } = await ready("换声音后没导出成");
    await waitDone((await filmJob(services, id)).id);
    const before = (await boards().get(id)).compose.exported!;
    failRender = "合成时 ffmpeg 退出了";
    const r = await soundJob(services, id, "voice");
    expect((await services.jobs.runner.wait(r.job!.id, 60_000)).status).toBe("error");
    const v = await boardView(services, id);
    expect(v.running).toBe(false);
    expect(v.compose.exported).toEqual(before);
    expect(v.unexported).toMatchObject({ what: "声音", text: "没导出成：合成时 ffmpeg 退出了。可以重试" });
    // ⌘Z: the sound goes back to music only and the note with it (they were one step)
    await services.store.undo(pid);
    const undone = await boardView(services, id);
    expect(undone.compose.sound).toBe("music");
    expect(undone.unexported).toBeUndefined();
    // changed again, failed again, then 重试 on the card exports it
    failRender = "合成时 ffmpeg 退出了";
    const r2 = await soundJob(services, id, "voice");
    expect((await services.jobs.runner.wait(r2.job!.id, 60_000)).status).toBe("error");
    const app = new Hono();
    registerRoutes(app, services);
    const again = (await (await app.request(`/api/projects/${pid}/storyboard/reexport`, { method: "POST" })).json()) as { job: { id: string } };
    expect((await services.jobs.runner.wait(again.job.id, 60_000)).status).toBe("done");
    expect((await boardView(services, id)).unexported).toBeUndefined();
  });

  it("the directions' first stills cut off by the app closing go on when it starts", async () => {
    const pid = (await services.store.create("重启时在出方向示意图", { width: 1920, height: 1080, fps: 30 })).id;
    let release = () => {};
    holdStill = new Promise<void>((r) => { release = r; });
    let id = "";
    try {
      const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
      id = r.board.id;
      await waitDone(r.job.id);
      // as the app left it: the directions written, their stills not out (the run here is stopped and its results dropped)
      for (const t of services.jobs.runner.list(pid)) services.jobs.runner.cancel(t.id);
    } finally {
      holdStill = null;
      release();
    }
    await Promise.all(services.jobs.runner.list(pid).map((t) => services.jobs.runner.wait(t.id, 60_000).catch(() => undefined)));
    await boards().update(id, (cur) => ({ ...cur, scripts: {}, samples: {} }));
    const dir = tasksDir("sample");
    const cut = await cutOff(dir, "storyboard.sample", pid, { boardId: id }, "分镜：每个方向出第 1 镜的示意图", `board:${id}`);
    const { runner } = boot(dir);
    expect(await runner.recover()).toBe(1);
    expect((await runner.wait(cut, 60_000)).status).toBe("done");
    const b = await boards().get(id);
    expect(Object.keys(b.samples).sort()).toEqual(["0", "1", "2"]);
    expect(Object.keys(b.scripts).sort()).toEqual(["0", "1", "2"]);
  });

  it("an AI write that failed can be tried again from the task (重试), as the chat says", async () => {
    const { id } = await ready("没做成可以重试");
    failNext = true;
    const job = await askJob(services, id, "开头更抓人");
    const failed = await services.jobs.runner.wait(job.id, 60_000);
    expect(failed).toMatchObject({ status: "error", canRetry: true });
    expect((await boards().get(id)).chat.at(-1)?.text).toContain("没做成");
    const again = await services.jobs.runner.wait(services.jobs.runner.retry(job.id).id, 60_000);
    expect(again.status).toBe("done");
    await stilled(id);
  });

  it("an AI write that ran out of time says why in Chinese on the task as on the board (「写分镜 没做成：The operation was aborted」)", async () => {
    const { id } = await ready("超时说中文");
    timeoutNext = true;
    const job = await askJob(services, id, "开头更抓人");
    const failed = await services.jobs.runner.wait(job.id, 60_000);
    expect(failed).toMatchObject({ status: "error", canRetry: true });
    expect(failed.message).toMatch(/^本机 AI 写了 \d+ 分钟还没写完/);
    expect(failed.message).not.toMatch(/abort/i);
    expect((await boards().get(id)).chat.at(-1)?.text).toContain(failed.message!);
    await stilled(id);
  });

  it("the AI going quiet while it writes the storyboard is tried again once, the line saying so all the while (20 minutes of nothing)", async () => {
    const pid = (await services.store.create("没动静重来", { width: 1920, height: 1080, fps: 30 })).id;
    const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
    const id = r.board.id;
    await waitDone(r.job.id);
    await sampled(id);
    // as when picked at once: the direction's storyboard was not written while picking
    await boards().update(id, (cur) => ({ ...cur, scripts: {} }));
    const lines: string[] = [];
    const hear = (v: TaskView) => { if (v.kind === "storyboard.write" && v.topic === pid && v.message) lines.push(v.message); };
    services.jobs.runner.on("task", hear);
    const before = asked.filter((a) => a.kind === "script").length;
    stallNext = { kind: "script", times: 1 };
    try {
      const done = await services.jobs.runner.wait((await chooseJob(services, await boards().get(id), 0)).id, 60_000);
      expect(done.status).toBe("done");
    } finally {
      services.jobs.runner.off("task", hear);
      stallNext = null;
    }
    expect(asked.filter((a) => a.kind === "script").length - before).toBe(2);
    // from the stall on, the line says it is trying again (the second try's own progress does not cover it)
    const from = lines.indexOf(WRITE_RETRYING);
    expect(from).toBeGreaterThanOrEqual(0);
    expect(lines.slice(from).every((m) => m === WRITE_RETRYING)).toBe(true);
    expect((await boards().get(id)).shots.length).toBeGreaterThan(0);
    await stilled(id);
  });

  it("going quiet twice: not done, the reason says the local AI did not answer twice; other failures are not tried again", async () => {
    const pid = (await services.store.create("两次没动静", { width: 1920, height: 1080, fps: 30 })).id;
    const b = await boards().create(withChat(await createBoard(services, { topic: "为什么天空是蓝的", projectId: pid }), { who: "me", text: "为什么天空是蓝的" }));
    stallNext = { kind: "directions", times: 2 };
    const failed = await services.jobs.runner.wait((await directionsJob(services, b)).id, 60_000).finally(() => { stallNext = null; });
    expect(failed).toMatchObject({ status: "error", message: WRITE_STALLED_TWICE, canRetry: true });
    expect((await boards().get(b.id)).chat.at(-1)?.text).toBe(`出方向没做成：${WRITE_STALLED_TWICE}。再说一次或点一下重试。`);
    // a failure that is not going quiet is said at once (asked once)
    const before = asked.filter((a) => a.kind === "directions").length;
    failNext = true;
    const other = await services.jobs.runner.wait((await directionsJob(services, await boards().get(b.id))).id, 60_000);
    expect(other).toMatchObject({ status: "error", message: "本机 AI 没有回话" });
    expect(asked.filter((a) => a.kind === "directions").length - before).toBe(1);
  });

  it("asked twice: the same write, the same film, the same shot hand back the one running; another AI write is refused", async () => {
    const pid = (await services.store.create("点两次", { width: 1920, height: 1080, fps: 30 })).id;
    let release = () => {};
    holdDirections = new Promise<void>((r) => { release = r; });
    let id = "";
    try {
      const r = await startFilm(services, { topic: "为什么天空是蓝的", projectId: pid });
      id = r.board.id;
      const b = await boards().get(id);
      // 换三个 is not asked while the first three are written: the first ask is joined only by the same thing
      await expect(directionsJob(services, b, { ask: "用厨房里的东西讲" })).rejects.toThrow("AI 正在写这个分镜");
      expect(services.jobs.runner.list(pid).filter((t) => t.kind === "storyboard.write" && (t.status === "running" || t.status === "queued"))).toHaveLength(1);
      holdDirections = null;
      release();
      await waitDone(r.job.id);
    } finally {
      holdDirections = null;
      release();
    }
    await sampled(id);
    await waitDone((await chooseJob(services, await boards().get(id), 0)).id);
    await stilled(id);
    hold = new Promise<void>((r) => { release = r; });
    try {
      const film = await filmJob(services, id);
      expect((await filmJob(services, id)).id).toBe(film.id);
      expect(services.jobs.runner.list(pid).filter((t) => t.kind === "storyboard.film" && (t.status === "running" || t.status === "queued"))).toHaveLength(1);
      release();
      hold = null;
      await waitDone(film.id);
    } finally {
      hold = null;
      release();
    }
  });
});
