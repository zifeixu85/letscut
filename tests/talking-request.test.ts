import { PRODUCT } from "../src/core/product.ts";
import { vi } from "vitest";
// app data in a temp dir and a platform key from the environment (set before any module reads them)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-talking-request-test-${process.pid}`;
  process.env.AICUT_PLATFORM_KEY = "fcwj_test_0123456789abcdef";
});
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { US, type Asset } from "../src/core/model.ts";
import { TALK_REQUEST_JOB } from "../src/core/visuals/talking.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { VISUALS_PROMPT } from "../src/server/prompt/visuals.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool, toolCatalog, type ToolContext } from "../src/server/tools.ts";
import { registerVisualRoutes } from "../src/server/visuals/routes.ts";
import { TalkPrepare } from "../src/server/visuals/talking-request.ts";
import { talkTask } from "../src/server/visuals/talking-task.ts";
import { forgetTalkModels } from "../src/server/visuals/talking-platform.ts";
import { makeTalking } from "../src/server/visuals/talking.ts";
import "../src/server/visuals/tools.ts";

vi.setConfig({ testTimeout: 30_000 });

// The AI gets a talking photo ready and the person starts it in the window (只在窗口里确认): a fake
// platform answers prices, and no test may ever reach its generation endpoint.
const WAN = { key: "wan2.2-s2v", kind: "talking", display_name: "万相数字人 2.2", vendor: "阿里云", per_second: { "480P": 7, "720P": 12 }, params: [{ name: "resolution", values: ["480P", "720P"], default: "480P" }], max_audio_seconds: 19.9 };
const HEYGEN = { key: "heygen-avatar-iv", kind: "talking", display_name: "HeyGen Avatar IV", vendor: "HeyGen", cross_border: true, per_second: { "720p": 5, "1080p": 5 }, params: [{ name: "resolution", values: ["720p", "1080p"], default: "720p" }], max_audio_seconds: 60 };

let server: Server;
let offered: unknown[] = [WAN, HEYGEN];
const generated: unknown[] = [];

function platform(req: IncomingMessage, res: ServerResponse, raw: string) {
  const send = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  const url = new URL(req.url ?? "/", "http://platform.test");
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  if (url.pathname === "/v1/models") return send(200, { choice: true, defaults: { talking: "wan2.2-s2v" }, models: offered, data: offered.length ? [{ id: "talking", kind: "talking", label: "照片说话" }] : [] });
  if (url.pathname === "/v1/talking/estimate") return send(200, { model: body.model, resolution: body.resolution, seconds: body.seconds, credits: Math.round(Number(body.seconds) * 7), per_second: 7, billing: "per_second", max_audio_seconds: 19.9, typical_seconds: 120, cross_border: body.model === HEYGEN.key });
  if (url.pathname.startsWith("/v1/talking/generations")) { generated.push(body); return send(500, { code: "must_not_be_called" }); }
  return send(404, { code: "not_found" });
}

let services: Services;
let photo: string;
let ai: ToolContext;

const talk: Asset = { id: "a_talk", kind: "audio", name: "口播.wav", path: "/tmp/talk.wav", duration: 40 * US, hasAudio: true, role: "footage", tags: [], words: [{ start: 1 * US, end: 4 * US, text: "大家好，" }, { start: 4 * US, end: 8 * US, text: "今天讲三件事。" }] };
const silentWords: Asset = { ...talk, id: "a_raw", name: "没识别.wav", words: undefined };
const me = (): Asset => ({ id: "a_me", kind: "image", name: "me.png", path: photo, duration: 0, width: 640, height: 800, hasAudio: false, role: "footage", tags: [] });

async function project(opts: { voice?: Asset | null; image?: boolean } = {}): Promise<string> {
  const p = await services.store.create("照片说话");
  const voice = opts.voice === undefined ? talk : opts.voice;
  const assets = [...(voice ? [voice] : []), ...(opts.image === false ? [] : [me()])];
  await services.store.edit(p.id, [{ type: "addAssets", assets }, ...(voice ? [{ type: "addClip" as const, trackKind: "voice" as const, clip: { id: "c_voice", assetId: voice.id, start: 0, duration: 40 * US } }] : [])], { author: "user", label: "准备" });
  return p.id;
}

interface Prepared { ok: boolean; needs?: string[]; next: string; credits?: number; seconds?: number; pieces?: number; model?: string; modelName?: string; crossBorder?: boolean; models?: Array<{ key: string }>; images?: Array<{ id: string; name: string }>; blocked?: string; message?: string }
const prepare = (args: Record<string, unknown>, ctx = ai) => callTool("prepare_talking_photo", args, ctx) as Promise<Prepared>;
const waitingTalk = (pid: string) => talkTask(services, pid);

beforeAll(async () => {
  const media = join(DATA_ROOT, "fixtures");
  await mkdir(media, { recursive: true });
  photo = join(media, "me.png");
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x800", "-frames:v", "1", photo]);
  server = createServer((req, res) => { let raw = ""; req.on("data", (c) => { raw += c; }); req.on("end", () => platform(req, res, raw)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  await writeSettings({ platformUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, generationMaxPerCall: 200, generationMaxPerDay: 600 });
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  ai = { author: "codex", services, surface: "app" };
});

afterAll(async () => {
  server.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  offered = [WAN, HEYGEN];
  generated.length = 0;
  forgetTalkModels();
  await writeSettings({ generationMaxPerCall: 200, generationMaxPerDay: 600 });
});

describe("the AI gets a talking photo ready", () => {
  it("reports length, pieces and credits and leaves the request for the window", async () => {
    const pid = await project();
    const r = await prepare({ projectId: pid, photo: "a_me" });
    expect(r).toMatchObject({ ok: true, model: "wan2.2-s2v", modelName: "万相数字人 2.2", pieces: 1, crossBorder: false });
    expect(r.credits).toBeGreaterThan(0);
    expect(r.seconds).toBeGreaterThan(0);
    expect(await waitingTalk(pid)).toMatchObject({ projectId: pid, model: "wan2.2-s2v", resolution: "480P", photo: { assetId: "a_me" }, scope: "first", mode: "corner" });
  });

  it("tells an open window with a quiet job", async () => {
    const pid = await project();
    await prepare({ projectId: pid, photo: "a_me" });
    await vi.waitFor(() => expect(services.jobs.list(pid).find((j) => j.label === TALK_REQUEST_JOB)?.status).toBe("done"));
    expect(services.jobs.list(pid).find((j) => j.label === TALK_REQUEST_JOB)?.quiet).toBe(true);
  });

  it("cannot start anything, and cannot agree for the user", async () => {
    const pid = await project();
    const r = await prepare({ projectId: pid, photo: "a_me", consent: true });
    expect(r.ok).toBe(true);
    expect(generated).toEqual([]);
    expect(await waitingTalk(pid)).not.toHaveProperty("consent");
    expect(TalkPrepare.parse({ projectId: pid, consent: true })).not.toHaveProperty("consent");
    expect(JSON.stringify(toolCatalog().find((t) => t.name === "prepare_talking_photo")?.inputSchema)).not.toContain("consent");
    expect(r.next).toContain("用户本人");
    expect(r.next).toContain("不能替");
  });

  it("says where it waits in the built-in chat, and where to go from Codex", async () => {
    const pid = await project();
    expect((await prepare({ projectId: pid, photo: "a_me" })).next).toContain("聊天里也有「去确认」");
    expect((await prepare({ projectId: pid, photo: "a_me" }, { ...ai, surface: "host" })).next).toContain(`请用户到 ${PRODUCT.name} 窗口`);
  });

  it("uses the photo already in the corner", async () => {
    const pid = await project();
    await callTool("add_photo_avatar", { projectId: pid, photo: "a_me" }, ai);
    expect((await prepare({ projectId: pid })).ok).toBe(true);
    expect((await waitingTalk(pid))?.photo).toEqual({ assetId: "a_me" });
  });

  it("brings a photo given by path into the project, so the panel can show what will be sent", async () => {
    const pid = await project({ image: false });
    expect((await prepare({ projectId: pid, photo })).ok).toBe(true);
    const { assetId } = (await waitingTalk(pid))!.photo!;
    expect((await services.store.get(pid)).assets.find((a) => a.id === assetId)).toMatchObject({ kind: "image", path: photo });
  });

  it("does not import the same photo twice", async () => {
    const pid = await project();
    expect((await prepare({ projectId: pid, photo })).ok).toBe(true);
    expect((await waitingTalk(pid))?.photo).toEqual({ assetId: "a_me" });
    expect((await services.store.get(pid)).assets.filter((a) => a.kind === "image")).toHaveLength(1);
  });

  it("carries the choices over to the panel, and a new request replaces the last", async () => {
    const pid = await project();
    await prepare({ projectId: pid, photo: "a_me" });
    const first = (await waitingTalk(pid))!.id;
    await prepare({ projectId: pid, photo: "a_me", scope: "all", mode: "full", resolution: "720P" });
    expect(await waitingTalk(pid)).toMatchObject({ scope: "all", mode: "full", resolution: "720P" });
    expect((await waitingTalk(pid))!.id).not.toBe(first);
  });
});

describe("what it asks for first", () => {
  it("wants speech: voiceover when there is none", async () => {
    const pid = await project({ voice: null });
    const r = await prepare({ projectId: pid, photo: "a_me" });
    expect(r).toMatchObject({ ok: false, needs: ["voice"] });
    expect(r.next).toContain("create_voiceover");
    expect(await waitingTalk(pid)).toBeNull();
  });

  it("wants a transcript when the sound has no words yet", async () => {
    const pid = await project({ voice: silentWords });
    const r = await prepare({ projectId: pid, photo: "a_me" });
    expect(r).toMatchObject({ ok: false, needs: ["transcript"] });
    expect(r.next).toContain("transcribe");
  });

  it("asks for a photo rather than guessing one from the project, and says whose it may be", async () => {
    const pid = await project();
    const r = await prepare({ projectId: pid });
    expect(r).toMatchObject({ ok: false, needs: ["photo"], images: [{ id: "a_me", name: "me.png" }] });
    expect(r.next).toContain("本人");
    expect(await waitingTalk(pid)).toBeNull();
  });

  it("leaves the project alone until everything is ready", async () => {
    const pid = await project({ voice: null, image: false });
    const before = await services.store.get(pid);
    expect((await prepare({ projectId: pid, photo })).needs).toEqual(["voice"]);
    expect((await services.store.get(pid)).version).toBe(before.version);
  });

  it("says everything that is missing at once", async () => {
    const pid = await project({ voice: null, image: false });
    expect((await prepare({ projectId: pid })).needs).toEqual(["photo", "voice"]);
  });

  it("says so when a photo in the project can no longer be read", async () => {
    const pid = await project();
    await services.store.edit(pid, [{ type: "addAssets", assets: [{ ...me(), id: "a_gone", name: "gone.png", path: "/no/such/gone.png" }] }], { author: "user", label: "准备" });
    const r = await prepare({ projectId: pid, photo: "a_gone" });
    expect(r).toMatchObject({ ok: false, needs: ["photo"] });
    expect(r.next).toContain("读不到「gone.png」");
    expect(await waitingTalk(pid)).toBeNull();
  });

  it("stops a run with a plain reason if the photo goes after that, before anything is sent", async () => {
    const pid = await project();
    await services.store.edit(pid, [{ type: "addAssets", assets: [{ ...me(), id: "a_gone", name: "gone.png", path: "/no/such/gone.png" }] }], { author: "user", label: "准备" });
    await expect(makeTalking(services, pid, { photo: { assetId: "a_gone" }, scope: "first", mode: "corner", consent: true }, () => {}, { author: "user" })).rejects.toThrow("读不到照片「gone.png」");
    expect(generated).toEqual([]);
  });

  it("says so when the photo in the corner has gone", async () => {
    const pid = await project({ image: false });
    const corner = join(DATA_ROOT, "fixtures", "corner.png");
    await copyFile(photo, corner);
    await callTool("add_photo_avatar", { projectId: pid, photo: corner }, ai);
    await rm(corner);
    const r = await prepare({ projectId: pid });
    expect(r).toMatchObject({ ok: false, needs: ["photo"] });
    expect(r.next).toContain("读不到「corner.png」");
  });

  it("refuses what is not a picture", async () => {
    const pid = await project();
    const notImage = join(DATA_ROOT, "fixtures", "note.txt");
    await writeFile(notImage, "not a picture");
    expect(await prepare({ projectId: pid, photo: notImage })).toMatchObject({ ok: false, needs: ["photo"] });
    expect(await prepare({ projectId: pid, photo: "a_talk" })).toMatchObject({ ok: false, needs: ["photo"] });
    expect(await prepare({ projectId: pid, photo: "/no/such/photo.jpg" })).toMatchObject({ ok: false, needs: ["photo"] });
  });
});

describe("the model", () => {
  it("defaults to the platform's model, inside China", async () => {
    const pid = await project();
    expect(await prepare({ projectId: pid, photo: "a_me" })).toMatchObject({ model: "wan2.2-s2v", crossBorder: false });
  });

  it("makes the AI say that HeyGen sends the photo and voice abroad", async () => {
    const pid = await project();
    const r = await prepare({ projectId: pid, photo: "a_me", model: HEYGEN.key });
    expect(r).toMatchObject({ ok: true, model: HEYGEN.key, crossBorder: true });
    expect(r.next).toContain("HeyGen");
    expect(r.next).toContain("境外");
  });

  it("does not quietly swap a model it does not know", async () => {
    const pid = await project();
    const r = await prepare({ projectId: pid, photo: "a_me", model: "no-such-model" });
    expect(r).toMatchObject({ ok: false, needs: ["model"] });
    expect(r.models?.map((m) => m.key)).toEqual([WAN.key, HEYGEN.key]);
    expect(await waitingTalk(pid)).toBeNull();
  });

  it("stops at the platform when nothing is open there", async () => {
    offered = [];
    const pid = await project();
    const r = await prepare({ projectId: pid, photo: "a_me" });
    expect(r).toMatchObject({ ok: false, needs: ["platform"] });
    expect(r.message).toBeTruthy();
    expect(await waitingTalk(pid)).toBeNull();
  });

  it("stops at the spending limit", async () => {
    await writeSettings({ generationMaxPerCall: 1 });
    const pid = await project();
    const r = await prepare({ projectId: pid, photo: "a_me" });
    expect(r.ok).toBe(false);
    expect(r.blocked).toBeTruthy();
    expect(await waitingTalk(pid)).toBeNull();
  });
});

describe("a photo the user picks", () => {
  const app = new Hono();
  const pick = async (pid: string, path: string) => {
    if (!app.routes.length) registerVisualRoutes(app, services);
    return app.request(`http://127.0.0.1:4719/api/visuals/projects/${pid}/photo`, { method: "POST", headers: { "x-aicut-client": "1", "content-type": "application/json" }, body: JSON.stringify({ path }) });
  };

  it("joins the project, so it can be shown before it is sent", async () => {
    const pid = await project({ image: false });
    const r = await pick(pid, photo);
    expect(r.status).toBe(200);
    const { assetId } = (await r.json()) as { assetId: string };
    expect((await services.store.get(pid)).assets.find((a) => a.id === assetId)?.path).toBe(photo);
  });

  it("must be a picture, and nothing joins the project otherwise", async () => {
    const pid = await project({ image: false });
    const before = await services.store.get(pid);
    const notImage = join(DATA_ROOT, "fixtures", "note2.txt");
    await writeFile(notImage, "not a picture");
    expect((await pick(pid, notImage)).status).toBe(400);
    expect((await services.store.get(pid)).version).toBe(before.version);
  });
});

describe("what the AI is told", () => {
  it("no longer says lip sync cannot be done", () => {
    expect(VISUALS_PROMPT).not.toContain("现在做不到");
    expect(VISUALS_PROMPT).toContain("prepare_talking_photo");
    expect(VISUALS_PROMPT).toContain("create_voiceover");
    expect(VISUALS_PROMPT).toContain("境外");
  });

  it("points the photo avatar tool at it", () => {
    expect(toolCatalog().find((t) => t.name === "add_photo_avatar")?.description).toContain("prepare_talking_photo");
  });
});
