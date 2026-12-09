import { vi } from "vitest";
// app data in a temp dir of its own, a platform key from the environment, fast polling (set before any module reads them)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-extend-test-${process.pid}`;
  process.env.AICUT_PLATFORM_KEY = "fcwj_test_0123456789abcdef";
  process.env.AICUT_POLL_MS = "20";
});
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extendSeconds, fileReach, MIN_PAST, pastFile, slowFill } from "../src/core/generate/extend.ts";
import type { GenPlan } from "../src/core/generate/plan.ts";
import { clipEnd, type Clip, type Project, type Track } from "../src/core/model.ts";
import { createApp } from "../src/server/app.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { centerFor } from "../src/server/generate/center.ts";
import { firstFrame, framePath } from "../src/server/generate/client.ts";
import { FFMPEG } from "../src/server/media.ts";
import { registerPlatformRoutes } from "../src/server/platform.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool, type ToolContext } from "../src/server/tools.ts";
import { setWindowSecret, WINDOW_HEADER } from "../src/server/window-gate.ts";
import { waitForPlan } from "./generate-wait.ts";

vi.setConfig({ testTimeout: 30_000 });

const S = 1e6;
const clip = (over: Partial<Clip> = {}): Clip => ({ id: "c1", start: 3 * S, duration: 3 * S, assetId: "a1", in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, ...over });
const track = (...clips: Clip[]): Track => ({ id: "t1", kind: "overlay", name: "画中画", muted: false, hidden: false, locked: false, clips });

describe("lengthening a clip past the end of its file", () => {
  it("knows how far the file reaches at the clip's speed", () => {
    expect(fileReach(clip(), 3 * S)).toEqual({ start: 3 * S, end: 6 * S });
    // one second in: the file starts a second earlier and has four seconds left
    expect(fileReach(clip({ in: 1 * S, duration: 2 * S }), 5 * S)).toEqual({ start: 2 * S, end: 7 * S });
    expect(fileReach(clip({ speed: 2, duration: 1.5 * S }), 3 * S)).toEqual({ start: 3 * S, end: 4.5 * S });
  });

  it("measures a drag past the end, up to the next clip on the track", () => {
    const c = clip();
    expect(pastFile(track(c), c, 3 * S, "end", 5.5 * S)).toBeNull();
    expect(pastFile(track(c), c, 3 * S, "end", 8 * S)).toEqual({ side: "end", reach: 6 * S, extra: 2 * S });
    expect(pastFile(track(c, clip({ id: "c2", start: 7 * S })), c, 3 * S, "end", 9 * S)).toEqual({ side: "end", reach: 6 * S, extra: 1 * S });
    // the next clip starts where the file ends: past it, but no room
    expect(pastFile(track(c, clip({ id: "c2", start: 6 * S })), c, 3 * S, "end", 9 * S)).toEqual({ side: "end", reach: 6 * S, extra: 0 });
  });

  it("measures a drag past the start, down to the previous clip and zero", () => {
    const c = clip({ in: 1 * S, duration: 2 * S });
    expect(pastFile(track(c), c, 5 * S, "start", 2.5 * S)).toBeNull();
    expect(pastFile(track(c), c, 5 * S, "start", 0.5 * S)).toEqual({ side: "start", reach: 2 * S, extra: 1.5 * S });
    expect(pastFile(track(clip({ id: "c0", start: 0, duration: 1.5 * S }), c), c, 5 * S, "start", 0)).toEqual({ side: "start", reach: 2 * S, extra: 0.5 * S });
  });

  it("slows the clip down to fill the gap, not slower than half speed", () => {
    const c = clip();
    const end = slowFill(c, 3 * S, { side: "end", reach: 6 * S, extra: 2 * S });
    expect(end).toMatchObject({ ok: true, start: 3 * S, duration: 5 * S, in: 0 });
    expect(end.speed).toBeCloseTo(0.6, 5);
    // the file still covers the clip exactly (what the edit checks)
    expect(Math.round(end.duration * end.speed)).toBe(3 * S);
    expect(slowFill(c, 3 * S, { side: "end", reach: 6 * S, extra: 4 * S })).toMatchObject({ ok: false });
    // before it: the clip ends where it did and starts earlier, from the file's first frame
    const start = slowFill(clip({ in: 1 * S, duration: 2 * S }), 5 * S, { side: "start", reach: 2 * S, extra: 1 * S });
    expect(start).toMatchObject({ ok: true, start: 1 * S, duration: 4 * S, in: 0 });
    expect(start.speed).toBeCloseTo(0.75, 5);
  });

  it("asks the model for whole seconds that cover the gap", () => {
    expect(extendSeconds(2 * S)).toBe(2);
    expect(extendSeconds(2 * S + 500)).toBe(2);
    expect(extendSeconds(2.04 * S)).toBe(3);
    expect(extendSeconds(0.3 * S)).toBe(1);
    expect(MIN_PAST).toBeGreaterThan(0);
  });
});

// ---------- a stand-in 平台: two video models, a two-second clip for every task ----------

const param = (name: string, values: unknown[], def: unknown) => ({ name, values, default: def });
const MODELS = [
  { key: "wan3.0", kind: "video", display_name: "万相 3.0", modes: ["text", "image"], per_second: { "480p": 3.5, "720p": 7 },
    params: [param("resolution", ["480p", "720p"], "720p"), param("duration", Array.from({ length: 29 }, (_, i) => i + 2), 5), param("aspect_ratio", ["adaptive", "16:9", "9:16"], "adaptive"), param("audio", [true, false], true)] },
  { key: "seedance-2.5", kind: "video", display_name: "Seedance 2.5", modes: ["text", "image"], per_second: { "480p": 15, "720p": 30 },
    params: [param("resolution", ["480p", "720p"], "720p"), param("duration", Array.from({ length: 27 }, (_, i) => i + 4), 5), param("aspect_ratio", ["adaptive", "16:9", "9:16"], "adaptive"), param("audio", [true, false], true)] },
];
let server: Server;
let base = "";
let MP4: Buffer;
const submitted: Array<Record<string, unknown>> = [];
const polls = new Map<string, number>();

function platform(req: IncomingMessage, res: ServerResponse, raw: string) {
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  const url = req.url ?? "";
  if (url.startsWith("/files/")) { res.setHeader("content-type", "video/mp4"); res.end(MP4); return; }
  res.setHeader("content-type", "application/json");
  const send = (x: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(x)); };
  if (url === "/v1/models") return send({ choice: true, defaults: { video: "seedance-2.5" }, models: MODELS, data: [{ id: "video", kind: "video", label: "视频" }] });
  if (url === "/v1/videos/estimate") {
    const m = MODELS.find((x) => x.key === body.model) ?? MODELS[1]!;
    return send({ model: body.model, credits: (m.per_second as Record<string, number>)[String(body.resolution ?? "720p")]! * Number(body.duration ?? 5) });
  }
  if (url === "/v1/videos/generations") {
    submitted.push(body);
    return send({ id: `vt_${submitted.length}`, status: "queued" });
  }
  const m = /^\/v1\/videos\/generations\/([\w-]+)$/.exec(url);
  if (m) {
    const n = (polls.get(m[1]!) ?? 0) + 1;
    polls.set(m[1]!, n);
    return n < 2 ? send({ id: m[1], status: "running", progress: 40 }) : send({ id: m[1], status: "succeeded", videos: [{ url: `${base}/files/${m[1]}.mp4` }], billing: { credits: 14, balance: 500, model: "fake" } });
  }
  send({ code: "not_found" }, 404);
}

let services: Services;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  const media = join(DATA_ROOT, "fixtures");
  await mkdir(media, { recursive: true });
  // two seconds with a running counter: the last frame is not the first
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=10", "-t", "2", "-c:v", "mpeg4", "-q:v", "5", join(media, "clip.mp4")]);
  MP4 = await readFile(join(media, "clip.mp4"));
  server = createServer((req, res) => { let raw = ""; req.on("data", (c) => { raw += c; }); req.on("end", () => platform(req, res, raw)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await writeSettings({ platformUrl: base, generationMaxPerCall: 200, generationMaxPerDay: 600 });
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = createApp(services, (a) => registerPlatformRoutes(a, services));
  setWindowSecret(WINDOW);
});

afterAll(async () => {
  server.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

const ai = (): ToolContext => ({ author: "claude", services, surface: "app", turnId: `turn_${Math.random().toString(36).slice(2, 8)}` });
/** the app window's secret: only its editor pages may confirm (src/server/window-gate.ts) */
const WINDOW = "w".repeat(64);
const page = (path: string, body: unknown, window = true) =>
  app.request(path, { method: "POST", headers: { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1", ...(window ? { [WINDOW_HEADER]: WINDOW } : {}) }, body: JSON.stringify(body) });
const approve = (pid: string, plan: Pick<GenPlan, "id" | "items">) =>
  page(`/api/generation/${pid}/plans/${plan.id}/approve`, { items: plan.items.map((i) => ({ id: i.id, credits: i.credits })), expectTotal: plan.items.reduce((s, i) => s + (i.credits ?? 0), 0) });
const done = (pid: string, planId: string) =>
  waitForPlan(centerFor(services), pid, planId, (p) => p.items.every((i) => i.results.length > 0 && i.results.every((t) => t.status === "done" || t.status === "failed")), 15_000);
const clips = (p: Project) => p.tracks.flatMap((t) => t.clips.map((c) => ({ track: t, clip: c })));

/** A project with footage and one generated video placed over it at 1 s (two seconds, the whole file). */
async function withGenerated(name: string): Promise<{ pid: string; made: { track: Track; clip: Clip } }> {
  const { projectId: pid } = await callTool("create_project", { name, aspect: "9:16", media: [join(DATA_ROOT, "fixtures", "clip.mp4")] }, { author: "user", services }) as { projectId: string };
  const proposal = await callTool("propose_generation", { projectId: pid, title: "空镜", items: [{ label: "00:01 城市夜景", kind: "video", prompt: "夜晚的城市高楼，窗口亮着，镜头慢慢推近", model: "wan3.0", duration: 2, at: 1 }] }, ai()) as { planId: string };
  const plan = await centerFor(services).get(pid, proposal.planId);
  expect((await approve(pid, plan)).status).toBe(200);
  await done(pid, plan.id);
  const p = await services.store.get(pid);
  const made = clips(p).find(({ track: t }) => t.kind === "overlay")!;
  return { pid, made };
}

describe("AI 接着生成: a card for the seconds past the end of a clip", () => {
  it("prices it from the clip's own recipe and saves nothing", async () => {
    const { pid, made } = await withGenerated("续写报价");
    const before = (await centerFor(services).list(pid)).length;
    const r = await page(`/api/generation/${pid}/extend/price`, { clipId: made.clip.id, seconds: 1.5 });
    expect(r.status).toBe(200);
    const quote = await r.json() as { model: string; seconds: number; credits: number };
    expect(quote).toMatchObject({ model: "wan3.0", seconds: 2 });
    expect(quote.credits).toBeGreaterThan(0);
    expect((await centerFor(services).list(pid)).length).toBe(before);
  });

  it("makes a card waiting for the user: the clip's last frame first, its prompt and model, placed right after it", async () => {
    const { pid, made } = await withGenerated("续写");
    const r = await page(`/api/generation/${pid}/extend`, { clipId: made.clip.id, seconds: 1.5 });
    expect(r.status).toBe(200);
    const { plan } = await r.json() as { plan: GenPlan & { status: string } };
    const item = plan.items[0]!;
    expect(plan).toMatchObject({ title: "往后接 1.5 秒：城市夜景", status: "pending", by: "user" });
    expect(item).toMatchObject({ label: "城市夜景（续）", kind: "video", model: "wan3.0", status: "pending", params: { duration: 2 }, at: 3, after: { clipId: made.clip.id, of: "城市夜景", length: 1_500_000 } });
    expect(item.prompt).toMatch(/^从这一帧接着往下拍/);
    expect(item.prompt).toContain("夜晚的城市高楼");
    // the picture it starts from is where the clip ends, not where its file starts
    const p = await services.store.get(pid);
    const asset = p.assets.find((a) => a.id === made.clip.assetId)!;
    const last = await readFile(framePath(pid, item.first!.file)!);
    const first = await readFile(framePath(pid, (await firstFrame(pid, asset)).file)!);
    expect(last.equals(first)).toBe(false);
    // nothing is spent until the user confirms it
    expect(submitted.filter((b) => String(b.prompt).startsWith("从这一帧"))).toHaveLength(0);

    expect((await approve(pid, plan)).status).toBe(200);
    await done(pid, plan.id);
    expect(submitted.at(-1)).toMatchObject({ model: "wan3.0", duration: 2 });
    expect(String(submitted.at(-1)!.first_frame)).toMatch(/^data:image\/jpeg;base64,/);
    const after = await services.store.get(pid);
    const next = clips(after).find(({ clip: c }) => c.start === clipEnd(made.clip) && c.id !== made.clip.id)!;
    expect(next.track.id).toBe(made.track.id);
    expect(next.clip).toMatchObject({ duration: 1_500_000, in: 0, volume: made.clip.volume, fit: made.clip.fit });
    expect(after.assets.find((a) => a.id === next.clip.assetId)!.tags).toContain("ai-generated");
    const history = await services.store.history(pid);
    expect(history.undo[0]?.label).toBe("接上「城市夜景」1.5 秒");
    // continuing the continuation keeps the shot's name
    const again = await (await page(`/api/generation/${pid}/extend`, { clipId: next.clip.id, seconds: 1 })).json() as { plan: GenPlan };
    expect(again.plan).toMatchObject({ title: "往后接 1 秒：城市夜景", items: [{ label: "城市夜景（续）" }] });
  });

  it("goes over the edit when the place after the clip was taken meanwhile", async () => {
    const { pid, made } = await withGenerated("续写被占");
    const { plan } = await (await page(`/api/generation/${pid}/extend`, { clipId: made.clip.id, seconds: 1 })).json() as { plan: GenPlan };
    const footage = (await services.store.get(pid)).assets.find((a) => a.id !== made.clip.assetId && a.kind === "video")!;
    await services.store.edit(pid, [{ type: "addClip", trackId: made.track.id, clip: { assetId: footage.id, start: clipEnd(made.clip), duration: 500_000 } }], { author: "user", label: "占位" });
    await approve(pid, plan);
    const finished = await done(pid, plan.id);
    expect(finished.items[0]!.after).toMatchObject({ moved: "原片段后面被占了" });
    const after = await services.store.get(pid);
    const asset = finished.items[0]!.results[0]!.assetId;
    const placed = clips(after).find(({ clip: c }) => c.assetId === asset)!;
    expect(placed.track.id).not.toBe(made.track.id);
    // still as long as was asked for, not the whole file
    expect(placed.clip).toMatchObject({ start: clipEnd(made.clip), duration: 1_000_000 });
  });

  it("continues the user's own footage with a plain prompt and the recommended model", async () => {
    const { pid } = await withGenerated("自己的素材");
    const own = clips(await services.store.get(pid)).find(({ track: t }) => t.kind === "video")!;
    const quote = await (await page(`/api/generation/${pid}/extend/price`, { clipId: own.clip.id, seconds: 1.5 })).json() as { model: string; seconds: number };
    // Seedance makes four seconds at least: the rest stays in the file
    expect(quote).toMatchObject({ model: "seedance-2.5", seconds: 4 });
    const { plan } = await (await page(`/api/generation/${pid}/extend`, { clipId: own.clip.id, seconds: 1.5 })).json() as { plan: GenPlan };
    expect(plan.items[0]!.prompt).toBe("从这一帧接着往下拍，动作自然延续，人物、场景、光线、色调和镜头运动保持一致，不要切换镜头");
  });

  it("makes the card from any page, but confirms it only from the app window", async () => {
    const { pid, made } = await withGenerated("续写窗口");
    const r = await page(`/api/generation/${pid}/extend`, { clipId: made.clip.id, seconds: 1 }, false);
    expect(r.status).toBe(200);
    const { plan } = await r.json() as { plan: GenPlan };
    const refused = await page(`/api/generation/${pid}/plans/${plan.id}/approve`, { items: plan.items.map((i) => ({ id: i.id, credits: i.credits })), expectTotal: plan.items[0]!.credits }, false);
    expect(refused.status).toBe(403);
    expect((await centerFor(services).get(pid, plan.id)).items[0]!.status).toBe("pending");
  });

  it("refuses a clip it cannot continue", async () => {
    const { pid, made } = await withGenerated("续写不了");
    const r = await page(`/api/generation/${pid}/extend`, { clipId: "clp_nope", seconds: 1 });
    expect(r.status).toBe(400);
    expect((await r.json() as { error: string }).error).toContain("找不到这个片段");
    expect((await page(`/api/generation/${pid}/extend`, { clipId: "clp_nope", seconds: 0 })).status).toBe(400);
    // the clip starts at 1 s: it cannot move a second and a half earlier
    const tooFar = await page(`/api/generation/${pid}/extend`, { clipId: made.clip.id, seconds: 1.5, side: "start" });
    expect(tooFar.status).toBe(400);
    expect((await tooFar.json() as { error: string }).error).toContain("前面没有这么多空位");
  });

  it("before the start: moves the whole clip earlier and continues it after its end", async () => {
    const { pid, made } = await withGenerated("往前延长");
    const r = await page(`/api/generation/${pid}/extend`, { clipId: made.clip.id, seconds: 1, side: "start" });
    expect(r.status).toBe(200);
    const { plan } = await r.json() as { plan: GenPlan };
    const item = plan.items[0]!;
    expect(plan.title).toBe("往前挪 1 秒，后面接着生成：城市夜景");
    expect(item).toMatchObject({ after: { clipId: made.clip.id, of: "城市夜景", length: 1_000_000, shift: 1_000_000 } });
    expect(item.at).toBeUndefined();
    // nothing moves before the user confirms
    expect(clips(await services.store.get(pid)).find(({ clip: c }) => c.id === made.clip.id)!.clip.start).toBe(made.clip.start);
    await approve(pid, plan);
    await done(pid, plan.id);
    const after = await services.store.get(pid);
    const moved = clips(after).find(({ clip: c }) => c.id === made.clip.id)!.clip;
    expect(moved.start).toBe(made.clip.start - 1_000_000);
    const next = clips(after).find(({ clip: c }) => c.id !== made.clip.id && c.start === clipEnd(moved))!;
    expect(next.track.id).toBe(made.track.id);
    // the two together end where the clip ended before
    expect(next.clip.duration).toBe(1_000_000);
    expect(clipEnd(next.clip)).toBe(clipEnd(made.clip));
    expect((await services.store.history(pid)).undo[0]?.label).toBe("往前挪「城市夜景」1 秒，后面接上");
  });

  it("before the start: leaves the clip where it is when the place before it was taken meanwhile", async () => {
    const { pid, made } = await withGenerated("往前被占");
    const { plan } = await (await page(`/api/generation/${pid}/extend`, { clipId: made.clip.id, seconds: 1, side: "start" })).json() as { plan: GenPlan };
    const footage = (await services.store.get(pid)).assets.find((a) => a.id !== made.clip.assetId && a.kind === "video")!;
    await services.store.edit(pid, [{ type: "addClip", trackId: made.track.id, clip: { assetId: footage.id, start: made.clip.start - 500_000, duration: 500_000 } }], { author: "user", label: "占位" });
    await approve(pid, plan);
    const finished = await done(pid, plan.id);
    expect(finished.items[0]!.after).toMatchObject({ moved: "原片段前面被占了" });
    const after = await services.store.get(pid);
    expect(clips(after).find(({ clip: c }) => c.id === made.clip.id)!.clip.start).toBe(made.clip.start);
    // the version is in the media, on no track
    expect(clips(after).some(({ clip: c }) => c.assetId === finished.items[0]!.results[0]!.assetId)).toBe(false);
  });
});
