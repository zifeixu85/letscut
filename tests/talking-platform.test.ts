import { vi } from "vitest";
// app data in a temp dir, a platform key from the environment, fast polling (set before any module reads them)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-talking-test-${process.pid}`;
  process.env.AICUT_PLATFORM_KEY = "fcwj_test_0123456789abcdef";
  process.env.AICUT_POLL_MS = "20";
});
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PRODUCT } from "../src/core/product.ts";
import { US, type Asset } from "../src/core/model.ts";
import { CACHE_DIR, DATA_ROOT } from "../src/server/config.ts";
import { GENERATED, spentToday } from "../src/server/generate/client.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { readUsage, usageSummary } from "../src/server/usage.ts";
import { forgetTalkModels, talkingModels, wavSeconds } from "../src/server/visuals/talking-platform.ts";
import { makeTalking, talkEstimate } from "../src/server/visuals/talking.ts";

vi.setConfig({ testTimeout: 30_000 });

// 照片说话 through 平台 (接入协议 4.4f): a fake platform on this Mac answers like the real one.
const WAN = { key: "wan2.2-s2v", kind: "talking", display_name: "万相数字人 2.2", vendor: "阿里云", per_second: { "480P": 7, "720P": 12 }, params: [{ name: "resolution", values: ["480P", "720P"], default: "480P" }], max_audio_seconds: 19.9, audio_formats: ["wav", "mp3"], cross_border: false, consent_required: true };
const HEYGEN = { key: "heygen-avatar-iv", kind: "talking", display_name: "HeyGen Avatar IV", vendor: "HeyGen", per_second: { "720p": 5, "1080p": 5 }, params: [{ name: "resolution", values: ["720p", "1080p"], default: "720p" }], max_audio_seconds: 300, cross_border: true, consent_required: true };

let server: Server;
let base: string;
let MP4: Buffer;
let offered: unknown[] = [WAN, HEYGEN];
let failTask: string | null = null;
/** the first submission a failing task applies to (an earlier piece still succeeds) */
let failFrom = 1;
let unconfigured = false;
/** what the platform bills; null: the price it held when it took the task */
let billed: number | null = 42;
/** the platform takes the task but its answer never arrives */
let dropAnswer = false;
/** the platform refuses the submission */
let refuse: { status: number; code: string } | null = null;
/** the task never ends; called on every look at it */
let stuck: (() => void) | null = null;
let brokenFile = false;
const held = new Map<string, number>();
const byRef = new Map<string, string>();
const submitted: Array<Record<string, unknown>> = [];
const estimated: Array<Record<string, unknown>> = [];

function platform(req: IncomingMessage, res: ServerResponse, raw: string) {
  const send = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  const url = new URL(req.url ?? "/", base);
  if (req.headers.authorization !== "Bearer fcwj_test_0123456789abcdef" && !url.pathname.startsWith("/files/")) return send(401, { code: "unauthorized" });
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  const priceOf = (b: Record<string, unknown>, seconds: number) => {
    const m = [WAN, HEYGEN].find((x) => x.key === b.model)!;
    const r = String(b.resolution ?? m.params[0]!.default);
    return Math.round((m.per_second as Record<string, number>)[r]! * seconds * 100) / 100;
  };
  if (url.pathname === "/v1/models") return send(200, { choice: true, defaults: { talking: "wan2.2-s2v" }, models: [...offered, { key: "seedance-2.5", kind: "video" }], data: offered.length ? [{ id: "talking", kind: "talking", label: "照片说话" }] : [] });
  if (url.pathname === "/v1/talking/estimate") {
    if (unconfigured) { res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "1" }); return res.end(JSON.stringify({ code: "purpose_unconfigured", error: "AI 服务繁忙，请稍后再试" })); }
    estimated.push(body);
    return send(200, { model: body.model, resolution: body.resolution, seconds: body.seconds, credits: priceOf(body, Number(body.seconds)), per_second: 7, billing: "per_second", max_audio_seconds: 19.9, typical_seconds: 120, cross_border: body.model === HEYGEN.key });
  }
  if (url.pathname === "/v1/talking/generations" && req.method === "POST") {
    if (body.consent !== true) return send(400, { code: "consent_required", error: "缺少 consent" });
    const audio = Buffer.from(String(body.audio).replace(/^data:audio\/wav;base64,/, ""), "base64");
    const seconds = Math.round(wavSeconds(audio) * 100) / 100;
    const credits = priceOf(body, seconds);
    if (typeof body.max_credits === "number" && credits > body.max_credits) return send(409, { code: "over_budget", details: { credits, max_credits: body.max_credits } });
    if (refuse) return send(refuse.status, { code: refuse.code, error: "平台拒绝了" });
    // the same client_ref within a day is the same task, paid once
    const ref = String(body.client_ref);
    const known = byRef.get(ref);
    if (!known) submitted.push(body);
    const id = known ?? `tt_test${submitted.length}`;
    byRef.set(ref, id);
    held.set(id, credits);
    if (dropAnswer) return req.socket.destroy();
    return send(200, { id, object: "talking.generation", model: body.model, status: "running", seconds, held: credits });
  }
  const task = /^\/v1\/talking\/generations\/(tt_\w+)$/.exec(url.pathname);
  if (task) {
    if (stuck) { stuck(); return send(200, { id: task[1], status: "running" }); }
    if (failTask && submitted.length >= failFrom) return send(200, { id: task[1], status: "failed", error: failTask });
    return send(200, { id: task[1], status: "succeeded", videos: [{ url: `${base}/files/talk.mp4` }], billing: { credits: billed ?? held.get(task[1]!), purpose: "talking" } });
  }
  if (url.pathname === "/files/talk.mp4") {
    if (brokenFile) return send(500, { code: "storage_down" });
    res.writeHead(200, { "Content-Type": "video/mp4" });
    return res.end(MP4);
  }
  return send(404, { code: "not_found" });
}

let services: Services;
let speech: string;
let photo: string;

async function project(): Promise<string> {
  const p = await services.store.create("照片说话");
  const talk: Asset = {
    id: "a_talk", kind: "audio", name: "口播.wav", path: speech, duration: 40 * US, hasAudio: true, role: "footage", tags: [],
    words: [
      { start: 1 * US, end: 4 * US, text: "大家好，" }, { start: 4 * US, end: 8 * US, text: "今天讲三件事。" },
      { start: 12 * US, end: 20 * US, text: "第一件事是把流程固定下来，" }, { start: 20 * US, end: 27 * US, text: "第二件事是复盘，" },
      { start: 27 * US, end: 33 * US, text: "第三件事是把复盘写下来，" }, { start: 33 * US, end: 38 * US, text: "下次照着做。" },
    ],
  };
  const me: Asset = { id: "a_me", kind: "image", name: "me.png", path: photo, duration: 0, width: 640, height: 800, hasAudio: false, role: "footage", tags: [] };
  await services.store.edit(p.id, [{ type: "addAssets", assets: [talk, me] }, { type: "addClip", trackKind: "voice", clip: { id: "c_voice", assetId: "a_talk", start: 0, duration: 40 * US } }], { author: "user", label: "准备" });
  return p.id;
}

beforeAll(async () => {
  const media = join(DATA_ROOT, "fixtures");
  await mkdir(media, { recursive: true });
  speech = join(media, "speech.wav");
  photo = join(media, "me.png");
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=300:duration=40", speech]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x800", "-frames:v", "1", photo]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x400:rate=25", "-t", "3", "-c:v", "mpeg4", "-q:v", "5", join(media, "talk.mp4")]);
  MP4 = await readFile(join(media, "talk.mp4"));
  server = createServer((req, res) => { let raw = ""; req.on("data", (c) => { raw += c; }); req.on("end", () => platform(req, res, raw)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await writeSettings({ platformUrl: base, generationMaxPerCall: 200, generationMaxPerDay: 600 });
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
});

afterAll(async () => {
  server.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  offered = [WAN, HEYGEN];
  failTask = null;
  failFrom = 1;
  unconfigured = false;
  billed = 42;
  dropAnswer = false;
  refuse = null;
  stuck = null;
  brokenFile = false;
  held.clear();
  byRef.clear();
  submitted.length = 0;
  estimated.length = 0;
  forgetTalkModels();
  await writeSettings({ generationMaxPerCall: 200, generationMaxPerDay: 600 });
});

describe("talking photo on the platform", () => {
  it("lists only the talking models, with their limits and prices", async () => {
    const list = await talkingModels();
    expect(list.default).toBe("wan2.2-s2v");
    expect(list.models.map((m) => m.key)).toEqual(["wan2.2-s2v", "heygen-avatar-iv"]);
    expect(list.models[0]).toMatchObject({ name: "万相数字人 2.2", maxSeconds: 19.9, resolutions: ["480P", "720P"], defaultResolution: "480P", crossBorder: false, perSecond: { "480P": 7 } });
    expect(list.models[1]!.crossBorder).toBe(true);
  });

  it("prices a first try of about 10 seconds without sending anything but its length", async () => {
    const pid = await project();
    const est = await talkEstimate(await services.store.get(pid), { scope: "first" });
    expect(est).toMatchObject({ platform: "ok", model: "wan2.2-s2v", resolution: "480P", pieces: 1, crossBorder: false });
    expect(est.seconds).toBeGreaterThan(5);
    expect(est.seconds).toBeLessThanOrEqual(10);
    expect(est.credits).toBeCloseTo(est.seconds * 7, 0);
    expect(Object.keys(estimated[0]!).sort()).toEqual(["model", "resolution", "seconds"]);
  });

  it("cuts the whole speech into pieces the model takes, priced at the chosen resolution", async () => {
    const pid = await project();
    // 1–8 s, then 12–38 s: 万相 takes at most 19.9 s, so the long run is cut once more; HeyGen takes it whole
    const est = await talkEstimate(await services.store.get(pid), { scope: "all", resolution: "720P" });
    expect(est.pieces).toBe(3);
    expect(est.resolution).toBe("720P");
    expect(est.credits).toBeCloseTo(est.seconds * 12, 0);
    const heygen = await talkEstimate(await services.store.get(pid), { scope: "all", model: "heygen-avatar-iv", resolution: "720P" });
    expect(heygen).toMatchObject({ model: "heygen-avatar-iv", resolution: "720p", pieces: 2, crossBorder: true });
  });

  it("says when the account has no talking model, or a run would pass today's limit", async () => {
    const pid = await project();
    offered = [];
    expect(await talkEstimate(await services.store.get(pid), { scope: "first" })).toMatchObject({ platform: "off", message: expect.stringContaining("还没开放") });
    // the purpose is open but its models are still switched off on the platform
    forgetTalkModels();
    offered = [WAN, HEYGEN];
    unconfigured = true;
    expect(await talkEstimate(await services.store.get(pid), { scope: "first" })).toMatchObject({ platform: "off", message: expect.stringContaining("还没开放") });
    unconfigured = false;
    await writeSettings({ generationMaxPerCall: 20 });
    expect((await talkEstimate(await services.store.get(pid), { scope: "first" })).blocked).toMatch(/上限/);
    await expect(makeTalking(services, pid, { photo: { assetId: "a_me" }, scope: "first", mode: "corner", consent: true }, () => {}, { author: "user" })).rejects.toThrow(/上限/);
    expect(submitted).toHaveLength(0);
  });

  it("sends the photo and speech with consent, places the clip, and does not pay twice", async () => {
    const pid = await project();
    const r = await makeTalking(services, pid, { photo: { assetId: "a_me" }, scope: "first", mode: "corner", consent: true }, () => {}, { author: "user" });
    expect(r).toMatchObject({ pieces: 1, cached: 0, model: "wan2.2-s2v" });
    expect(submitted).toHaveLength(1);
    const sent = submitted[0]!;
    expect(sent).toMatchObject({ model: "wan2.2-s2v", resolution: "480P", consent: true });
    expect(String(sent.image)).toMatch(/^data:image\/jpeg;base64,/);
    expect(String(sent.audio)).toMatch(/^data:audio\/wav;base64,/);
    expect(String(sent.client_ref)).toMatch(/^talk:[0-9a-f]{20}$/);
    // the agreed price with a hair of room for the platform's own reading of the length, in whole cents
    expect(Number(sent.max_credits)).toBeGreaterThan(0);
    expect(String(sent.max_credits)).toMatch(/^\d+(\.\d{1,2})?$/);
    const p = await services.store.get(pid);
    expect(p.assets.some((a) => a.tags.includes("数字人") && a.kind === "video")).toBe(true);
    expect(await spentToday()).toBeGreaterThan(0);
    // the same photo and speech again: from the cache, nothing sent
    const again = await makeTalking(services, pid, { photo: { assetId: "a_me" }, scope: "first", mode: "corner", consent: true }, () => {}, { author: "user" });
    expect(again.cached).toBe(1);
    expect(submitted).toHaveLength(1);
  });

  it("a task the platform failed is not counted against today's spending", async () => {
    const pid = await project();
    const before = await spentToday();
    failTask = "照片没通过人像检测：请用单人、正脸清晰的照片";
    await expect(makeTalking(services, pid, { photo: { assetId: "a_me" }, scope: "first", mode: "full", resolution: "720P", consent: true }, () => {}, { author: "user" })).rejects.toThrow(/没有扣费.*人像检测/);
    expect(await spentToday()).toBe(before);
  });

  it("a model the platform no longer offers is refused before anything is sent", async () => {
    const pid = await project();
    await expect(makeTalking(services, pid, { photo: { assetId: "a_me" }, model: "gone-model", scope: "first", mode: "corner", consent: true }, () => {}, { author: "user" })).rejects.toThrow(/没有这个照片说话模型/);
    expect(submitted).toHaveLength(0);
  });

  it("reads the length of a wav from its header", async () => {
    expect(wavSeconds(await readFile(speech))).toBeCloseTo(40, 2);
    expect(() => wavSeconds(Buffer.from("not a wav file"))).toThrow(/wav/);
  });
});

describe("talking photo in the project's ledger", () => {
  const run1 = (pid: string, more: Partial<Parameters<typeof makeTalking>[2]> = {}) => makeTalking(services, pid, { photo: { assetId: "a_me" }, scope: "first", mode: "corner", consent: true, ...more }, () => {}, { author: "user" });
  const ledger = (pid: string) => readUsage(services.store.projectDir(pid));
  const summary = (pid: string) => usageSummary(services.store.projectDir(pid));
  /** a project with nothing generated yet, on a day with nothing spent */
  async function freshProject(): Promise<string> {
    await rm(join(CACHE_DIR, "talking"), { recursive: true, force: true });
    await rm(join(GENERATED, "spend.json"), { force: true });
    return project();
  }

  it("writes down each piece it paid for, equal to the charge, and nothing when the cache answers", async () => {
    billed = null;
    const pid = await freshProject();
    const r = await run1(pid);
    const lines = await ledger(pid);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "generate", source: PRODUCT.platform.nameZh, what: "talking", model: "wan2.2-s2v", credits: r.credits, ref: String(submitted[0]!.client_ref) });
    expect(lines[0]!.seconds).toBeCloseTo(r.seconds, 1);
    expect(lines[0]!.label).toMatch(/照片说话.*第 1\/1 段/);
    expect(lines[0]!.label).not.toMatch(/可能/);
    expect(await spentToday()).toBeCloseTo(lines[0]!.credits!, 2);

    const again = await run1(pid);
    expect(again.cached).toBe(1);
    expect(await ledger(pid)).toHaveLength(1);
    expect((await summary(pid)).spend).toEqual([{ what: "talking", model: "wan2.2-s2v", count: 1, seconds: lines[0]!.seconds, credits: r.credits, yuan: 0 }]);
    expect((await summary(pid)).generate.credits).toBe(r.credits);
  });

  it("writes what the platform billed, not the estimate", async () => {
    billed = 42;
    const pid = await freshProject();
    await run1(pid);
    expect((await ledger(pid))[0]!.credits).toBe(42);
  });

  it("the model the platform billed with names the line (an account that may not choose only knows the purpose)", async () => {
    const pid = await freshProject();
    await run1(pid, { model: "heygen-avatar-iv", resolution: "720p" });
    expect((await ledger(pid))[0]).toMatchObject({ model: "heygen-avatar-iv", what: "talking" });
  });

  it("keeps the pieces already paid for when a later piece fails", async () => {
    await writeSettings({ generationMaxPerCall: 400 });
    const pid = await freshProject();
    failTask = "第二段没通过";
    failFrom = 2;
    await expect(run1(pid, { scope: "all" })).rejects.toThrow(/没有扣费/);
    const lines = await ledger(pid);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.ref).toBe(submitted[0]!.client_ref);
  });

  it("writes one line for each piece of a whole run", async () => {
    billed = null;
    await writeSettings({ generationMaxPerCall: 400 });
    const pid = await freshProject();
    const r = await run1(pid, { scope: "all" });
    const lines = await ledger(pid);
    expect(lines).toHaveLength(r.pieces);
    expect(new Set(lines.map((l) => l.ref)).size).toBe(r.pieces);
    expect((await summary(pid)).generate.credits).toBeCloseTo(r.credits, 2);
    expect(await spentToday()).toBeCloseTo(r.credits, 2);
  });

  it("a task the platform failed, or a submission it refused, is not written down", async () => {
    const pid = await freshProject();
    failTask = "照片没通过人像检测";
    await expect(run1(pid)).rejects.toThrow(/没有扣费/);
    failTask = null;
    byRef.clear();
    refuse = { status: 402, code: "insufficient_credits" };
    await expect(run1(pid)).rejects.toThrow(/积分不够/);
    expect(await ledger(pid)).toEqual([]);
    expect(await spentToday()).toBe(0);
  });

  it("an answer that never came is written down as possibly charged, and a retry is counted once", async () => {
    billed = null;
    const pid = await freshProject();
    dropAnswer = true;
    await expect(run1(pid)).rejects.toThrow(/连不上/);
    const lost = await ledger(pid);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({ what: "talking", model: "wan2.2-s2v" });
    expect(lost[0]!.label).toMatch(/可能已扣费/);
    expect(lost[0]!.credits).toBeGreaterThan(0);
    expect(await spentToday()).toBeCloseTo(lost[0]!.credits!, 2);

    dropAnswer = false;
    await run1(pid);
    expect(submitted).toHaveLength(1);
    expect((await summary(pid)).generate).toMatchObject({ count: 1, credits: lost[0]!.credits });
    expect(await spentToday()).toBeCloseTo(lost[0]!.credits!, 2);
  });

  it("a task that never ends is written down as possibly charged", async () => {
    const pid = await freshProject();
    const real = Date.now();
    let later = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real + later);
    stuck = () => { later = 2 * 3600_000; };
    try {
      await expect(run1(pid)).rejects.toThrow(/90 分钟/);
    } finally {
      clock.mockRestore();
    }
    const lines = await ledger(pid);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.label).toMatch(/可能已扣费/);
  });

  it("a result it could not download was still paid for, and fetching it again does not count twice", async () => {
    billed = 42;
    const pid = await freshProject();
    brokenFile = true;
    await expect(run1(pid)).rejects.toThrow(/下载/);
    const lines = await ledger(pid);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.credits).toBe(42);
    expect(lines[0]!.label).not.toMatch(/可能/);

    brokenFile = false;
    await run1(pid);
    expect(submitted).toHaveLength(1);
    expect((await summary(pid)).generate).toMatchObject({ count: 1, credits: 42 });
  });

  it("a ledger it cannot write to does not cost the user a video already paid for", async () => {
    const pid = await freshProject();
    await mkdir(join(services.store.projectDir(pid), "usage.jsonl"));
    const noise = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(run1(pid)).resolves.toMatchObject({ pieces: 1 });
      expect(noise).toHaveBeenCalledWith("usage not recorded:", expect.anything());
    } finally {
      noise.mockRestore();
    }
  });
});
