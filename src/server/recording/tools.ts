import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { PageAction, RecordSize } from "../../core/recording/actions.ts";
import { alignDeck, flipsToActions } from "../../core/recording/align.ts";
import { spokenOnTimeline } from "../../core/recording/spoken.ts";
import { CACHE_DIR } from "../config.ts";
import { TOOL_WAIT_MS } from "../services.ts";
import { registerTool } from "../tools.ts";
import { inspectPage, MAX_SECONDS, pageTarget, recordPage } from "./recorder.ts";
import { recordingState, screenSources } from "./screen.ts";
import { readDraft, updateDraft, type Draft } from "./screen-routes.ts";

/**
 * 剪辑台左侧 AI 对话里的录网页工具：读网页 PPT 的结构、照脚本把网页录成带动效的视频。
 * 浏览器由本机服务自己起（应用自带的离屏窗口），AI 不用、也不该在自己的命令行里起浏览器。
 */

const Url = z.string().min(1).max(4000).describe("本机 HTML 的完整路径，或 file:// / http(s):// 网址（网址里的 ?参数 和 #页码 会带上）");

registerTool({
  name: "read_web_deck",
  title: "读网页 PPT 的结构",
  description: "Open a web page (a local HTML deck or a URL) in the app's own offscreen window and read its structure: for a web slide deck, every page with how many in-page steps it has, its text and its speaker notes. Use it before record_page to plan page turns. Pages that are not a recognised deck come back as kind \"page\" with no pages.",
  input: z.object({ url: Url, maxChars: z.number().int().min(50).max(1200).default(300).describe("每页最多给多少字（正文和备注各算）") }),
  handler: async (_ctx, i) => {
    const r = await inspectPage(pageTarget(i.url), join(CACHE_DIR, "recording", `inspect-${nanoid(8)}`));
    const cut = (s: string) => (s.length > i.maxChars ? `${s.slice(0, i.maxChars)}…` : s);
    return {
      kind: r.deck.kind,
      title: r.deck.title,
      pageCount: r.deck.pages.length,
      pages: r.deck.pages.map((p) => ({ n: p.n, steps: p.steps, hidden: p.hidden || undefined, section: p.section, text: cut(p.text), notes: cut(p.notes) })),
      pageErrors: r.errors.slice(0, 5),
    };
  },
});

registerTool({
  name: "plan_deck_flips",
  title: "按讲话定翻页点",
  description: "Match the speech on the project's timeline (after cuts, timeline seconds) to a web slide deck's pages and in-page steps, in order, and return a page-turn table: when each page / step should show, how sure the match is (high / medium / low / unspoken), and the sentence it lands on — plus the ready record_page actions. Show the table to the user and let them check the low and unspoken rows before recording; edit the times they correct, then call record_page with the actions. Cut the speech first: the table follows the timeline as it is now.",
  input: z.object({
    projectId: z.string(),
    url: Url,
    assetIds: z.array(z.string()).max(20).optional().describe("只用这几段素材里的讲话（默认时间线上所有人声和视频轨）"),
    lead: z.number().min(0).max(3).default(0.4).describe("比开口早几秒翻，画面先到位"),
  }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const spoken = spokenOnTimeline(p, { assetIds: i.assetIds });
    if (!spoken.length) throw new Error("时间线上还没有识别过的讲话：先 transcribe，再定翻页点");
    const { deck } = await inspectPage(pageTarget(i.url), join(CACHE_DIR, "recording", `inspect-${nanoid(8)}`));
    if (deck.kind !== "deck") throw new Error("这个页面不是认得的网页 PPT（没有 Deck 接口），没法按页对齐；可以自己写 record_page 的动作");
    const flips = alignDeck(deck.pages, spoken);
    const count = (l: string) => flips.filter((f) => f.level === l).length;
    const sec = (x: number) => Math.round(x * 10) / 10;
    return {
      title: deck.title,
      pages: deck.pages.filter((x) => !x.hidden).length,
      lastSpoken: sec(spoken[spoken.length - 1]!.end),
      summary: { high: count("high"), medium: count("medium"), low: count("low"), unspoken: count("unspoken") },
      flips: flips.map((f) => ({ page: f.page, step: f.step, at: sec(f.at), level: f.level, said: f.said })),
      actions: flipsToActions(flips, { lead: i.lead }),
      message: "把 low 和 unspoken 的几行给用户看，确认或改过时间后再录",
    };
  },
});

registerTool({
  name: "record_page",
  title: "照脚本录网页",
  description: `Record a web page (a local HTML deck or a URL) into a video with its real animations — page turns, in-page step reveals, moving backgrounds — by following a script of timed actions. Rendered frame by frame on a virtual clock inside the app (the same result every time, nothing dropped, however busy the Mac is); stretches where nothing moves are held as stills, so a long talk records quickly. Never take screenshots or start a browser yourself for this.
Actions (seconds from the start of the recording): go {page, step?} jumps to a page (from 1), next / prev turn by one step or page, click {selector}, scroll {selector | y}, key {key}. Give the whole length in seconds. For a web deck that is shown to an audience add ?audience to a file URL when its own toolbar should not show. Give start (seconds) to also place the video on the main video track.`,
  input: z.object({
    projectId: z.string(),
    url: Url,
    seconds: z.number().positive().max(MAX_SECONDS).describe("一共录多少秒"),
    actions: z.array(PageAction).max(5000),
    width: RecordSize.shape.width,
    height: RecordSize.shape.height,
    fps: RecordSize.shape.fps,
    start: z.number().nonnegative().optional().describe("同时放到主视频轨的第几秒"),
    label: z.string().max(60).default("网页录制"),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    const target = pageTarget(i.url);
    const store = ctx.services.store;
    await store.get(i.projectId);
    const dir = join(store.projectDir(i.projectId), "recordings");
    await mkdir(dir, { recursive: true });
    const out = join(dir, `rec-${nanoid(8)}.mp4`);
    const job = ctx.services.jobs.start(i.projectId, "render", `录网页：${i.label}`, async (report, signal) => {
      const r = await recordPage(target, { width: i.width, height: i.height, fps: i.fps, seconds: i.seconds, actions: i.actions, out, workDir: join(CACHE_DIR, "recording", nanoid(10)), signal, onProgress: (v, m) => report(v, m) });
      const asset = (await ctx.services.importMedia(i.projectId, [r.file], { place: false, transcribe: false, author: ctx.author, tags: ["网页录制"] })).assets[0];
      if (!asset) throw new Error("录好的视频没能导入项目");
      if (i.start !== undefined) {
        await store.edit(i.projectId, [{ type: "addClip", trackKind: "video", clip: { assetId: asset.id, start: Math.round(i.start * 1e6), duration: Math.round(r.seconds * 1e6), label: i.label } }], { author: ctx.author, label: `放上网页录制：${i.label}`, turnId: ctx.turnId });
      }
      return {
        assetId: asset.id, seconds: r.seconds, frames: r.frames, renderedFrames: r.rendered, heldFrames: r.held,
        mixedSounds: r.mixed, failedActions: r.failedActions, pageErrors: r.errors.slice(0, 5), deck: r.deck.kind === "deck" ? { title: r.deck.title, pages: r.deck.pages.length } : undefined,
        tookSeconds: Math.round(r.ms / 1000),
      };
    });
    const done = await ctx.services.jobs.settle(job.id, TOOL_WAIT_MS);
    if (done.status === "running") return done;
    if (done.status === "error") throw new Error(done.message ?? "录网页失败");
    return { ok: true, ...(done.result as object) };
  },
});

registerTool({
  name: "get_screen_recording",
  title: "看录屏的设置和状态",
  description: "The manual screen recorder: what is set up to record (screen or window, camera, microphone, frame rate, countdown), whether a recording is running (seconds, paused, saving, done and its project id), which permissions are granted, and the screens, windows, cameras and microphones there are to choose from.",
  input: z.object({}),
  handler: async () => {
    const [draft, sources] = await Promise.all([readDraft(), screenSources().catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))]);
    return { state: recordingState(), draft, sources };
  },
});

registerTool({
  name: "set_screen_recording",
  title: "摆好录屏的选项",
  description: "Set up the manual screen recorder for the person: which screen or window (by its name, title or app name as get_screen_recording lists them), which camera and microphone (by name; \"none\" for none), frame rate and countdown. The floating recording bar shows the change at once. You cannot start the recording: the person presses 录制.",
  input: z.object({
    screen: z.string().max(200).optional().describe("显示器的名字"),
    window: z.string().max(200).optional().describe("窗口的标题或应用名"),
    camera: z.string().max(200).optional().describe("摄像头的名字，或 none"),
    mic: z.string().max(200).optional().describe("麦克风的名字，或 none"),
    fps: z.union([z.literal(30), z.literal(60)]).optional(),
    countdown: z.number().int().min(0).max(10).optional(),
  }),
  handler: async (_ctx, i) => {
    const s = await screenSources();
    const pick = <T extends { name: string }>(list: T[], q: string) => list.find((x) => x.name === q) ?? list.find((x) => x.name.includes(q));
    const patch: Partial<Draft> = {};
    if (i.screen) {
      const d = pick(s.displays, i.screen);
      if (!d) throw new Error(`没有叫「${i.screen}」的显示器：${s.displays.map((x) => x.name).join("、")}`);
      patch.source = { kind: "display", id: d.id, name: d.name };
    }
    if (i.window) {
      const w = s.windows.find((x) => x.title === i.window || x.app === i.window) ?? s.windows.find((x) => x.title.includes(i.window!) || x.app.includes(i.window!));
      if (!w) throw new Error(`没找到「${i.window}」这个窗口${s.permissions.screen === "granted" ? "" : "（还没开录屏权限，看不到窗口）"}`);
      patch.source = { kind: "window", id: w.id, name: `${w.app} · ${w.title}` };
    }
    if (i.camera) {
      const cam = i.camera === "none" ? null : pick(s.cameras, i.camera);
      if (cam === undefined) throw new Error(`没有叫「${i.camera}」的摄像头：${s.cameras.map((x) => x.name).join("、")}`);
      patch.camera = cam?.id ?? null;
    }
    if (i.mic) {
      const mic = i.mic === "none" ? null : pick(s.microphones, i.mic);
      if (mic === undefined) throw new Error(`没有叫「${i.mic}」的麦克风：${s.microphones.map((x) => x.name).join("、")}`);
      patch.mic = mic?.id ?? null;
    }
    if (i.fps) patch.fps = i.fps;
    if (i.countdown !== undefined) patch.countdown = i.countdown;
    return { draft: await updateDraft(patch), message: "已经摆好，悬浮条上能看到；录制由用户按" };
  },
});
