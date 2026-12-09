// the app's data and the toolkit's voice profiles point at empty folders: no real voice of the user is read, nothing is paid
const saved = vi.hoisted(() => {
  const before = { home: process.env.AICUT_HOME, voice: process.env.AICUT_VOICE_TOOLKIT_HOME };
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-voices-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  process.env.AICUT_VOICE_TOOLKIT_HOME = `${root}/voice-toolkit`;
  return { before, root };
});
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PRODUCT } from "../src/core/product.ts";
import { FFMPEG, FFPROBE } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { speak, voiceSetup } from "../src/server/voice.ts";
import { prepare, settingsOf, TONES, withoutTags } from "../src/server/voices/delivery.ts";
import { Voices } from "../src/server/voices/hub.ts";
import { adoptLocalizeVoices, useSharedVoices } from "../src/server/voices/index.ts";
import { lineCredits, platformVoice, type PlatformDeps } from "../src/server/voices/platform.ts";
import { registerVoiceRoutes } from "../src/server/voices/routes.ts";
import { rateLimited, readWithToolkit, type Ran, type ToolkitRead } from "../src/server/voices/toolkit.ts";
import { writeSettings } from "../src/server/services.ts";
import { PlatformError } from "../src/server/generate/client.ts";
import { readUsage, summarize } from "../src/server/usage.ts";
import type { CloneVendor } from "../src/server/voices/types.ts";
import { refOf, speakId, type ProviderCard } from "../src/web/voices/api.ts";
import { matches, sections, voiceLabel, withDefault } from "../src/web/voices/catalog.ts";
import { chosenVendor, defaultVendor, vendorLabel } from "../src/web/voices/clone-vendors.ts";
import { cloneLang, FOREIGN, langLabel } from "../src/web/voices/langs.ts";

afterAll(async () => {
  useSharedVoices(null);
  await rm(saved.root, { recursive: true, force: true });
  for (const [k, v] of [["AICUT_HOME", saved.before.home], ["AICUT_VOICE_TOOLKIT_HOME", saved.before.voice]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

let dir = "";
let tone = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "voices-"));
  tone = join(dir, "tone.mp3");
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=330:duration=1", tone]);
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

const audioInfo = async (file: string) => {
  const r = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=sample_rate,channels,codec_name", "-of", "csv=p=0", file]);
  return r.stdout.trim();
};

describe("我的声音 through the local voice toolkit: waits and retries the same way for every workbench", () => {
  const limited = "✗ MiniMax 合成失败：HTTP 429 Throttling.RateQuota Requests rate limit exceeded, please try again later.";
  /** a toolkit that fails `fails` times with `error`, then writes the line */
  const toolkit = (fails: number, error = limited) => {
    const calls: ToolkitRead[] = [];
    const script = async (i: ToolkitRead): Promise<Ran> => {
      calls.push(i);
      if (calls.length <= fails) return { code: 1, stdout: "", stderr: error };
      await writeFile(i.out, "audio");
      return { code: 0, stdout: "✓ 已生成\n本次花费约 0.03 元", stderr: "" };
    };
    return { calls, script };
  };
  const line = (name: string): ToolkitRead => ({ text: "你好", profile: "lin", service: "minimax", out: join(dir, `${name}.wav`) });

  it("waits when 百炼's per-minute quota refuses a line (HTTP 429, nothing charged) and reads it again", async () => {
    const t = toolkit(2);
    expect(await readWithToolkit(line("quota"), { script: t.script, retries: [1, 1], waits: [1, 1, 1] })).toEqual({ costYuan: 0.03 });
    expect(t.calls).toHaveLength(3);
    // still refused after every wait: the service's own words
    const never = toolkit(99);
    await expect(readWithToolkit(line("quota-2"), { script: never.script, retries: [1, 1], waits: [1, 1, 1] })).rejects.toThrow(/用你的声音配音失败.*429/);
    expect(never.calls).toHaveLength(4);
    expect(rateLimited(limited)).toBe(true);
    expect(rateLimited("HTTP 500 InternalError")).toBe(false);
  });

  it("tries the service's own errors twice more; a refusal (key, balance, limit) is not tried again", async () => {
    const busy = toolkit(2, "✗ MiniMax 合成失败：HTTP 500 InternalError");
    await readWithToolkit(line("busy"), { script: busy.script, retries: [1, 1], waits: [1] });
    expect(busy.calls).toHaveLength(3);
    const broke = toolkit(99, "✗ 余额不足，请充值");
    await expect(readWithToolkit(line("broke"), { script: broke.script, retries: [1, 1], waits: [1] })).rejects.toThrow(/余额不足/);
    expect(broke.calls).toHaveLength(1);
  });

  it("cancelling stops the wait", async () => {
    const stop = new AbortController();
    const t = toolkit(99);
    const waiting = readWithToolkit({ ...line("cancel"), signal: stop.signal }, { script: t.script, retries: [1], waits: [60_000] });
    setTimeout(() => stop.abort(new Error("已取消")), 20);
    await expect(waiting).rejects.toThrow(/已取消/);
  });

  it("reads at most two lines at once, across workbenches", async () => {
    let active = 0;
    let most = 0;
    const script = async (i: ToolkitRead): Promise<Ran> => {
      most = Math.max(most, ++active);
      await new Promise((wait) => setTimeout(wait, 10));
      await writeFile(i.out, "audio");
      active--;
      return { code: 0, stdout: "", stderr: "" };
    };
    await Promise.all([0, 1, 2, 3, 4].map((n) => readWithToolkit(line(`many-${n}`), { script, retries: [], waits: [] })));
    expect(most).toBe(2);
  });
});

describe("platform voices for 剪辑台 and 混剪台 (speak, mocked platform)", { timeout: 30_000 }, () => {
  interface Sent { method: string; path: string; body?: Record<string, unknown> }
  const listing = {
    choice: true,
    models: [
      { key: "speech-2.8-hd", kind: "speech", display_name: "MiniMax-Speech-2.8-HD", per_10k_chars: 50, han_weight: 2, languages: ["zh", "en"], max_input_chars: 3000, cross_border: false },
      { key: "eleven-v3", kind: "speech", display_name: "ElevenLabs-v3", per_10k_chars: 100, han_weight: 1, languages: ["en", "zh"], max_input_chars: 3000, cross_border: true, delivery: ["stability", "style", "speed", "context", "tags", "seed", "volume"] },
    ],
    data: [],
  };
  const sent: Sent[] = [];
  let spent: Array<[string, number, boolean]> = [];
  beforeAll(async () => {
    const mp3 = (await readFile(tone)).toString("base64");
    const deps: PlatformDeps = {
      call: (async (method: string, path: string, body?: Record<string, unknown>) => {
        sent.push({ method, path, body });
        if (path === "/v1/models") return listing;
        if (path.startsWith("/v1/audio/voices")) {
          return path.includes("speech-2.8-hd")
            ? { voices: [{ id: "Chinese_Calm", name: "沉稳男声", language: "zh", kind: "system" }] }
            : { voices: [{ id: "vc_me", name: "我复刻的声音", language: null, kind: "cloned" }] };
        }
        return { audio: `data:audio/mpeg;base64,${mp3}`, format: "mp3" };
      }) as never,
      countSpend: async (ref, credits, undo = false) => { spent.push([ref, credits, undo]); },
      limits: async () => ({ perCard: 10, perDay: 100, spentToday: 0 }),
    };
    hub = new Voices(join(dir, "hub"), { platform: platformVoice(deps) });
    useSharedVoices(hub);
  });
  let hub: Voices;
  const speeches = () => sent.filter((s) => s.path === "/v1/audio/speech");

  it("reads with a MiniMax voice in China: 48 kHz WAV, the credits it cost, counted against today's limit, cached", async () => {
    const out = join(dir, "editor-voice");
    const r = await speak("你好世界", { voice: "platform:speech-2.8-hd::Chinese_Calm", dir: out });
    const credits = lineCredits("你好世界", 50, 2);
    expect(r).toMatchObject({ voice: "platform:speech-2.8-hd::Chinese_Calm", voiceName: "沉稳男声", provider: "speech-2.8-hd", credits });
    expect(r.seconds).toBeGreaterThan(0.9);
    expect(await audioInfo(r.file)).toBe("pcm_s16le,48000,2");
    expect(speeches().at(-1)!.body).toMatchObject({ model: "speech-2.8-hd", voice: "Chinese_Calm", input: "你好世界", language: "zh-CN" });
    expect(spent).toEqual([[speeches().at(-1)!.body!.client_ref, credits, false]]);
    // the same line again: from the cache, nothing asked, nothing charged
    const again = await speak("你好世界", { voice: "platform:speech-2.8-hd::Chinese_Calm", dir: out });
    expect(again.file).toBe(r.file);
    expect(again.credits).toBeUndefined();
    expect(speeches()).toHaveLength(1);
    expect(spent).toHaveLength(1);
  });

  it("the AI reads with a voice abroad (ElevenLabs) too, without a click in the window", async () => {
    const r = await speak("Hello", { voice: "platform:eleven-v3::vc_me", dir: join(dir, "abroad"), lang: "en-US" });
    expect(r).toMatchObject({ voiceName: "我复刻的声音", provider: "eleven-v3", credits: lineCredits("Hello", 100) });
    expect(speeches().at(-1)!.body).toMatchObject({ model: "eleven-v3", voice: "vc_me", language: "en-US" });
    expect(speeches().at(-1)!.body).not.toHaveProperty("voice_settings");
  });

  it("reads a line the way the AI asked: what the model takes, tags kept, the lines around it along", async () => {
    const out = join(dir, "delivery");
    const voice = "platform:eleven-v3::vc_me";
    const text = "[excited] It's finally here!";
    const context = { previous: "We waited all year.", next: "Let's open it." };
    const r = await speak(text, { voice, dir: out, lang: "en-US", delivery: { tone: "upbeat", similarity: 0.9 }, context });
    // v3 takes no similarity (not listed for it), so it is not sent; the tag is paid for like any characters
    expect(speeches().at(-1)!.body).toMatchObject({
      input: text, speed: 1.05, voice_settings: { stability: 0.3, style: 0.35 }, previous_text: context.previous, next_text: context.next,
    });
    expect(speeches().at(-1)!.body!.voice_settings).not.toHaveProperty("similarity");
    expect(r.credits).toBe(lineCredits(text, 100));
    const asked = speeches().length;
    // other lines around it: the same read, from the cache (editing one line does not pay for its neighbours)
    expect((await speak(text, { voice, dir: out, lang: "en-US", delivery: { tone: "upbeat", similarity: 0.9 }, context: { next: "Something else." } })).file).toBe(r.file);
    expect(speeches()).toHaveLength(asked);
    // another way of reading it is another read
    expect((await speak(text, { voice, dir: out, lang: "en-US", delivery: { tone: "serious" } })).file).not.toBe(r.file);
    expect(speeches()).toHaveLength(asked + 1);
    expect(speeches().at(-1)!.body!.client_ref).not.toBe(speeches().at(-2)!.body!.client_ref);
  });

  it("a model the platform does not describe gets a speed only, and no audio tags it would read aloud", async () => {
    await speak("[sighs] 好吧，我们开始。", { voice: "platform:speech-2.8-hd::Chinese_Calm", dir: join(dir, "basic"), delivery: { tone: "upbeat" }, context: { previous: "上一句" } });
    const body = speeches().at(-1)!.body!;
    expect(body).toMatchObject({ input: "好吧，我们开始。", speed: 1.05 });
    for (const k of ["voice_settings", "previous_text", "next_text", "seed"]) expect(body).not.toHaveProperty(k);
  });

  it("a platform voice picked as the default in 设置 › 配音 reads when no voice is named", async () => {
    await writeSettings({ voiceDefault: "platform:speech-2.8-hd::Chinese_Calm" });
    try {
      const setup = await voiceSetup();
      expect(setup.defaultId).toBe("platform:speech-2.8-hd::Chinese_Calm");
      expect(setup.voices.every((v) => v.kind === "system")).toBe(true);
      const r = await speak("默认的声音", { dir: join(dir, "default-voice") });
      expect(r).toMatchObject({ voice: "platform:speech-2.8-hd::Chinese_Calm", provider: "speech-2.8-hd", credits: lineCredits("默认的声音", 50, 2) });
    } finally {
      await writeSettings({ voiceDefault: undefined });
    }
  });

  it("a voice cloned here keeps its consent, and shows what the platform says of it now (abroad, group)", async () => {
    // a record kept from before the platform said which voices are abroad
    const file = join(dir, "hub", "cloned-voices.json");
    const record = { id: "eleven-v3::vc_me", name: "我", locale: "multi", provider: "platform", tags: ["复刻"], owner: "我", relation: "self", consentAt: "2026-11-02T10:00:00.000Z", statement: "…", sample: "/tmp/me.wav" };
    await mkdir(join(dir, "hub"), { recursive: true });
    await writeFile(file, JSON.stringify([record]));
    try {
      const v = (await hub.voices("platform", undefined, true)).find((x) => x.id === "eleven-v3::vc_me");
      expect(v).toMatchObject({ abroad: true, cloned: true, name: "我复刻的声音", owner: "我", relation: "self", consentAt: record.consentAt });
    } finally {
      await rm(file, { force: true });
      await hub.voices("platform", undefined, true);
    }
  });

  it("lists which platform voices are abroad, so pickers can say the text leaves China", async () => {
    const voices = await hub.voices("platform");
    expect(voices.find((v) => v.id === "eleven-v3::vc_me")).toMatchObject({ abroad: true, cloned: true });
    expect(voices.find((v) => v.id === "speech-2.8-hd::Chinese_Calm")?.abroad).toBeUndefined();
  });

  it("the voices settings and the AI list stay as they were: 我的声音 (none set up here) and the Mac's voices", async () => {
    const setup = await voiceSetup();
    expect(setup.voices.every((v) => v.kind === "system")).toBe(true);
    expect(setup.toolkit.key).toBe(false);
    expect(setup.toolkit.detail).toBeTruthy();
    expect(setup.voices.some((v) => v.id === setup.defaultId) || setup.voices.length === 0).toBe(true);
  });
});

describe("how a line is read (delivery.ts): tones, numbers, what each model takes", () => {
  it("a tone's starting values, the numbers given on top, each within its range", () => {
    expect(settingsOf({ tone: "upbeat" })).toEqual(TONES.upbeat.settings);
    expect(settingsOf({ tone: "steady", stability: 0.2, speed: 9, style: -1, seed: 12.4 })).toEqual({ stability: 0.2, style: 0, speed: 2, seed: 12 });
    expect(settingsOf(undefined)).toEqual({});
  });

  it("only what the model takes; tags out of the text and the context for a model that would read them", () => {
    expect(prepare(["speed"], "[laughs] Hi there [sighs].", { tone: "warm", speed: 1.1 }, { previous: "Before." })).toEqual({ text: "Hi there.", settings: { speed: 1.1 } });
    expect(prepare([], "Hi.", { tone: "warm" })).toEqual({ text: "Hi." });
    const long = "x".repeat(1500);
    const p = prepare(["context", "tags"], "[whispers] Hi.", undefined, { previous: `start ${long} END`, next: `BEGIN ${long}` });
    expect(p.text).toBe("[whispers] Hi.");
    expect(p.context!.previous!.endsWith("END")).toBe(true);
    expect(p.context!.next!.startsWith("BEGIN")).toBe(true);
    expect(p.context!.previous).toHaveLength(1000);
  });

  it("takes out only the audio tags, not other brackets", () => {
    expect(withoutTags("Book [laughs] two, [Act 1] and 【第一幕】.")).toBe("Book two, [Act 1] and 【第一幕】.");
    expect(withoutTags("No tags here.")).toBe("No tags here.");
  });
});

describe("多语言台's voices move into the hub", () => {
  it("copies 我的录音, cloned voices and lines already read once; the originals stay", async () => {
    const from = join(dir, "old-localize");
    const to = join(dir, "voices");
    await mkdir(join(from, "recordings"), { recursive: true });
    await mkdir(join(from, "dub-cache"), { recursive: true });
    const rec = { id: "rec_abc", name: "我的声音 · 中文", owner: "我", lang: "zh", source: "mic", seconds: 61.2, createdAt: "2026-11-02T10:00:00.000Z", checks: [] };
    await writeFile(join(from, "recordings", "recordings.json"), JSON.stringify([rec]));
    await run(FFMPEG, ["-y", "-v", "error", "-i", tone, "-ar", "48000", "-ac", "1", join(from, "recordings", "rec_abc.wav")]);
    const clone = { id: "eleven-v3::vc_me", name: "我", locale: "multi", provider: "platform", tags: ["复刻"], cloned: true, owner: "林夏", relation: "self", consentAt: "2026-11-02T10:05:00.000Z", statement: "我确认", sample: "/x.wav" };
    await writeFile(join(from, "cloned-voices.json"), JSON.stringify([clone]));
    await writeFile(join(from, "dub-cache", `${"a".repeat(24)}.wav`), "line");
    // a copy cut short last time is made again
    await mkdir(join(to, "lines.part"), { recursive: true });
    await writeFile(join(to, "lines.part", "half"), "x");

    expect(adoptLocalizeVoices(from, to)).toEqual(["recordings", "cloned-voices.json", "dub-cache"]);
    const hub = new Voices(to);
    expect((await hub.recordings.list()).map((r) => r.id)).toEqual(["rec_abc"]);
    expect(existsSync(await hub.recordings.path("rec_abc"))).toBe(true);
    expect((await hub.cloned()).map((v) => [v.id, v.owner])).toEqual([["eleven-v3::vc_me", "林夏"]]);
    expect(existsSync(join(hub.cacheDir, `${"a".repeat(24)}.wav`))).toBe(true);
    expect(existsSync(join(to, "lines.part"))).toBe(false);
    for (const left of ["recordings/recordings.json", "cloned-voices.json", "dub-cache"]) expect(existsSync(join(from, left))).toBe(true);
    // only once: a recording deleted in the hub later does not come back
    await hub.recordings.remove("rec_abc");
    expect(adoptLocalizeVoices(from, to)).toEqual([]);
    expect(await new Voices(to).recordings.list()).toEqual([]);
  });

  it("nothing to copy on a new Mac", () => {
    expect(adoptLocalizeVoices(join(dir, "no-such-folder"), join(dir, "fresh-voices"))).toEqual([]);
    expect(existsSync(join(dir, "fresh-voices"))).toBe(true);
  });
});

describe("the hub's routes (/api/voices, and 多语言台's dub/…)", () => {
  const app = new Hono();
  app.onError((err, c) => c.json({ error: err.message }, 400));
  const fake = { ...platformVoice(), status: async () => ({ ready: true }), canClone: async () => "可以复刻", voices: async () => [{ id: "m::v", name: "V", locale: "en-US", provider: "platform" as const, tags: [] }] };
  beforeAll(() => { registerVoiceRoutes(app, "/api/voices", new Voices(join(dir, "routes-hub"), { platform: fake }), { sample: () => "Hello" }); });
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/voices/${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" || body instanceof Blob ? body : JSON.stringify(body) }) });

  it("lists services and voices; what costs money or cannot be undone needs the window", async () => {
    expect(await (await call("GET", "gate")).json()).toEqual({ windowOnly: true });
    const cards = (await (await call("GET", "providers")).json()) as Array<{ id: string; configured: boolean; cloning: string | null }>;
    expect(cards.map((c) => c.id)).toEqual(["macos", "app", "platform"]);
    expect(cards.find((c) => c.id === "platform")).toMatchObject({ configured: true, cloning: "可以复刻" });
    expect(((await (await call("GET", "list?provider=platform&lang=en-US")).json()) as Array<{ id: string }>).map((v) => v.id)).toEqual(["m::v"]);
    expect((await call("POST", "preview", { provider: "platform", voiceId: "m::v", lang: "en-US" })).status).toBe(403);
    expect((await call("POST", "clone", { provider: "platform", name: "我", recordingId: "rec_x", lang: "en-US", consent: {} })).status).toBe(403);
    expect((await call("DELETE", "cloned/platform/m%3A%3Av")).status).toBe(403);
    expect(await (await call("GET", "list?provider=elevenlabs")).json()).toMatchObject({ error: expect.stringContaining(PRODUCT.platform.nameZh) });
  });

  it("keeps a recording sent as a file, and deletes it", async () => {
    const wav = join(dir, "take.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=2", wav]);
    const data = await readFile(wav);
    const r = await call("POST", "recordings?filename=客户录音.wav&owner=王女士&lang=en&source=file", new Blob([data]), { "content-type": "audio/wav", "content-length": String(data.length) });
    const rec = (await r.json()) as { id: string; name: string; owner: string; originalName: string; checks: Array<{ id: string }> };
    expect(rec).toMatchObject({ name: "客户录音", owner: "王女士", originalName: "客户录音.wav" });
    expect(rec.checks.map((c) => c.id)).toContain("short");
    const audio = await call("GET", `recordings/${rec.id}/audio`, undefined, { range: "bytes=0-3" });
    expect(audio.status).toBe(206);
    expect(Buffer.from(await audio.arrayBuffer()).toString("ascii")).toBe("RIFF");
    expect(((await (await call("GET", "recordings")).json()) as unknown[]).length).toBe(1);
    await call("DELETE", `recordings/${rec.id}`);
    expect(await (await call("GET", "recordings")).json()).toEqual([]);
  });
});

describe("配音中心's page helpers (src/web/voices)", () => {
  it("turns a hub voice into the id speak() takes, and back", () => {
    for (const [provider, voiceId, id] of [["macos", "Tingting", "Tingting"], ["app", "clone:linxia", "clone:linxia"], ["platform", "speech-2.8-hd::Chinese_Calm", "platform:speech-2.8-hd::Chinese_Calm"]] as const) {
      expect(speakId(provider, voiceId)).toBe(id);
      expect(refOf(id)).toEqual({ provider, voiceId });
    }
  });

  it("lists 我的声音, then the platform's models (cloned voices first, price and whether abroad), then the Mac", () => {
    const card = (id: ProviderCard["id"], name: string): ProviderCard => ({ id, name, vendor: "", local: id === "macos", blurb: "", cloning: null, configured: true, detail: null });
    const list = sections([card("macos", "Mac"), card("app", "我的声音（通用配音）"), card("platform", "平台配音")], {
      macos: [{ id: "Tingting", name: "Tingting", locale: "zh_CN", provider: "macos", tags: ["高品质"] }],
      app: [{ id: "clone:linxia", name: "林夏", locale: "multi", provider: "app", tags: ["MiniMax"], cloned: true }],
      platform: [
        { id: "speech-2.8-hd::calm", name: "沉稳男声", locale: "zh", provider: "platform", tags: [], gender: "male", group: "MiniMax-Speech-2.8-HD · 约 50 积分/万字" },
        { id: "eleven-v3::vc_me", name: "我", locale: "multi", provider: "platform", tags: ["复刻"], cloned: true, abroad: true, group: "我复刻的声音 · ElevenLabs-v3 · 约 100 积分/万字 · 境外" },
      ],
    });
    expect(list.map((s) => [s.title, s.note])).toEqual([
      ["我的声音（通用配音）", expect.stringContaining("元/分钟")],
      ["我复刻的声音 · ElevenLabs-v3", "约 100 积分/万字 · 境外，文字会出境"],
      ["MiniMax-Speech-2.8-HD", "约 50 积分/万字 · 国内"],
      ["Mac 系统声音", expect.stringContaining("免费")],
    ]);
    expect(voiceLabel(list[2]!.voices[0]!)).toBe("沉稳男声 · 男声");
    expect(voiceLabel(list[1]!.voices[0]!)).toBe("我 · 复刻");
    expect(matches(list[1]!.voices[0]!, "elevenlabs")).toBe(true);
    expect(matches(list[2]!.voices[0]!, "女")).toBe(false);
    // a service with no voices for this language is left out
    expect(sections([card("macos", "Mac")], { macos: [] })).toEqual([]);
  });

  it("knows 多语言台's markets as the foreign languages", () => {
    expect(FOREIGN).toHaveLength(18);
    expect(langLabel("ar-SA")).toBe("阿拉伯语 · 沙特 / 海湾");
    expect(langLabel("zh-CN")).toBe("中文");
    expect([cloneLang("en"), cloneLang("zh"), cloneLang("ja-JP")]).toEqual(["en-US", "zh", "ja-JP"]);
  });

  it("sets or takes out one language's default voice without touching the others", () => {
    const was = { "en-US": "Samantha", "ja-JP": "Kyoko" };
    expect(withDefault(was, "ar-SA", "platform:m::v")).toEqual({ "en-US": "Samantha", "ja-JP": "Kyoko", "ar-SA": "platform:m::v" });
    expect(withDefault(was, "en-US", "clone:linxia")).toEqual({ "en-US": "clone:linxia", "ja-JP": "Kyoko" });
    expect(withDefault(was, "ja-JP", undefined)).toEqual({ "en-US": "Samantha" });
    expect(withDefault(undefined, "en-US", undefined)).toEqual({});
    expect(was).toEqual({ "en-US": "Samantha", "ja-JP": "Kyoko" });
  });
});

// The platform says who can clone, the user picks one
describe("cloning with a choice of services (mocked platform)", () => {
  interface Sent { method: string; path: string; body?: Record<string, unknown> }
  const speech = (key: string, name: string, vendor: string, more: Record<string, unknown>) => ({ key, kind: "speech", display_name: name, vendor, per_10k_chars: 50, han_weight: 1, languages: ["zh", "en"], max_input_chars: 3000, cloning: true, voices_per_client: 5, ...more });
  const minimax = [
    speech("speech-2.8-turbo", "MiniMax-Speech-2.8-Turbo", "MiniMax", { clone_credits: 130, cross_border: false }),
    speech("speech-2.8-hd", "MiniMax-Speech-2.8-HD", "MiniMax", { clone_credits: 130, cross_border: false }),
  ];
  const eleven = [
    speech("eleven-flash-v2.5", "ElevenLabs-Flash-v2.5", "ElevenLabs", { clone_credits: 0, cross_border: true }),
    speech("eleven-multilingual-v2", "ElevenLabs-Multilingual-v2", "ElevenLabs", { clone_credits: 0, cross_border: true }),
  ];
  const vendorOf = (key: string) => (key.startsWith("speech") ? "MiniMax" : "ElevenLabs");

  /** the platform: makes a voice per clone and lists it under every model of the service that made it */
  const platform = (models: unknown[], o: { limits?: Partial<Awaited<ReturnType<PlatformDeps["limits"]>>>; listing?: (model: string) => unknown; cloning?: () => void } = {}) => {
    const sent: Sent[] = [];
    const counted: Array<[string, number]> = [];
    const made: Array<{ id: string; name: string; vendor: string }> = [];
    const answer = (s: Sent): unknown => {
      if (s.path === "/v1/models") return { choice: true, models, data: [] };
      if (s.method === "DELETE") return { deleted: true };
      if (s.method === "POST") {
        o.cloning?.();
        const model = String(s.body!.model);
        const voice = { id: `vc_${made.length + 1}`, name: String(s.body!.name), vendor: vendorOf(model) };
        made.push(voice);
        return { id: voice.id, name: voice.name, kind: "cloned", model, requires_verification: false };
      }
      const model = decodeURIComponent(s.path.split("model=")[1]!);
      return o.listing?.(model) ?? { voices: made.filter((v) => v.vendor === vendorOf(model)).map((v) => ({ id: v.id, name: v.name, language: "multi", kind: "cloned" })) };
    };
    const deps: PlatformDeps = {
      call: (async (method: string, path: string, body?: unknown) => { const s = { method, path, body: body as Record<string, unknown> | undefined }; sent.push(s); return answer(s); }) as PlatformDeps["call"],
      countSpend: async (ref: string, credits: number, back?: boolean) => { counted.push([ref, back ? -credits : credits]); },
      limits: async () => ({ perCard: 200, perDay: 600, spentToday: 0, ...o.limits }),
    };
    return { p: platformVoice(deps), sent, counted };
  };
  const consent = { owner: "林夏", relation: "self" as const, agreed: true };
  const input = { name: "林夏", sample: Buffer.from("RIFF-sample"), sampleName: "sample.wav", lang: "zh", consent: { owner: "林夏", relation: "self" as const, statement: "我确认……" } };
  const posts = (sent: Sent[]) => sent.filter((s) => s.method === "POST");
  let take = "";
  beforeAll(async () => {
    take = join(dir, "vendor-take.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=2", take]);
  });

  it("offers each service once, with what a clone costs and whether it is abroad", async () => {
    const { p } = platform([...minimax, ...eleven]);
    const vendors = await p.cloneVendors!();
    expect(vendors.map(({ name, credits, abroad }) => ({ name, credits, abroad }))).toEqual([{ name: "ElevenLabs", credits: 0, abroad: true }, { name: "MiniMax", credits: 130, abroad: false }]);
    expect(vendors[0]!.note).toMatch(/ElevenLabs 在境外：录音和之后配音的文字都会出境/);
    expect(vendors[1]!.note).toMatch(/MiniMax-Speech-2\.8-HD、MiniMax-Speech-2\.8-Turbo 都能用这个声音.*最多存 5 个.*复刻一次 130 积分/);
    expect(vendors[1]!.note).not.toMatch(/境外|出境/);
    for (const v of vendors) expect(v.note).toMatch(/换一家是重新复刻/);
    expect(await p.canClone!()).toMatch(/ElevenLabs、MiniMax/);
  });

  it("clones with the chosen service: its model, its credits in the ledger, its group, tagged 复刻", async () => {
    const { p, sent, counted } = platform([...minimax, ...eleven]);
    const ledger = join(dir, "vendor-ledger");
    const hub = new Voices(join(dir, "vendor-hub"), { platform: { ...p, status: async () => ({ ready: true }) } }, ledger);
    const made = await hub.clone("platform", { vendor: "MiniMax", name: "林夏", samplePath: take, lang: "zh", consent });
    const body = posts(sent)[0]!.body!;
    expect(body).toMatchObject({ model: "speech-2.8-hd", max_credits: 130, consent: true, owner: "林夏", language: "zh" });
    expect(counted).toEqual([[body.client_ref, 130]]);
    expect(await readUsage(ledger)).toMatchObject([{ kind: "voice", model: "speech-2.8-hd", credits: 130, voiceName: "林夏", ref: body.client_ref, label: "复刻声音：林夏" }]);
    expect(made).toMatchObject({ id: "speech-2.8-hd::vc_1", cloned: true, tags: ["复刻"], group: "我复刻的声音 · MiniMax-Speech-2.8-HD · 约 50 积分/万字" });
    expect(made.abroad).toBeUndefined();
    const listed = (await hub.voices("platform", undefined, true)).filter((v) => v.cloned);
    expect(listed.map((v) => v.id).sort()).toEqual(["speech-2.8-hd::vc_1", "speech-2.8-turbo::vc_1"]);
    expect(listed.find((v) => v.id === made.id)).toMatchObject({ tags: ["复刻"], group: "我复刻的声音 · MiniMax-Speech-2.8-HD · 约 50 积分/万字", owner: "林夏" });
  });

  it("the same recording with the other service is a new clone; with the same one, a resend", async () => {
    const { p, sent } = platform([...minimax, ...eleven]);
    await p.clone!({ ...input, vendor: "MiniMax" });
    await p.clone!({ ...input, vendor: "ElevenLabs" });
    await p.clone!({ ...input, vendor: "MiniMax" });
    const [first, other, again] = posts(sent).map((s) => s.body!);
    expect(other!.model).toBe("eleven-multilingual-v2");
    expect(other!.client_ref).not.toBe(first!.client_ref);
    expect(again!.client_ref).toBe(first!.client_ref);
  });

  it("a voice deleted and cloned again is a new charge: the platform makes a new one under a name of its own", async () => {
    const { p, sent, counted } = platform([...minimax, ...eleven]);
    const ledger = join(dir, "vendor-again-ledger");
    const hub = new Voices(join(dir, "vendor-again"), { platform: { ...p, status: async () => ({ ready: true }) } }, ledger);
    const clone = () => hub.clone("platform", { vendor: "MiniMax", name: "林夏", samplePath: take, lang: "zh", consent });
    const first = await clone();
    await hub.removeCloned("platform", first.id);
    await clone();
    await clone();
    const [one, two, resend] = posts(sent).map((s) => String(s.body!.client_ref));
    expect(two).not.toBe(one);
    expect(resend).toBe(two);
    expect(counted.map(([, credits]) => credits)).toEqual([130, 130, 130]);
    expect(new Set(counted.map(([ref]) => ref)).size).toBe(2);
    expect(summarize(await readUsage(ledger)).spend.map((l) => l.credits)).toEqual([260]);
  });

  it("a paid clone still being made when we stop asking stays counted, and is noted as possibly charged", async () => {
    const { p, counted } = platform([...minimax, ...eleven], { cloning: () => { throw new PlatformError("这个声音还在复刻", "clone_in_progress", 409, { retry_after: 0 }); } });
    const ledger = join(dir, "vendor-busy-ledger");
    const hub = new Voices(join(dir, "vendor-busy"), { platform: { ...p, status: async () => ({ ready: true }) } }, ledger);
    await expect(hub.clone("platform", { vendor: "MiniMax", name: "林夏", samplePath: take, lang: "zh", consent })).rejects.toThrow(/还在复刻.*不会重复/);
    expect(counted.map(([, credits]) => credits)).toEqual([130]);
    expect(await readUsage(ledger)).toMatchObject([{ credits: 130, label: "复刻声音：林夏（可能已扣费）" }]);
  }, 15_000);

  it("an own-key clone the service may have charged (it could not be asked afterwards) stays counted, and is noted as possibly charged", async () => {
    const { p, counted } = platform([...minimax, ...eleven], { cloning: () => { throw new PlatformError("复刻可能已经完成并扣费，但现在查不到 MiniMax：稍后在配音中心刷新看看，不要重复复刻", "maybe_charged"); } });
    const ledger = join(dir, "vendor-maybe-ledger");
    const hub = new Voices(join(dir, "vendor-maybe"), { platform: { ...p, status: async () => ({ ready: true }) } }, ledger);
    await expect(hub.clone("platform", { vendor: "MiniMax", name: "我的声音", samplePath: take, lang: "zh", consent })).rejects.toThrow(/可能已经完成并扣费.*不要重复复刻/);
    expect(counted.map(([, credits]) => credits)).toEqual([130]);
    expect(await readUsage(ledger)).toMatchObject([{ credits: 130, label: "复刻声音：我的声音（可能已扣费）" }]);
  });

  it("never picks a service itself: none named, or one that no longer clones, is refused before anything is sent", async () => {
    const { p, sent } = platform([...minimax, ...eleven]);
    const hub = new Voices(join(dir, "vendor-hub-refused"), { platform: { ...p, status: async () => ({ ready: true }) } });
    await expect(hub.clone("platform", { name: "林夏", samplePath: take, lang: "zh", consent })).rejects.toThrow(/服务商/);
    await expect(hub.clone("platform", { vendor: "火山引擎", name: "林夏", samplePath: take, lang: "zh", consent })).rejects.toThrow(/火山引擎.*不能复刻/);
    expect(posts(sent)).toEqual([]);
  });

  it("the clone route hands the service on, and refuses without one", async () => {
    const { p, sent } = platform([...minimax, ...eleven]);
    const app = new Hono();
    app.onError((err, c) => c.json({ error: err.message }, 400));
    registerVoiceRoutes(app, "/api/voices", new Voices(join(dir, "vendor-routes"), { platform: { ...p, status: async () => ({ ready: true }) } }));
    expect(((await (await app.request("/api/voices/clone-vendors?provider=platform")).json()) as CloneVendor[]).map((v) => v.name)).toEqual(["ElevenLabs", "MiniMax"]);
    const clone = async (more: Record<string, unknown>) => {
      const r = await app.request("/api/voices/clone", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "platform", name: "林夏", samplePath: take, lang: "zh", consent, ...more }) });
      return (await r.json()) as { id?: string; error?: string };
    };
    process.env.AICUT_WINDOW_GATE = "off";
    try {
      expect((await clone({})).error).toMatch(/服务商/);
      expect(posts(sent)).toEqual([]);
      expect((await clone({ vendor: "MiniMax" })).id).toBe("speech-2.8-hd::vc_1");
    } finally {
      delete process.env.AICUT_WINDOW_GATE;
    }
  });

  it("with only ElevenLabs open, the note reads as it always did and names nobody else", async () => {
    const { p } = platform([...minimax.map((m) => ({ ...m, cloning: false })), ...eleven]);
    const vendors = await p.cloneVendors!();
    const note = "用一段 30 秒到 5 分钟的录音复刻（ElevenLabs-Multilingual-v2、ElevenLabs-Flash-v2.5 都能用这个声音）。ElevenLabs 在境外：录音和之后配音的文字都会出境。声音只属于你的平台账号，最多存 5 个；复刻不扣积分，配音按字数扣。";
    expect(vendors).toEqual([{ name: "ElevenLabs", credits: 0, abroad: true, note }]);
    expect(await p.canClone!()).toBe(note);
  });

  it("a service that cannot take another clone is still listed, and says why", async () => {
    const voices = (from: number, to: number) => ({ voices: Array.from({ length: to - from + 1 }, (_, n) => ({ id: `vc_${from + n}`, name: "声音", language: "multi", kind: "cloned" })).concat({ id: "21m00", name: "Rachel", language: "multi", kind: "system" }) });
    // the platform counts a customer's voices together, whichever service made them
    const stored = platform([...minimax, ...eleven], { listing: (model) => (vendorOf(model) === "ElevenLabs" ? voices(1, 3) : voices(4, 5)) });
    const full = "已经存了 5 个声音，删掉一个才能再复刻";
    expect((await stored.p.cloneVendors!()).map((v) => [v.name, v.blocked])).toEqual([["ElevenLabs", full], ["MiniMax", full]]);
    const room = platform([...minimax, ...eleven], { listing: (model) => (vendorOf(model) === "ElevenLabs" ? voices(1, 3) : voices(4, 4)) });
    expect((await room.p.cloneVendors!()).map((v) => v.blocked)).toEqual([undefined, undefined]);

    const capped = platform([...minimax, ...eleven], { limits: { perCard: 100 } });
    expect((await capped.p.cloneVendors!()).map((v) => [v.name, v.blocked])).toEqual([["ElevenLabs", undefined], ["MiniMax", expect.stringMatching(/130 积分/)]]);

    // the platform refuses a clone over the limit anyway: not being able to count is no reason to stop one
    const unread = platform([...minimax, ...eleven], { listing: () => { throw new Error("平台忙"); } });
    expect((await unread.p.cloneVendors!()).map((v) => v.blocked)).toEqual([undefined, undefined]);
  });

  it("the hub lists the services for the form only: the cards every voice picker waits for ask the platform nothing new", async () => {
    const open = platform([...minimax, ...eleven]);
    const hub = new Voices(join(dir, "vendor-cards"), { platform: { ...open.p, status: async () => ({ ready: true }) } });
    await hub.catalog();
    expect(open.sent.map((s) => s.path)).toEqual(["/v1/models"]);
    expect((await hub.cloneVendors("platform")).map((v) => v.name)).toEqual(["ElevenLabs", "MiniMax"]);
    expect(await hub.cloneVendors("macos")).toEqual([]);
    const closed = platform(eleven.map((m) => ({ ...m, cloning: false })));
    expect(await new Voices(join(dir, "vendor-cards-closed"), { platform: closed.p }).cloneVendors("platform")).toEqual([]);
  });

  describe("the form's choice", () => {
    const vendor = (name: string, abroad: boolean, more: Partial<CloneVendor> = {}): CloneVendor => ({ name, credits: abroad ? 0 : 130, abroad, note: "", ...more });
    const both = [vendor("ElevenLabs", true), vendor("MiniMax", false)];

    it("starts on MiniMax for a Chinese recording and on ElevenLabs for any other", () => {
      expect(["zh", "zh-CN", "en", "en-US", "ja-JP"].map((l) => defaultVendor(both, l))).toEqual(["MiniMax", "MiniMax", "ElevenLabs", "ElevenLabs", "ElevenLabs"]);
    });

    it("never starts on a service that cannot be used, and has nothing to start on when none can", () => {
      expect(defaultVendor([vendor("ElevenLabs", true), vendor("MiniMax", false, { blocked: "满了" })], "zh")).toBe("ElevenLabs");
      expect(defaultVendor([vendor("ElevenLabs", true)], "zh")).toBe("ElevenLabs");
      expect(defaultVendor([vendor("ElevenLabs", true, { blocked: "满了" })], "en")).toBe("");
      expect(defaultVendor([], "en")).toBe("");
    });

    it("keeps the user's pick, and offers no other service in its place once it cannot be used", () => {
      const blocked = [vendor("ElevenLabs", true), vendor("MiniMax", false, { blocked: "满了" })];
      expect(chosenVendor(both, "", "zh")?.name).toBe("MiniMax");
      expect(chosenVendor(both, "ElevenLabs", "zh")?.name).toBe("ElevenLabs");
      expect(chosenVendor(blocked, "MiniMax", "zh")).toBeUndefined();
      expect(chosenVendor(blocked, "", "zh")?.name).toBe("ElevenLabs");
      expect(chosenVendor(both, "已下线", "zh")?.name).toBe("MiniMax");
    });

    it("says what a clone costs and where the service is", () => {
      expect(both.map(vendorLabel)).toEqual(["ElevenLabs · 不扣积分 · 境外", "MiniMax · 130 积分 · 境内"]);
      expect(vendorLabel(vendor("MiniMax", false, { blocked: "已经存了 5 个声音" }))).toBe("MiniMax · 130 积分 · 境内（已经存了 5 个声音）");
    });
  });
});

describe("a cloned voice speaks every language of its model (mocked platform, 2026-11-24)", () => {
  // the platform tells the language a voice was recorded in (a clone from Chinese: zh); ElevenLabs v4 states no languages
  const listing = {
    choice: true,
    models: [
      { key: "eleven-v4", kind: "speech", display_name: "ElevenLabs-v4", per_10k_chars: 100, han_weight: 1, languages: [], max_input_chars: 3000, cross_border: true },
      { key: "eleven-multilingual-v2", kind: "speech", display_name: "ElevenLabs-Multilingual-v2", per_10k_chars: 100, han_weight: 1, languages: ["en", "zh", "es"], max_input_chars: 3000, cross_border: true },
      { key: "speech-2.8-hd", kind: "speech", display_name: "MiniMax-Speech-2.8-HD", per_10k_chars: 50, han_weight: 2, languages: ["zh", "en"], max_input_chars: 3000, cross_border: false },
    ],
    data: [],
  };
  let hub: Voices;
  beforeAll(() => {
    const deps: PlatformDeps = {
      call: (async (_method: string, path: string) => {
        if (path === "/v1/models") return listing;
        if (path.startsWith("/v1/audio/voices")) {
          const own = { id: "vc_me", name: "我的声音 · 中文", language: "zh", kind: "cloned" };
          return { voices: path.includes("speech-2.8-hd") ? [own, { id: "Chinese_Calm", name: "沉稳男声", language: "zh", kind: "system" }] : [own] };
        }
        return {};
      }) as never,
      countSpend: async () => {},
      limits: async () => ({ perCard: 10, perDay: 100, spentToday: 0 }),
    };
    hub = new Voices(join(dir, "hub-clone-langs"), { platform: platformVoice(deps) });
  });
  const ids = async (lang: string) => (await hub.voices("platform", lang, true)).map((v) => v.id);

  it("is offered for Spanish under the models that speak it, or that do not say which languages they speak", async () => {
    const es = await ids("es-MX");
    expect(es).toContain("eleven-v4::vc_me");
    expect(es).toContain("eleven-multilingual-v2::vc_me");
    // MiniMax here speaks only Chinese and English; its own Chinese voice stays Chinese
    expect(es).not.toContain("speech-2.8-hd::vc_me");
    expect(es).not.toContain("speech-2.8-hd::Chinese_Calm");
  });

  it("is still offered in the language it was recorded in, under every model", async () => {
    const zh = await ids("zh-CN");
    expect(zh).toEqual(expect.arrayContaining(["eleven-v4::vc_me", "eleven-multilingual-v2::vc_me", "speech-2.8-hd::vc_me", "speech-2.8-hd::Chinese_Calm"]));
  });
});
