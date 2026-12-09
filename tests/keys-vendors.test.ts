import { PRODUCT } from "../src/core/product.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// talking-platform reads /v1/models through client.ts's `call`: it answers here with the adapters' own catalog
vi.mock("../src/server/generate/client.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/server/generate/client.ts")>()), call: vi.fn() }));

import { fitParams, type ModelInfo } from "../src/core/generate/models.ts";
import { priceOf } from "../src/core/generate/recommend.ts";
import { usdToUnits } from "../src/core/keys/units.ts";
import { call as platformCall } from "../src/server/generate/client.ts";
import { VendorError, type AdapterContext, type CatalogEntry, type Region, type VendorAdapter } from "../src/server/keys/types.ts";
import { request } from "../src/server/keys/vendors/common.ts";
import { VENDORS, vendorOf } from "../src/server/keys/vendors/index.ts";
import { forgetTalkModels, pickResolution, talkingModels } from "../src/server/visuals/talking-platform.ts";
import { platformVoice, type PlatformDeps } from "../src/server/voices/platform.ts";

/**
 * The six own-key adapters (docs/keys.md) against fake services: fetch is replaced, nothing leaves this Mac, no key is
 * real. Each vendor: the key check (working and refused), catalog entries the app's own parsers read, a create + status
 * round trip per kind, speech audio, estimates from the price tables, and the key going only to the vendor's https host.
 */

const KEY = "sk-own-test-0123456789abcdefXYZ";

interface Seen { url: URL; method: string; headers: Headers; body: unknown; redirect?: RequestRedirect }
function fake(handler: (r: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : init.body ?? undefined;
    const r: Seen = { url, method: init.method ?? "GET", headers: new Headers(init.headers), body, redirect: init.redirect };
    seen.push(r);
    return handler(r);
  }) as typeof fetch;
  return { fetchImpl, seen };
}
const ctxOf = (fetchImpl: typeof fetch, region?: Region): AdapterContext => ({ key: { key: KEY, ...(region ? { region } : {}) }, fetch: fetchImpl });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const unexpected = (r: Seen) => json({ error: { message: `unexpected ${r.method} ${r.url.pathname}` } }, 418);
const strings = (f: FormData) => [...f.values()].filter((v): v is string => typeof v === "string");

/** Every request carrying the key went to one of these https hosts; the key is never in an address or a body. */
function keyStaysHome(seen: Seen[], hosts: string[]): void {
  expect(seen.length).toBeGreaterThan(0);
  for (const r of seen) {
    if ([...r.headers.values()].some((v) => v.includes(KEY))) {
      expect(r.url.protocol).toBe("https:");
      expect(hosts).toContain(r.url.hostname);
    }
    expect(r.redirect).toBe("manual");
    expect(r.url.href).not.toContain(KEY);
    expect(r.body instanceof FormData ? strings(r.body).join("|") : JSON.stringify(r.body ?? "")).not.toContain(KEY);
  }
}

/** a mono 16 kHz wav of `seconds` */
function wav(seconds: number): string {
  const byteRate = 32_000;
  const size = Math.round(seconds * byteRate);
  const b = Buffer.alloc(44 + size);
  b.write("RIFF", 0, "ascii"); b.writeUInt32LE(36 + size, 4); b.write("WAVE", 8, "ascii");
  b.write("fmt ", 12, "ascii"); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16_000, 24); b.writeUInt32LE(byteRate, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36, "ascii"); b.writeUInt32LE(size, 40);
  return `data:audio/wav;base64,${b.toString("base64")}`;
}
const PHOTO = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]).toString("base64")}`;
const PNG = `data:image/png;base64,${Buffer.from("\x89PNG fake picture").toString("base64")}`;

const EVO = 10 / 68; // US$ per 元 at EvoLink (1 credit = ¥0.1 = $1/68)
const CNY = 1 / 7.2;

/** The ModelInfo the app makes of a /v1/models entry (src/server/generate/client.ts generationModels). */
const info = (x: CatalogEntry): ModelInfo => ({
  key: x.key, kind: x.kind as ModelInfo["kind"], name: x.display_name, intro: x.intro, modes: x.modes,
  params: x.params?.map((p) => ({ name: p.name, values: p.values ?? [], default: p.default, ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}) })),
  ...(x.per_second ? { creditsPerSecond: x.per_second } : {}), ...(x.per_image ? { creditsPerImage: x.per_image } : {}), ...(x.per_tier ? { creditsPerTier: x.per_tier } : {}),
  ...(x.per_call !== undefined ? { creditsPerCall: x.per_call } : {}), ...(x.outputs_per_call ? { outputsPerCall: x.outputs_per_call } : {}),
  ...(x.exact_duration !== undefined ? { exactDuration: x.exact_duration } : {}), ...(x.commercial !== undefined ? { commercial: x.commercial } : {}),
});

/** The app's voice provider over one adapter, as the router would answer it. */
function voiceHub(adapter: VendorAdapter, ctx: AdapterContext, region?: Region) {
  const deps: PlatformDeps = {
    call: (async (_method: string, path: string) => {
      if (path === "/v1/models") return { choice: true, models: adapter.catalog(region), data: [] };
      if (path.startsWith("/v1/audio/voices?model=")) return { voices: await adapter.voices!(decodeURIComponent(path.split("=")[1]!), ctx) };
      throw new Error(`unexpected ${path}`);
    }) as unknown as PlatformDeps["call"],
    countSpend: (async () => {}) as unknown as PlatformDeps["countSpend"],
    limits: async () => ({ perCard: 100, perDay: 1000, spentToday: 0 }),
  };
  return platformVoice(deps);
}

const rejects = async (p: Promise<unknown>, code: string, words?: RegExp) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(VendorError);
  expect((e as VendorError).code).toBe(code);
  if (words) expect((e as VendorError).message).toMatch(words);
  expect((e as VendorError).message).not.toContain(KEY);
};

// ---------------------------------------------------------------------------- EvoLink

describe("EvoLink", () => {
  const evo = VENDORS.evolink;
  const HOSTS = ["api.evolink.ai", "files-api.evolink.ai"];

  it("checks the key on the model list, and says when it is refused", async () => {
    const ok = fake((r) => (r.url.pathname === "/v1/models" ? json({ data: [{ id: "gpt-image-2.5-flare" }, { id: "seedance-2.5-text-to-video" }, { id: "claude-opus-4-6" }] }) : unexpected(r)));
    const r = await evo.check(ctxOf(ok.fetchImpl));
    expect(r.ok).toBe(true);
    const models = r.ok ? r.models : [];
    // listed kinds are judged by the list; music is not on it at all, so it is not judged
    expect(models).toEqual(expect.arrayContaining(["evolink-image", "seedance-2.5", "suno-v6", "suno-v6-wild"]));
    expect(models).not.toContain("seedream-5-pro");
    expect(models).not.toContain("wan3.0");
    expect(ok.seen[0]!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    keyStaysHome(ok.seen, HOSTS);

    const bad = fake(() => json({ error: { code: "invalid_api_key", message: `bad key ${KEY}` } }, 401));
    const refused = await evo.check(ctxOf(bad.fetchImpl));
    expect(refused.ok).toBe(false);
    expect(refused.ok ? "" : refused.message).toMatch(/Key 无效/);
    expect(refused.ok ? "" : refused.message).not.toContain(KEY);
  });

  it("lists models the app prices the way the estimate does", () => {
    const cat = evo.catalog();
    const model = (k: string) => info(cat.find((e) => e.key === k)!);
    for (const e of cat.filter((x) => x.kind === "video")) expect(Object.values(e.per_second ?? {}).every((v) => v > 0)).toBe(true);

    const seedance = model("seedance-2.5");
    const { params } = fitParams(seedance, "video", { duration: 5 }, { width: 1080, height: 1920 }, "final");
    expect(params).toMatchObject({ resolution: "720p", duration: 5, aspect_ratio: "9:16", audio: false });
    expect(priceOf(seedance, "video", params).credits!).toBeCloseTo(usdToUnits(evo.estimate!("video", { model: "seedance-2.5", ...params })!), 1);
    expect(fitParams(model("wan3.0"), "video", {}, { width: 1920, height: 1080 }, "draft").params).toMatchObject({ resolution: "480p", aspect_ratio: "16:9" });
    // 可灵: sound is part of the price tier, as the app reads it (`720p·true`)
    expect(Math.abs(priceOf(model("kling-v3"), "video", { resolution: "1080p", duration: 10, audio: true }).credits! - usdToUnits(1.08 * 10 * EVO))).toBeLessThan(0.2);

    const gpt = model("evolink-image");
    const img = fitParams(gpt, "image", {}, { width: 1080, height: 1920 }).params;
    expect(img).toMatchObject({ resolution: "1K", quality: "medium", size: "9:16" });
    expect(priceOf(gpt, "image", img).credits).toBe(usdToUnits(0.0806 * EVO));
    expect(priceOf(model("seedream-5-pro"), "image", { resolution: "2K" }).credits).toBe(usdToUnits(0.459 * EVO));

    const suno = model("suno-v6");
    expect(suno).toMatchObject({ creditsPerCall: usdToUnits(0.8 * EVO), outputsPerCall: 2, exactDuration: false, commercial: null });
    expect(cat.find((e) => e.key === "veo-3.1-lite")?.cross_border).toBe(true);
  });

  it("estimates from the price table", () => {
    expect(evo.estimate!("image", { model: "evolink-image", resolution: "2K", quality: "high", references: 2, prompt_chars: 80, n: 1 })).toBeCloseTo((0.6551 + 2 * 0.0752) * EVO, 9);
    expect(evo.estimate!("image", { model: "seedream-5-pro", resolution: "1.5K" })).toBeCloseTo(0.2295 * EVO, 9);
    expect(evo.estimate!("video", { model: "seedance-2.5", resolution: "720p", duration: 5, audio: false })).toBeCloseTo(2.009 * 5 * EVO, 9);
    expect(evo.estimate!("video", { model: "veo-3.1-fast", resolution: "1080p", duration: 8, audio: true })).toBeCloseTo(0.76032 * 8 * EVO, 9);
    expect(evo.estimate!("music", { model: "suno-v6", duration: 95, instrumental: true })).toBeCloseTo(0.8 * EVO, 9);
    expect(evo.estimate!("video", { model: "wan2.2-s2v" })).toBeNull();
    expect(() => evo.estimate!("video", { model: "seedance-2.5", duration: 40 })).toThrow(VendorError);
  });

  it("makes a picture: the reference into EvoLink's file store, the task, its result", async () => {
    const { fetchImpl, seen } = fake((r) => {
      if (r.url.hostname === "files-api.evolink.ai") return json({ data: { file_url: "https://files.evolink.ai/ref1.png" } });
      if (r.url.pathname === "/v1/images/generations") return json({ id: "task-img-0001", status: "pending" });
      if (r.url.pathname === "/v1/tasks/task-img-0001") return json({ status: "completed", results: ["https://cdn.evolink.ai/out.png", "http://insecure.example/x.png"] });
      return unexpected(r);
    });
    const ctx = ctxOf(fetchImpl);
    const { taskId } = await evo.create!("image", { model: "evolink-image", prompt: "台灯", size: "3:4", resolution: "2K", quality: "high", n: 1, client_ref: "gtk_1", reference_images: [PNG] }, ctx);
    expect(taskId).toBe("task-img-0001");
    expect(seen.find((r) => r.url.hostname === "files-api.evolink.ai")!.body).toEqual({ base64_data: PNG });
    expect(seen.find((r) => r.url.pathname === "/v1/images/generations")!.body).toEqual({ model: "gpt-image-2.5-flare", prompt: "台灯", n: 1, resolution: "2K", quality: "high", size: "3:4", image_urls: ["https://files.evolink.ai/ref1.png"] });
    expect(await evo.status!("image", taskId, ctx)).toEqual({ status: "succeeded", urls: ["https://cdn.evolink.ai/out.png"] });
    keyStaysHome(seen, HOSTS);
  });

  it("makes a video from first and last frames, and a text-only one with the mode's own fields", async () => {
    let files = 0;
    let polls = 0;
    const { fetchImpl, seen } = fake((r) => {
      if (r.url.hostname === "files-api.evolink.ai") return json({ data: { file_url: `https://files.evolink.ai/f${++files}.png` } });
      if (r.url.pathname === "/v1/videos/generations") return json({ id: `task-vid-000${seen.filter((x) => x.url.pathname === "/v1/videos/generations").length}` });
      if (r.url.pathname === "/v1/tasks/task-vid-0001") return json(++polls === 1 ? { status: "processing", progress: 40 } : { status: "completed", result_data: [{ url: "https://cdn.evolink.ai/v.mp4" }] });
      return unexpected(r);
    });
    const ctx = ctxOf(fetchImpl);
    const { taskId } = await evo.create!("video", { model: "wan3.0", prompt: "海边日落", resolution: "480p", duration: 5, aspect_ratio: "9:16", audio: false, max_credits: 30, client_ref: "c1", first_frame: PNG, last_frame: PNG }, ctx);
    expect(seen.find((r) => r.url.pathname === "/v1/videos/generations")!.body).toEqual({
      model: "wan3.0-image-to-video", prompt: "海边日落", quality: "480p", duration: 5, aspect_ratio: "adaptive", generate_audio: false,
      image_start: "https://files.evolink.ai/f1.png", image_end: "https://files.evolink.ai/f2.png",
    });
    expect(await evo.status!("video", taskId, ctx)).toEqual({ status: "running", progress: 0.4 });
    expect(await evo.status!("video", taskId, ctx)).toEqual({ status: "succeeded", urls: ["https://cdn.evolink.ai/v.mp4"] });

    await evo.create!("video", { model: "veo-3.1-lite", prompt: "城市夜景", resolution: "720p", duration: 6, aspect_ratio: "16:9", audio: true }, ctx);
    expect(seen.filter((r) => r.url.pathname === "/v1/videos/generations")[1]!.body).toEqual({ model: "veo-3.1-lite-generate-preview", prompt: "城市夜景", quality: "720p", generate_audio: true, duration: 6, aspect_ratio: "16:9", generation_type: "TEXT" });
    await evo.create!("video", { model: "kling-v3", prompt: "猫", resolution: "720p", duration: 5, aspect_ratio: "1:1", audio: true }, ctx);
    expect(seen.filter((r) => r.url.pathname === "/v1/videos/generations")[2]!.body).toMatchObject({ model: "kling-v3-text-to-video", sound: "on", aspect_ratio: "1:1" });
    await rejects(evo.create!("video", { model: "seedance-2.5", prompt: "x", last_frame: PNG }, ctx), "not_supported", /尾帧/);
    keyStaysHome(seen, HOSTS);
  });

  it("makes music with Suno: style with tempo and key as words, both songs with their lengths", async () => {
    const { fetchImpl, seen } = fake((r) => {
      if (r.url.pathname === "/v1/audios/generations") return json({ id: "task-mus-0001" });
      if (r.url.pathname === "/v1/tasks/task-mus-0001") return json({ status: "completed", result_data: [{ audio_url: "https://cdn.evolink.ai/s1.mp3", duration: 96.4 }, { audio_url: "https://cdn.evolink.ai/s2.mp3", duration: 101 }] });
      if (r.url.pathname === "/v1/tasks/task-mus-0002") return json({ status: "failed", error: { code: "content_policy_violation", message: "blocked" } });
      return unexpected(r);
    });
    const ctx = ctxOf(fetchImpl);
    const { taskId } = await evo.create!("music", { model: "suno-v6", prompt: "calm piano", instrumental: true, title: "片头", duration: 95, bpm: 72, key: "C major", avoid: "drums", max_credits: 2, client_ref: "m1" }, ctx);
    expect(seen[0]!.body).toEqual({ model: "suno-v6-beta", custom_mode: true, instrumental: true, style: "calm piano, 72 bpm, C major", title: "片头", negative_tags: "drums", duration: 95 });
    expect(await evo.status!("music", taskId, ctx)).toEqual({ status: "succeeded", urls: ["https://cdn.evolink.ai/s1.mp3", "https://cdn.evolink.ai/s2.mp3"], songs: [{ seconds: 96.4 }, { seconds: 101 }] });
    expect(await evo.status!("music", "task-mus-0002", ctx)).toMatchObject({ status: "failed", error: expect.stringMatching(/审核/) });
    keyStaysHome(seen, HOSTS);
  });

  it("never quotes the key back, and reads a broken answer as a VendorError", async () => {
    const echo = fake(() => json({ error: { message: `prompt rejected for key ${KEY}` } }, 400));
    await rejects(evo.create!("image", { model: "evolink-image", prompt: "x" }, ctxOf(echo.fetchImpl)), "failed", /\*\*\*/);
    const odd = fake(() => json({ unexpected: true }));
    await rejects(evo.create!("image", { model: "evolink-image", prompt: "x" }, ctxOf(odd.fetchImpl)), "failed", /看不懂/);
    const broke = fake(() => json({ error: { message: "no money left" } }, 402));
    await rejects(evo.create!("video", { model: "seedance-2.5", prompt: "x" }, ctxOf(broke.fetchImpl)), "insufficient_balance", /余额不足/);
    const busy = fake(() => new Response("{}", { status: 429, headers: { "retry-after": "12" } }));
    await rejects(evo.create!("video", { model: "seedance-2.5", prompt: "x" }, ctxOf(busy.fetchImpl)), "rate_limited", /12 秒/);
  });
});

// ---------------------------------------------------------------------------- ElevenLabs

describe("ElevenLabs", () => {
  const el = VENDORS.elevenlabs;
  const HOSTS = ["api.elevenlabs.io"];

  it("checks the key on the account (or the model list when the key may not read it), and says when it is refused", async () => {
    const ok = fake((r) => (r.url.pathname === "/v1/user/subscription" ? json({ tier: "starter" }) : unexpected(r)));
    expect(await el.check(ctxOf(ok.fetchImpl))).toEqual({ ok: true, models: ["eleven-multilingual-v2", "eleven-flash-v2.5", "eleven-v3", "eleven-v4"] });
    expect(ok.seen[0]!.headers.get("xi-api-key")).toBe(KEY);
    expect(ok.seen[0]!.headers.get("authorization")).toBeNull();

    const narrow = fake((r) => (r.url.pathname === "/v1/user/subscription" ? json({ detail: { status: "missing_permissions", message: "missing user_read" } }, 401) : r.url.pathname === "/v1/models" ? json([{ model_id: "eleven_v3" }]) : unexpected(r)));
    expect((await el.check(ctxOf(narrow.fetchImpl))).ok).toBe(true);

    const bad = fake(() => json({ detail: { status: "invalid_api_key", message: "Invalid API key" } }, 401));
    const refused = await el.check(ctxOf(bad.fetchImpl));
    expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/Key 无效/) });
  });

  it("reads a line with only what the model takes of how to read it, and prices it per character", async () => {
    const audio = Buffer.alloc(2048, 7);
    const { fetchImpl, seen } = fake((r) => (r.url.pathname.startsWith("/v1/text-to-speech/") ? new Response(audio, { status: 200, headers: { "content-type": "audio/mpeg" } }) : unexpected(r)));
    const ctx = ctxOf(fetchImpl);
    const out = await el.speech!({ model: "eleven-multilingual-v2", input: "Hello world", voice: "21m00Tcm4TlvDq8ikWAM", language: "en", response_format: "mp3", speed: 1.5,
      voice_settings: { stability: 0.4, similarity: 0.8, style: 0.1, speaker_boost: true }, previous_text: "Before.", next_text: "After.", seed: 7, client_ref: "dub:1", max_credits: 1 }, ctx);
    expect(out.audio.equals(audio)).toBe(true);
    expect(out.format).toBe("mp3");
    expect(out.usd).toBeCloseTo((11 * 0.8) / 10_000, 12);
    const r = seen[0]!;
    expect(r.url.pathname).toBe("/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM");
    expect(r.url.searchParams.get("output_format")).toBe("mp3_44100_128");
    expect(r.body).toEqual({ text: "Hello world", model_id: "eleven_multilingual_v2", voice_settings: { stability: 0.4, similarity_boost: 0.8, style: 0.1, use_speaker_boost: true, speed: 1.2 }, previous_text: "Before.", next_text: "After.", seed: 7 });

    // v3: stability only, no lines around, no speed; it takes a language code
    const v3 = await el.speech!({ model: "eleven-v3", input: "[sighs] 你好", voice: "abcd1234efgh", language: "zh-CN", speed: 1.1, voice_settings: { stability: 0.5, similarity: 0.9 }, previous_text: "x" }, ctx);
    expect(seen[1]!.body).toEqual({ text: "[sighs] 你好", model_id: "eleven_v3", voice_settings: { stability: 0.5 }, language_code: "zh" });
    expect(v3.usd).toBeCloseTo((10 * 0.8) / 10_000, 12);
    await rejects(el.speech!({ model: "eleven-v4", input: "hi", voice: "abcd1234efgh", voice_settings: { similarity_boost: 0.5 } }, ctx), "not_supported");
    keyStaysHome(seen, HOSTS);
  });

  it("lists the account's own voices first and premade ones after, as the app's voice list reads them", async () => {
    const { fetchImpl, seen } = fake((r) => {
      if (r.url.pathname !== "/v2/voices") return unexpected(r);
      return r.url.searchParams.get("voice_type") === "personal"
        ? json({ voices: [{ voice_id: "myclone12345", name: "我的英语声音", category: "cloned", labels: { language: "en" } }] })
        : json({ voices: [{ voice_id: "21m00Tcm4TlvDq8ikWAM", name: "Rachel", category: "premade", labels: { accent: "american", gender: "female" }, preview_url: "https://storage.googleapis.com/r.mp3" }, { voice_id: "bad id!", category: "premade" }] });
    });
    const ctx = ctxOf(fetchImpl);
    expect(await el.voices!("eleven-v4", ctx)).toEqual([
      { id: "myclone12345", name: "我的英语声音", language: "en", kind: "cloned", tags: [] },
      { id: "21m00Tcm4TlvDq8ikWAM", name: "Rachel", language: "multi", kind: "builtin", tags: ["american"], gender: "female", preview_url: "https://storage.googleapis.com/r.mp3" },
    ]);
    const hub = voiceHub(el, ctx);
    const models = await hub.models();
    expect(models.map((m) => m.key)).toEqual(["eleven-multilingual-v2", "eleven-flash-v2.5", "eleven-v3", "eleven-v4"]);
    expect(models[0]).toMatchObject({ vendor: "ElevenLabs", perTenK: usdToUnits(0.8), hanWeight: 1, crossBorder: true, cloning: true, cloneCredits: 0, delivery: ["stability", "similarity", "style", "speaker_boost", "speed", "context", "seed"] });
    expect(models[1]!.perTenK).toBe(usdToUnits(0.4));
    const voices = await hub.voices();
    expect(voices.find((v) => v.id === "eleven-multilingual-v2::myclone12345")).toMatchObject({ cloned: true, abroad: true });
    keyStaysHome(seen, HOSTS);
  });

  it("clones from a recording without sending whose voice it is, and deletes", async () => {
    const { fetchImpl, seen } = fake((r) => {
      if (r.url.pathname === "/v1/voices/add") return json({ voice_id: "newvoice1234", requires_verification: false });
      if (r.url.pathname === "/v1/voices/newvoice1234") return json({ status: "ok" });
      if (r.url.pathname === "/v1/voices/goneVoice999") return json({ detail: { status: "voice_not_found" } }, 404);
      return unexpected(r);
    });
    const ctx = ctxOf(fetchImpl);
    const out = await el.clone!({ model: "eleven-multilingual-v2", name: "我的声音", language: "en-US", audio: wav(12), consent: true, owner: "张三", relation: "self", client_ref: "clone:1" }, ctx);
    expect(out).toEqual({ id: "newvoice1234", name: "我的声音", model: "eleven-multilingual-v2", usd: 0 });
    const form = seen[0]!.body as FormData;
    expect(form.get("name")).toBe("我的声音");
    expect(form.get("labels")).toBe(JSON.stringify({ language: "en" }));
    expect(form.get("files")).toBeInstanceOf(Blob);
    expect(strings(form).join("|")).not.toContain("张三");
    await el.deleteVoice!("newvoice1234", ctx);
    expect(seen[1]!.method).toBe("DELETE");
    await rejects(el.deleteVoice!("goneVoice999", ctx), "voice_not_found");
    const before = seen.length;
    await rejects(el.deleteVoice!("aicut_f12345_0a1b2c3d", ctx), "voice_not_found");
    expect(seen.length).toBe(before);
    keyStaysHome(seen, HOSTS);
  });
});

// ---------------------------------------------------------------------------- MiniMax

describe("MiniMax", () => {
  const mm = VENDORS.minimax;
  const ok = (extra: Record<string, unknown> = {}) => json({ ...extra, base_resp: { status_code: 0, status_msg: "success" } });
  const AUDIO_HEX = Buffer.alloc(200, 1).toString("hex");
  const service = (over: (r: Seen) => Response | undefined = () => undefined) => fake((r) => {
    const own = over(r);
    if (own) return own;
    const b = r.body as Record<string, unknown> | undefined;
    if (r.url.pathname === "/v1/get_voice" && b?.voice_type === "system") {
      return ok({ system_voice: [{ voice_id: "English_Graceful_Lady", voice_name: "Graceful Lady", description: ["温柔"] }, { voice_id: "Santa_Claus ", voice_name: "Santa Claus" }, { voice_id: "male-qn-qingse", voice_name: "青涩青年音色" }] });
    }
    if (r.url.pathname === "/v1/get_voice" && b?.voice_type === "voice_cloning") return ok({ voice_cloning: [{ voice_id: "aicut_f12345_0a1b2c3d", created_time: "2026-11-08" }] });
    if (r.url.pathname === "/v1/t2a_v2") return ok({ data: { audio: AUDIO_HEX }, extra_info: { usage_characters: 10 } });
    if (r.url.pathname === "/v1/files/upload") return ok({ file: { file_id: 12345 } });
    if (["/v1/voice_clone", "/v1/delete_voice", "/v1/files/delete"].includes(r.url.pathname)) return ok();
    return unexpected(r);
  });

  it("checks the key on the system voices, per region, and reads MiniMax's own refusal codes", async () => {
    const cn = service();
    expect(await mm.check(ctxOf(cn.fetchImpl, "cn"))).toEqual({ ok: true, models: ["speech-2.8-hd", "speech-2.8-turbo"] });
    expect(cn.seen[0]!.url.origin).toBe("https://api.minimaxi.com");
    expect(cn.seen[0]!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    keyStaysHome(cn.seen, ["api.minimaxi.com"]);

    const intl = service();
    expect((await mm.check(ctxOf(intl.fetchImpl, "intl"))).ok).toBe(true);
    keyStaysHome(intl.seen, ["api.minimax.io"]);

    const bad = fake(() => json({ base_resp: { status_code: 1004, status_msg: "login fail" } }));
    expect(await mm.check(ctxOf(bad.fetchImpl, "cn"))).toMatchObject({ ok: false, message: expect.stringMatching(/Key 无效/) });
  });

  it("reads a line (voice ids sent as MiniMax spells them) and prices it by MiniMax's own count", async () => {
    const { fetchImpl, seen } = service();
    const out = await mm.speech!({ model: "speech-2.8-hd", input: "Hello there", voice: "Santa_Claus", language: "en-US", response_format: "mp3", speed: 1.1, client_ref: "dub:2" }, ctxOf(fetchImpl, "cn"));
    expect(out.audio.equals(Buffer.from(AUDIO_HEX, "hex"))).toBe(true);
    expect(out.format).toBe("mp3");
    expect(out.usd).toBeCloseTo((10 * 3.5 * CNY) / 10_000, 12);
    expect(seen.find((r) => r.url.pathname === "/v1/t2a_v2")!.body).toEqual({
      model: "speech-2.8-hd", text: "Hello there", stream: false, output_format: "hex", language_boost: "English",
      voice_setting: { voice_id: "Santa_Claus ", speed: 1.1, vol: 1, pitch: 0 }, audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
    });
    const intl = service();
    const abroad = await mm.speech!({ model: "speech-2.8-turbo", input: "Hi", voice: "English_Graceful_Lady" }, ctxOf(intl.fetchImpl, "intl"));
    expect(abroad.usd).toBeCloseTo((10 * 0.6) / 10_000, 12);
    keyStaysHome(seen, ["api.minimaxi.com"]);
  });

  it("lists cloned voices first and system voices by language, as the app's voice list reads them", async () => {
    const { fetchImpl } = service();
    const ctx = ctxOf(fetchImpl, "cn");
    const list = await mm.voices!("speech-2.8-hd", ctx);
    expect(list[0]).toMatchObject({ id: "aicut_f12345_0a1b2c3d", kind: "cloned" });
    expect(list.find((v) => v.id === "English_Graceful_Lady")).toMatchObject({ language: "en", kind: "builtin", tags: ["温柔"] });
    expect(list.find((v) => v.id === "male-qn-qingse")?.language).toBe("zh");
    expect(list.find((v) => v.id === "Santa_Claus")?.tags).toContain("角色音");
    const models = await voiceHub(mm, ctx, "cn").models();
    expect(models[0]).toMatchObject({ key: "speech-2.8-hd", vendor: "MiniMax", perTenK: usdToUnits(3.5 * CNY), hanWeight: 2, crossBorder: false, cloning: true, cloneCredits: usdToUnits(9.9 * CNY), delivery: ["speed"] });
    expect(mm.catalog("intl")[0]).toMatchObject({ cross_border: true, per_10k_chars: usdToUnits(1.0) });
  });

  it("clones: upload, clone, one read to keep the voice; a refusal cleans up; delete takes the recording too", async () => {
    const { fetchImpl, seen } = service();
    const ctx = ctxOf(fetchImpl, "cn");
    const out = await mm.clone!({ model: "speech-2.8-hd", name: "我的声音", language: "en", audio: wav(12), consent: true, owner: "张三", relation: "self" }, ctx);
    expect(out.id).toMatch(/^aicut_f12345_[0-9a-f]{8}$/);
    expect(out).toMatchObject({ name: "我的声音", model: "speech-2.8-hd" });
    expect(out.usd).toBeCloseTo(9.9 * CNY, 9);
    expect(strings(seen[0]!.body as FormData)).toEqual(["voice_clone"]);
    expect(seen.find((r) => r.url.pathname === "/v1/voice_clone")!.body).toMatchObject({ file_id: 12345, voice_id: out.id, need_volume_normalization: true, language_boost: "English" });
    expect(seen.find((r) => r.url.pathname === "/v1/t2a_v2")!.body).toMatchObject({ text: "Hello, this is my voice.", voice_setting: { voice_id: out.id } });

    const refused = service((r) => (r.url.pathname === "/v1/voice_clone" ? json({ base_resp: { status_code: 2038, status_msg: "no auth" } }) : undefined));
    await rejects(mm.clone!({ model: "speech-2.8-hd", name: "x", audio: wav(12) }, ctxOf(refused.fetchImpl, "cn")), "not_supported", /实名/);
    expect(refused.seen.map((r) => r.url.pathname)).toEqual(expect.arrayContaining(["/v1/delete_voice", "/v1/files/delete"]));

    const del = service();
    await mm.deleteVoice!("aicut_f12345_0a1b2c3d", ctxOf(del.fetchImpl, "cn"));
    expect(del.seen.find((r) => r.url.pathname === "/v1/files/delete")!.body).toEqual({ file_id: 12345, purpose: "voice_clone" });
    const gone = service((r) => (r.url.pathname === "/v1/delete_voice" ? json({ base_resp: { status_code: 2054, status_msg: "not exist" } }) : undefined));
    await rejects(mm.deleteVoice!("someoneElsesVoice", ctxOf(gone.fetchImpl, "cn")), "voice_not_found");
    keyStaysHome(seen, ["api.minimaxi.com"]);
  });

  // After a first read that failed, 「read」, 「not read」 and 「could not ask」 are three answers
  describe("a first read that failed", () => {
    const CLONE = { model: "speech-2.8-hd", name: "我的声音", language: "zh", audio: wav(12), consent: true };
    const offline = () => { throw new TypeError("fetch failed"); };
    const paths = (seen: Seen[]) => seen.map((r) => r.url.pathname);
    const cloneLookups = (seen: Seen[]) => seen.filter((r) => r.url.pathname === "/v1/get_voice" && (r.body as { voice_type?: string }).voice_type === "voice_cloning");

    /** Runs the clone with MiniMax's waits between lookups (0, 2 and 5 s) passing at once. */
    async function settle<T>(start: () => Promise<T>): Promise<{ value?: T; error?: unknown }> {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        let done = false;
        const out = start().then((value) => ({ value }), (error: unknown) => ({ error })).finally(() => { done = true; });
        for (let i = 0; !done && i < 40; i++) await vi.advanceTimersByTimeAsync(1000);
        return await out;
      } finally {
        vi.useRealTimers();
      }
    }
    let warn: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { warn = vi.spyOn(console, "warn").mockImplementation(() => {}); });
    afterEach(() => warn.mockRestore());
    const logged = () => warn.mock.calls.flat().map(String).join("\n");

    it("no lookup answered: the voice is kept, nothing deleted, and the error says it may be charged", async () => {
      const { fetchImpl, seen } = service((r) => (r.url.pathname === "/v1/t2a_v2" || cloneLookups([r]).length ? offline() : undefined));
      const { error } = await settle(() => mm.clone!(CLONE, ctxOf(fetchImpl, "cn")));
      expect(error).toBeInstanceOf(VendorError);
      expect((error as VendorError).code).toBe("maybe_charged");
      expect((error as VendorError).message).toMatch(/可能已经完成并扣费/);
      expect(cloneLookups(seen)).toHaveLength(3);
      expect(paths(seen)).not.toContain("/v1/delete_voice");
      expect(paths(seen)).not.toContain("/v1/files/delete");
      const voiceId = (seen.find((r) => r.url.pathname === "/v1/voice_clone")!.body as { voice_id: string }).voice_id;
      expect(logged()).toContain(voiceId);
    });

    it("MiniMax answered and the voice is not there: not read, so it is undone and said to be free", async () => {
      const { fetchImpl, seen } = service((r) => (r.url.pathname === "/v1/t2a_v2" ? offline() : undefined));
      const { error } = await settle(() => mm.clone!(CLONE, ctxOf(fetchImpl, "cn")));
      expect((error as VendorError).code).toBe("failed");
      expect((error as VendorError).message).toMatch(/没有扣费/);
      expect(paths(seen)).toEqual(expect.arrayContaining(["/v1/delete_voice", "/v1/files/delete"]));
    });

    it("one lookup failed and a later one finds the voice: the clone stands", async () => {
      let voiceId = "";
      let asked = 0;
      const { fetchImpl, seen } = service((r) => {
        if (r.url.pathname === "/v1/voice_clone") voiceId = (r.body as { voice_id: string }).voice_id;
        if (r.url.pathname === "/v1/t2a_v2") return offline();
        if (cloneLookups([r]).length) return ++asked === 1 ? offline() : ok({ voice_cloning: [{ voice_id: voiceId }] });
        return undefined;
      });
      const { value, error } = await settle(() => mm.clone!(CLONE, ctxOf(fetchImpl, "cn")));
      expect(error).toBeUndefined();
      expect(value!.id).toBe(voiceId);
      expect(paths(seen)).not.toContain("/v1/delete_voice");
    });

    it("an undo whose deletes fail is logged with the voice and the file", async () => {
      const { fetchImpl } = service((r) => {
        if (r.url.pathname === "/v1/voice_clone") return json({ base_resp: { status_code: 2038, status_msg: "no auth" } });
        if (r.url.pathname === "/v1/delete_voice" || r.url.pathname === "/v1/files/delete") return offline();
        return undefined;
      });
      await rejects(mm.clone!(CLONE, ctxOf(fetchImpl, "cn")), "not_supported", /实名/);
      expect(logged()).toMatch(/删声音 aicut_f12345_[0-9a-f]{8} 失败/);
      expect(logged()).toMatch(/删录音文件 12345/);
    });

    it("deleting a voice whose recording will not go: the voice is gone, the answer says the file is left", async () => {
      const { fetchImpl, seen } = service((r) => (r.url.pathname === "/v1/files/delete" ? offline() : undefined));
      expect(await mm.deleteVoice!("aicut_f12345_0a1b2c3d", ctxOf(fetchImpl, "cn"))).toEqual({ warning: expect.stringMatching(/声音删了，录音文件没删掉/) });
      expect(paths(seen)).toContain("/v1/delete_voice");
      expect(logged()).toMatch(/aicut_f12345_0a1b2c3d.*12345/);
    });
  });
});

// ---------------------------------------------------------------------------- 照片说话: 百炼, HeyGen, WaveSpeed

describe("照片说话 catalogs", () => {
  it("are read by the app's talking-model parser", async () => {
    vi.mocked(platformCall).mockResolvedValue({ choice: true, defaults: {}, models: [...VENDORS.dashscope.catalog(), ...VENDORS.heygen.catalog(), ...VENDORS.wavespeed.catalog()], data: [] });
    forgetTalkModels();
    const list = await talkingModels();
    expect(list.models.map((m) => m.key)).toEqual(["wan2.2-s2v", "heygen-avatar-iv", "infinitetalk", "kling-avatar-v2-std"]);
    const [wan, heygen, infinite] = list.models;
    expect(wan).toMatchObject({ vendor: "阿里云", resolutions: ["480P", "720P"], defaultResolution: "480P", maxSeconds: 19.9, crossBorder: false, perSecond: { "480P": usdToUnits(0.5 * CNY), "720P": usdToUnits(0.9 * CNY) } });
    expect(pickResolution(wan!, "720P")).toBe("720P");
    expect(heygen).toMatchObject({ crossBorder: true, maxSeconds: 300, perSecond: { "720p": usdToUnits(0.05) } });
    expect(infinite).toMatchObject({ crossBorder: true, maxSeconds: 600, defaultResolution: "480p", perSecond: { "480p": usdToUnits(0.03), "720p": usdToUnits(0.06) } });
    expect(VENDORS.dashscope.catalog("intl")[0]!.cross_border).toBe(true);
  });
});

describe("阿里云百炼 (万相数字人)", () => {
  const ds = VENDORS.dashscope;
  const OSS = "dashscope-file-mgr.oss-cn-beijing.aliyuncs.com";
  const service = (pass = true) => fake((r) => {
    if (r.url.hostname === OSS) return new Response("", { status: 200 });
    const p = r.url.pathname;
    if (p === "/api/v1/uploads") return json({ data: { upload_host: `https://${OSS}`, upload_dir: `dashscope-instant/abc/${r.url.searchParams.get("model")}`, oss_access_key_id: "oss-id", policy: "cG9saWN5", signature: "c2ln", x_oss_object_acl: "private", x_oss_forbid_overwrite: "true" } });
    if (p === "/api/v1/services/aigc/image2video/face-detect") return json({ output: { check_pass: pass } });
    if (p === "/api/v1/services/aigc/image2video/video-synthesis") return json({ output: { task_id: "0385dc79-5ff8-4d82-bcb6-4b0a9a8f1e2d", task_status: "PENDING" } });
    if (p === "/api/v1/tasks/0385dc79-5ff8-4d82-bcb6-4b0a9a8f1e2d") return json({ output: { task_status: "SUCCEEDED", results: { video_url: "http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/x.mp4?Expires=1&Signature=abc" } } });
    return unexpected(r);
  });

  it("checks the key on an upload policy for the model, and says when it is refused", async () => {
    const { fetchImpl, seen } = service();
    expect(await ds.check(ctxOf(fetchImpl, "cn"))).toEqual({ ok: true, models: ["wan2.2-s2v"] });
    expect(seen[0]!.url.searchParams.get("model")).toBe("wan2.2-s2v");
    const intl = service();
    await ds.check(ctxOf(intl.fetchImpl, "intl"));
    expect(intl.seen[0]!.url.hostname).toBe("dashscope-intl.aliyuncs.com");
    const bad = fake(() => json({ code: "InvalidApiKey", message: "Invalid API-key provided." }, 401));
    expect(await ds.check(ctxOf(bad.fetchImpl, "cn"))).toMatchObject({ ok: false, message: expect.stringMatching(/Key 无效/) });
  });

  it("checks the face, hands over photo and speech without the key, starts the task and reads its result", async () => {
    const { fetchImpl, seen } = service();
    const ctx = ctxOf(fetchImpl, "cn");
    const { taskId } = await ds.create!("talking", { model: "wan2.2-s2v", resolution: "480P", image: PHOTO, audio: wav(5.24), consent: true, max_credits: 50, client_ref: "talk:1" }, ctx);
    const stored = seen.filter((r) => r.url.hostname === OSS);
    expect(stored).toHaveLength(3);
    for (const r of stored) {
      expect(r.headers.get("authorization")).toBeNull();
      expect([...(r.body as FormData).keys()].at(-1)).toBe("file");
    }
    const detect = seen.find((r) => r.url.pathname.endsWith("/face-detect"))!;
    expect(detect.body).toMatchObject({ model: "wan2.2-s2v-detect", input: { image_url: expect.stringMatching(/^oss:\/\/dashscope-instant\/abc\/wan2\.2-s2v-detect\//) } });
    expect(detect.headers.get("x-dashscope-ossresourceresolve")).toBe("enable");
    const started = seen.find((r) => r.url.pathname.endsWith("/video-synthesis"))!;
    expect(started.headers.get("x-dashscope-async")).toBe("enable");
    expect(started.body).toMatchObject({ model: "wan2.2-s2v", input: { image_url: expect.stringMatching(/^oss:\/\//), audio_url: expect.stringMatching(/\.wav$/) }, parameters: { resolution: "480P" } });
    expect(await ds.status!("talking", taskId, ctx)).toEqual({ status: "succeeded", urls: ["https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/x.mp4?Expires=1&Signature=abc"] });
    keyStaysHome(seen, ["dashscope.aliyuncs.com"]);

    const noFace = service(false);
    await rejects(ds.create!("talking", { model: "wan2.2-s2v", image: PHOTO, audio: wav(3) }, ctxOf(noFace.fetchImpl, "cn")), "failed", /人像检测/);
    expect(noFace.seen.some((r) => r.url.pathname.endsWith("/video-synthesis"))).toBe(false);
  });

  it("estimates per second of speech plus the face check", () => {
    expect(ds.estimate!("talking", { model: "wan2.2-s2v", resolution: "480P", seconds: 10 })).toBeCloseTo((0.5 * 10 + 0.004) * CNY, 9);
    expect(ds.estimate!("talking", { model: "wan2.2-s2v", resolution: "720P", audio: wav(5) })).toBeCloseTo((0.9 * 5 + 0.004) * CNY, 9);
    expect(() => ds.estimate!("talking", { model: "wan2.2-s2v", seconds: 25 })).toThrow(VendorError);
    expect(ds.estimate!("talking", { model: "heygen-avatar-iv", seconds: 5 })).toBeNull();
  });
});

describe("HeyGen (Avatar IV)", () => {
  const hg = VENDORS.heygen;
  const service = () => fake((r) => {
    if (r.url.pathname === "/v2/user/remaining_quota") return json({ data: { remaining_quota: 1200 } });
    if (r.url.pathname === "/v3/assets") return json({ data: { id: "asset_0001" } });
    if (r.url.pathname === "/v3/videos" && r.method === "POST") return json({ data: { video_id: "vid_0001" } });
    if (r.url.pathname === "/v3/videos/vid_0001") return json({ data: { status: "completed", video_url: "https://files.heygen.ai/v.mp4" } });
    if (r.url.pathname === "/v3/videos/vid_0002") return json({ data: { status: "failed", failure_message: "No face found" } });
    return unexpected(r);
  });

  it("checks the key on the remaining quota, with the key as X-Api-Key", async () => {
    const { fetchImpl, seen } = service();
    expect(await hg.check(ctxOf(fetchImpl))).toEqual({ ok: true, models: ["heygen-avatar-iv"] });
    expect(seen[0]!.headers.get("x-api-key")).toBe(KEY);
    expect(seen[0]!.headers.get("authorization")).toBeNull();
    const bad = fake(() => json({ error: { code: "unauthorized", message: "invalid" } }, 401));
    expect((await hg.check(ctxOf(bad.fetchImpl))).ok).toBe(false);
  });

  it("uploads the speech, sends the photo, and reads the result", async () => {
    const { fetchImpl, seen } = service();
    const ctx = ctxOf(fetchImpl);
    const { taskId } = await hg.create!("talking", { model: "heygen-avatar-iv", resolution: "1080p", image: PHOTO, audio: wav(5.24), consent: true }, ctx);
    expect(taskId).toBe("vid_0001");
    expect((seen[0]!.body as FormData).get("file")).toBeInstanceOf(Blob);
    expect(seen[1]!.body).toEqual({ type: "image", image: { type: "base64", media_type: "image/jpeg", data: PHOTO.split(",")[1] }, audio_asset_id: "asset_0001", title: PRODUCT.name, resolution: "1080p", aspect_ratio: "auto", expressiveness: "low" });
    expect(await hg.status!("talking", taskId, ctx)).toEqual({ status: "succeeded", urls: ["https://files.heygen.ai/v.mp4"] });
    expect(await hg.status!("talking", "vid_0002", ctx)).toMatchObject({ status: "failed", error: expect.stringMatching(/No face/) });
    expect(hg.estimate!("talking", { model: "heygen-avatar-iv", resolution: "720p", seconds: 5.24 })).toBeCloseTo(0.05 * 5.24, 9);
    keyStaysHome(seen, ["api.heygen.com"]);
  });
});

describe("WaveSpeed (InfiniteTalk, 可灵 Avatar)", () => {
  const wsp = VENDORS.wavespeed;
  const service = () => {
    let n = 0;
    return fake((r) => {
      if (r.url.pathname === "/api/v3/balance") return json({ code: 200, message: "success", data: { balance: 0 } });
      if (r.url.pathname === "/api/v3/media/upload/binary") return json({ code: 200, data: { download_url: `https://d1.cloudfront.net/f${++n}.bin` } });
      if (r.url.pathname === "/api/v3/wavespeed-ai/infinitetalk" || r.url.pathname === "/api/v3/kwaivgi/kling-v2-ai-avatar-standard") return json({ code: 200, data: { id: "pred_0001", status: "created" } });
      if (r.url.pathname === "/api/v3/predictions/pred_0001/result") return json({ code: 200, data: { status: "completed", outputs: ["https://d1.cloudfront.net/out.mp4"] } });
      return unexpected(r);
    });
  };

  it("checks the key on the balance (an empty wallet still saves the key)", async () => {
    const { fetchImpl, seen } = service();
    expect(await wsp.check(ctxOf(fetchImpl))).toEqual({ ok: true, models: ["infinitetalk", "kling-avatar-v2-std"] });
    expect(seen[0]!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    const bad = fake(() => json({ code: 401, message: "Unauthorized" }, 401));
    expect((await wsp.check(ctxOf(bad.fetchImpl))).ok).toBe(false);
  });

  it("puts photo and speech in its store, calls the model by its path, and reads the result", async () => {
    const { fetchImpl, seen } = service();
    const ctx = ctxOf(fetchImpl);
    const { taskId } = await wsp.create!("talking", { model: "infinitetalk", resolution: "720p", image: PHOTO, audio: wav(7.2), consent: true }, ctx);
    expect(seen.find((r) => r.url.pathname === "/api/v3/wavespeed-ai/infinitetalk")!.body).toEqual({ image: expect.stringMatching(/^https:\/\/d1\.cloudfront\.net\//), audio: expect.stringMatching(/^https:\/\//), resolution: "720p" });
    expect(await wsp.status!("talking", taskId, ctx)).toEqual({ status: "succeeded", urls: ["https://d1.cloudfront.net/out.mp4"] });
    await wsp.create!("talking", { model: "kling-avatar-v2-std", image: PHOTO, audio: wav(4.1) }, ctx);
    expect(seen.find((r) => r.url.pathname === "/api/v3/kwaivgi/kling-v2-ai-avatar-standard")!.body).not.toHaveProperty("resolution");
    keyStaysHome(seen, ["api.wavespeed.ai"]);
  });

  it("estimates whole seconds, InfiniteTalk at least 3", () => {
    expect(wsp.estimate!("talking", { model: "infinitetalk", resolution: "480p", seconds: 2.2 })).toBeCloseTo(3 * 0.03, 9);
    expect(wsp.estimate!("talking", { model: "infinitetalk", resolution: "720p", seconds: 7.2 })).toBeCloseTo(8 * 0.06, 9);
    expect(wsp.estimate!("talking", { model: "kling-avatar-v2-std", seconds: 4.1 })).toBeCloseTo(5 * 0.056, 9);
  });
});

// ---------------------------------------------------------------------------- all six

describe("the vendor table and the shared guard", () => {
  it("has six untested-with-real-keys vendors whose model keys are unique and found by vendorOf", () => {
    expect(Object.keys(VENDORS).sort()).toEqual(["dashscope", "elevenlabs", "evolink", "heygen", "minimax", "wavespeed"]);
    const keys: string[] = [];
    for (const [id, a] of Object.entries(VENDORS)) {
      expect(a.id).toBe(id);
      expect(a.verified).toBe(false);
      for (const e of a.catalog()) { keys.push(e.key); expect(vendorOf(e.key)).toBe(id); }
    }
    expect(new Set(keys).size).toBe(keys.length);
    expect(vendorOf("seedance-2.5")).toBe("evolink");
    expect(vendorOf("speech-2.8-hd")).toBe("minimax");
    expect(vendorOf("nope")).toBeUndefined();
  });

  it("refuses plain http and foreign hosts before anything is sent, and follows no redirect", async () => {
    const { fetchImpl, seen } = fake(() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }));
    const V = { name: "EvoLink", hosts: ["api.evolink.ai"], site: "x" };
    await rejects(request(V, ctxOf(fetchImpl), "http://api.evolink.ai/v1/models", { headers: { Authorization: `Bearer ${KEY}` } }), "failed");
    await rejects(request(V, ctxOf(fetchImpl), "https://evil.example/v1/models", { headers: { Authorization: `Bearer ${KEY}` } }), "failed");
    expect(seen).toHaveLength(0);
    expect(await VENDORS.evolink.check(ctxOf(fetchImpl))).toMatchObject({ ok: false, message: expect.stringMatching(/转去了别的地址/) });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.redirect).toBe("manual");
  });

  it("says a timeout and a dead line in Chinese, without the key", async () => {
    const slow = (async () => { throw new DOMException("timed out", "TimeoutError"); }) as unknown as typeof fetch;
    expect(await VENDORS.heygen.check(ctxOf(slow))).toMatchObject({ ok: false, message: expect.stringMatching(/太久没有回应/) });
    const dead = (async () => { throw new TypeError(`fetch failed for ${KEY}`); }) as unknown as typeof fetch;
    const r = await VENDORS.wavespeed.check(ctxOf(dead));
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/连不上/) });
    expect(r.ok ? "" : r.message).not.toContain(KEY);
  });
});
