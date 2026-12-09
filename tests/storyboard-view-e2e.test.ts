import { PRODUCT } from "../src/core/product.ts";
import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-storyboard-view-e2e-${process.pid}`;
  // the page, built for this run (tests/e2e-web.ts)
  process.env.AICUT_WEB_DIST = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-storyboard-view-e2e-web-${process.pid}`;
});

/**
 * 编辑页的「分镜」看法，在真的浏览器里（本机 Chrome，playwright-core 驱动）：空项目 → 开分镜（左边对话的 AI 用
 * storyboard_start，这里直接调同一个接口）→ 3 张方向卡带第 1 镜的示意图 → 用这个 → 一镜一行的列表（切到卡片记得住）、每镜一张示意图 →
 * 点开一镜、先做这一镜的动画、顺手的改法填进对话 → 生成成品（做好一镜亮一镜）→ 成片卡 → 到时间线精修。AI、配音、音乐、渲染都用替身。每一步截图在
 * .aicut-dev/e2e-sbv/。本机没有 Chrome 时跳过。
 */

// ---------- the user's local AI answers as a script would ----------
const vshot = (role: string, narration: string, picture: string, line: string, energy = 0.5) => ({
  role, lines: [line], narration, picture, energy,
  beats: [{ action: `${picture}：推近`, line, new: "新画面" }, { action: "镜头平移", line: "", new: "一个动作" }],
});
const SCRIPT = [
  vshot("钩子", "冰明明是固体，为什么浮在水上？", "一块冰浮在玻璃杯里，问号亮起", "冰为什么浮着", 0.3),
  vshot("铺垫", "大多数东西冻住会变得更紧，沉下去。", "一块蜡冻住，沉到杯底", "冻住会沉", 0.5),
  vshot("反差", "水偏偏相反，结冰时分子撑开了。", "水分子手拉手撑成六边形", "水偏偏相反", 0.9),
  vshot("落点", "冰比水松，所以浮在上面。", "大字结论，冰块轻轻浮起", "冰比水松", 0.8),
];
const BIGGER = vshot("落点", "冰比水松，所以浮在上面。", "大字结论，「松」字放大一倍", "冰比水松", 0.8);
/** while set, the directions wait to be written */
let holdDirections: Promise<void> | null = null;
/** set: the directions held now go quiet when let go (StalledError), and the try after is held on this */
let quietOnce: Promise<void> | null = null;
vi.mock("../src/server/structured.ts", () => ({
  runStructured: async (prompt: string) => {
    const sound = { palette: "pluck", bpm: 96, root: "D", scale: "minor", progression: [1, 6, 3, 7], mood: "清冷的拨弦" };
    if (prompt.includes("再写 3 个创意方向") && holdDirections) await holdDirections;
    if (prompt.includes("再写 3 个创意方向") && quietOnce) {
      holdDirections = quietOnce;
      quietOnce = null;
      throw Object.assign(new Error("本机 AI 超过 5 分钟没有动静"), { name: "StalledError" });
    }
    if (prompt.includes("再写 3 个创意方向")) return {
      oneThing: { core: "水结冰时分子撑开，冰比水松", takeaway: "冰比水松，所以浮着", example: "一块冰和一块蜡" },
      directions: [
        { name: "冰在骗你", oneLine: "同一个开头冻两杯东西，一杯沉一杯浮", protagonist: "一块小冰", emotion: "秩序 → 打破 → 闭合", firstTwoSeconds: "两杯并排", beats: "两杯 → 分子 → 结论", aspect: "16:9", style: {}, sound, why: "反差最强" },
        { name: "分子手拉手", oneLine: "钻进冰里看分子怎么排队", protagonist: "一个水分子", emotion: "好奇 → 懂", firstTwoSeconds: "钻进冰块", beats: "钻进 → 排队 → 结论", aspect: "9:16", style: {}, sound, why: "最好懂" },
        { name: "湖底的鱼", oneLine: "冬天湖面结冰，鱼在下面活着", protagonist: "一条小鱼", emotion: "担心 → 安心", firstTwoSeconds: "冰封的湖", beats: "湖 → 冰 → 鱼", aspect: "9:16", style: {}, sound, why: "有温度" },
      ],
    };
    if (prompt.includes("写这条片子的分镜")) return { shots: SCRIPT };
    if (prompt.includes("别的镜头不动")) return { shot: BIGGER, note: "把「松」字放大" };
    if (prompt.includes("按这句话改整条分镜")) return { shots: SCRIPT, note: "没改", changed: [] };
    return {};
  },
}));

// ---------- export writes a short real file (the page plays it) and a checkup ----------
vi.mock("../src/server/exports.ts", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/server/exports.ts")>();
  const { join } = await import("node:path");
  const { mkdir } = await import("node:fs/promises");
  const { run } = await import("../src/server/process.ts");
  const { FFMPEG } = await import("../src/server/media.ts");
  const { EXPORTS_DIR } = await import("../src/server/config.ts");
  return {
    ...orig,
    renderJob: async (services: import("../src/server/services.ts").Services, projectId: string) => ({
      ...services.jobs.start(projectId, "render", "导出成片", async () => {
        if (exportFailsOnce) { const why = exportFailsOnce; exportFailsOnce = null; throw new Error(why); }
        const dir = join(EXPORTS_DIR, projectId);
        await mkdir(dir, { recursive: true });
        const path = join(dir, "成片.mp4");
        await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=330", "-t", "2", "-c:v", "h264_videotoolbox", "-pix_fmt", "yuv420p", "-b:v", "600k", "-c:a", "aac", "-shortest", path]);
        return { path, qa: { ok: true, checks: [] }, checkup: { ok: true, must: [], suggest: [], covered: ["背景声"], skipped: [], numbers: [{ name: "音效密度", value: "每分钟 12 个" }] } };
      }),
      budgetMs: 1000,
    }),
  };
});

import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { registerTaskRoutes } from "../src/server/base/tasks/routes.ts";
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from "vitest";
import { usageSummary } from "../src/server/usage.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { registerWorkbenches } from "../src/server/workbenches.ts";
import { filmSource } from "../src/workbenches/storyboard/film.ts";
import { boards } from "../src/server/storyboard/store.ts";
import { othersAsk, othersLine } from "../src/core/storyboard/model.ts";
import { startE2eApp, type E2eApp } from "./e2e-web.ts";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const has = existsSync(CHROME);
/**
 * Two kinds of waiting (as tests/ui-stale-e2e.test.ts does). Opening or reloading the page: it is built
 * (tests/e2e-web.ts), well under a second on a quiet Mac, a few seconds when the full check renders video on the
 * other lane: READY_MS leaves room for that. The page reacting to a step (a click, a push, an edit saved, ⌘Z):
 * STEP_MS, written on each wait. Waiting for work the stand-ins do (stills, animations, the film) keeps its own longer
 * time; clicks keep Playwright's own 30 seconds to find their button.
 */
const READY_MS = 30_000;
const STEP_MS = 10_000;
// the one test: a handful of page loads (READY_MS) and many short steps
vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });

let e2e: E2eApp | undefined;
let browser: import("playwright-core").Browser;
let base = "";
let services: Services;
/** the editor's chat as the stand-in serves it, and what the page said in it */
let chat: { messages: Array<Record<string, unknown>>; running: boolean } = { messages: [], running: false };
const said: string[] = [];
/** while set, the shots wait to be animated */
let hold: Promise<void> | null = null;
/** how long a held shot takes to wind down once stopped (a real renderer is not stopped at once) */
let stopLag = 0;
/** while set, the board's stills wait to be drawn (the directions' do not) */
let holdStill: Promise<void> | null = null;
/** the next film stops at the music, as a real one did */
let musicFailsOnce = false;
/** the next export fails with this */
let exportFailsOnce: string | null = null;
/** which shots of the board got a still, in order (0-based) */
const stillCalls: number[] = [];

const tone = async (file: string, seconds: number, freq = 220) => {
  await mkdir(join(file, ".."), { recursive: true });
  if (!existsSync(file)) await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=48000`, "-t", seconds.toFixed(3), file]);
  return file;
};

beforeAll(async () => {
  if (!has) return;
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  boards().bind(services.store);
  const dir = join(DATA_ROOT, "fake");
  filmSource.systemVoice = async () => "测试声音";
  filmSource.voice = async (text) => {
    const chars = Array.from(text);
    const seconds = Math.round((chars.length / 4.5) * 100) / 100;
    const file = await tone(join(dir, `voice-${Buffer.from(text).toString("hex").slice(0, 24)}.wav`), seconds);
    return { file, seconds, text, voice: "测试声音", chars: chars.map((_, k) => ({ start: (k * seconds) / chars.length, end: ((k + 1) * seconds) / chars.length })) };
  };
  filmSource.music = async (_s, seconds) => {
    // the installed app without Tone.js: the first film stops at the music
    if (musicFailsOnce) { musicFailsOnce = false; throw new Error(`这台电脑上的 ${PRODUCT.name} 没有带 Tone.js，合成不了声音`); }
    return tone(join(dir, `music-${Math.round(seconds * 1000)}.wav`), seconds, 110);
  };
  filmSource.sfxFile = async (id) => tone(join(dir, `sfx-${id}.wav`), 0.3, 880);
  filmSource.speechGap = async () => 18;
  let n = 0;
  filmSource.code = async (svc, spec) => {
    const file = join(dir, `shot-${++n}.mp4`);
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `testsrc=size=320x180:rate=${spec.fps}`, "-t", String(spec.seconds), "-c:v", "h264_videotoolbox", "-pix_fmt", "yuv420p", "-b:v", "600k", file]);
    const id = `ast_e2e_${n}`;
    await svc.store.edit(spec.projectId, [{ type: "addAssets", assets: [{ id, kind: "video", name: `第${spec.index}镜.mp4`, path: file, duration: Math.round(spec.seconds * 1e6), width: 320, height: 180, fps: spec.fps, hasAudio: false, role: "graphic", tags: ["分镜"] }] }], { author: "system", label: "测试镜头" });
    return { shotId: spec.shotId, assetId: id, seconds: spec.seconds, review: { findings: [] } };
  };
  // the code-animation session's renderVibeStill: a real image (the page shows it); the third shot has a word off the screen
  let k = 0;
  filmSource.still = async (svc, x) => {
    if (holdStill && !x.shotId.startsWith("opening-")) await holdStill;
    if (!x.shotId.startsWith("opening-")) stillCalls.push(x.index);
    const shot = x.script[x.index]!;
    const seconds = +(x.bars * x.grid.bar).toFixed(3);
    if (shot.picture === SCRIPT[2]!.picture) return { at: 1, seconds, problems: ["「水偏偏相反」右边超出画面 → 缩小"], reason: "有字出了画面", reused: false };
    const file = join(dir, `still-${++k}.png`);
    await mkdir(dir, { recursive: true });
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `testsrc=size=${x.size.width >= x.size.height ? "320x180" : "180x320"}`, "-frames:v", "1", file]);
    const id = `ast_still_${k}`;
    await svc.store.edit(x.projectId, [{ type: "addAssets", assets: [{ id, kind: "image", name: `第${x.index + 1}镜·示意图.png`, path: file, duration: 1e6, width: 320, height: 180, hasAudio: false, role: "image", tags: ["示意图"] }] }], { author: "system", label: "测试示意图" });
    return { assetId: id, image: file, at: 1, seconds, problems: [], reused: false };
  };
  // the code-animation session's renderVibeShot: the picture stand-in above, plus the opening check for the first shot
  filmSource.vibe = () => async (svc, x) => {
    if (hold) {
      x.onProgress?.(0.3, "复查小样", { round: 2, of: 3, step: "review" });
      // held, until let go or stopped (the real one stops writing, checking and rendering at once)
      const held = hold;
      await new Promise<void>((r) => { void held.then(r); x.signal?.addEventListener("abort", () => r(), { once: true }); });
      if (x.signal?.aborted) {
        if (stopLag) await new Promise((r) => setTimeout(r, stopLag));
        throw new Error("停下了");
      }
    }
    const shot = x.script[x.index]!;
    const seconds = +(x.bars * x.grid.bar).toFixed(3);
    const result = await filmSource.code(svc, { projectId: x.projectId, storyboardId: x.storyboardId, shotId: x.shotId, index: x.index + 1, method: "code", seconds, width: x.size.width, height: x.size.height, fps: x.fps ?? 30, picture: shot.picture, narration: shot.narration });
    return { result, sfx: [{ at: 0.4, id: "tick" as const, why: "数字跳" }], ...(x.index === 0 ? { hook: { guess: "冰为什么会浮", stay: 7, why: "开头就是问题", ok: true, problem: "" } } : {}) };
  };
  e2e = await startE2eApp(services, (a) => {
    registerWorkbenches(a, services);
    // the editor's chat lives in src/server/index.ts (the agents); here a stand-in that keeps what the page says
    a.get("/api/projects/:id/chat", (c) => c.json({ ...chat, queue: [] }));
    a.post("/api/projects/:id/chat", async (c) => {
      const text = ((await c.req.json()) as { text: string }).text;
      said.push(text);
      return c.json({ id: `m_${said.length}`, role: "user", text, at: new Date().toISOString() });
    });
    a.get("/api/runtimes", (c) => c.json([]));
    a.get("/api/models", (c) => c.json([]));
    a.get("/api/voices", (c) => c.json([]));
    a.get("/api/projects/:id/usage", async (c) => c.json(await usageSummary(services.store.projectDir(c.req.param("id")))));
    registerTaskRoutes(a, services.jobs.runner);
  });
  base = e2e.base;
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});

afterAll(async () => {
  await browser?.close();
  await e2e?.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

describe.skipIf(!has)("编辑页的分镜看法：空项目 → 方向 → 分镜 → 成片 → 时间线（真浏览器）", () => {
  it("goes all the way through the 分镜 view", async () => {
    const shots = join(process.cwd(), ".aicut-dev", "e2e-sbv");
    await mkdir(shots, { recursive: true });
    const pid = (await services.store.create("冰为什么浮在水上", { width: 1920, height: 1080, fps: 30 })).id;
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    // what the page heard over its live connection (no polling any more: when it waits in vain, these say why)
    const heard: string[] = [];
    // what the page asked for and got last (a page that does not get ready says it)
    const t0 = Date.now();
    const trail: string[] = [];
    const note = (line: string) => { trail.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${line}`); if (trail.length > 20) trail.shift(); };
    page.on("request", (r) => { if (r.url().includes("/api/")) note(`→ ${r.method()} ${new URL(r.url()).pathname}`); });
    page.on("response", (r) => { if (r.url().includes("/api/")) note(`← ${r.status()} ${new URL(r.url()).pathname}`); });
    page.on("console", (m) => { if (m.type() === "error") note(`console.error ${m.text().slice(0, 160)}`); });
    // the page loaded again: a drawer that is gone says why
    page.on("framenavigated", (f) => { if (f === page.mainFrame()) { note("页面重新打开"); heard.push(`${new Date().toISOString().slice(17, 23)} 页面重新打开`); } });
    // whatever fails: what the page asked for and heard last, and whether it loaded again meanwhile
    onTestFailed(() => { console.error(["没过时页面最后做的事：", ...trail, "最后的推送：", ...heard.slice(-15)].join("\n")); });
    const shot = (name: string) => page.screenshot({ path: join(shots, `${name}.png`) });
    /** the shots as a list (the default) or as cards */
    const looks = () => page.getByRole("radiogroup", { name: "分镜的样子" });
    const look = (name: "列表" | "卡片") => looks().getByRole("radio", { name }).click();
    /** open a shot by its picture (the whole card, or the picture in its row) */
    const openShot = (n: number) => page.getByTestId(`sbv-shot-${n}`).locator(".sbv-face").click();
    /** every shot, list row or card */
    const allShots = page.locator('[data-testid^="sbv-shot-"]');
    page.on("websocket", (ws) => ws.on("framereceived", ({ payload }) => {
      try {
        const m = JSON.parse(String(payload)) as { type?: string; task?: { kind: string; status: string; rev: number; stopping?: boolean; ref?: string }; project?: { version: number }; reason?: string };
        const what = m.task ? `${m.task.kind} ${m.task.ref ?? ""} ${m.task.status}${m.task.stopping ? " stopping" : ""} rev ${m.task.rev}` : m.project ? `project v${m.project.version} ${m.reason ?? ""}` : "";
        heard.push(`${new Date().toISOString().slice(17, 23)} ${m.type} ${what}`);
      } catch { heard.push(`${new Date().toISOString().slice(17, 23)} (not json)`); }
    }));
    /** wait, and when it does not come: the last pushes, the server's tasks and board, what the drawer shows */
    const waitOrSay = async (what: { waitFor: (o?: { timeout?: number }) => Promise<void> }, timeout = 15_000) => {
      try {
        await what.waitFor({ timeout });
      } catch (e) {
        const tasks = (await (await fetch(`${base}/api/tasks?topic=${pid}`, { headers: { "x-aicut-client": "1" } })).json()) as { tasks: Array<{ kind: string; ref?: string; status: string; rev: number }> };
        const sb = (await (await fetch(`${base}/api/projects/${pid}/storyboard`, { headers: { "x-aicut-client": "1" } })).json()) as { storyboard: { animating?: string[]; running: boolean; shots: Array<{ clip: { status: string } }> } };
        const drawer = await page.getByTestId("sbv-drawer").textContent().catch(() => "(no drawer)");
        console.error(["waited in vain; last pushes:", ...heard.slice(-15), "last requests:", ...trail.slice(-12), "server tasks:", ...tasks.tasks.map((t) => `${t.kind} ${t.ref ?? ""} ${t.status} rev ${t.rev}`), `server board: animating ${JSON.stringify(sb.storyboard.animating)} running ${sb.storyboard.running} clips ${sb.storyboard.shots.map((x) => x.clip.status).join(",")}`, `drawer: ${drawer?.slice(0, 200)}`].join("\n"));
        throw e;
      }
    };
    /** the page opened or reloaded: wait for it to show `what`, at most READY_MS; past that, say what it did last */
    const ready = async (what: { waitFor: (o?: { timeout?: number }) => Promise<void> }, why: string) => {
      try {
        await what.waitFor({ timeout: READY_MS });
      } catch (e) {
        console.error([`页面 ${READY_MS / 1000} 秒还没准备好（${why}）。页面最后做的事：`, ...trail, "最后的推送：", ...heard.slice(-10)].join("\n"));
        throw e;
      }
    };
    await page.goto(`${base}/?project=${pid}&view=storyboard`, { timeout: READY_MS });

    // 1. an empty project lands on the 分镜 view with nothing yet
    await ready(page.getByText("想做什么视频，在左边说一句"), "空项目的分镜看法");
    expect(await page.getByTestId("view-storyboard").getAttribute("aria-checked")).toBe("true");
    await shot("1-空");

    // 2. the chat's AI starts the storyboard in this project (storyboard_start). While the directions are thought of:
    // what was said, one line of what is happening and about how long, the cards' skeleton (太空了)
    let releaseDirections = () => {};
    holdDirections = new Promise<void>((x) => { releaseDirections = x; });
    const r = await fetch(`${base}/api/projects/${pid}/storyboard/start`, { method: "POST", headers: { "x-aicut-client": "1", "content-type": "application/json" }, body: JSON.stringify({ topic: "冰为什么浮在水上" }) });
    expect(r.ok).toBe(true);
    const waiting = page.getByTestId("sbv-waiting");
    await waiting.getByRole("heading", { name: "冰为什么浮在水上" }).waitFor({ timeout: 15_000 });
    await waiting.getByTestId("sbv-wait-line").getByText(/^正在想 3 个方向 · 大约 \d+(–\d+)? 分钟$/).waitFor({ timeout: STEP_MS });
    expect(await waiting.locator(".sbv-dir.ghost").count()).toBe(3);
    expect(await waiting.getByRole("button", { name: "重新想" }).count()).toBe(0);
    expect(await waiting.locator(".sbv-dir.ghost").first().evaluate((el) => getComputedStyle(el, "::after").animationName)).toBe("sbv-ghost-sweep");
    await shot("1b-等方向");
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    // (the theme fades over; the picture is taken once it has)
    await page.waitForTimeout(600);
    await shot("1c-等方向-亮色");
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await waiting.locator(".sbv-dir.ghost").first().evaluate((el) => getComputedStyle(el, "::after").animationName)).toBe("none");
    await page.emulateMedia({ reducedMotion: null });
    // the local AI goes quiet (20 minutes of nothing): the write tries again at once, the line says so meanwhile
    let releaseAgain = () => {};
    quietOnce = new Promise<void>((x) => { releaseAgain = x; });
    releaseDirections();
    await waiting.getByTestId("sbv-wait-line").getByText("AI 没有回应，正在重来", { exact: true }).waitFor({ timeout: STEP_MS });
    expect(await waiting.getByRole("button", { name: "重新想" }).count()).toBe(0);
    await shot("1d-没动静正在重来");
    holdDirections = null;
    releaseAgain();
    // then three directions, each with a still of its first shot (no animation while picking: the old ones took 8 minutes)
    await page.getByTestId("sbv-dir-2").waitFor({ timeout: 30_000 });
    expect(await page.locator(".sbv-dir.ghost").count()).toBe(0);
    expect(await page.getByText("AI 推荐").count()).toBe(1);
    await page.locator('[data-testid="sbv-dir-2"] img').waitFor({ timeout: 60_000 });
    // (the three stills come one by one: the last one may still be on its way)
    await expect.poll(() => page.locator(".sbv-dir img").count(), { timeout: STEP_MS }).toBe(3);
    expect(await page.locator(".sbv-dir video").count()).toBe(0);
    expect(await page.getByTestId("sbv-dir-0").getByText("第 1 镜 · 示意图").count()).toBe(1);
    await shot("2-方向");
    // 2a. each card says its look in one line, in the same place; the picture size is the user's (landscape), not
    // repeated on the cards
    for (const n of [0, 1, 2]) await page.getByTestId(`sbv-dir-${n}`).getByTestId("sbv-look").getByText("画风").waitFor({ timeout: STEP_MS });
    expect(await page.getByTestId("sbv-dir-0").locator(".meta").innerText()).not.toMatch(/16:9|9:16/);
    // 换三个: the three before stay, folded under the new ones, still to be seen and picked
    await page.getByRole("button", { name: "换三个" }).click();
    const before = page.getByTestId("sbv-earlier-0");
    await before.locator("summary").getByText("之前的 3 个").waitFor({ timeout: 15_000 });
    await before.locator("summary").getByText(/刚才|分钟前/).waitFor({ timeout: STEP_MS });
    await page.locator('[data-testid="sbv-dir-2"] img').waitFor({ timeout: 30_000 });
    await before.locator("summary").click();
    expect(await before.locator("img").count()).toBe(3);
    expect(await before.getByRole("button", { name: "用这个" }).count()).toBe(3);
    await expect.poll(() => before.locator("img").evaluateAll((xs) => xs.every((x) => (x as HTMLImageElement).complete && (x as HTMLImageElement).naturalWidth > 0)), { timeout: STEP_MS }).toBe(true);
    await before.scrollIntoViewIfNeeded();
    await shot("2a-换三个后旧的收着");
    await before.locator("summary").click();

    // 2b. the chat's AI offers the three as a card. Picked in the chat: the 分镜 view marks that one at once, before
    // the AI gets to its tool (在哪边选都算选了，另一边马上跟着变)
    const at = new Date().toISOString();
    const idea = { id: "m_idea", role: "user", text: "冰为什么浮在水上", at };
    const card = { id: "m_card", role: "assistant", text: "想了 3 个方向，推荐第一个。", at, flow: "guided", choices: { question: "用哪个方向？", options: [{ label: "冰在骗你", hint: "推荐：反差最强" }, { label: "分子手拉手" }, { label: "湖底的鱼" }, { label: "换三个" }] } };
    chat = { messages: [idea, card, { id: "m_pick", role: "user", text: "分子手拉手", at }, { id: "m_ai", role: "assistant", text: "", at, pending: true }], running: true };
    await page.reload({ timeout: READY_MS });
    await ready(page.getByTestId("sbv-writing").getByText("左边对话里选了，AI 在接手"), "对话里选了方向");
    expect(await page.getByTestId("sbv-dir-1").getAttribute("class")).toContain("picked");
    expect(await page.getByTestId("sbv-dir-0").getAttribute("class")).toContain("dim");
    await shot("2b-对话里选了");
    // the card waits for an answer
    chat = { messages: [idea, card], running: false };
    await page.reload({ timeout: READY_MS });
    await ready(page.locator(".choices.live").getByText("冰在骗你"), "对话里的选方向卡");

    // 3. picked here instead: it starts at once, and the chat is told in the same words, so its card counts as answered;
    // then the board, one row a shot (the list is the default: everything about a shot on one line), the turn and the
    // landing marked, a still on each shot
    let releaseStill = () => {};
    holdStill = new Promise<void>((r) => { releaseStill = r; });
    await page.getByTestId("sbv-dir-0").getByRole("button", { name: "用这个" }).click();
    await expect.poll(() => said, { timeout: STEP_MS }).toEqual(["用第 1 个方向「冰在骗你」"]);
    await page.getByTestId("sbv-shot-4").waitFor({ timeout: 30_000 });
    expect(await page.getByTestId("sbv-shot-4").evaluate((el) => el.tagName)).toBe("TR");
    expect(await looks().getByRole("radio").allTextContents()).toEqual(["列表", "卡片"]);
    expect(await looks().getByRole("radio", { name: "列表" }).getAttribute("aria-checked")).toBe("true");
    await page.getByTestId("sbv-add").getByText("加一镜").waitFor({ timeout: STEP_MS });
    // 3a. while the stills are drawn (three at once): a moving strip says the still is coming or waits its turn, so the
    // word card is not taken for the shot. In the list it sits under the small picture, its words in full
    const wait = (n: number) => page.getByTestId(`sbv-shot-${n}`).getByTestId("sbv-wait");
    await wait(1).getByText("正在出示意图", { exact: true }).waitFor({ timeout: 15_000 });
    await wait(4).getByText("排队出示意图").waitFor({ timeout: STEP_MS });
    await page.getByTestId("sbv-stills").getByText("示意图 0/4").waitFor({ timeout: STEP_MS });
    // the film button says what it does and about how long, before anything is spent
    await page.getByTestId("sbv-hint").getByText(/^做成动画、配音乐音效和字幕，约 \d+ 分钟 · 只花 token$/).waitFor({ timeout: STEP_MS });
    expect(await wait(1).getAttribute("class")).toContain("working");
    const row = (await page.getByTestId("sbv-shot-1").locator(".sbv-face").boundingBox())!;
    expect((await wait(1).boundingBox())!.y).toBeGreaterThanOrEqual(row.y + row.height);
    // only transform and opacity move
    expect(await wait(1).locator(".bar i").evaluate((el) => getComputedStyle(el).animationName)).toBe("sbv-sweep");
    await shot("3a-正在画");
    // 减少动态效果: nothing moves, the strip and the words still say it
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await wait(1).locator(".bar i").evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
    await page.emulateMedia({ reducedMotion: null });
    // as cards: the words sit high on the card, the strip under them, on the picture
    await look("卡片");
    await wait(4).getByText("排队出示意图").waitFor({ timeout: STEP_MS });
    const face = (await page.getByTestId("sbv-shot-1").locator(".sbv-face").boundingBox())!;
    const words = (await page.getByTestId("sbv-shot-1").locator(".sbv-lines span").first().boundingBox())!;
    const strip = (await wait(1).boundingBox())!;
    expect(words.y + words.height / 2).toBeLessThan(face.y + face.height / 2);
    expect(strip.y).toBeGreaterThan(words.y + words.height);
    expect(strip.y + strip.height).toBeLessThanOrEqual(face.y + face.height);
    await shot("3a2-正在画-卡片");
    await look("列表");
    holdStill = null;
    releaseStill();
    expect(await allShots.locator(".sbv-mark").allTextContents()).toEqual(["出意外", "揭晓答案"]);
    // the direction picker on the 分镜 page's name card (the chat's choice card says 冰在骗你 too)
    await page.locator(".sbv-name").getByRole("button", { name: /方向.*冰在骗你/ }).waitFor({ timeout: STEP_MS });
    // the stills: an image marked 示意图; the one with a word off the screen keeps its words and says why; nothing moves yet
    await page.locator('[data-testid="sbv-shot-4"] img').waitFor({ timeout: 60_000 });
    // (three are drawn at once, the fourth after: one of the first three may land after it)
    await expect.poll(() => page.getByTestId("sbv-still-tag").count(), { timeout: STEP_MS }).toBe(3);
    await wait(3).getByText("示意图没放：有字出了画面").waitFor({ timeout: STEP_MS });
    expect(await allShots.locator("video").count()).toBe(0);
    await page.getByText("示意图 · 点「生成成品」才做成动画").waitFor({ timeout: STEP_MS });
    await shot("3-分镜");
    // cards, picked once: kept when the page opens again (3b, 3c), then back to the list
    await look("卡片");
    await page.getByTestId("sbv-add").getByText("加一镜").waitFor({ timeout: STEP_MS });
    await shot("3-分镜-卡片");
    // what the chat then shows: the card answered with 冰在骗你 (folded into one line once the chat patch is in)
    chat = { messages: [idea, card, { id: "m_1", role: "user", text: said[0], at }], running: false };
    await page.reload({ timeout: READY_MS });
    await ready(page.getByTestId("sbv-shot-4"), "分镜");
    expect(await page.getByTestId("sbv-shot-4").getAttribute("class")).toContain("sbv-card");
    expect(await looks().getByRole("radio", { name: "卡片" }).getAttribute("aria-checked")).toBe("true");
    await page.locator(".choices-done, .choice.on").filter({ hasText: "冰在骗你" }).first().waitFor({ timeout: STEP_MS });
    expect(await page.locator(".choices.live").count()).toBe(0);
    await shot("3b-对话卡答过了");
    // an older project: the board has its direction, the card asking for one never got an answer in the chat. It
    // counts as answered all the same, and does not take a click
    chat = { messages: [idea, card], running: false };
    await page.reload({ timeout: READY_MS });
    await ready(page.getByTestId("sbv-shot-4"), "分镜（旧项目）");
    await page.locator(".choices-done").filter({ hasText: "选了「冰在骗你」" }).waitFor({ timeout: STEP_MS });
    expect(await page.locator(".choices.live").count()).toBe(0);
    await page.locator(".choices-done").click();
    expect(await page.locator(".choice").filter({ hasText: "分子手拉手" }).isDisabled()).toBe(true);
    await shot("3c-旧项目的卡也算答过");
    await look("列表");
    await page.locator('tr[data-testid="sbv-shot-4"]').waitFor({ timeout: STEP_MS });
    // nothing waits in the chat now: a click here says nothing there

    // 4. one shot opened by its picture in the list: its still big, 先做这一镜的动画 with about how long; clicked, it says
    // its round and can be stopped
    await openShot(4);
    await page.getByTestId("sbv-drawer").waitFor({ timeout: STEP_MS });
    const animate = page.getByTestId("sbv-drawer").getByTestId("sbv-animate");
    // low thinking: about how long from this Mac's own runs of low-thinking shots
    await animate.getByText(/^大约 [\d–]+ 分钟 · 只花 token · 别的镜头不动$/).waitFor({ timeout: STEP_MS });
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    await animate.getByRole("button", { name: "先做这一镜的动画" }).click();
    await wait(4).getByText("第 2/3 轮 · 自己检查", { exact: true }).waitFor({ timeout: 15_000 });
    // the round is said with the picture (on the big one, under the list's small one), not again under the button
    await page.getByTestId("sbv-drawer").getByTestId("sbv-wait").getByText("第 2/3 轮 · 自己检查", { exact: true }).waitFor({ timeout: STEP_MS });
    expect(await animate.getByText(/第 2\/3 轮/).count()).toBe(0);
    // the top says how far the shots made on their own are, and about how long still (看不出在干什么)
    await page.getByTestId("sbv-singles").waitFor({ timeout: STEP_MS });
    expect(await page.getByTestId("sbv-singles").textContent()).toMatch(/^动画 0\/1 · 大约还要 \d+ 分钟$/);
    expect(await page.getByTestId("sbv-singles").getAttribute("title")).toMatch(/^正在做第 4 镜的动画 · 第 2\/3 轮 · 自己检查 · 刚开始 · 大约还要 \d+ 分钟$/);
    expect(await page.getByTestId("sbv-shot-4").locator(".sbv-face").getAttribute("class")).toContain("dim");
    await shot("4a-先做这一镜");
    // the page reads the board several times around a stop; an answer read while the shot was still winding down may
    // arrive after the one read once it had stopped (no polling corrects it any more): the older answer must not win.
    // Here every answer that still says 在做 reaches the page 2.5 s late, after the newer one.
    stopLag = 800;
    const late: Promise<void>[] = [];
    const lateOld = async (route: import("playwright-core").Route) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch();
      const json = (await res.json()) as { storyboard?: { animating?: string[] } };
      heard.push(`${new Date().toISOString().slice(17, 23)} GET board: ${json.storyboard?.animating?.length ? "在做（晚 2.5 秒送到）" : "停了"}`);
      if (!json.storyboard?.animating?.length) return route.fulfill({ response: res, json });
      const sent = new Promise<void>((r) => setTimeout(r, 2500)).then(() => route.fulfill({ response: res, json }));
      late.push(sent);
      return sent;
    };
    const boardUrl = `**/api/projects/${pid}/storyboard`;
    await page.route(boardUrl, lateOld);
    // let the held shot go only once the stop has reached the server: let go first, it would finish the shot instead
    // (made shots are kept), and 先做这一镜的动画 rightly never comes back (the failure seen on 11-13)
    const stopped = page.waitForResponse((r) => r.url().endsWith("/storyboard/stop") && r.request().method() === "POST", { timeout: STEP_MS });
    await animate.getByRole("button", { name: "停下这一镜" }).click();
    expect((await (await stopped).json()) as { stopped: boolean }).toEqual({ stopped: true });
    hold = null;
    release();
    await waitOrSay(animate.getByRole("button", { name: "先做这一镜的动画" }));
    // the late answers are in, and the page has drawn them: still stopped
    await Promise.all(late);
    expect(late.length).toBeGreaterThan(0);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await animate.getByRole("button", { name: "停下这一镜" }).count()).toBe(0);
    await waitOrSay(animate.getByRole("button", { name: "先做这一镜的动画" }), 2000);
    await page.unroute(boardUrl, lateOld);
    stopLag = 0;
    await page.getByTestId("sbv-singles").waitFor({ state: "detached", timeout: STEP_MS });
    expect(await allShots.locator("video").count()).toBe(0);
    // done this time: the shot plays its animation, the others keep their stills
    await animate.getByRole("button", { name: "先做这一镜的动画" }).click();
    await page.locator('[data-testid="sbv-shot-4"] video').waitFor({ timeout: 60_000 });
    expect(await page.getByTestId("sbv-still-tag").count()).toBe(2);
    await shot("4b-这一镜做好了");
    // 4b'. not happy with it: 用更细的再做一次 sits in this shot's ⋯ (default thinking, from scratch), not on the page
    const drawerVideo = page.getByTestId("sbv-drawer").locator("video");
    const src4 = await drawerVideo.getAttribute("src");
    await page.getByTestId("sbv-shot-more").click();
    const finer = page.getByRole("menuitem", { name: /用更细的再做一次/ });
    await finer.getByText(/^默认思考，大约 [\d–]+ 分钟，画面更满$/).waitFor({ timeout: STEP_MS });
    await shot("4b2-更细的再做一次");
    await finer.click();
    await expect.poll(() => drawerVideo.getAttribute("src"), { timeout: 60_000 }).not.toBe(src4);
    await expect.poll(() => drawerVideo.getAttribute("src"), { timeout: 60_000 }).toBeTruthy();
    // made with the default thinking now: nothing finer to ask for
    expect(await page.getByTestId("sbv-shot-more").count()).toBe(0);
    // 4c. the words on screen of one shot changed by hand: only that shot's still is drawn again, the others stay
    const calls = stillCalls.length;
    const src1 = await page.getByTestId("sbv-shot-1").locator("img").getAttribute("src");
    await openShot(1);
    await page.getByTestId("sbv-drawer").getByText("第 1 镜", { exact: true }).waitFor({ timeout: STEP_MS });
    await page.getByTestId("sbv-drawer").locator("summary").click();
    await page.getByTestId("sbv-drawer").getByLabel("画面上的字（一行一句，最多 3 行）").fill("冰怎么浮着");
    await page.keyboard.press("Tab");
    await expect.poll(() => stillCalls.slice(calls), { timeout: 15_000 }).toEqual([0]);
    await expect.poll(() => page.getByTestId("sbv-shot-1").locator("img").getAttribute("src"), { timeout: 15_000 }).not.toBe(src1);
    // (the drawer shows shot 1's still big, marked too)
    expect(await allShots.getByTestId("sbv-still-tag").count()).toBe(2);
    expect(await page.getByTestId("sbv-drawer").getByTestId("sbv-still-tag").count()).toBe(1);
    await shot("4c-改一镜只重出这一张");
    await openShot(4);
    await page.getByTestId("sbv-drawer").getByText("第 4 镜", { exact: true }).waitFor({ timeout: STEP_MS });
    // a ready-made change goes into the chat box, for the user to send
    await page.getByRole("button", { name: "镜头再近一点" }).click();
    await expect.poll(() => page.locator("aside.chat textarea").inputValue(), { timeout: STEP_MS }).toContain("第 4 镜：镜头再近一点");
    await shot("4-点开一镜");
    // the narration typed by hand is kept when leaving the box; ⌘Z takes it back, as on the timeline
    const narration = async () => (await boards().byProject(pid))!.shots[3]!.narration;
    const was = await narration();
    await page.getByTestId("sbv-drawer").locator("textarea").first().fill("冰块其实一直在偷偷往上浮。");
    await page.getByTestId("sbv-drawer").getByRole("button", { name: "关闭" }).click();
    await expect.poll(narration, { timeout: STEP_MS }).toBe("冰块其实一直在偷偷往上浮。");
    await page.getByTestId("sbv-shot-4").getByText("冰块其实一直在偷偷往上浮").waitFor({ timeout: STEP_MS });
    await page.keyboard.press("Meta+z");
    await expect.poll(narration, { timeout: STEP_MS }).toBe(was);
    await page.getByTestId("sbv-shot-4").getByText(was.slice(0, 8)).waitFor({ timeout: STEP_MS });

    // 4d. another film on the timeline, not from this storyboard (the chat's AI once made its own 4:40 film, 生成成品
    // was laid on top of it): the board says so, and 生成成品 asks first (换掉 / 取消); 取消 starts nothing
    const still = (await services.store.get(pid)).assets.find((a) => a.kind === "image")!;
    await services.store.edit(pid, [{ type: "addClip", trackKind: "overlay", clip: { id: "clp_e2e_other", assetId: still.id, start: 0, duration: 1e6, label: "AI 动态图形" } }], { author: "codex", label: "动态图形：另一条片子" });
    await page.getByTestId("sbv-elsewhere").getByText(othersLine({ pictures: 1, seconds: 1 })).waitFor({ timeout: STEP_MS });
    await page.getByTestId("sbv-film-go").click();
    const others = page.getByTestId("sbv-others-ask");
    await others.getByText(othersAsk({ pictures: 1, seconds: 1 })).waitFor({ timeout: STEP_MS });
    await others.getByRole("button", { name: "换掉时间线上的" }).waitFor({ timeout: STEP_MS });
    await shot("4d-另一条片子先问");
    await others.getByRole("button", { name: "取消" }).click();
    await others.waitFor({ state: "detached", timeout: STEP_MS });
    expect(await page.getByTestId("sbv-making").count()).toBe(0);
    expect((await boards().byProject(pid))!.compose.clipIds).toEqual([]);
    // the film that was to follow the storyboard by itself (一镜到底) stopped here for the user: the question is open at once
    const sbId = (await boards().byProject(pid))!.id;
    await boards().update(sbId, (cur) => ({ ...cur, autoFilm: { at: new Date().toISOString(), waiting: "others" as const } }));
    await others.getByText(othersAsk({ pictures: 1, seconds: 1 })).waitFor({ timeout: STEP_MS });
    await shot("4e-接着生成前等你选");
    await others.getByRole("button", { name: "取消" }).click();
    await others.waitFor({ state: "detached", timeout: STEP_MS });
    await boards().update(sbId, (cur) => ({ ...cur, autoFilm: undefined }));
    // taken away again by hand, the line goes and the film below runs as before
    await services.store.edit(pid, [{ type: "removeClips", clipIds: ["clp_e2e_other"] }], { author: "user", label: "删掉另一条片子" });
    await page.getByTestId("sbv-elsewhere").waitFor({ state: "detached", timeout: STEP_MS });

    // 5. the film: every shot animated (the one done already is used as it is), lit as it is done, then played here.
    // This first one stops at the music (no Tone.js in the app): the page says where and why, 接着做
    musicFailsOnce = true;
    hold = new Promise<void>((r) => { release = r; });
    await page.getByTestId("sbv-film-go").click();
    await page.getByTestId("sbv-making").getByText(/动画 1\/4/).waitFor({ timeout: 15_000 });
    await page.getByTestId("sbv-hint").getByText("可以先去干别的，做完会提醒你。做好的镜头留着，停下后再点只做没做的。").waitFor({ timeout: STEP_MS });
    // (the row lights up as its shot is done, as a card does)
    expect(await page.getByTestId("sbv-shot-4").getAttribute("class")).toContain("lit");
    expect(await page.getByTestId("sbv-add").isDisabled()).toBe(true);
    await wait(1).getByText("第 2/3 轮 · 自己检查", { exact: true }).waitFor({ timeout: 15_000 });
    await shot("5a-生成成品");
    hold = null;
    release();
    const failed = page.getByTestId("sbv-film-error");
    await failed.getByText(`成片没做出来：停在「配乐」这一步，这台电脑上的 ${PRODUCT.name} 没有带 Tone.js，合成不了声音。做好的动画都留着，点「接着做」`).waitFor({ timeout: 60_000 });
    await page.getByTestId("sbv-film-go").getByText("接着做", { exact: true }).waitFor({ timeout: STEP_MS });
    expect(await page.getByTestId("sbv-film-go").count()).toBe(1);
    await shot("5b-成片没做出来");
    await page.getByTestId("sbv-film-go").click();
    expect(said).toHaveLength(1);
    await page.getByTestId("sbv-film-video").waitFor({ timeout: 90_000 });
    await page.getByText("成片做好了").waitFor({ timeout: STEP_MS });
    await shot("5-成片");
    const p = await services.store.get(pid);
    const kinds = new Set(p.tracks.filter((t) => t.clips.length).map((t) => t.kind));
    expect([...kinds].sort()).toEqual(["caption", "music", "sfx", "video", "voice"]);

    // 5c. another transition whose export fails (the card said 成片做好了 and played the film from before the change):
    // the card says the film there is from before, why it did not export, and 重试 exports it
    exportFailsOnce = "合成时 ffmpeg 退出了";
    await page.getByTestId("sbv-transition").click();
    await page.getByRole("menuitemradio", { name: /闪黑/ }).click();
    const behind = page.getByTestId("sbv-film-unexported");
    await behind.waitFor({ timeout: 60_000 });
    expect(await behind.innerText()).toBe("没导出成：合成时 ffmpeg 退出了。可以重试。下面放的还是换转场之前导出的那一份，时间线上已经是新的转场。");
    await page.getByText("换了转场，成片还没重新导出").waitFor({ timeout: STEP_MS });
    expect(await page.getByTestId("sbv-to-timeline").getAttribute("class")).not.toContain("primary");
    await shot("5c-换转场后没导出成");
    await page.getByTestId("sbv-reexport").click();
    await page.getByText("成片做好了").waitFor({ timeout: 60_000 });
    expect(await page.getByTestId("sbv-film-unexported").count()).toBe(0);

    // 6. 到时间线精修: the same project, its timeline
    await page.getByTestId("sbv-to-timeline").click();
    await page.getByTestId("view-timeline").waitFor({ timeout: STEP_MS }).catch(async (e) => { await shot("6-fail"); console.log("BODY", (await page.locator("body").innerText()).slice(0, 800)); throw e; });
    expect(await page.getByTestId("view-timeline").getAttribute("aria-checked")).toBe("true");
    expect(new URL(page.url()).searchParams.get("view")).toBeNull();
    await shot("6-时间线");

    // 7. an old 分镜台 link (?wb=storyboard&s=<id>) opens this project's 分镜 view
    const sb = (await boards().byProject(pid))!;
    await page.goto(`${base}/?wb=storyboard&s=${sb.id}`, { timeout: READY_MS });
    await ready(page.getByTestId("sbv-film"), "旧分镜台链接打开的分镜看法");
    expect(new URL(page.url()).searchParams.get("project")).toBe(pid);
    expect(new URL(page.url()).searchParams.get("view")).toBe("storyboard");
    // 8. another direction (asked first): the board before is kept in 「之前的分镜」, seen with its animations, and brought back
    // (老的分镜应该还可以看吧？它还可以加载回来的嘛)
    await page.locator(".sbv-name").getByRole("button", { name: /方向.*冰在骗你/ }).click();
    await page.getByRole("menuitemradio", { name: /分子手拉手/ }).click();
    // the app's own confirm box (src/web/ui/ConfirmDialog.tsx) instead of window.confirm
    await page.getByRole("alertdialog", { name: "换吗？" }).getByRole("button", { name: "换", exact: true }).click();
    await page.getByTestId("sbv-versions").getByText("之前的分镜 · 1 版").waitFor({ timeout: 30_000 });
    await page.getByTestId("sbv-versions").click();
    await page.getByTestId("sbv-version-0").getByText(/「冰在骗你」/).waitFor({ timeout: STEP_MS });
    await page.getByTestId("sbv-version-0").getByText(/有成片/).waitFor({ timeout: STEP_MS });
    await page.getByTestId("sbv-version-0").getByRole("button", { name: "看看" }).click();
    const view = page.getByTestId("sbv-version-view");
    await view.waitFor({ timeout: STEP_MS });
    expect(await view.locator("video").count()).toBe(4);
    // (the dialog fades in: the picture is taken once it has)
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector(".modal-scrim")!).opacity), { timeout: STEP_MS }).toBe("1");
    await shot("8-之前的分镜");
    await page.getByRole("dialog", { name: /之前的分镜/ }).getByRole("button", { name: "换回这一版" }).click();
    await page.locator(".sbv-name").getByRole("button", { name: /方向.*冰在骗你/ }).waitFor({ timeout: 15_000 });
    // its film plays; the timeline is not changed until the film is made again
    await page.getByTestId("sbv-film-elsewhere").waitFor({ timeout: STEP_MS });
    await page.getByTestId("sbv-versions").getByText("之前的分镜 · 1 版").waitFor({ timeout: STEP_MS });
    await shot("8b-换回这一版");
    expect(errors).toEqual([]);
    await page.close();
  });
});
