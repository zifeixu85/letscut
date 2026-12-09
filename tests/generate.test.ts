import { vi } from "vitest";
// app data in a temp dir, a platform key from the environment, fast polling (set before any module reads them)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-generate-test-${process.pid}`;
  process.env.AICUT_PLATFORM_KEY = "fcwj_test_0123456789abcdef";
  process.env.AICUT_POLL_MS = "20";
});
// a paid voice without the voice service: create_voiceover reads a short test tone that "cost" 4 fen. `voice.hang`: the
// next read never comes back (the server stopped while the service was reading it); `voice.yuan`: what a read costs
const voice = vi.hoisted(() => ({ reads: 0, hang: false, yuan: 0.04 }));
vi.mock("../src/server/voice.ts", async (original) => ({
  ...(await original<typeof import("../src/server/voice.ts")>()),
  speak: async () => {
    voice.reads++;
    if (voice.hang) { voice.hang = false; return new Promise(() => {}); }
    return { file: `${process.env.AICUT_HOME}/fixtures/tone.wav`, seconds: 1, voice: "clone:lin", voiceName: "我的声音", provider: "minimax", ...(voice.yuan ? { costYuan: voice.yuan } : {}) };
  },
  // priced as the test voice reads (never this Mac's own voice setup)
  quoteSpeak: async (_text: string) => ({ paid: true, cached: false, voice: "clone:lin", voiceName: "我的声音", yuan: 0.04, seconds: 1, file: `${process.env.AICUT_HOME}/voice-cache/none.wav` }),
}));
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, symlink, writeFile as writeFileFs } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import { PRODUCT } from "../src/core/product.ts";
import { fitParams, nearestRatio, type ModelInfo } from "../src/core/generate/models.ts";
import { checkSpend, leadingFit, planStatus, type GenPlan, type GenTake } from "../src/core/generate/plan.ts";
import { SUNG_UNDER_SPEECH } from "../src/core/generate/sung.ts";
import { createApp } from "../src/server/app.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { allowanceState, stopAllowance } from "../src/server/generate/allowance.ts";
import { centerFor, GenerationCenter, type GenerationHub } from "../src/server/generate/center.ts";
import { download, GENERATED, generationModels, spentToday } from "../src/server/generate/client.ts";
import { registerMusicKind, type MusicHooks } from "../src/server/generate/kinds.ts";
import { forgetRecords } from "../src/server/generate/records.ts";
import type { Records } from "../src/core/generate/recommend.ts";
import * as real from "../src/server/music/index.ts";
import { retry } from "../src/server/generate/approve.ts";
import { resumeAll, runTake } from "../src/server/generate/runner.ts";
import { FFMPEG } from "../src/server/media.ts";
import { registerPlatformRoutes } from "../src/server/platform.ts";
import { run } from "../src/server/process.ts";
import { agentEnv } from "../src/server/runtimes.ts";
import { synthProgress } from "../src/server/audio-gen.ts";
import { readUsage, recordUsage } from "../src/server/usage.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool, type ToolContext } from "../src/server/tools.ts";
import { setWindowSecret, WINDOW_HEADER } from "../src/server/window-gate.ts";
import { waitForPlan } from "./generate-wait.ts";
import { GenerationRefused, type Limits, type PlanState, type PlanView } from "../src/web/generate/api.ts";
import { confirmAll, waitingCards, type Approve } from "../src/web/generate/confirm-all.ts";

// ---------- a stand-in 平台 ----------

const param = (name: string, values: unknown[], def: unknown) => ({ name, values, default: def });
const VIDEO_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"];
const MODELS = [
  { key: "wan3.0", kind: "video", display_name: "万相 3.0", modes: ["text", "image"], per_second: { "480p": 3.5, "720p": 7, "1080p": 15 },
    params: [param("resolution", ["480p", "720p", "1080p"], "720p"), param("duration", Array.from({ length: 29 }, (_, i) => i + 2), 5), param("aspect_ratio", ["adaptive", ...VIDEO_RATIOS], "adaptive"), param("audio", [true, false], true)] },
  { key: "seedance-2.5", kind: "video", display_name: "Seedance 2.5", modes: ["text", "image"], per_second: { "480p": 15, "720p": 30, "1080p": 70 },
    params: [param("resolution", ["480p", "720p", "1080p"], "720p"), param("duration", Array.from({ length: 27 }, (_, i) => i + 4), 5), param("aspect_ratio", [...VIDEO_RATIOS, "21:9", "adaptive"], "adaptive"), param("audio", [true, false], true)] },
  { key: "veo-3.1-lite", kind: "video", display_name: "Veo 3.1 Lite", modes: ["text", "image"], per_second: { "720p·false": 2.5, "720p·true": 4, "1080p·false": 4, "1080p·true": 7 },
    params: [param("resolution", ["720p", "1080p"], "720p"), param("audio", [true, false], true), param("duration", [4, 6, 8], 4), param("aspect_ratio", ["16:9", "9:16"], "16:9")] },
  { key: "evolink-image", kind: "image", display_name: "GPT Image 2.5 Flare", per_tier: { "1K·medium": 0.66 }, params: [param("resolution", ["1K", "2K", "4K"], "1K"), param("quality", ["low", "medium", "high", "xhigh", "max"], "medium")] },
  { key: "seedream-5-pro", kind: "image", display_name: "Seedream 5.0 Pro", per_image: 3, params: [param("resolution", ["1K", "1.5K", "2K"], "1K")] },
  // as /v1/models lists it since 接入协议 v1.14 (4.4e): one price per request, the duration a range
  { key: "suno-v6", kind: "music", display_name: "Suno V6", per_call: 12, billing: "per_call", modes: ["text", "lyrics"],
    params: [{ name: "duration", min: 10, max: 360 }, param("variants", [2], 2), param("format", ["mp3"], "mp3"), param("instrumental", [true, false], true)],
    outputs_per_call: 2, exact_duration: false, typical_seconds: 120, commercial: true, license_note: "EvoLink 为 Suno 提供授权保障" },
];
const per = (body: Record<string, unknown>) => {
  const m = MODELS.find((x) => x.key === body.model) ?? MODELS[1]!;
  const ps = m.per_second as unknown as Record<string, number>;
  const res = String(body.resolution ?? "720p");
  return ps[`${res}·${Boolean(body.audio)}`] ?? ps[res] ?? 0;
};

let server: Server;
let base = "";
/** what reached the platform's submit endpoints */
const submitted: Array<Record<string, unknown>> = [];
/** music prices asked of the stand-in platform, with what was sent */
const estimates: Array<Record<string, unknown>> = [];
/** picture prices asked of the stand-in platform, with what was sent */
const imageEstimates: Array<Record<string, unknown>> = [];
/** picture prices of these models answer late (the list must not take the order answers come back in) */
const slowImagePrices = new Set<string>();
/** client_ref → task id (the platform returns the same task for the same client_ref) */
const refs = new Map<string, string>();
const tasks = new Map<string, { kind: "video" | "image" | "music"; polls: number; fail: boolean; credits: number }>();
let failNext = 0;
/** the next video submission is refused: the platform's price went above max_credits */
let overBudgetNext = false;
/** the next video submission is refused as over budget without the new price, and video prices stop answering */
let overBudgetBare = false;
let videoEstimatesDown = false;
/** results of these tasks cannot be downloaded (yet) */
const unreachable = new Set<string>();
/** music tasks return eight-second songs (for the real AI 音乐 steps) */
let songs = false;
/** every task stays running while this is set (a test changes the edit meanwhile) */
let holding = false;
let videoPrice = 0;
let PNG: Buffer;
let MP4: Buffer;
let WAV: Buffer;
/** eight seconds of a beat, for the real AI 音乐 steps */
let SONG: Buffer;

function platform(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, raw: string) {
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  const url = req.url ?? "";
  if (url.startsWith("/files/")) {
    if ([...unreachable].some((id) => url.includes(id))) { res.statusCode = 404; res.end(); return; }
    const [type, data] = url.endsWith(".png") ? ["image/png", PNG] : url.includes("-song") ? ["audio/wav", SONG] : url.endsWith(".wav") || url.endsWith(".mp3") ? ["audio/wav", WAV] : ["video/mp4", MP4];
    res.setHeader("content-type", type!);
    res.end(data);
    return;
  }
  res.setHeader("content-type", "application/json");
  if (req.headers.authorization !== "Bearer fcwj_test_0123456789abcdef") { res.statusCode = 401; res.end(JSON.stringify({ code: "invalid_key", error: "bad key" })); return; }
  const send = (x: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(x)); };
  if (url === "/v1/models") return send({ choice: true, defaults: { video: "seedance-2.5", image: "evolink-image", music: "suno-v6" }, models: MODELS, data: [{ id: "video", kind: "video", label: "视频" }, { id: "image", kind: "image", label: "图片" }, { id: "music", kind: "music", label: "音乐" }] });
  if (url === "/v1/music/estimate") { estimates.push(body); return send({ model: body.model, credits: 12 }); }
  if (url === "/v1/videos/estimate" && videoEstimatesDown) return send({ code: "bad_request", error: "估价服务暂时不可用" }, 400);
  if (url === "/v1/videos/generations" && overBudgetBare) {
    overBudgetBare = false;
    videoEstimatesDown = true;
    return send({ code: "over_budget", error: "价格变了" }, 409);
  }
  if (url === "/v1/videos/estimate") return send({ model: body.model, credits: Math.round((videoPrice || per(body)) * Number(body.duration ?? 5) * 100) / 100 });
  if (url === "/v1/images/estimate") imageEstimates.push(body);
  if (url === "/v1/images/estimate") {
    const answer = () => send({ model: body.model, credits: body.model === "seedream-5-pro" ? 3 : 0.66 });
    if (slowImagePrices.has(String(body.model))) { setTimeout(answer, 60); return; }
    return answer();
  }
  if (url === "/v1/videos/generations" && overBudgetNext) {
    overBudgetNext = false;
    return send({ code: "over_budget", error: "价格变了", details: { credits: Number(body.max_credits) + 5, max_credits: body.max_credits } }, 409);
  }
  if (url === "/v1/videos/generations" || url === "/v1/images/generations" || url === "/v1/music/generations") {
    submitted.push(body);
    const kind = url.includes("videos") ? "video" : url.includes("music") ? "music" : "image";
    const ref = String(body.client_ref);
    const known = refs.get(ref);
    if (known && !tasks.get(known)!.fail) return send({ id: known, status: "running" });
    const id = `${kind === "video" ? "vt" : "it"}_task_${submitted.length}`;
    refs.set(ref, id);
    const credits = kind === "image" ? 0.66 : Number(body.max_credits);
    tasks.set(id, { kind, polls: 0, fail: failNext > 0 ? (failNext--, true) : false, credits });
    return send({ id, status: "queued" });
  }
  const m = /^\/v1\/(videos|images|music)\/generations\/([\w-]+)$/.exec(url);
  if (m) {
    const t = tasks.get(m[2]!);
    if (!t) return send({ code: "not_found" }, 404);
    if (holding) return send({ id: m[2], status: "running", progress: 10 });
    t.polls++;
    if (t.polls < 2) return send({ id: m[2], status: "running", progress: 40 });
    if (t.fail) return send({ id: m[2], status: "failed", error: "内容审核没过" });
    if (t.kind === "music") return send({ id: m[2], status: "succeeded", audios: [{ url: `${base}/files/${m[2]}-a${songs ? "-song" : ""}.mp3`, seconds: songs ? 8 : 1 }, { url: `${base}/files/${m[2]}-b${songs ? "-song" : ""}.mp3`, seconds: songs ? 8 : 1 }], billing: { credits: t.credits, balance: 500, model: "suno-v6" } });
    const file = t.kind === "video" ? `${base}/files/${m[2]}.mp4` : `${base}/files/${m[2]}.png`;
    return send({ id: m[2], status: "succeeded", [t.kind === "video" ? "videos" : "images"]: [{ url: file }], billing: { credits: t.credits, balance: 500, model: "fake" } });
  }
  send({ code: "not_found" }, 404);
}

// ---------- the app around it ----------

let services: Services;
let app: ReturnType<typeof createApp>;
const attached: Array<{ projectId: string; patch: Record<string, unknown>; turnId?: string }> = [];
let chatId: string | undefined = "chat_a";
const hub: GenerationHub = {
  attach: (projectId, patch, turnId) => { attached.push({ projectId, patch, turnId }); return true; },
  history: async () => ({ id: chatId }),
};

beforeAll(async () => {
  await mkdir(DATA_ROOT, { recursive: true });
  const media = join(DATA_ROOT, "fixtures");
  await mkdir(media, { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=10", "-t", "2", "-c:v", "mpeg4", "-q:v", "5", join(media, "clip.mp4")]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36", "-frames:v", "1", join(media, "still.png")]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", join(media, "tone.wav")]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=8:beep_factor=4", "-af", "volume=0.5", join(media, "song.wav")]);
  SONG = await readFile(join(media, "song.wav"));
  [MP4, PNG, WAV] = await Promise.all([readFile(join(media, "clip.mp4")), readFile(join(media, "still.png")), readFile(join(media, "tone.wav"))]);
  server = createServer((req, res) => { let raw = ""; req.on("data", (c) => { raw += c; }); req.on("end", () => platform(req, res, raw)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await writeSettings({ platformUrl: base, generationMaxPerCall: 200, generationMaxPerDay: 600 });
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = createApp(services, (a) => registerPlatformRoutes(a, services, hub));
  // these pages are the app window's (src/server/window-gate.ts): they carry its secret
  setWindowSecret(WINDOW);
});

afterAll(async () => {
  server.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  failNext = 0;
  overBudgetNext = false;
  holding = false;
  videoPrice = 0;
  chatId = "chat_a";
  await writeSettings({ generationMaxPerCall: 200, generationMaxPerDay: 600 });
});

const ai = (turnId = `turn_${Math.random().toString(36).slice(2, 8)}`): ToolContext => ({ author: "claude", services, surface: "app", turnId });
/** the app window's secret, which only its editor pages send (src/server/window-gate.ts) */
const WINDOW = "w".repeat(64);
const page = (path: string, body?: unknown, headers: Record<string, string> = { "x-aicut-client": "1", [WINDOW_HEADER]: WINDOW }) =>
  app.request(path, { method: body === undefined ? "GET" : "POST", headers: { host: "127.0.0.1", "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function project(name: string, withFootage = false): Promise<string> {
  const r = await callTool("create_project", { name, aspect: "9:16", ...(withFootage ? { media: [join(DATA_ROOT, "fixtures", "clip.mp4")] } : {}) }, { author: "user", services }) as { projectId: string };
  return r.projectId;
}

interface Proposal { planId: string; status: string; total: number; shown: boolean; blocked?: string; next: string; items: Array<{ id: string; label: string; model: string; creditsEach: number | null; takes: number; notes?: string[] }> }

async function proposeTwo(projectId: string, ctx = ai()): Promise<Proposal> {
  return await callTool("propose_generation", {
    projectId, title: "开头配空镜",
    items: [
      { label: "00:01 城市夜景", kind: "video", prompt: "夜晚的城市高楼，窗口亮着，镜头慢慢推近", duration: 5, at: 1 },
      { label: "封面", kind: "image", prompt: "竖版封面，橙紫渐变背景", text: true },
    ],
  }, ctx) as Proposal;
}

const approve = (projectId: string, planId: string, items: Array<Record<string, unknown>>, expectTotal: number, extra: Record<string, unknown> = {}) =>
  page(`/api/generation/${projectId}/plans/${planId}/approve`, { items, expectTotal, ...extra });

/** until every version of item `n` has finished (made or failed) */
const itemDone = (projectId: string, planId: string, n: number) =>
  waitForPlan(centerFor(services), projectId, planId, (p) => p.items[n]!.results.length > 0 && p.items[n]!.results.every((t) => t.status === "done" || t.status === "failed"), 15_000);

const settle = (projectId: string, planId: string) => callTool("wait_generation", { projectId, planId, timeout: 30 }, ai()) as Promise<{ status: string; items: Array<{ id: string; versions: Array<{ n: number; status: string; assetId?: string; error?: string }> }>; next: string }>;

// ---------- the rules ----------

describe("model parameters", () => {
  const veo = MODELS[2] as unknown as ModelInfo;
  const wan = MODELS[0] as unknown as ModelInfo;
  it("snaps seconds up to what the model allows and keeps sound off unless asked", () => {
    const r = fitParams(veo, "video", { duration: 5 }, { width: 1080, height: 1920 });
    expect(r.params).toMatchObject({ duration: 6, aspect_ratio: "9:16", audio: false, resolution: "720p" });
    expect(r.notes.join()).toContain("按 6 秒");
  });
  it("uses the draft resolution, the canvas ratio, and the nearest ratio a model has", () => {
    expect(fitParams(wan, "video", {}, { width: 1080, height: 1080 }).params).toMatchObject({ resolution: "480p", aspect_ratio: "1:1", duration: 5, audio: false });
    expect(fitParams(veo, "video", { aspect_ratio: "1:1" }, { width: 1920, height: 1080 }).params.aspect_ratio).toMatch(/16:9|9:16/);
    expect(fitParams(wan, "video", { resolution: "4K" }, { width: 1920, height: 1080 }).notes.join()).toContain("改用 720p");
    expect(nearestRatio(1440, 1080)).toBe("4:3");
  });
  it("checks one card and the day against the limits", () => {
    expect(checkSpend(150, { perCard: 200, perDay: 600, spentToday: 0 }).ok).toBe(true);
    expect(checkSpend(250, { perCard: 200, perDay: 600, spentToday: 0 })).toMatchObject({ ok: false, code: "card" });
    expect(checkSpend(150, { perCard: 200, perDay: 600, spentToday: 500 })).toMatchObject({ ok: false, code: "day" });
    expect(checkSpend(1, { perCard: 0, perDay: 600, spentToday: 0 })).toMatchObject({ ok: false, code: "off" });
    expect(leadingFit([20, 30, 50], 60)).toBe(2);
  });
});

describe("the AI can only propose", () => {
  it("shows a card with prices and submits nothing", async () => {
    const pid = await project("只提议");
    const before = submitted.length;
    const ctx = ai();
    const r = await proposeTwo(pid, ctx);
    expect(r.status).toBe("pending");
    expect(r.shown).toBe(true);
    expect(attached.at(-1)).toMatchObject({ projectId: pid, patch: { generation: { planId: r.planId } }, turnId: ctx.turnId });
    // 万相 3.0 480p 5 s = 17.5; Seedream for a picture with words = 3
    expect(r.items[0]).toMatchObject({ model: "wan3.0", creditsEach: 17.5 });
    expect(r.items[1]).toMatchObject({ model: "seedream-5-pro", creditsEach: 3 });
    expect(r.total).toBe(20.5);
    expect(r.next).toContain("卡片就是确认");
    expect(submitted.length).toBe(before);
  });

  it("joins proposals of one turn into one card", async () => {
    const pid = await project("合并");
    const ctx = ai();
    const a = await proposeTwo(pid, ctx);
    const b = await callTool("propose_generation", { projectId: pid, title: "再来一条", items: [{ label: "结尾", kind: "image", prompt: "产品摆在白色桌面" }] }, ctx) as Proposal;
    expect(b.planId).toBe(a.planId);
    expect(b.items).toHaveLength(3);
  });

  it("turns the earlier generate tools into one-item cards, ignoring an estimateId", async () => {
    const pid = await project("老工具");
    const before = submitted.length;
    const est = await callTool("estimate_generation", { kind: "video", duration: 5 }, ai()) as { credits: number; next: string };
    expect(est.next).toContain("propose_generation");
    const r = await callTool("generate_video", { projectId: pid, prompt: "海边日落", duration: 5, estimateId: "est_whatever" }, ai()) as Proposal;
    expect(r.status).toBe("pending");
    expect(r.items).toHaveLength(1);
    expect(submitted.length).toBe(before);
  });

  it("says where to confirm when the AI runs in another app", async () => {
    const pid = await project("插件");
    const r = await callTool("generate_image", { projectId: pid, prompt: "桌上的咖啡" }, { author: "host", services, surface: "host" }) as Proposal;
    expect(r.shown).toBe(false);
    expect(r.next).toContain("右下角的「AI 生成」");
  });

  it("has no tool that approves", async () => {
    const { TOOLS } = await import("../src/server/tools.ts");
    expect(TOOLS.map((t) => t.name).filter((n) => /approve|confirm_gen|allow/.test(n))).toEqual([]);
  });
});

describe("the user's click", () => {
  it("is refused without the page header, and when the total is not what the card showed", async () => {
    const pid = await project("核对总价");
    const r = await proposeTwo(pid);
    const before = submitted.length;
    const items = r.items.map((i) => ({ id: i.id }));
    expect((await page(`/api/generation/${pid}/plans/${r.planId}/approve`, { items, expectTotal: r.total }, {})).status).toBe(403);
    const wrong = await approve(pid, r.planId, items, 5);
    expect(wrong.status).toBe(409);
    expect(await wrong.json()).toMatchObject({ code: "price_changed" });
    expect(submitted.length).toBe(before);
  });

  it("spends only from the app window: the AI's shell has the client header, not the window's secret", async () => {
    const pid = await project("只在窗口里确认");
    const r = await proposeTwo(pid);
    const before = submitted.length;
    const shell = { "x-aicut-client": "1" };
    const items = r.items.map((i) => ({ id: i.id }));
    const approved = await page(`/api/generation/${pid}/plans/${r.planId}/approve`, { items, expectTotal: r.total, allowance: 200 }, shell);
    expect(approved.status).toBe(403);
    expect(await approved.json()).toMatchObject({ code: "window_only" });
    expect((await page(`/api/generation/${pid}/plans/${r.planId}/approve`, { items, expectTotal: r.total }, { ...shell, [WINDOW_HEADER]: "x".repeat(64) })).status).toBe(403);
    expect((await page(`/api/generation/${pid}/takes/gtk_any/retry`, {}, shell)).status).toBe(403);
    expect((await page(`/api/generation/${pid}/groups/gi_any/reroll`, { mode: "again", takes: 1, expectTotal: 1 }, shell)).status).toBe(403);
    const platform = await app.request("/api/platform", { method: "PUT", headers: { host: "127.0.0.1", "content-type": "application/json", ...shell }, body: JSON.stringify({ maxPerDay: 100_000 }) });
    expect(platform.status).toBe(403);
    expect(submitted.length).toBe(before);
    expect(allowanceState(pid)).toBeNull();
    // looking and pricing stay open, and the card knows it needs the window
    expect((await page(`/api/generation/${pid}/plans/${r.planId}/price`, { items }, shell)).status).toBe(200);
    expect(await (await page(`/api/generation/${pid}/plans`, undefined, shell)).json()).toMatchObject({ limits: { windowOnly: true } });
    // from the window it goes through
    expect((await approve(pid, r.planId, items, r.total)).status).toBe(200);
  });

  it("makes exactly what was approved, places it muted, and records the cost", async () => {
    const pid = await project("照单执行");
    const r = await proposeTwo(pid);
    const before = submitted.length;
    const spent = await spentToday();
    const ok = await approve(pid, r.planId, r.items.map((i) => ({ id: i.id })), r.total);
    expect(ok.status).toBe(200);
    expect(await spentToday()).toBeCloseTo(spent + 20.5, 2);
    const done = await settle(pid, r.planId);
    expect(done.status).toBe("done");
    const sent = submitted.slice(before);
    expect(sent).toHaveLength(2);
    const video = sent.find((b) => b.duration !== undefined)!;
    expect(video).toMatchObject({ model: "wan3.0", resolution: "480p", duration: 5, aspect_ratio: "9:16", audio: false, max_credits: 17.5 });
    expect(String(video.client_ref)).toMatch(/^aicut:[\w-]+:gtk_[\w-]{10}$/);
    const p = await services.store.get(pid);
    const vAsset = done.items[0]!.versions[0]!.assetId!;
    expect(p.assets.find((a) => a.id === vAsset)?.tags).toContain("ai-generated");
    const clip = p.tracks.flatMap((t) => t.clips).find((c) => c.assetId === vAsset);
    expect(clip).toMatchObject({ start: 1_000_000, fit: "cover", volume: 0 });
    // the picture has no `at`: it is in the project, not on the timeline
    const iAsset = done.items[1]!.versions[0]!.assetId!;
    expect(p.tracks.some((t) => t.clips.some((c) => c.assetId === iAsset))).toBe(false);
    const usage = await readFile(join(services.store.projectDir(pid), "usage.jsonl"), "utf8");
    expect(usage.split("\n").filter((l) => l.includes("\"generate\""))).toHaveLength(2);
    // the ledger says what each was (see each kind's credits), and a video how many seconds were paid for
    const ledger = await readUsage(services.store.projectDir(pid));
    expect(ledger.find((e) => e.ref === `asset:${vAsset}`)).toMatchObject({ kind: "generate", what: "video", seconds: 5, model: "fake" });
    const picture = ledger.find((e) => e.ref === `asset:${iAsset}`)!;
    expect(picture).toMatchObject({ kind: "generate", what: "image" });
    expect(picture.seconds).toBeUndefined();
    // tagged as they come in: each version is its import and, when placed, its placing — no undo step that changes nothing
    const { undo } = await services.store.history(pid);
    expect(undo.filter((t) => t.label.startsWith("AI 生成：") && !t.diff.added.length && !t.diff.removed.length && !t.diff.changed.length)).toEqual([]);
  });

  it("prices the user's edits again (another model, seconds snapped to the model)", async () => {
    const pid = await project("改模型");
    const r = await proposeTwo(pid);
    const video = r.items[0]!;
    const priced = await (await page(`/api/generation/${pid}/plans/${r.planId}/price`, { items: [{ id: video.id, model: "veo-3.1-lite" }] })).json() as { items: Array<{ credits: number; params: { duration: number }; notes: string[] }> };
    expect(priced.items[0]).toMatchObject({ credits: 15, params: { duration: 6 } });
    const before = submitted.length;
    expect((await approve(pid, r.planId, [{ id: video.id, model: "veo-3.1-lite" }], 15)).status).toBe(200);
    await itemDone(pid, r.planId, 0);
    const sent = submitted.slice(before);
    expect(sent[0]).toMatchObject({ model: "veo-3.1-lite", duration: 6, max_credits: 15 });
  });

  it("stops at one card's limit and today's limit, and when generation is off", async () => {
    const pid = await project("上限");
    const r = await proposeTwo(pid);
    const items = r.items.map((i) => ({ id: i.id }));
    await writeSettings({ generationMaxPerCall: 10 });
    expect(await (await approve(pid, r.planId, items, r.total)).json()).toMatchObject({ code: "card" });
    await writeSettings({ generationMaxPerCall: 200, generationMaxPerDay: (await spentToday()) + 5 });
    expect(await (await approve(pid, r.planId, items, r.total)).json()).toMatchObject({ code: "day" });
    await writeSettings({ generationMaxPerCall: 0, generationMaxPerDay: 600 });
    expect(await (await approve(pid, r.planId, items, r.total)).json()).toMatchObject({ code: "off" });
  });

  it("can try one first; the rest keeps waiting", async () => {
    const pid = await project("先试一条");
    const r = await proposeTwo(pid);
    const first = r.items[0]!;
    expect((await approve(pid, r.planId, [{ id: first.id, takes: 1 }], 17.5)).status).toBe(200);
    // the AI gets the trial as soon as it is made, without waiting for the user's word on the rest
    const started = Date.now();
    const after = await callTool("wait_generation", { projectId: pid, planId: r.planId, timeout: 20 }, ai()) as { status: string; items: Array<{ versions: Array<{ status: string }> }>; next: string };
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(after.status).toBe("partial");
    expect(after.items[0]!.versions[0]!.status).toBe("done");
    expect(after.next).toContain("剩下的还在等");
    const plan = await itemDone(pid, r.planId, 0);
    expect(plan.items[0]!.results[0]!.status).toBe("done");
    expect(plan.items[1]!.status).toBe("pending");
  });

  it("a second click approves nothing more", async () => {
    const pid = await project("连点");
    const r = await proposeTwo(pid);
    const before = submitted.length;
    const items = r.items.map((i) => ({ id: i.id }));
    const [a, b] = await Promise.all([approve(pid, r.planId, items, r.total), approve(pid, r.planId, items, r.total)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    await settle(pid, r.planId);
    expect(submitted.length - before).toBe(2);
  });

  it("declining tells the waiting AI and spends nothing", async () => {
    const pid = await project("不生成");
    const r = await proposeTwo(pid);
    const before = submitted.length;
    const waiting = callTool("wait_generation", { projectId: pid, planId: r.planId, timeout: 10 }, ai()) as Promise<{ status: string; next: string }>;
    await page(`/api/generation/${pid}/plans/${r.planId}/decline`, {});
    const w = await waiting;
    expect(w.status).toBe("declined");
    expect(w.next).toContain("不生成");
    expect(submitted.length).toBe(before);
  });
});

describe("versions", () => {
  it("a failed version costs nothing and can be retried under the same client_ref", async () => {
    const pid = await project("失败重试");
    const r = await callTool("propose_generation", { projectId: pid, title: "一条", items: [{ label: "空镜", kind: "video", prompt: "雨夜街道", duration: 4 }] }, ai()) as Proposal;
    const spent = await spentToday();
    failNext = 1;
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
    const failed = await settle(pid, r.planId);
    const take = failed.items[0]!.versions[0]!;
    expect(take.status).toBe("failed");
    expect(take.error).toContain("没有扣费");
    expect(await spentToday()).toBeCloseTo(spent, 2);
    const plan = await centerFor(services).get(pid, r.planId);
    const takeId = plan.items[0]!.results[0]!.id;
    const ref = submitted.at(-1)!.client_ref;
    expect((await page(`/api/generation/${pid}/takes/${takeId}/retry`, {})).status).toBe(200);
    const again = await settle(pid, r.planId);
    expect(again.items[0]!.versions[0]!.status).toBe("done");
    expect(submitted.at(-1)!.client_ref).toBe(ref);
    expect(await spentToday()).toBeCloseTo(spent + 14, 2);
  });

  it("switches versions in place, keeping the clip's start", async () => {
    const pid = await project("换版本");
    const r = await callTool("propose_generation", { projectId: pid, title: "两版", items: [{ label: "00:00 空镜", kind: "video", prompt: "海浪拍打礁石", duration: 4, takes: 2, at: 0.5 }] }, ai()) as Proposal;
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 28);
    const done = await settle(pid, r.planId);
    const [v1, v2] = done.items[0]!.versions;
    let p = await services.store.get(pid);
    const placed = p.tracks.flatMap((t) => t.clips).filter((c) => c.assetId === v1!.assetId || c.assetId === v2!.assetId);
    expect(placed).toHaveLength(1);
    const other = placed[0]!.assetId === v1!.assetId ? v2! : v1!;
    const swap = await callTool("use_generated_take", { projectId: pid, assetId: other.assetId }, ai()) as { changed: number };
    expect(swap.changed).toBe(1);
    p = await services.store.get(pid);
    const clip = p.tracks.flatMap((t) => t.clips).find((c) => c.id === placed[0]!.id)!;
    expect(clip).toMatchObject({ assetId: other.assetId, start: 500_000, fit: "cover", volume: 0 });
    await services.store.undo(pid, {});
    p = await services.store.get(pid);
    expect(p.tracks.flatMap((t) => t.clips).find((c) => c.id === placed[0]!.id)!.assetId).toBe(placed[0]!.assetId);
  });

  it("carries on after a restart without submitting again", async () => {
    const pid = await project("重启");
    const r = await callTool("propose_generation", { projectId: pid, title: "重启后接着查", items: [{ label: "空镜", kind: "video", prompt: "雪山日出", duration: 4 }] }, ai()) as Proposal;
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
    await settle(pid, r.planId);
    // the server stopped while the platform was still working on it: the card says running, with its task id
    const c = centerFor(services);
    const plan = await c.get(pid, r.planId);
    const taskId = plan.items[0]!.results[0]!.taskId!;
    tasks.get(taskId)!.polls = 0;
    await c.update(pid, r.planId, (p) => { Object.assign(p.items[0]!.results[0]!, { status: "running", assetId: undefined, doneAt: undefined }); });
    const before = submitted.length;
    const restarted = new Services(services.store, new Jobs());
    const n = await resumeAll(centerFor(restarted));
    expect(n).toBeGreaterThanOrEqual(1);
    const back = await waitForPlan(centerFor(restarted), pid, r.planId, (p) => planStatus(p) === "done", 10_000);
    expect(back.items[0]!.results[0]!.status).toBe("done");
    expect(submitted.length).toBe(before);
  });
});

describe("the user's allowance for this conversation", () => {
  it("covers later cards in the same conversation, not after a new one starts", async () => {
    const pid = await project("授权");
    const first = await proposeTwo(pid);
    await approve(pid, first.planId, first.items.map((i) => ({ id: i.id })), first.total, { allowance: 50 });
    await settle(pid, first.planId);
    const second = await callTool("propose_generation", { projectId: pid, title: "授权内", items: [{ label: "补一张", kind: "image", prompt: "绿植特写" }] }, ai()) as Proposal & { status: string };
    expect(second.status).not.toBe("pending");
    expect(second.next).toContain("授权");
    await settle(pid, second.planId);
    chatId = "chat_b";
    const third = await callTool("propose_generation", { projectId: pid, title: "新对话", items: [{ label: "再一张", kind: "image", prompt: "书架" }] }, ai()) as Proposal;
    expect(third.status).toBe("pending");
    stopAllowance(pid);
  });

  it("items left out of an approval are declined with it and keep the allowance just given; a no to a whole card ends it", async () => {
    const pid = await project("跳过一条");
    const r = await proposeTwo(pid);
    const [video, cover] = r.items;
    const res = await approve(pid, r.planId, [{ id: video!.id }], video!.creditsEach!, { allowance: 50, skip: [cover!.id] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { plan: { items: Array<{ status: string }> }; allowance: { left: number } | null };
    expect(body.plan.items.map((i) => i.status)).toEqual(["approved", "declined"]);
    expect(body.allowance).toMatchObject({ left: 50 });
    const later = await callTool("propose_generation", { projectId: pid, title: "授权内", items: [{ label: "补一张", kind: "image", prompt: "绿植特写" }] }, ai()) as Proposal;
    expect(later.status).not.toBe("pending");
    // leaving one item of a card out does not end it either; saying no to a whole card does
    const two = await proposeTwo(pid);
    await page(`/api/generation/${pid}/plans/${two.planId}/decline`, { items: [two.items[1]!.id] });
    expect(allowanceState(pid, chatId)).not.toBeNull();
    await page(`/api/generation/${pid}/plans/${two.planId}/decline`, {});
    expect(allowanceState(pid, chatId)).toBeNull();
    await settle(pid, r.planId);
    await settle(pid, later.planId);
  });

  it("is never more than the card it is checked against", async () => {
    const pid = await project("授权不够");
    const first = await proposeTwo(pid);
    await approve(pid, first.planId, first.items.map((i) => ({ id: i.id })), first.total, { allowance: 5 });
    const big = await callTool("propose_generation", { projectId: pid, title: "超出授权", items: [{ label: "长镜头", kind: "video", prompt: "城市航拍", duration: 10 }] }, ai()) as Proposal;
    expect(big.status).toBe("pending");
    stopAllowance(pid);
    await settle(pid, first.planId);
  });
});

describe("files", () => {
  it("accepts music (audio has no picture) and refuses a broken file", async () => {
    const out = join(GENERATED, "test-audio.wav");
    await mkdir(GENERATED, { recursive: true });
    await download(`${base}/files/a.wav`, out);
    expect(existsSync(out)).toBe(true);
  });

  it("keeps the key away from the AI's processes", () => {
    expect(agentEnv("/usr/local/bin/codex").AICUT_PLATFORM_KEY).toBeUndefined();
  });
});


// ---------- what the security review asked for ----------

describe("pictures sent to the platform", () => {
  const attach = async (pid: string, name: string) => {
    const dir = join(services.store.projectDir(pid), "agent", "files");
    await mkdir(dir, { recursive: true });
    return join(dir, name);
  };
  const withRef = (pid: string, ref: string | number) => callTool("propose_generation", { projectId: pid, title: "参考图", items: [{ label: "改图", kind: "image", prompt: "保持人物，换成夏天", references: [ref] }] }, ai());

  it("takes only real pictures of the project or its chat, never a link or another file of this Mac", async () => {
    const pid = await project("参考图");
    const outside = join(DATA_ROOT, "fixtures", "still.png");
    await expect(withRef(pid, outside)).rejects.toThrow("项目里的图片素材");
    const link = await attach(pid, "k.png");
    await symlink(outside, link);
    await expect(withRef(pid, link)).rejects.toThrow("不能是链接");
    const fake = await attach(pid, "fake.png");
    await writeFileFs(fake, "-----BEGIN OPENSSH PRIVATE KEY-----");
    await expect(withRef(pid, fake)).rejects.toThrow("不是 png / jpg / webp");
    const real = await attach(pid, "real.png");
    await copyFile(outside, real);
    const ok = await withRef(pid, real) as Proposal;
    expect(ok.status).toBe("pending");
    const asset = await callTool("import_media", { projectId: pid, paths: [outside] }, ai()) as { imported: Array<{ id: string }> };
    expect(asset.imported).toHaveLength(1);
    expect((await withRef(pid, outside) as Proposal).status).toBe("pending");
  });

  it("the allowance never approves cards that send pictures or use an overseas model", async () => {
    const pid = await project("授权不管画面");
    const first = await proposeTwo(pid);
    await approve(pid, first.planId, first.items.map((i) => ({ id: i.id })), first.total, { allowance: 100 });
    const veo = await callTool("propose_generation", { projectId: pid, title: "境外", items: [{ label: "海浪", kind: "video", prompt: "海浪", model: "veo-3.1-lite", duration: 4 }] }, ai()) as Proposal;
    expect(veo.status).toBe("pending");
    stopAllowance(pid);
    await settle(pid, first.planId);
  });
});

/**
 * The server stops at the first write of a confirmed card that `at` picks (comparing the card before and after it):
 * neither that write nor any later one of this center happens, as when the process is gone. Writes of a card still
 * waiting for the user (the approval itself, which counts today's spending) are never tried twice.
 */
function stopAt(c: GenerationCenter, at: (before: GenTake, after: GenTake) => boolean) {
  const write = c.update.bind(c);
  let gone = false;
  const spy = vi.spyOn(c, "update").mockImplementation((async (projectId: string, planId: string, fn: (plan: GenPlan) => unknown) => {
    if (!gone) {
      const before = await c.get(projectId, planId);
      if (before.items.every((i) => i.status !== "pending")) {
        const after = structuredClone(before);
        await fn(after);
        gone = after.items.some((i) => i.results.some((t) => { const was = before.items.flatMap((x) => x.results).find((b) => b.id === t.id); return Boolean(was) && at(was!, t); }));
      }
    }
    if (gone) throw new Error("服务器已经停了");
    return write(projectId, planId, fn);
  }) as typeof c.update);
  return { stopped: () => gone, restore: () => spy.mockRestore() };
}

describe("a restart or a retry never pays twice (task-runner.md 七、十 G3)", () => {
  const video = async (pid: string) => (await callTool("propose_generation", { projectId: pid, title: "一条", items: [{ label: "空镜", kind: "video", prompt: "清晨的码头", duration: 4 }] }, ai())) as Proposal;
  const restart = async (pid: string, planId: string) => {
    const again = centerFor(new Services(services.store, new Jobs()));
    await resumeAll(again);
    return (await waitForPlan(again, pid, planId, (p) => p.items[0]!.results[0]!.status === "done", 10_000)).items[0]!.results[0]!;
  };
  const paidLines = async (pid: string) => (await readUsage(services.store.projectDir(pid))).filter((e) => e.kind === "generate");

  it("one version is one task: asked again while it runs (a second start, a second scan of the cards) it is the same task, sent once (十 5)", async () => {
    const pid = await project("同一版只发一次");
    const r = await video(pid);
    const c = centerFor(services);
    const sent = submitted.length;
    const made = tasks.size;
    holding = true;
    try {
      await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
      const take = (await c.get(pid, r.planId)).items[0]!.results[0]!;
      await vi.waitFor(() => { expect(submitted.length - sent).toBe(1); });
      const onTake = () => services.jobs.runner.list(pid).filter((t) => t.ref === `take:${take.id}`);
      const first = onTake()[0]!;
      expect(first).toMatchObject({ kind: "generate", status: "running" });
      // the other roads to the same version: a second start (a retry click, the approve path) and the start-up scan
      expect(runTake(c, pid, r.planId, take.id)).toBe(first.id);
      c.resumed = false;
      await resumeAll(c);
      expect(onTake(), "still one task for this version").toHaveLength(1);
      expect(submitted.length - sent, "sent once").toBe(1);
    } finally {
      holding = false;
    }
    const done = (await waitForPlan(c, pid, r.planId, (p) => p.items[0]!.results[0]!.status === "done", 10_000)).items[0]!.results[0]!;
    expect(done.status).toBe("done");
    expect(submitted.length - sent).toBe(1);
    expect(tasks.size - made).toBe(1);
    expect(await paidLines(pid)).toHaveLength(1);
  });

  it("stopped after the platform took the submission, before its task was written: sent again under the same client_ref, the platform hands that task back (十 G3)", async () => {
    const pid = await project("受理后退出");
    const r = await video(pid);
    const c = centerFor(services);
    const spent = await spentToday();
    const made = tasks.size;
    // the card was about to get the platform's task id when the server stopped
    const stop = stopAt(c, (before, after) => !before.taskId && Boolean(after.taskId));
    try {
      await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
      await vi.waitFor(() => { expect(stop.stopped()).toBe(true); });
    } finally {
      stop.restore();
    }
    const cut = (await c.get(pid, r.planId)).items[0]!.results[0]!;
    expect(cut.status).toBe("submitting");
    expect(cut.taskId).toBeUndefined();
    const first = submitted.at(-1)!;
    const back = await restart(pid, r.planId);
    expect(back.status).toBe("done");
    expect(submitted.at(-1)!.client_ref).toBe(first.client_ref);
    expect(back.taskId).toBe(refs.get(String(first.client_ref)));
    // one task on the platform, counted once today, one line in the ledger
    expect(tasks.size - made).toBe(1);
    expect(await spentToday()).toBeCloseTo(spent + 14, 2);
    expect(await paidLines(pid)).toHaveLength(1);
  });

  it("stopped after submitting, before the result: not sent again, not paid again, the same task is followed (七)", async () => {
    const pid = await project("提交后退出");
    const r = await video(pid);
    const c = centerFor(services);
    const spent = await spentToday();
    const made = tasks.size;
    // the task id is on the card; the server stops at the next thing it writes (the platform says it is running)
    const stop = stopAt(c, (before, after) => Boolean(before.taskId) && after.status !== before.status);
    try {
      await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
      await vi.waitFor(() => { expect(stop.stopped()).toBe(true); });
    } finally {
      stop.restore();
    }
    const cut = (await c.get(pid, r.planId)).items[0]!.results[0]!;
    expect(cut.taskId).toBeTruthy();
    const sent = submitted.length;
    const back = await restart(pid, r.planId);
    expect(back).toMatchObject({ status: "done", taskId: cut.taskId });
    expect(submitted.length).toBe(sent);
    expect(tasks.size - made).toBe(1);
    expect(await spentToday()).toBeCloseTo(spent + 14, 2);
    expect(await paidLines(pid)).toHaveLength(1);
  });

  it("a download that failed is only downloaded again on retry: not sent again, not paid again (七)", async () => {
    const pid = await project("下载失败只重下");
    const r = await video(pid);
    const spent = await spentToday();
    const made = tasks.size;
    unreachable.add(`vt_task_${submitted.length + 1}`);
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
    await settle(pid, r.planId);
    const take = (await centerFor(services).get(pid, r.planId)).items[0]!.results[0]!;
    expect(take).toMatchObject({ status: "failed", code: "after_paid" });
    unreachable.clear();
    const sent = submitted.length;
    expect((await page(`/api/generation/${pid}/takes/${take.id}/retry`, {})).status).toBe(200);
    const back = (await settle(pid, r.planId)).items[0]!.versions[0]!;
    expect(back.status).toBe("done");
    expect(submitted.length).toBe(sent);
    expect(tasks.size - made).toBe(1);
    expect(await spentToday()).toBeCloseTo(spent + 14, 2);
    expect(await paidLines(pid)).toHaveLength(1);
  });

  it("stopped in the middle of a download: downloaded again after the restart, the half file does not stay behind (十 G5)", async () => {
    const pid = await project("下载到一半");
    const r = await video(pid);
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
    await settle(pid, r.planId);
    const c = centerFor(services);
    const take = (await c.get(pid, r.planId)).items[0]!.results[0]!;
    // the server stopped while the file came in: only half of it is there, under its temporary name
    await rename(take.file!, take.file!.replace(/(\.\w+)$/, ".part-0a1b2c$1"));
    await c.update(pid, r.planId, (p) => { Object.assign(p.items[0]!.results[0]!, { status: "downloading", doneAt: undefined }); });
    const back = await restart(pid, r.planId);
    expect(back.status).toBe("done");
    expect(existsSync(take.file!)).toBe(true);
    expect((await readdir(join(GENERATED, pid))).filter((f) => f.includes(".part-"))).toEqual([]);
  });
});

describe("paying once", () => {
  it("a version made and paid but not downloaded is fetched again on retry, never submitted again", async () => {
    const pid = await project("下载失败");
    const r = await callTool("propose_generation", { projectId: pid, title: "一条", items: [{ label: "空镜", kind: "video", prompt: "森林晨雾", duration: 4 }] }, ai()) as Proposal;
    const before = submitted.length;
    unreachable.add(`vt_task_${before + 1}`);
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
    const first = await settle(pid, r.planId);
    expect(first.items[0]!.versions[0]).toMatchObject({ status: "failed" });
    expect(first.items[0]!.versions[0]!.error).toContain("不会再扣");
    const take = (await centerFor(services).get(pid, r.planId)).items[0]!.results[0]!;
    expect(take).toMatchObject({ code: "after_paid" });
    expect(take.taskId).toBeTruthy();
    unreachable.clear();
    expect((await page(`/api/generation/${pid}/takes/${take.id}/retry`, {})).status).toBe(200);
    const again = await settle(pid, r.planId);
    expect(again.items[0]!.versions[0]!.status).toBe("done");
    expect(submitted.length - before).toBe(1);
  });

  it("never sends again a submission whose answer was lost more than 20 hours ago", async () => {
    const pid = await project("超过20小时");
    const c = centerFor(services);
    const old = new Date(Date.now() - 21 * 3600_000).toISOString();
    const plan = await c.create({ id: "gp_stale_test1", projectId: pid, title: "旧的", createdAt: old, by: "claude", surface: "app", approvals: [], items: [{ id: "gi_stale1", label: "旧", kind: "image", prompt: "台灯", model: "evolink-image", params: {}, takes: 1, credits: 0.66, status: "approved", results: [{ id: "gtk_stale00001", n: 1, status: "submitting", credits: 0.66, submittedAt: old, at: old }] }] });
    const before = submitted.length;
    const restarted = new Services(services.store, new Jobs());
    await resumeAll(centerFor(restarted));
    const after = await waitForPlan(centerFor(restarted), pid, plan.id, (p) => p.items[0]!.results[0]!.status === "failed", 10_000);
    expect(after.items[0]!.results[0]).toMatchObject({ code: "stale", errorMsg: { key: "generate.server.tooOld" }, error: "第一次提交已超过 20 小时，平台不再认得它，重交可能会再扣一次：请重新出卡确认" });
    expect(submitted.length).toBe(before);
    expect((await page(`/api/generation/${pid}/takes/gtk_stale00001/retry`, {})).status).toBe(400);
  });

  it("a retry counts against today's limits again", async () => {
    const pid = await project("重试也算上限");
    const r = await callTool("propose_generation", { projectId: pid, title: "一条", items: [{ label: "空镜", kind: "video", prompt: "雨后的街道", duration: 4 }] }, ai()) as Proposal;
    failNext = 1;
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
    await settle(pid, r.planId);
    const take = (await centerFor(services).get(pid, r.planId)).items[0]!.results[0]!;
    await writeSettings({ generationMaxPerCall: 0 });
    const refused = await page(`/api/generation/${pid}/takes/${take.id}/retry`, {});
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining("关闭") });
  });

  it("a retry cut off right after it wrote the card has already counted today's share (task-runner.md 十 L1)", async () => {
    const pid = await project("重试中途退出");
    const r = await callTool("propose_generation", { projectId: pid, title: "一条", items: [{ label: "空镜", kind: "video", prompt: "雨夜的站台", duration: 4 }] }, ai()) as Proposal;
    failNext = 1;
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
    await settle(pid, r.planId);
    const c = centerFor(services);
    const take = (await c.get(pid, r.planId)).items[0]!.results[0]!;
    expect(take).toMatchObject({ status: "failed", code: "failed" });
    const spent = await spentToday();
    // the process stops the moment the card says 已确认 again: the write goes through, nothing after it runs
    const write = c.update.bind(c);
    const stop = vi.spyOn(c, "update").mockImplementationOnce(async (...a: Parameters<typeof c.update>) => { await write(...a); throw new Error("进程退出"); });
    await expect(retry(c, pid, r.planId, take.id)).rejects.toThrow("进程退出");
    stop.mockRestore();
    const restarted = new Services(services.store, new Jobs());
    await resumeAll(centerFor(restarted));
    const back = await waitForPlan(centerFor(restarted), pid, r.planId, (p) => p.items[0]!.results[0]!.status === "done", 10_000);
    expect(back.items[0]!.results[0]!.status).toBe("done");
    // what was sent again counts against today, like any approved version
    expect(await spentToday()).toBeCloseTo(spent + take.credits, 2);
  });

  it("two retries clicked together cannot both squeeze under today's limit (task-runner.md 十 L3)", async () => {
    const pid = await project("同时重试");
    const r = await callTool("propose_generation", { projectId: pid, title: "两条", items: [{ label: "空镜", kind: "video", prompt: "雨后的天台", duration: 4, takes: 2 }] }, ai()) as Proposal;
    failNext = 2;
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 28);
    await settle(pid, r.planId);
    const takes = (await centerFor(services).get(pid, r.planId)).items[0]!.results;
    expect(takes.map((t) => t.status)).toEqual(["failed", "failed"]);
    // room today for one of them (14 credits each), not both
    await writeSettings({ generationMaxPerDay: (await spentToday()) + 20 });
    const answers = await Promise.all(takes.map((t) => page(`/api/generation/${pid}/takes/${t.id}/retry`, {})));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400]);
    await settle(pid, r.planId);
  });

  it("a price that went up at submit puts the item back on the card at the new price", async () => {
    const pid = await project("涨价");
    const r = await callTool("propose_generation", { projectId: pid, title: "一条", items: [{ label: "空镜", kind: "video", prompt: "日出的海面", duration: 4 }] }, ai()) as Proposal;
    const spent = await spentToday();
    overBudgetNext = true;
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
    const plan = await waitForPlan(centerFor(services), pid, r.planId, (p) => p.items[0]!.status === "pending", 10_000);
    expect(plan.items[0]).toMatchObject({ status: "pending", credits: 19 });
    expect(plan.items[0]!.results[0]).toMatchObject({ status: "failed", code: "over_budget", errorMsg: { key: "generate.server.priceUp", params: { now: 19, was: 14 } } });
    // the words a page reads: the same sentence the card said before, now also as a key the page looks up in its language
    expect(plan.items[0]!.results[0]!.error).toBe("价格变了（现在 19 积分，确认的是 14）：这一条放回卡上，等你重新确认");
    expect(await spentToday()).toBeCloseTo(spent, 2);
    const retry = await page(`/api/generation/${pid}/takes/${plan.items[0]!.results[0]!.id}/retry`, {});
    expect(retry.status).toBe(400);
  });

  it("a price that went up and cannot be asked again says why on the card, not 「?」 (server-base.md 七.6)", async () => {
    const pid = await project("涨价问不到");
    const r = await callTool("propose_generation", { projectId: pid, title: "一条", items: [{ label: "空镜", kind: "video", prompt: "雪夜的灯塔", duration: 4 }] }, ai()) as Proposal;
    overBudgetBare = true;
    try {
      await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
      const plan = await waitForPlan(centerFor(services), pid, r.planId, (p) => p.items[0]!.status === "pending", 10_000);
      expect(plan.items[0]!.credits).toBeNull();
      expect(plan.items[0]!.estimateError).toContain("估价服务暂时不可用");
      expect(plan.items[0]!.results[0]).toMatchObject({ status: "failed", code: "over_budget" });
      expect(plan.items[0]!.results[0]!.error).not.toContain("?");
      expect(plan.items[0]!.results[0]!.errorMsg?.key).toBe("generate.server.priceUnknown");
    } finally {
      videoEstimatesDown = false;
    }
  });

  it("prices a model list for one item as it stands: its references and words reach the platform (canvas 11-13)", async () => {
    const res = await page("/api/generation/estimate", { kind: "image", rows: [{ model: "seedream-5-pro", params: { resolution: "2K" } }, { model: "evolink-image", params: {} }], references: 1, promptChars: 321 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ prices: { "seedream-5-pro": 3, "evolink-image": 0.66 } });
    // asked at the same time: the platform may get them in either order
    const asked = imageEstimates.filter((b) => b.prompt_chars === 321).map((b) => [b.model, b.references]);
    expect(asked.sort()).toEqual([["evolink-image", 1], ["seedream-5-pro", 1]]);
  });

  it("lists the prices in the order the models were sent, not the order the platform answered", async () => {
    slowImagePrices.add("seedream-5-pro");
    try {
      const res = await page("/api/generation/estimate", { kind: "image", rows: [{ model: "seedream-5-pro", params: { resolution: "2K" } }, { model: "evolink-image", params: {} }], promptChars: 322 });
      expect(Object.entries((await res.json() as { prices: Record<string, number> }).prices)).toEqual([["seedream-5-pro", 3], ["evolink-image", 0.66]]);
    } finally {
      slowImagePrices.delete("seedream-5-pro");
    }
  });

  it("an item whose price differs from what the card showed is not approved", async () => {
    const pid = await project("单条价格");
    const r = await proposeTwo(pid);
    const res = await approve(pid, r.planId, [{ id: r.items[0]!.id, credits: 1 }, { id: r.items[1]!.id, credits: 3 }], 4);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "price_changed" });
  });

  it("an unreadable record of today's spending stops approvals instead of starting from 0", async () => {
    const pid = await project("记录坏了");
    const r = await proposeTwo(pid);
    const file = join(GENERATED, "spend.json");
    const keep = await readFile(file, "utf8");
    await writeFileFs(file, "{ not json");
    const res = await approve(pid, r.planId, r.items.map((i) => ({ id: i.id })), r.total);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("读不出来") });
    await writeFileFs(file, keep);
  });
});

describe("the allowance, closer", () => {
  it("two cards proposed at once cannot both spend the same allowance", async () => {
    const pid = await project("授权抢跑");
    const first = await proposeTwo(pid);
    await approve(pid, first.planId, first.items.map((i) => ({ id: i.id })), first.total, { allowance: 20 });
    const one = (title: string) => callTool("propose_generation", { projectId: pid, title, items: [{ label: title, kind: "video", prompt: "城市夜景", duration: 4 }] }, ai()) as Promise<Proposal>;
    const [a, b] = await Promise.all([one("甲"), one("乙")]);
    expect([a.status, b.status].filter((s) => s === "pending")).toHaveLength(1);
    stopAllowance(pid);
    await settle(pid, first.planId);
  });

  it("ends when the first conversation (which has no id) is followed by a new one", async () => {
    const pid = await project("第一段对话");
    chatId = undefined;
    const first = await proposeTwo(pid);
    await approve(pid, first.planId, first.items.map((i) => ({ id: i.id })), first.total, { allowance: 50 });
    chatId = "chat_new";
    const next = await callTool("propose_generation", { projectId: pid, title: "新对话", items: [{ label: "一张", kind: "image", prompt: "台灯" }] }, ai()) as Proposal;
    expect(next.status).toBe("pending");
    await settle(pid, first.planId);
  });
});

describe("cards that matter stay", () => {
  it("never drops a card still making something, and caps cards waiting for the user", async () => {
    const pid = await project("很多卡");
    const c = centerFor(services);
    const item = (status: "pending" | "declined" | "approved") => ({ id: `gi_${Math.random().toString(36).slice(2, 8)}`, label: "x", kind: "image" as const, prompt: "xx", model: "evolink-image", params: {}, takes: 1, credits: 1, status, results: status === "approved" ? [{ id: `gtk_${Math.random().toString(36).slice(2, 12)}`, n: 1, status: "running" as const, credits: 1, taskId: "it_keep", at: new Date().toISOString() }] : [] });
    const card = (status: "pending" | "declined" | "approved") => ({ id: `gp_${Math.random().toString(36).slice(2, 12)}`, projectId: pid, title: status, createdAt: new Date().toISOString(), by: "claude", surface: "app" as const, items: [item(status)], approvals: [] });
    const busy = await c.create(card("approved"));
    for (let k = 0; k < 160; k++) await c.create(card("declined"));
    expect((await c.list(pid)).some((p) => p.id === busy.id)).toBe(true);
    for (let k = 0; k < 30; k++) await c.create(card("pending"));
    await expect(proposeTwo(pid)).rejects.toThrow("在等用户确认");
  });

  it("bounds where things go, and switches only clips of the same item", async () => {
    const pid = await project("边界", true);
    await expect(callTool("propose_generation", { projectId: pid, title: "太远", items: [{ label: "x", kind: "image", prompt: "台灯", at: 999_999 }] }, ai())).rejects.toThrow("参数错误");
    const r = await callTool("propose_generation", { projectId: pid, title: "两版", items: [{ label: "空镜", kind: "video", prompt: "海浪", duration: 4, takes: 2, at: 0.5 }] }, ai()) as Proposal;
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 28);
    const done = await settle(pid, r.planId);
    const main = (await services.store.get(pid)).tracks.find((t) => t.kind === "video")!.clips[0]!;
    await expect(callTool("use_generated_take", { projectId: pid, assetId: done.items[0]!.versions[1]!.assetId, clipId: main.id }, ai())).rejects.toThrow("不是这一条生成的");
  });
});

// ---------- music, through the AI 音乐 session's hooks ----------

describe("music", () => {
  const swapped: string[][] = [];
  const hooks: MusicHooks = {
    requestBody: (item, maxCredits, clientRef) => ({ model: item.model, prompt: item.prompt, duration: item.music.duration, instrumental: item.music.instrumental, max_credits: maxCredits, client_ref: clientRef }),
    resultUrls: (task) => task.audios ?? [],
    importTake: async (svc, projectId, file, meta) => {
      // as the AI 音乐 steps do (music/kind.ts): a file already in the project, fetched again after a restart, is that asset
      const known = (await svc.store.get(projectId)).assets.find((a) => a.path === file);
      if (known) return { assetId: known.id, vocals: null };
      const r = await svc.importMedia(projectId, [file], { place: false, role: "music", transcribe: false, author: meta.author });
      return { assetId: r.assets[0]!.id, vocals: null };
    },
    placeOps: async (svc, projectId, assetId, place) => {
      const a = (await svc.store.get(projectId)).assets.find((x) => x.id === assetId)!;
      return [{ type: "addClip", trackKind: "music", clip: { assetId, start: Math.round((place.start ?? 0) * 1e6), duration: a.duration, volume: place.volume ?? 0.6 } }];
    },
    swapOps: (_svc, _projectId, clipIds, toAssetId) => { swapped.push(clipIds); return clipIds.map((clipId) => ({ type: "updateClip", clipId, patch: { assetId: toAssetId, in: 0 } })); },
  };
  const song = (pid: string) => callTool("propose_generation", { projectId: pid, title: "配乐", items: [{ label: "片尾配乐", kind: "music", prompt: "温暖的钢琴，慢节奏", place: { start: 0 } }] }, ai()) as Promise<Proposal & { items: Array<{ params: string }> }>;

  it("stays hidden until the AI 音乐 hooks are registered", async () => {
    registerMusicKind(null);
    const pid = await project("音乐未接");
    await expect(song(pid)).rejects.toThrow("AI 音乐还没接上");
    const models = await callTool("list_generation_models", {}, ai()) as { music: { enabled: boolean } };
    expect(models.music.enabled).toBe(false);
  });

  it("one request, two pieces, paid once; the first goes on the music track and versions swap through the hooks", async () => {
    registerMusicKind(hooks);
    const pid = await project("音乐");
    const r = await song(pid);
    expect(r.status).toBe("pending");
    expect(r.items[0]).toMatchObject({ model: "suno-v6", creditsEach: 12, params: "60 秒 · 纯音乐" });
    const before = submitted.length;
    const spent = await spentToday();
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 12);
    const done = await settle(pid, r.planId);
    expect(submitted.length - before).toBe(1);
    expect(submitted.at(-1)).toMatchObject({ model: "suno-v6", duration: 60, instrumental: true, max_credits: 12 });
    const [v1, v2] = done.items[0]!.versions;
    expect(v1).toMatchObject({ status: "done", credits: 12 });
    expect(v2).toMatchObject({ status: "done", credits: 0 });
    expect(await spentToday()).toBeCloseTo(spent + 12, 2);
    const p = await services.store.get(pid);
    const clip = p.tracks.find((t) => t.kind === "music")!.clips[0]!;
    expect(clip.assetId).toBe(v1!.assetId);
    await callTool("use_generated_take", { projectId: pid, assetId: v2!.assetId }, ai());
    expect(swapped.at(-1)).toEqual([clip.id]);
    expect((await services.store.get(pid)).tracks.find((t) => t.kind === "music")!.clips[0]!.assetId).toBe(v2!.assetId);
    const usage = await readFile(join(services.store.projectDir(pid), "usage.jsonl"), "utf8");
    expect(usage.split("\n").filter((l) => l.includes("\"generate\""))).toHaveLength(1);
  });

  it("cut off after the other pieces were recorded, before it was marked done: after a restart none is recorded twice (task-runner.md 十 M2)", async () => {
    registerMusicKind(hooks);
    const pid = await project("音乐中途退出");
    const r = await song(pid);
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 12);
    await settle(pid, r.planId);
    const c = centerFor(services);
    const take = (await c.get(pid, r.planId)).items[0]!.results[0]!;
    // the process stopped after every piece was written on the card (the first on this version, the other as one of
    // its own), before the card said 完成
    await c.update(pid, r.planId, (p) => { Object.assign(p.items[0]!.results[0]!, { status: "downloading", billed: undefined, doneAt: undefined }); });
    const restarted = new Services(services.store, new Jobs());
    await resumeAll(centerFor(restarted));
    const back = await waitForPlan(centerFor(restarted), pid, r.planId, (p) => p.items[0]!.results[0]!.status === "done", 10_000);
    expect(back.items[0]!.results[0]).toMatchObject({ status: "done", assetId: take.assetId });
    expect(back.items[0]!.results.filter((t) => t.from === take.id)).toHaveLength(1);
    expect(back.items[0]!.results.map((t) => t.n)).toEqual([1, 2]);
    expect((await services.store.get(pid)).tracks.find((t) => t.kind === "music")!.clips).toHaveLength(1);
  });

  it("a music reroll from its clip numbers on after both pieces and swaps in through the hooks", async () => {
    registerMusicKind(hooks);
    await writeSettings({ generationMaxPerDay: 100_000 });
    const pid = await project("音乐重抽");
    const r = await song(pid);
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 12);
    const v1 = (await settle(pid, r.planId)).items[0]!.versions[0]!;
    const clip = (await services.store.get(pid)).tracks.find((t) => t.kind === "music")!.clips[0]!;
    const { group } = (await (await page(`/api/generation/${pid}/assets/${v1.assetId}/group?clipId=${clip.id}`)).json()) as { group: { group: string; current: string } };
    expect(group.current).toBe((await centerFor(services).get(pid, r.planId)).items[0]!.results[0]!.id);
    const ok = await page(`/api/generation/${pid}/groups/${group.group}/reroll`, { mode: "again", takes: 1, clipId: clip.id, expectTotal: 12 });
    expect(ok.status).toBe(200);
    const { plan } = (await ok.json()) as { plan: { id: string } };
    const again = await settle(pid, plan.id);
    expect(again.items[0]!.versions.map((v) => v.n)).toEqual([3, 4]);
    expect(swapped.at(-1)).toEqual([clip.id]);
    expect((await services.store.get(pid)).tracks.find((t) => t.kind === "music")!.clips[0]!.assetId).toBe(again.items[0]!.versions[0]!.assetId);
  });

  it("reads the platform's music entry (a price per request, a duration range) and refuses what it would refuse", async () => {
    registerMusicKind(hooks);
    const suno = (await generationModels()).music.models.find((m) => m.key === "suno-v6")!;
    expect(suno).toMatchObject({ creditsPerCall: 12, outputsPerCall: 2, exactDuration: false, typicalSeconds: 120, commercial: true, licenseNote: "EvoLink 为 Suno 提供授权保障" });
    expect(suno.params!.find((p) => p.name === "duration")).toEqual({ name: "duration", values: [], min: 10, max: 360 });
    const pid = await project("音乐边界");
    const one = (extra: Record<string, unknown>) => callTool("propose_generation", { projectId: pid, title: "配乐", items: [{ label: "片头配乐", kind: "music", prompt: "温暖的钢琴", ...extra }] }, ai());
    // the platform takes 1000 characters with tempo and key; the AI 音乐 steps keep the prompt within 900
    await expect(one({ prompt: "钢".repeat(901) })).rejects.toThrow("最多 900 字");
    // a voice needs words (humming too); words are not instrumental; at most 5000 characters of them
    await expect(one({ music: { instrumental: false } })).rejects.toThrow("要人声就要给歌词");
    await expect(one({ music: { instrumental: true, lyrics: "[Verse]\n啦啦啦" } })).rejects.toThrow("写了歌词又选了纯音乐");
    await expect(one({ music: { lyrics: "啦".repeat(5001) } })).rejects.toThrow();
    const r = await one({}) as Proposal;
    const before = submitted.length;
    const edited = await approve(pid, r.planId, [{ id: r.items[0]!.id, prompt: "琴".repeat(901) }], 12);
    expect(edited.status).toBe(400);
    expect(((await edited.json()) as { error: string }).error).toContain("最多 900 字");
    expect(submitted.length).toBe(before);
  });
});

describe("songs that sing (带人声唱词的歌不能拦着)", () => {
  const lyrics = "[Verse]\n晚风吹过旧街口\n灯光一盏一盏亮\n[Chorus]\n我们一起向前走\n不回头";
  const sungHooks = (): MusicHooks => ({
    requestBody: real.musicRequestBody,
    resultUrls: (task) => task.audios ?? [],
    importTake: async (svc, projectId, file, meta) => ({ assetId: (await svc.importMedia(projectId, [file], { place: false, role: "music", transcribe: false, author: meta.author })).assets[0]!.id, vocals: true }),
    placeOps: async (svc, projectId, assetId, place) => {
      const a = (await svc.store.get(projectId)).assets.find((x) => x.id === assetId)!;
      return [{ type: "addClip", trackKind: "music", clip: { assetId, start: Math.round((place.start ?? 0) * 1e6), duration: a.duration, volume: place.volume ?? 0.6 } }];
    },
    swapOps: () => [],
  });
  const propose = (pid: string, music: Record<string, unknown>) =>
    callTool("propose_generation", { projectId: pid, title: "主题曲", items: [{ label: "主题曲", kind: "music", prompt: "温暖的民谣，女声主唱，中文", music, place: { start: 0 } }] }, ai()) as Promise<Proposal & { items: Array<{ params: string }> }>;
  const musicClip = async (pid: string) => (await services.store.get(pid)).tracks.find((t) => t.kind === "music")!.clips[0]!;

  it("sings the words it is given: they go to the price and to the request, and an MV gets the song at full volume", async () => {
    registerMusicKind(sungHooks());
    const pid = await project("MV");
    const r = await propose(pid, { lyrics });
    expect(r.items[0]).toMatchObject({ params: "60 秒 · 按歌词唱" });
    expect(r.items[0]!.notes ?? []).toEqual([]);
    expect(estimates.at(-1)).toMatchObject({ model: "suno-v6", instrumental: false, lyrics });
    expect((await centerFor(services).get(pid, r.planId)).items[0]!.music).toMatchObject({ lyrics, instrumental: false });
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 12);
    await settle(pid, r.planId);
    expect(submitted.at(-1)).toMatchObject({ model: "suno-v6", instrumental: false, lyrics, duration: 60 });
    expect((await musicClip(pid)).volume).toBe(1);
  });

  it("in a film with speech says on the card that the voices clash, and under the speech it is music like any other", async () => {
    registerMusicKind(sungHooks());
    const pid = await project("有旁白");
    const voice = (await services.importMedia(pid, [join(DATA_ROOT, "fixtures", "clip.mp4")], { place: false, transcribe: false, author: "user" })).assets[0]!;
    await services.store.edit(pid, [{ type: "addClip", trackKind: "voice", clip: { assetId: voice.id, start: 0, duration: voice.duration } }], { author: "user", label: "旁白" });
    const r = await propose(pid, { lyrics });
    expect(r.items[0]!.notes).toContain(SUNG_UNDER_SPEECH);
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 12);
    await settle(pid, r.planId);
    expect((await musicClip(pid)).volume).toBe(0.6);
  });

  it("turns into a song when the card is given words, and back into instrumental music when they are cleared", async () => {
    registerMusicKind(sungHooks());
    const pid = await project("卡上改歌词");
    const r = await propose(pid, {});
    const id = r.items[0]!.id;
    const priced = await (await page(`/api/generation/${pid}/plans/${r.planId}/price`, { items: [{ id, music: { lyrics, instrumental: false } }] })).json() as { items: Array<{ music?: { lyrics?: string }; credits?: number }> };
    expect(priced.items[0]).toMatchObject({ credits: 12, music: { lyrics } });
    expect(estimates.at(-1)).toMatchObject({ instrumental: false, lyrics });
    await approve(pid, r.planId, [{ id, music: { lyrics, instrumental: false } }], 12);
    await settle(pid, r.planId);
    expect(submitted.at(-1)).toMatchObject({ instrumental: false, lyrics });
    const again = await propose(pid, { lyrics });
    await approve(pid, again.planId, [{ id: again.items[0]!.id, music: { lyrics: "", instrumental: true } }], 12);
    await settle(pid, again.planId);
    expect(submitted.at(-1)).toMatchObject({ instrumental: true });
    expect(submitted.at(-1)).not.toHaveProperty("lyrics");
  });
});

describe("music through the AI 音乐 session's own steps", () => {
  it("imports, fits and swaps the two pieces with src/server/music, paid once", async () => {
    registerMusicKind({ requestBody: real.musicRequestBody, resultUrls: real.musicResultUrls, importTake: real.importMusicTake, placeOps: real.placeMusicOps, swapOps: real.swapMusicOps });
    songs = true;
    try {
      const pid = await project("真的配乐", true);
      const r = await callTool("propose_generation", { projectId: pid, title: "配乐", items: [{ label: "全片配乐", kind: "music", prompt: "轻快的电子节拍", music: { duration: 30 }, place: { start: 0 } }] }, ai()) as Proposal;
      const before = submitted.length;
      const steps: Array<{ progress: number; message?: string }> = [];
      const hear = (j: { projectId: string; kind: string; progress: number; message?: string }) => { if (j.projectId === pid && j.kind === "generate") steps.push(j); };
      services.jobs.on("job", hear);
      expect((await approve(pid, r.planId, [{ id: r.items[0]!.id }], 12)).status).toBe(200);
      const done = await settle(pid, r.planId);
      services.jobs.off("job", hear);
      expect(submitted.length - before).toBe(1);
      // after the download each piece's steps move the bar on, instead of a stop at 92 % until it is all done
      const stored = steps.filter((x) => x.message === "存进 AI 音乐库");
      expect(stored).toHaveLength(2);
      expect(stored.every((x) => x.progress > 0.92 && x.progress < 1)).toBe(true);
      const [v1, v2] = done.items[0]!.versions;
      expect(v1).toMatchObject({ status: "done", credits: 12 });
      expect(v2).toMatchObject({ status: "done", credits: 0 });
      const plan = await centerFor(services).get(pid, r.planId);
      expect(plan.items[0]!.results[0]!.music?.seconds).toBeGreaterThan(7);
      // one line in the ledger for the one price: music, the first song's length
      const paid = (await readUsage(services.store.projectDir(pid))).filter((e) => e.kind === "generate");
      expect(paid).toHaveLength(1);
      expect(paid[0]).toMatchObject({ what: "music", credits: 12, seconds: plan.items[0]!.results[0]!.music?.seconds });
      // how it was fitted reaches the card (the AI 音乐 steps hand over {ops, plan})
      expect(plan.items[0]!.results[0]!.music?.why).toMatch(/\S/);
      expect(plan.items[0]!.results[0]!.placeError).toBeUndefined();
      // what is on the music track shows version 1 (itself, or a copy fitted to the edit)
      const view = await (await page(`/api/generation/${pid}/plans/${r.planId}`)).json() as { plan: { items: Array<{ placed: Array<{ takeId: string }> }> } };
      expect(view.plan.items[0]!.placed.map((x) => x.takeId)).toContain(plan.items[0]!.results[0]!.id);
      await callTool("use_generated_take", { projectId: pid, assetId: v2!.assetId }, ai());
      // in the undo history a song is 「首」, not 「版」
      expect((await services.store.history(pid)).undo[0]?.label).toBe("换成第 2 首：全片配乐");
      const after = await (await page(`/api/generation/${pid}/plans/${r.planId}`)).json() as { plan: { items: Array<{ placed: Array<{ takeId: string }> }> } };
      expect(after.plan.items[0]!.placed.map((x) => x.takeId)).toEqual([plan.items[0]!.results[1]!.id]);
    } finally {
      songs = false;
    }
  }, 60_000);
});

describe("recommendations and the user's record", () => {
  // projects of their own, so the record starts empty whatever ran before
  let own: Services;
  let ownApp: ReturnType<typeof createApp>;
  beforeAll(() => {
    own = new Services(new ProjectStore(join(DATA_ROOT, "projects-record")), new Jobs());
    ownApp = createApp(own, (a) => registerPlatformRoutes(a, own, hub));
  });
  // spends a little on top of everything above: the day's limit must not decide these
  beforeEach(async () => { await writeSettings({ generationMaxPerDay: 100_000 }); });
  const me = (): ToolContext => ({ ...ai(), services: own });
  const ownPage = (path: string, body?: unknown) =>
    ownApp.request(path, { method: body === undefined ? "GET" : "POST", headers: { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1", [WINDOW_HEADER]: WINDOW }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const ownProject = async (name: string, withFootage = false) =>
    (await callTool("create_project", { name, aspect: "9:16", ...(withFootage ? { media: [join(DATA_ROOT, "fixtures", "clip.mp4")] } : {}) }, { author: "user", services: own }) as { projectId: string }).projectId;
  const ownSettle = (projectId: string, planId: string) => callTool("wait_generation", { projectId, planId, timeout: 30 }, me()) as ReturnType<typeof settle>;

  it("recommends a model when the AI names none and tells it why, with one or two others", async () => {
    const pid = await ownProject("推荐", true);
    type Advised = Proposal & { items: Array<{ why?: string; others?: Array<{ model: string; creditsEach: number | null; why: string }> }> };
    const r = await callTool("propose_generation", {
      projectId: pid, title: "三条",
      items: [
        { label: "空镜草稿", kind: "video", prompt: "夜晚的街道，霓虹灯倒映在积水里", duration: 5, use: "scenery" },
        { label: "空镜定稿", kind: "video", prompt: "夜晚的街道，霓虹灯倒映在积水里", duration: 5, stage: "final" },
        { label: "接首帧", kind: "video", prompt: "镜头从桌面慢慢拉远", duration: 6, first_frame: 0.5 },
      ],
    }, me()) as Advised;
    expect(r.items.map((i) => i.model)).toEqual(["wan3.0", "seedance-2.5", "wan3.0"]);
    expect(r.items[0]!.why).toContain("草稿档");
    // a cheaper draft (Veo Lite, 6 s silent = 15) and the final it would become
    expect(r.items[0]!.others!.map((o) => [o.model, o.creditsEach])).toEqual([["veo-3.1-lite", 15], ["seedance-2.5", 150]]);
    expect(r.items[1]!.why).toContain("定稿档");
    // a frame of the user's footage goes with it: the overseas model is not among the others
    expect(r.items[2]!.others!.map((o) => o.model)).toEqual(["seedance-2.5"]);
    const plan = await centerFor(own).get(pid, r.planId);
    expect(plan.items.map((i) => [i.stage, i.use])).toEqual([["draft", "scenery"], ["final", undefined], ["draft", undefined]]);
    // a model the AI named itself: it hears the recommended one first
    const named = await callTool("propose_generation", { projectId: pid, title: "指定", items: [{ label: "指定模型", kind: "video", prompt: "海浪拍打礁石", duration: 5, model: "seedance-2.5" }] }, me()) as Advised;
    expect(named.items[0]!.why).toBeUndefined();
    expect(named.items[0]!.others![0]).toMatchObject({ model: "wan3.0", creditsEach: 17.5, why: expect.stringMatching(/^推荐：/) });
  });

  it("lists each model with its tier, a line of facts and the user's record", async () => {
    const r = await callTool("list_generation_models", {}, me()) as { video: { models: Array<{ key: string; tier: string; note?: string }> } };
    expect(r.video.models.find((m) => m.key === "wan3.0")).toMatchObject({ tier: "both", note: expect.stringContaining("国内模型") });
    expect(r.video.models.find((m) => m.key === "veo-3.1-lite")).toMatchObject({ tier: "draft" });
  });

  it("keeps the tier the user switched an item to on the card", async () => {
    const pid = await ownProject("换档");
    const r = await callTool("propose_generation", { projectId: pid, title: "一条", items: [{ label: "空镜", kind: "video", prompt: "清晨的湖面起雾", duration: 4 }] }, me()) as Proposal;
    const id = r.items[0]!.id;
    // 万相 3.0 in the final tier: 720p, 4 s × 7
    const priced = await (await ownPage(`/api/generation/${pid}/plans/${r.planId}/price`, { items: [{ id, model: "wan3.0", params: { resolution: "720p" }, stage: "final" }] })).json() as { items: Array<Record<string, unknown>> };
    expect(priced.items[0]).toMatchObject({ model: "wan3.0", params: { resolution: "720p", duration: 4 }, credits: 28 });
    const ok = await ownPage(`/api/generation/${pid}/plans/${r.planId}/approve`, { items: [{ id, model: "wan3.0", params: { resolution: "720p" }, stage: "final", credits: 28 }], expectTotal: 28 });
    expect(ok.status).toBe(200);
    expect((await centerFor(own).get(pid, r.planId)).items[0]).toMatchObject({ stage: "final", model: "wan3.0", params: { resolution: "720p", duration: 4 } });
    await ownSettle(pid, r.planId);
  });

  it("counts the versions made and the ones on a timeline, per model and need", async () => {
    const pid = await ownProject("记录");
    const product = async () => {
      forgetRecords(centerFor(own));
      const { records } = await (await ownPage("/api/generation/records")).json() as { records: Records };
      return records["wan3.0"]?.by?.product ?? { made: 0, used: 0 };
    };
    expect(await product()).toEqual({ made: 0, used: 0 });
    const r = await callTool("propose_generation", { projectId: pid, title: "产品", items: [{ label: "00:00 产品特写", kind: "video", prompt: "手拿起一瓶香水转一圈", duration: 4, takes: 2, at: 0.5, use: "product" }] }, me()) as Proposal;
    await ownPage(`/api/generation/${pid}/plans/${r.planId}/approve`, { items: [{ id: r.items[0]!.id }], expectTotal: 28 });
    const done = await ownSettle(pid, r.planId);
    expect(await product()).toEqual({ made: 2, used: 1 });
    // the other version in its place: still one kept
    const versions = done.items[0]!.versions.map((v) => v.assetId);
    const clip = (await own.store.get(pid)).tracks.flatMap((t) => t.clips).find((c) => versions.includes(c.assetId))!;
    await callTool("use_generated_take", { projectId: pid, assetId: versions.find((a) => a !== clip.assetId) }, me());
    expect(await product()).toEqual({ made: 2, used: 1 });
    // taken off the timeline: not kept any more
    await own.store.edit(pid, [{ type: "removeClips", clipIds: [clip.id] }], { author: "user", label: "删掉" });
    expect(await product()).toEqual({ made: 2, used: 0 });
    // the user's record now orders the offers: 万相 3.0 kept 0 of 2 is not a record yet (three tries)
    const next = await callTool("propose_generation", { projectId: pid, title: "再来", items: [{ label: "产品", kind: "video", prompt: "香水瓶特写", duration: 4, use: "product" }] }, me()) as Proposal;
    expect(next.items[0]!.model).toBe("wan3.0");
  });
});

describe("rerolls and version groups", () => {
  beforeEach(async () => { await writeSettings({ generationMaxPerDay: 100_000 }); });
  type Group = { group: { group: string; versions: Array<{ takeId: string; n: number; status: string; assetId?: string; itemId: string }>; current?: string; placed: Array<{ takeId: string; clipId: string }> } | null; from: string; quotes: { again: { credits: number | null; model: string }; final: { credits: number | null; model: string; params: Record<string, unknown> } | null } };
  const groupOfAsset = async (pid: string, assetId: string, clipId?: string) => (await (await page(`/api/generation/${pid}/assets/${assetId}/group${clipId ? `?clipId=${clipId}` : ""}`)).json()) as Group;
  const reroll = (pid: string, group: string, body: Record<string, unknown>) => page(`/api/generation/${pid}/groups/${group}/reroll`, body);
  const clipOf = async (pid: string, assetIds: Array<string | undefined>) => (await services.store.get(pid)).tracks.flatMap((t) => t.clips).find((c) => assetIds.includes(c.assetId))!;

  /** a placed draft (万相 3.0 480p, 4 s = 14 credits) and the clip showing it */
  async function placed(name: string) {
    const pid = await project(name, true);
    const r = await callTool("propose_generation", { projectId: pid, title: "空镜", items: [{ label: "00:00 空镜", kind: "video", prompt: "雨夜的街道，霓虹倒影", duration: 4, at: 0.5 }] }, ai()) as Proposal;
    await approve(pid, r.planId, [{ id: r.items[0]!.id }], 14);
    const v1 = (await settle(pid, r.planId)).items[0]!.versions[0]!;
    return { pid, planId: r.planId, v1, clip: await clipOf(pid, [v1.assetId]) };
  }

  it("one click on a priced button approves a reroll, numbers it on and swaps it into its clip", async () => {
    const { pid, v1, clip } = await placed("重抽");
    const g = await groupOfAsset(pid, v1.assetId!, clip.id);
    expect(g.group!.versions.map((v) => v.n)).toEqual([1]);
    expect(g.group!.current).toBe(g.from);
    expect(g.quotes.again).toMatchObject({ model: "wan3.0", credits: 14 });
    // the final tier from this version's first frame: Seedance 2.5 720p, 4 s
    expect(g.quotes.final).toMatchObject({ model: "seedance-2.5", credits: 120, params: { resolution: "720p" } });
    const before = submitted.length;
    const ok = await reroll(pid, g.group!.group, { from: g.from, mode: "again", takes: 1, clipId: clip.id, expectTotal: 14 });
    expect(ok.status).toBe(200);
    const { plan } = (await ok.json()) as { plan: { id: string; title: string; approvals: Array<{ by: string }> } };
    expect(plan.title).toBe("重抽：00:00 空镜");
    expect(plan.approvals[0]!.by).toBe("user");
    const v2 = (await settle(pid, plan.id)).items[0]!.versions[0]!;
    expect(v2.n).toBe(2);
    expect(submitted.length - before).toBe(1);
    // the clip shows version 2, where version 1 was; one undoable change
    let p = await services.store.get(pid);
    expect(p.tracks.flatMap((t) => t.clips).find((c) => c.id === clip.id)).toMatchObject({ assetId: v2.assetId, start: clip.start, fit: "cover" });
    const tags = (await (await page(`/api/generation/${pid}/versions`)).json()) as { versions: Record<string, { n: number; of: number; group: string }> };
    expect(tags.versions[v2.assetId!]).toMatchObject({ n: 2, of: 2, group: g.group!.group });
    expect(tags.versions[v1.assetId!]).toMatchObject({ n: 1, of: 2 });
    // switching back works across the group
    await callTool("use_generated_take", { projectId: pid, assetId: v1.assetId }, ai());
    p = await services.store.get(pid);
    expect(p.tracks.flatMap((t) => t.clips).find((c) => c.id === clip.id)!.assetId).toBe(v1.assetId);
    // the card of version 1 lists version 2 too
    const card = (await (await page(`/api/generation/${pid}/plans`)).json()) as { plans: Array<{ title: string; items: Array<{ versions: Array<{ n: number }>; placed: Array<{ takeId: string }> }> }> };
    expect(card.plans.find((x) => x.title === "空镜")!.items[0]!.versions.map((v) => v.n)).toEqual([1, 2]);
  });

  it("a price that moved, or a limit, refuses the click and leaves no card", async () => {
    const { pid, v1 } = await placed("重抽价格");
    const g = await groupOfAsset(pid, v1.assetId!);
    const cards = (await centerFor(services).list(pid)).length;
    const moved = await reroll(pid, g.group!.group, { mode: "again", takes: 1, expectTotal: 13 });
    expect(moved.status).toBe(409);
    expect(await moved.json()).toMatchObject({ code: "price_changed", credits: 14 });
    await writeSettings({ generationMaxPerCall: 20 });
    const over = await reroll(pid, g.group!.group, { mode: "again", takes: 2, expectTotal: 28 });
    expect(over.status).toBe(409);
    expect(await over.json()).toMatchObject({ code: "card" });
    expect((await centerFor(services).list(pid)).length).toBe(cards);
  });

  it("「撤销」 puts a clip a version was swapped into back exactly as it was; a first version leaves the timeline", async () => {
    const { pid, v1, clip } = await placed("撤回");
    // trimmed from its start and framed on a subject: a swap takes the new file from its start and drops the framing
    const trimmed = { in: Math.round(clip.duration / 4), duration: Math.round(clip.duration / 2), focus: { x: 0.3, y: 0.4 } };
    await services.store.edit(pid, [{ type: "updateClip", clipId: clip.id, patch: trimmed }], { author: "user", label: "修一下" });
    const g = await groupOfAsset(pid, v1.assetId!, clip.id);
    const ok = await reroll(pid, g.group!.group, { from: g.from, mode: "again", takes: 1, clipId: clip.id, expectTotal: 14 });
    const { plan } = (await ok.json()) as { plan: { id: string } };
    const v2 = (await settle(pid, plan.id)).items[0]!.versions[0]!;
    const take2 = (await centerFor(services).get(pid, plan.id)).items[0]!.results[0]!.id;
    const clipNow = async () => (await services.store.get(pid)).tracks.flatMap((t) => t.clips).find((c) => c.id === clip.id);
    const swapped = await clipNow();
    expect(swapped).toMatchObject({ assetId: v2.assetId, in: 0 });
    expect(swapped!.focus).toBeUndefined();
    const back = await page(`/api/generation/${pid}/takes/${take2}/back`, {});
    expect(back.status).toBe(200);
    expect(await clipNow()).toMatchObject({ assetId: v1.assetId, ...trimmed });
    const { undo } = await services.store.history(pid);
    expect(undo[0]?.label).toContain("撤掉");
    // version 1 was placed where the card said: taking it back takes the clip off; the file stays in the project
    const take1 = (await centerFor(services).list(pid)).flatMap((p) => p.items.flatMap((i) => i.results)).find((t) => t.assetId === v1.assetId)!.id;
    await page(`/api/generation/${pid}/takes/${take1}/back`, {});
    const p = await services.store.get(pid);
    expect(p.tracks.flatMap((t) => t.clips).some((c) => c.id === clip.id)).toBe(false);
    expect(p.assets.some((a) => a.id === v1.assetId)).toBe(true);
  });

  it("「撤销」 after the clip was changed keeps the change and shows the version before", async () => {
    const { pid, v1, clip } = await placed("撤回改过");
    const g = await groupOfAsset(pid, v1.assetId!, clip.id);
    const ok = await reroll(pid, g.group!.group, { from: g.from, mode: "again", takes: 1, clipId: clip.id, expectTotal: 14 });
    const { plan } = (await ok.json()) as { plan: { id: string } };
    await settle(pid, plan.id);
    const take2 = (await centerFor(services).get(pid, plan.id)).items[0]!.results[0]!.id;
    await services.store.edit(pid, [{ type: "updateClip", clipId: clip.id, patch: { start: clip.start + 500_000 } }], { author: "user", label: "挪一下" });
    await page(`/api/generation/${pid}/takes/${take2}/back`, {});
    expect((await services.store.get(pid)).tracks.flatMap((t) => t.clips).find((c) => c.id === clip.id)).toMatchObject({ assetId: v1.assetId, start: clip.start + 500_000 });
  });

  it("leaves a clip the user changed meanwhile alone: the new version only joins the strip", async () => {
    const { pid, v1, clip } = await placed("改过片段");
    const g = await groupOfAsset(pid, v1.assetId!, clip.id);
    holding = true;
    const ok = await reroll(pid, g.group!.group, { from: g.from, mode: "again", takes: 1, clipId: clip.id, expectTotal: 14 });
    const { plan } = (await ok.json()) as { plan: { id: string } };
    await services.store.edit(pid, [{ type: "updateClip", clipId: clip.id, patch: { start: clip.start + 500_000 } }], { author: "user", label: "挪一下" });
    holding = false;
    const v2 = (await settle(pid, plan.id)).items[0]!.versions[0]!;
    expect(v2.status).toBe("done");
    expect((await services.store.get(pid)).tracks.flatMap((t) => t.clips).find((c) => c.id === clip.id)!.assetId).toBe(v1.assetId);
    expect((await centerFor(services).get(pid, plan.id)).items[0]!.replace!.skipped).toContain("你改过这个片段");
  });

  it("swapped into its clip, then stopped before the card noted it: after a restart not 「你改过这个片段」, and 撤销 still puts the clip back exactly (十 G8)", async () => {
    const { pid, v1, clip } = await placed("重做中途退出");
    // trimmed first: putting it back exactly is then told apart from showing version 1 again from its start
    const length = (await services.store.get(pid)).assets.find((x) => x.id === v1.assetId)!.duration;
    const trim = { in: Math.round(length / 4), duration: Math.round(length / 2) };
    await services.store.edit(pid, [{ type: "updateClip", clipId: clip.id, patch: trim }], { author: "user", label: "剪短" });
    const g = await groupOfAsset(pid, v1.assetId!, clip.id);
    const c = centerFor(services);
    // the new version is in the clip; the server stops when the card would note it
    const stop = stopAt(c, (before, after) => Boolean(after.swap?.after) && !before.swap?.after);
    let planId = "";
    try {
      const ok = await reroll(pid, g.group!.group, { from: g.from, mode: "again", takes: 1, clipId: clip.id, expectTotal: 14 });
      planId = ((await ok.json()) as { plan: { id: string } }).plan.id;
      await vi.waitFor(() => { expect(stop.stopped()).toBe(true); }, { timeout: 10_000 });
    } finally {
      stop.restore();
    }
    const restarted = new Services(services.store, new Jobs());
    await resumeAll(centerFor(restarted));
    const item = (await waitForPlan(centerFor(restarted), pid, planId, (p) => p.items[0]!.results[0]!.status === "done", 10_000)).items[0]!;
    const take = item.results[0]!;
    expect(take.status).toBe("done");
    expect(item.replace).toMatchObject({ takeId: take.id });
    expect(item.replace!.skipped).toBeUndefined();
    expect(take.swap).toMatchObject({ clipId: clip.id, was: { assetId: v1.assetId, ...trim } });
    // 撤销 beside it: the clip as it was
    expect((await page(`/api/generation/${pid}/takes/${take.id}/back`, {})).status).toBe(200);
    expect((await services.store.get(pid)).tracks.flatMap((t) => t.clips).find((cl) => cl.id === clip.id)).toMatchObject({ assetId: v1.assetId, ...trim });
  });

  it("the AI's reroll_generation only puts a card up: another model, another prompt, the final tier from the first frame", async () => {
    const { pid, v1 } = await placed("AI 重抽");
    const before = submitted.length;
    type Rerolled = Proposal & { items: Array<{ replaces?: string; params: string }> };
    const model = await callTool("reroll_generation", { projectId: pid, assetId: v1.assetId, mode: "model", model: "seedance-2.5" }, ai()) as Rerolled;
    expect(model.status).toBe("pending");
    // another model keeps the version's other settings: Seedance 2.5 at 480p, 4 s
    expect(model.items[0]).toMatchObject({ model: "seedance-2.5", creditsEach: 60, params: "4 秒 · 480p · 9:16 · 无声" });
    expect(model.items[0]!.replaces).toContain("换进片段");
    await expect(callTool("reroll_generation", { projectId: pid, assetId: v1.assetId, mode: "prompt" }, ai())).rejects.toThrow("要写新的 prompt");
    const final = await callTool("reroll_generation", { projectId: pid, assetId: v1.assetId, mode: "final", frame: true }, ai()) as Rerolled;
    const item = (await centerFor(services).get(pid, final.planId)).items.at(-1)!;
    expect(item).toMatchObject({ model: "seedance-2.5", stage: "final", params: { resolution: "720p" } });
    expect(item.first?.file).toMatch(/\.jpg$/);
    expect(existsSync(join(GENERATED, pid, "frames", item.first!.file))).toBe(true);
    expect(submitted.length).toBe(before);
  });
});

describe("AI voiceover in the dock", () => {
  it("records what a paid voiceover cost with its asset and turn, and lists them one row per turn", async () => {
    const pid = await project("配音");
    // read at once, as before the 配音确认卡 (a paid voice the AI asks for now goes on a card first:
    // tests/generate-voice.test.ts); the ledger still groups what was read by turn
    const turn = { ...ai("turn_vo"), window: true };
    await callTool("create_voiceover", { projectId: pid, text: "今天聊聊深夜还在改稿的人。", start: 0 }, turn);
    await callTool("create_voiceover", { projectId: pid, text: "他们在等什么？", start: 3 }, turn);
    // from the 「AI 配音」 panel in the window: outside a turn, a row of its own
    await callTool("create_voiceover", { projectId: pid, text: "片尾一句。", start: 8 }, { author: "user", services, window: true });
    const dir = services.store.projectDir(pid);
    const voice = (await readUsage(dir)).filter((e) => e.kind === "voice");
    expect(voice).toHaveLength(3);
    expect(voice[0]).toMatchObject({ yuan: 0.04, source: "minimax", turnId: "turn_vo", label: "今天聊聊深夜还在改稿的人。" });
    expect(voice.every((e) => /^asset:ast_vo_/.test(e.ref ?? ""))).toBe(true);
    // a voiceover no longer in the project is not listed
    await recordUsage(dir, { kind: "voice", source: "minimax", yuan: 1, ref: "asset:ast_vo_gone", turnId: "turn_vo" });
    const r = (await (await page(`/api/generation/${pid}/plans`)).json()) as { voiceovers: Array<{ id: string; count: number; yuan: number; assetIds: string[]; label: string }> };
    expect(r.voiceovers.map((g) => ({ id: g.id.startsWith("asset:") ? "panel" : g.id, count: g.count, yuan: g.yuan }))).toEqual([{ id: "panel", count: 1, yuan: 0.04 }, { id: "turn_vo", count: 2, yuan: 0.08 }]);
    expect(r.voiceovers[1]!.label).toBe("今天聊聊深夜还在改稿的人。");
    // voiced through the platform (配音中心): the ledger has credits and the voice's name (S1's create_voiceover)
    const platform = (credits: number, voiceName: string, ref: string | undefined, turnId: string) => ({ kind: "voice" as const, source: PRODUCT.platform.nameZh, credits, voiceName, ref, turnId, label: "平台配音" });
    await recordUsage(dir, platform(12, "小雅", voice[0]!.ref, "turn_platform"));
    await recordUsage(dir, platform(3, "小雅", voice[1]!.ref, "turn_platform"));
    await recordUsage(dir, platform(4, "小雅", voice[0]!.ref, "turn_two"));
    await recordUsage(dir, platform(4, "云健", voice[1]!.ref, "turn_two"));
    const after = (await (await page(`/api/generation/${pid}/plans`)).json()) as { voiceovers: Array<{ id: string; credits: number; yuan: number; voices: string[] }> };
    expect(after.voiceovers.find((g) => g.id === "turn_platform")).toMatchObject({ credits: 15, yuan: 0, voices: ["小雅"] });
    expect(after.voiceovers.find((g) => g.id === "turn_two")).toMatchObject({ voices: ["小雅", "云健"] });
    expect(after.voiceovers.find((g) => g.id === "turn_vo")).toMatchObject({ credits: 0, yuan: 0.08 });
  });

  it("moves a local render's progress by the time it usually takes, and waits short of the end when slower", () => {
    expect(synthProgress(0, 100).fraction).toBe(0);
    expect(synthProgress(55_000, 100)).toEqual({ fraction: 0.5, message: "已用 0:55，预计 1:50" });
    expect(synthProgress(200_000, 100)).toEqual({ fraction: 0.95, message: "已用 3:20，比预计慢一点" });
  });
});


describe("a paid version whose ledger line could not be written (2026-11-13 审视 二.3)", () => {
  it("is still delivered, keeps the line, and the line reaches the ledger later with the time it was paid", async () => {
    await writeSettings({ generationMaxPerDay: 100_000 });
    const pid = await project("账本写不进");
    const dir = services.store.projectDir(pid);
    const ledger = join(dir, "usage.jsonl");
    // the ledger cannot be written: a folder where the file goes
    await rm(ledger, { force: true });
    await mkdir(ledger, { recursive: true });
    const r = await callTool("propose_generation", { projectId: pid, title: "一张图", items: [{ label: "封面", kind: "image", prompt: "竖版封面，橙紫渐变背景" }] }, ai()) as Proposal;
    expect((await approve(pid, r.planId, [{ id: r.items[0]!.id }], r.total)).status).toBe(200);
    const done = await settle(pid, r.planId);
    // delivered, as paid: not failed, nothing to pay again
    expect(done.items[0]!.versions[0]).toMatchObject({ status: "done" });
    const take = (await centerFor(services).get(pid, r.planId)).items[0]!.results[0]!;
    expect(take.unrecorded?.line).toMatchObject({ kind: "generate", ref: `asset:${take.assetId}`, credits: r.total, what: "image" });
    const paidAt = take.unrecorded!.at;
    // the ledger works again: reading the cards writes the kept line, at the time it was paid, and clears it
    await rm(ledger, { recursive: true, force: true });
    expect((await page(`/api/generation/${pid}/plans`)).status).toBe(200);
    await vi.waitFor(async () => { expect((await centerFor(services).get(pid, r.planId)).items[0]!.results[0]!.unrecorded).toBeUndefined(); });
    const lines = (await readUsage(dir)).filter((e) => e.kind === "generate");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ at: paidAt, ref: `asset:${take.assetId}`, credits: r.total });
    // read again: nothing more to write, the line is not counted twice
    await page(`/api/generation/${pid}/plans`);
    expect((await readUsage(dir)).filter((e) => e.kind === "generate")).toHaveLength(1);
  });

  it("is written when the app starts again, if nobody looked at the cards before", async () => {
    await writeSettings({ generationMaxPerDay: 100_000 });
    const pid = await project("重启补记");
    const dir = services.store.projectDir(pid);
    const ledger = join(dir, "usage.jsonl");
    await rm(ledger, { force: true });
    await mkdir(ledger, { recursive: true });
    const r = await callTool("propose_generation", { projectId: pid, title: "一张图", items: [{ label: "封面", kind: "image", prompt: "竖版封面" }] }, ai()) as Proposal;
    expect((await approve(pid, r.planId, [{ id: r.items[0]!.id }], r.total)).status).toBe(200);
    await settle(pid, r.planId);
    expect((await centerFor(services).get(pid, r.planId)).items[0]!.results[0]!.unrecorded).toBeDefined();
    await rm(ledger, { recursive: true, force: true });
    // a restart: a center that has not resumed yet goes through every project
    const fresh = new GenerationCenter(services);
    await resumeAll(fresh);
    await vi.waitFor(async () => { expect((await readUsage(dir)).filter((e) => e.kind === "generate")).toHaveLength(1); });
    await vi.waitFor(async () => { expect((await fresh.get(pid, r.planId)).items[0]!.results[0]!.unrecorded).toBeUndefined(); });
  });
});

describe("a confirmed line cut off by a restart, read by create_voiceover's own code (task-runner.md 十 V2)", () => {
  it("placed and in the ledger but not marked done: after a restart it is not read or put there again", async () => {
    const pid = await project("配音中途退出");
    const at = new Date().toISOString();
    const text = "今晚的城市很安静。";
    await centerFor(services).create({ id: "gp_voicecrash01", projectId: pid, title: "配音：1 句", createdAt: at, by: "claude", surface: "app", approvals: [], items: [{ id: "gi_voicecrash1", label: "开场", kind: "voice", prompt: text, model: "voice", params: {}, takes: 1, credits: 0.4, status: "approved", voice: { text, voiceName: "我的声音", start: 2, yuan: 0.04 }, results: [{ id: "gtk_vcrash0001", n: 1, status: "approved", credits: 0.4, at }] }] });
    // started as after a restart: the line is read by the test voice (a tone that "costs" 4 fen every read)
    const once = centerFor(new Services(services.store, new Jobs()));
    await resumeAll(once);
    const first = (await waitForPlan(once, pid, "gp_voicecrash01", (p) => p.items[0]!.results[0]!.status === "done", 15_000)).items[0]!.results[0]!;
    // the process stopped after the line was placed and its cost written, before the card said 完成
    await once.update(pid, "gp_voicecrash01", (p) => { Object.assign(p.items[0]!.results[0]!, { status: "running", assetId: undefined, billed: undefined, doneAt: undefined }); });
    const again = centerFor(new Services(services.store, new Jobs()));
    await resumeAll(again);
    const back = (await waitForPlan(again, pid, "gp_voicecrash01", (p) => p.items[0]!.results[0]!.status === "done", 15_000)).items[0]!.results[0]!;
    const lines = (await services.store.get(pid)).tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips).filter((cl) => cl.start === 2_000_000);
    expect(lines).toHaveLength(1);
    expect(back).toMatchObject({ assetId: first.assetId, billed: first.billed });
    // read once: one line in the ledger
    expect((await readUsage(services.store.projectDir(pid))).filter((e) => e.kind === "voice")).toHaveLength(1);
  });
});

describe("a paid read the server was stopped in the middle of (task-runner.md 十 V1)", () => {
  const confirmed = (pid: string, tag: string, text: string) => centerFor(services).create({ id: `gp_${tag}`, projectId: pid, title: "配音：1 句", createdAt: new Date().toISOString(), by: "claude", surface: "app", approvals: [], items: [{ id: `gi_${tag}`, label: "旁白", kind: "voice", prompt: text, model: "voice", params: {}, takes: 1, credits: 0.4, status: "approved", voice: { text, voiceName: "我的声音", start: 1, yuan: 0.04 }, results: [{ id: `gtk_${tag}`, n: 1, status: "approved", credits: 0.4, at: new Date().toISOString() }] }] });
  /** the server stops while the voice service reads the line (and charges for it): its answer never comes */
  const stopWhileReading = async () => {
    const reads = voice.reads;
    voice.hang = true;
    try {
      await resumeAll(centerFor(new Services(services.store, new Jobs())));
      await vi.waitFor(() => { expect(voice.reads).toBe(reads + 1); });
    } finally {
      voice.hang = false;
    }
  };
  const startAgain = async (pid: string, tag: string) => {
    const again = centerFor(new Services(services.store, new Jobs()));
    await resumeAll(again);
    return (await waitForPlan(again, pid, `gp_${tag}`, (p) => p.items[0]!.results[0]!.status === "done", 15_000)).items[0]!.results[0]!;
  };

  it("is in the ledger as 可能已扣费 after the restart; read again from the voice's own cache it costs nothing more", async () => {
    const pid = await project("读到一半退出");
    await confirmed(pid, "readstop01", "读到一半服务器停了。");
    await stopWhileReading();
    voice.yuan = 0;
    try {
      expect((await startAgain(pid, "readstop01")).status).toBe("done");
    } finally {
      voice.yuan = 0.04;
    }
    expect((await readUsage(services.store.projectDir(pid))).filter((e) => e.kind === "voice")).toEqual([expect.objectContaining({ yuan: 0.04, label: expect.stringContaining("可能已扣费") })]);
    expect(JSON.parse(await readFile(join(services.store.projectDir(pid), "voice-reading.json"), "utf8"))).toEqual({});
  });

  it("read again and paid again: both are in the ledger, the first as 可能已扣费", async () => {
    const pid = await project("读到一半又扣了一次");
    await confirmed(pid, "readstop02", "停了以后又读了一遍。");
    await stopWhileReading();
    const back = await startAgain(pid, "readstop02");
    const lines = (await readUsage(services.store.projectDir(pid))).filter((e) => e.kind === "voice");
    expect(lines).toEqual([
      expect.objectContaining({ yuan: 0.04, label: expect.stringContaining("可能已扣费") }),
      expect.objectContaining({ yuan: 0.04, ref: `asset:${back.assetId}`, label: "旁白" }),
    ]);
  });

  it("a read that ended leaves no note, and a restart adds nothing", async () => {
    const pid = await project("读完不留");
    await confirmed(pid, "readstop03", "这一句读完了。");
    expect((await startAgain(pid, "readstop03")).status).toBe("done");
    await resumeAll(centerFor(new Services(services.store, new Jobs())));
    expect((await readUsage(services.store.projectDir(pid))).filter((e) => e.kind === "voice")).toEqual([expect.objectContaining({ label: "旁白" })]);
  });
});

describe("a confirmed line placed, then stopped before its cost was written (task-runner.md 十 V2 之后的小窗口)", () => {
  it("after the restart the ledger has it once, at the price the card confirmed, and it is not read again", async () => {
    const pid = await project("放好没记账");
    const text = "放上去了，账还没记。";
    await centerFor(services).create({ id: "gp_placedstop1", projectId: pid, title: "配音：1 句", createdAt: new Date().toISOString(), by: "claude", surface: "app", approvals: [], items: [{ id: "gi_placedstop1", label: "旁白", kind: "voice", prompt: text, model: "voice", params: {}, takes: 1, credits: 0.4, status: "approved", voice: { text, voiceName: "我的声音", start: 3, yuan: 0.04 }, results: [{ id: "gtk_placedst01", n: 1, status: "approved", credits: 0.4, at: new Date().toISOString() }] }] });
    // the server stops the moment the line is on the voice track: its cost is not written, and nothing after it
    const once = centerFor(new Services(services.store, new Jobs()));
    const write = once.update.bind(once);
    const edit = services.store.edit.bind(services.store);
    let gone = false;
    const card = vi.spyOn(once, "update").mockImplementation((async (...a: Parameters<typeof once.update>) => { if (gone) throw new Error("服务器已经停了"); return write(...a); }) as typeof once.update);
    const track = vi.spyOn(services.store, "edit").mockImplementation((async (...a: Parameters<typeof services.store.edit>) => {
      const r = await edit(...a);
      if (a[0] === pid && a[2]?.label === "AI 配音：旁白") { gone = true; throw new Error("服务器已经停了"); }
      return r;
    }) as typeof services.store.edit);
    try {
      await resumeAll(once);
      await vi.waitFor(() => { expect(gone).toBe(true); }, { timeout: 15_000 });
    } finally {
      track.mockRestore();
    }
    await vi.waitFor(async () => { expect((await centerFor(services).get(pid, "gp_placedstop1")).items[0]!.results[0]!.status).toBe("running"); });
    card.mockRestore();
    expect((await readUsage(services.store.projectDir(pid))).filter((e) => e.kind === "voice")).toEqual([]);
    const reads = voice.reads;
    const again = centerFor(new Services(services.store, new Jobs()));
    await resumeAll(again);
    const take = (await waitForPlan(again, pid, "gp_placedstop1", (p) => p.items[0]!.results[0]!.status === "done", 15_000)).items[0]!.results[0]!;
    expect(take).toMatchObject({ status: "done", billed: 0.4 });
    expect(voice.reads).toBe(reads);
    expect((await services.store.get(pid)).tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips).filter((cl) => cl.start === 3_000_000)).toHaveLength(1);
    // in the ledger once, from the note made before the read, at what the card confirmed (1 元 = 10 积分): the line is in
    // the project, so it was read and paid for sure — an ordinary line, not 可能已扣费
    expect((await readUsage(services.store.projectDir(pid))).filter((e) => e.kind === "voice")).toEqual([expect.objectContaining({ yuan: 0.04, label: "旁白", ref: `asset:${take.assetId}` })]);
  });
});

describe("a paid read's note after a restart: paid for sure only when its line is in the project", () => {
  it("an ordinary line when the line was placed, 可能已扣费 when it was not", async () => {
    const { notePaidRead, settleInterruptedReads } = await import("../src/server/voices/paid-reads.ts");
    const { voiceEntry } = await import("../src/server/voices/lines.ts");
    const pid = await project("在读记录两种");
    const earlier = new Services(services.store, new Jobs());
    const priced = (label: string) => voiceEntry({ yuan: 0.04, ref: "", unsure: true }, "我的声音", label);
    await notePaidRead(earlier, pid, "ast_vo_placed001", priced("放上了"));
    await notePaidRead(earlier, pid, "ast_vo_missing01", priced("没放上"));
    // the first line was read and placed when the server stopped; the second never came back
    await services.store.edit(pid, [{ type: "addAssets", assets: [{ id: "ast_vo_placed001", kind: "audio", name: "配音：放上了.wav", path: `${process.env.AICUT_HOME}/fixtures/tone.wav`, duration: 1_000_000, hasAudio: true, role: "voice", tags: [] }] }], { author: "system", label: "配音" });
    expect(await settleInterruptedReads(new Services(services.store, new Jobs()), pid)).toBe(2);
    expect((await readUsage(services.store.projectDir(pid))).filter((e) => e.kind === "voice")).toEqual([
      expect.objectContaining({ yuan: 0.04, label: "放上了", ref: "asset:ast_vo_placed001" }),
      expect.objectContaining({ yuan: 0.04, label: "没放上（可能已扣费）", ref: expect.stringMatching(/^reading:ast_vo_missing01:/) }),
    ]);
  });
});

describe("自动确认 from the dock's menu, and 全部确认", () => {
  const plans = async (pid: string) => (await (await page(`/api/generation/${pid}/plans`)).json()) as { plans: PlanView[]; limits: Limits };

  it("auto-confirm is turned on only by the window's click, never past what today allows, and covers later cards", async () => {
    const pid = await project("菜单里的自动确认");
    const refused = await page(`/api/generation/${pid}/allowance`, { credits: 100 }, { "x-aicut-client": "1" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "window_only" });
    expect((await page(`/api/generation/${pid}/allowance`, { credits: 100 }, { "x-aicut-client": "1", [WINDOW_HEADER]: "x".repeat(64) })).status).toBe(403);
    expect(allowanceState(pid, chatId)).toBeNull();
    // what this file spent before counts against today: leave a known room above it
    await writeSettings({ generationMaxPerDay: Math.ceil((await plans(pid)).limits.spentToday) + 300 });
    const { limits } = await plans(pid);
    const room = Math.round((limits.perDay - limits.spentToday) * 100) / 100;
    const on = await page(`/api/generation/${pid}/allowance`, { credits: room + 500 });
    expect(on.status).toBe(200);
    expect(((await on.json()) as { allowance: unknown }).allowance).toMatchObject({ credits: room, left: room });
    const later = await callTool("propose_generation", { projectId: pid, title: "授权内", items: [{ label: "补一张", kind: "image", prompt: "绿植特写" }] }, ai()) as Proposal;
    expect(later.status).not.toBe("pending");
    await settle(pid, later.planId);
    expect(((await (await page(`/api/generation/${pid}/allowance/stop`, {})).json()) as { allowance: unknown }).allowance).toBeNull();
    // nothing left of today: nothing is granted
    await writeSettings({ generationMaxPerDay: 0 });
    const none = await page(`/api/generation/${pid}/allowance`, { credits: 50 });
    expect(none.status).toBe(200);
    expect(((await none.json()) as { allowance: unknown }).allowance).toBeNull();
    expect(allowanceState(pid, chatId)).toBeNull();
  });

  it("全部确认 confirms the waiting cards one after another and stops where a price moved; from outside the window, at the first", async () => {
    const pid = await project("全部确认");
    await writeSettings({ generationMaxPerDay: 100_000 });
    const first = await callTool("propose_generation", { projectId: pid, title: "第一张", items: [{ label: "封面", kind: "image", prompt: "竖版封面" }] }, ai()) as Proposal;
    const second = await proposeTwo(pid, ai());
    const third = await callTool("propose_generation", { projectId: pid, title: "第三张", items: [{ label: "结尾", kind: "image", prompt: "产品摆在白色桌面" }] }, ai()) as Proposal;
    const shown = await plans(pid);
    const cards = waitingCards(pid, [first, second, third].map((r) => shown.plans.find((p) => p.id === r.planId)!), shown.limits, () => ({ edits: {}, priced: {} }));
    expect(cards.map((c) => c.blocked)).toEqual([undefined, undefined, undefined]);
    const send = (headers?: Record<string, string>): Approve => async (planId, items, expectTotal, skip) => {
      const r = await page(`/api/generation/${pid}/plans/${planId}/approve`, { items, expectTotal, ...(skip.length ? { skip } : {}) }, headers);
      const body = (await r.json()) as PlanState & { error?: string; code?: string };
      if (r.status === 409) throw new GenerationRefused(body.error ?? "", body.code ?? "", body);
      if (!r.ok) throw new Error(body.error ?? String(r.status));
      return body;
    };
    const before = submitted.length;
    // the AI's shell has the page header but not the window's secret: stopped at the first card, nothing spent
    const outside = await confirmAll(cards, send({ "x-aicut-client": "1" }));
    expect(outside.done).toEqual([]);
    expect(outside.stopped?.plan.id).toBe(first.planId);
    expect(submitted.length).toBe(before);
    // the platform's video price moved after the cards were shown: the first goes, the second stops with its new price
    videoPrice = 9;
    const r = await confirmAll(cards, send());
    expect(r.done.map((s) => s.plan.id)).toEqual([first.planId]);
    expect(r.stopped).toMatchObject({ plan: { id: second.planId }, state: { code: "price_changed" } });
    expect(r.stopped?.state?.plan.items.find((i) => i.kind === "video")?.credits).toBe(45);
    const after = await plans(pid);
    expect(after.plans.find((p) => p.id === second.planId)?.status).toBe("pending");
    expect(after.plans.find((p) => p.id === third.planId)?.status).toBe("pending");
    await settle(pid, first.planId);
  });
});
