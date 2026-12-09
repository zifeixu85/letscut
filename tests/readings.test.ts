import { vi } from "vitest";
// keep the app's data folder in a temp dir (set before any module reads it)
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-readings-test-${process.pid}`;
  return { before };
});
// no AI and no voice in tests: the AI's answer is given, the voice only records what it was asked to read (and, when
// `read` is set, hands back that take)
const fake = vi.hoisted(() => ({
  found: [] as Array<{ say: string; text: string }>, prompts: [] as string[], spoken: [] as string[], asked: [] as Array<Record<string, unknown>>, ai: true,
  read: null as Record<string, unknown> | null,
  /** the voice fails like this */
  fail: null as Error | null,
  setup: { voices: [] as Array<Record<string, unknown>>, defaultId: "x", toolkit: { found: false, key: false } },
}));
vi.mock("../src/server/runtimes.ts", async (original) => ({
  ...(await original<typeof import("../src/server/runtimes.ts")>()),
  probeRuntime: async () => ({ installed: fake.ai, loggedIn: fake.ai }),
}));
vi.mock("../src/server/structured.ts", () => ({
  runStructured: async (prompt: string) => { fake.prompts.push(prompt); return { items: fake.found }; },
}));
vi.mock("../src/server/voice.ts", () => ({
  speak: async (text: string, opts: Record<string, unknown> = {}) => {
    fake.spoken.push(text);
    fake.asked.push(opts);
    if (fake.fail) throw fake.fail;
    if (!fake.read) throw new Error("no voice in tests");
    return fake.read;
  },
  voiceSetup: async () => fake.setup,
  listVoices: async () => [],
  // these tests are about reading a line; whether a paid voice goes on a card first is tests/generate-voice.test.ts
  quoteSpeak: async () => ({ paid: false, cached: false, voice: "test", voiceName: "测试声音" }),
}));
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRODUCT } from "../src/core/product.ts";
import { findClip, US, type Asset } from "../src/core/model.ts";
import { hasRespelling, mergeReadings, readAloud, writtenScript } from "../src/core/readings.ts";
import { spreadScript } from "../src/core/script-words.ts";
import { joinWords } from "../src/core/word-text.ts";
import "../src/server/audio-gen.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { writtenJob } from "../src/server/readings.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { readUsage } from "../src/server/usage.ts";
import { useSharedVoices, Voices } from "../src/server/voices/index.ts";
import { MaybeCharged, type VoiceInfo, type VoiceProvider } from "../src/server/voices/types.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool, type ToolContext } from "../src/server/tools.ts";
import { isStale, respelledVoiceovers } from "../src/web/panels/transcript-model.ts";

// what the built-in AI made in a real project so the cloned voice says the Italian titles right
const respelled = "Many tenors love singing, eel MEE-oh teh-ZOH-roh, but don't enjoy, DAHL-lah SOO-ah PAH-cheh. For others, it's the opposite.";
const written = "Many tenors love singing, Il mio tesoro, but don't enjoy, Dalla sua pace. For others, it's the opposite.";
const titles = [{ text: "Il mio tesoro", say: "eel MEE-oh teh-ZOH-roh" }, { text: "Dalla sua pace", say: "DAHL-lah SOO-ah PAH-cheh" }];

describe("the 读音表: names as written, read by their respelling", () => {
  it("respells only what goes to the voice, and writes it back", () => {
    expect(readAloud(written, titles)).toBe(respelled);
    expect(writtenScript(respelled, titles)).toBe(written);
    // any capitalisation of the name, whole words only
    expect(readAloud("il mio tesoro. Tito and Titone", [...titles, { text: "Tito", say: "TEE-toh" }])).toBe("eel MEE-oh teh-ZOH-roh. TEE-toh and Titone");
    // a phrase wins over a name inside it
    expect(readAloud("La clemenza di Tito", [{ text: "Tito", say: "TEE-toh" }, { text: "La clemenza di Tito", say: "lah kleh-MEN-tsah dee TEE-toh" }])).toBe("lah kleh-MEN-tsah dee TEE-toh");
  });

  it("tells a respelled script from ordinary hyphenated words", () => {
    expect(hasRespelling(respelled)).toBe(true);
    expect(hasRespelling("Could it be that Don oht-TAH-vee-oh's two arias")).toBe(true);
    expect(hasRespelling(written)).toBe(false);
    expect(hasRespelling("An AI-powered, state-of-the-art T-shirt for GPT-based work, USA-style.")).toBe(false);
    expect(hasRespelling("现在把下一条片子交给它。")).toBe(false);
  });

  it("keeps the newest reading of a name", () => {
    expect(mergeReadings(titles, [{ text: "il mio tesoro", say: "eel MYEE-oh teh-ZOH-roh" }, { text: " ", say: "x" }])).toEqual([titles[1], { text: "il mio tesoro", say: "eel MYEE-oh teh-ZOH-roh" }]);
  });
});

let dir: string;
let services: Services;
let ctx: ToolContext;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "aicut-readings-"));
  services = new Services(new ProjectStore(join(dir, "projects")), new Jobs());
  ctx = { author: "host", services, surface: "host" };
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(process.env.AICUT_HOME!, { recursive: true, force: true });
  if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
});

/** A project with a voiceover read from a respelled script (timed from it) and a caption made from its words. */
async function respelledProject(code = respelled) {
  const p = await services.store.create("英语", { width: 1920, height: 1080 });
  const vo: Asset = { id: "ast_vo_1", kind: "audio", name: "配音：试读：意大利语曲名.wav", path: "/tmp/vo.wav", duration: 6 * US, hasAudio: true, role: "voice", tags: ["AI 配音"], code, words: spreadScript(code, [[0, 6 * US]], 6 * US) };
  await services.store.edit(p.id, [
    { type: "addAssets", assets: [vo] },
    { type: "addClip", trackKind: "voice", clip: { id: "v1", assetId: vo.id, start: 13 * US, duration: vo.duration } },
    { type: "addClip", trackKind: "caption", clip: { id: "cap", start: 13 * US, duration: 3 * US, text: "Many tenors love singing, eel MEE-oh teh-ZOH-roh" } },
  ], { author: "user", label: "配音" });
  return p.id;
}

describe("voiceovers made with a respelled script get their names back", () => {
  it("finds the written names with the local AI and writes them into the script, transcript and captions", async () => {
    const id = await respelledProject();
    expect(respelledVoiceovers(await services.store.get(id)).map((a) => a.id)).toEqual(["ast_vo_1"]);
    // the AI's answer: one respelling that is not in any script is left out
    fake.found = [...titles.map((r) => ({ ...r })), { say: "frahn-CHESS-koh", text: "Francesco" }];
    await services.jobs.wait(writtenJob(services, id, ["ast_vo_1"], { ai: true }).id, 10_000);
    expect(fake.prompts.at(-1)).toContain("试读：意大利语曲名");
    const p = await services.store.get(id);
    const vo = p.assets.find((a) => a.id === "ast_vo_1")!;
    expect(vo.code).toBe(written);
    expect(joinWords(vo.words!.map((w) => w.text))).toBe(written);
    expect(isStale(vo)).toBe(false);
    // the words keep the stretch they were read in
    expect(vo.words![0]!.start).toBe(0);
    expect(vo.words!.at(-1)!.end).toBe(6 * US);
    expect(findClip(p, "cap")!.clip.text).toBe("Many tenors love singing, Il mio tesoro");
    expect(respelledVoiceovers(p)).toEqual([]);
    const table = JSON.parse(await readFile(join(services.store.projectDir(id), "readings.json"), "utf8"));
    expect(table.readings).toEqual(titles);
  });

  it("uses the table it has without asking the AI again, and leaves a voiceover changed in the transcript alone", async () => {
    const id = await respelledProject();
    await callTool("voice_readings", { projectId: id, add: titles }, ctx);
    const asked = fake.prompts.length;
    await services.jobs.wait(writtenJob(services, id, ["ast_vo_1"], { ai: true }).id, 10_000);
    expect(fake.prompts.length).toBe(asked);
    expect((await services.store.get(id)).assets[0]!.code).toBe(written);

    const edited = await respelledProject();
    const vo = (await services.store.get(edited)).assets[0]!;
    await services.store.edit(edited, [{ type: "updateAsset", assetId: vo.id, patch: { words: vo.words!.map((w) => (w.text === "tenors" ? { ...w, text: "singers" } : w)) } }], { author: "user", label: "改字" });
    await callTool("voice_readings", { projectId: edited, add: titles }, ctx);
    await services.jobs.wait(writtenJob(services, edited, [vo.id], { ai: false }).id, 10_000);
    expect((await services.store.get(edited)).assets[0]!.code).toBe(respelled);
  });

  it("does not ask the AI about the same voiceover twice", async () => {
    const id = await respelledProject("Could it be that Don oht-TAH-vee-oh's two arias were written by Mozart?");
    fake.found = [];
    await services.jobs.wait(writtenJob(services, id, ["ast_vo_1"], { ai: true }).id, 10_000);
    const asked = fake.prompts.length;
    await services.jobs.wait(writtenJob(services, id, ["ast_vo_1"], { ai: true }).id, 10_000);
    expect(fake.prompts.length).toBe(asked);
    expect(existsSync(join(services.store.projectDir(id), "readings.json"))).toBe(true);
  });
});

describe("when a project opens (once each, undoable, quiet without the local AI)", () => {
  const opened = async (id: string, again = false) => {
    const job = await services.writtenSoon(id, ["ast_vo_1"], again);
    if (job) await services.jobs.wait(job.id, 10_000);
    return job;
  };

  it("does nothing, and starts no job, when the local AI is not there and the table does not know the names", async () => {
    fake.ai = false;
    try {
      const id = await respelledProject();
      const asked = fake.prompts.length;
      expect(await opened(id)).toBeNull();
      expect(fake.prompts.length).toBe(asked);
      expect((await services.store.get(id)).assets[0]!.code).toBe(respelled);
      // names the table knows are still written back
      await callTool("voice_readings", { projectId: id, add: titles }, ctx);
      expect(await opened(id)).not.toBeNull();
      expect((await services.store.get(id)).assets[0]!.code).toBe(written);
    } finally {
      fake.ai = true;
    }
  });

  it("is one undoable step, and an undone change stays undone", async () => {
    const id = await respelledProject();
    fake.found = titles.map((r) => ({ ...r }));
    expect(await opened(id)).not.toBeNull();
    expect((await services.store.get(id)).assets[0]!.code).toBe(written);
    await services.store.undo(id);
    expect((await services.store.get(id)).assets[0]!.code).toBe(respelled);
    expect(await opened(id)).toBeNull();
    expect((await services.store.get(id)).assets[0]!.code).toBe(respelled);
    // unless asked again
    expect(await opened(id, true)).not.toBeNull();
    expect((await services.store.get(id)).assets[0]!.code).toBe(written);
  });

  it("leaves a name the AI is not sure of as it is", async () => {
    const id = await respelledProject();
    fake.found = [titles[0]!];
    await opened(id);
    expect((await services.store.get(id)).assets[0]!.code).toBe("Many tenors love singing, Il mio tesoro, but don't enjoy, DAHL-lah SOO-ah PAH-cheh. For others, it's the opposite.");
  });
});

describe("create_voiceover reads names by the project's table", () => {
  it("reads the text as given when the project has no table", async () => {
    const p = await services.store.create("中文", { width: 1920, height: 1080 });
    await expect(callTool("create_voiceover", { projectId: p.id, text: "现在，把下一条片子交给它。" }, ctx)).rejects.toThrow();
    expect(fake.spoken.at(-1)).toBe("现在，把下一条片子交给它。");
    expect(existsSync(join(services.store.projectDir(p.id), "readings.json"))).toBe(false);
  });

  it("sends the voice the respelling and remembers new readings", async () => {
    const id = await respelledProject();
    await expect(callTool("create_voiceover", { projectId: id, text: "They can sing Dalla sua pace beautifully.", readings: [{ text: "Dalla sua pace", say: "DAHL-lah SOO-ah PAH-cheh" }] }, ctx)).rejects.toThrow("no voice in tests");
    expect(fake.spoken.at(-1)).toBe("They can sing DAHL-lah SOO-ah PAH-cheh beautifully.");
    // a later voiceover (or a re-read from the transcript) gets it without being told
    await expect(callTool("create_voiceover", { projectId: id, text: "but Dalla sua pace doesn't." }, ctx)).rejects.toThrow();
    expect(fake.spoken.at(-1)).toBe("but DAHL-lah SOO-ah PAH-cheh doesn't.");
    expect(await callTool("voice_readings", { projectId: id }, ctx)).toEqual({ readings: [{ text: "Dalla sua pace", say: "DAHL-lah SOO-ah PAH-cheh" }] });
  });
});

describe("create_voiceover with the voice hub (配音中心)", { timeout: 30_000 }, () => {
  const platformVoices: VoiceInfo[] = [
    { id: "minimax-speech::xiaoya", name: "小雅", locale: "zh-CN", provider: "platform", tags: [], group: "MiniMax Speech · 约 20 积分/万字" },
    { id: "eleven-v3::rachel", name: "Rachel", locale: "multi", provider: "platform", tags: [], group: "ElevenLabs v3 · 约 300 积分/万字 · 境外", abroad: true, speaks: ["en"] },
    { id: "eleven-v3::vc_1", name: "我的声音", locale: "multi", provider: "platform", tags: ["复刻"], group: "我复刻的声音 · ElevenLabs v3 · 约 300 积分/万字 · 境外", abroad: true, cloned: true, speaks: ["en", "zh"] },
  ];
  const platform: VoiceProvider = {
    id: "platform", name: "平台配音", vendor: PRODUCT.platform.nameZh, local: false, blurb: "",
    status: async () => ({ ready: true }),
    voices: async () => platformVoices,
    delivery: async (id) => (id.startsWith("eleven-v3::") ? ["stability", "similarity", "style", "speaker_boost", "speed", "context", "tags", "seed"] : ["speed"]),
    synthesize: async () => { throw new Error("not in tests"); },
  };
  let tone: string;

  beforeAll(async () => {
    tone = join(dir, "tone.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", tone]);
    useSharedVoices(new Voices(join(dir, "hub"), { platform }));
  });
  afterAll(() => { useSharedVoices(null); fake.read = null; });

  it("tells the voice the language of the text", async () => {
    const p = await services.store.create("英语", { width: 1920, height: 1080 });
    await expect(callTool("create_voiceover", { projectId: p.id, text: "Many tenors love singing." }, ctx)).rejects.toThrow();
    expect(fake.asked.at(-1)).toMatchObject({ lang: "en-US" });
    await expect(callTool("create_voiceover", { projectId: p.id, text: "Muchos tenores aman cantar.", lang: "es-MX" }, ctx)).rejects.toThrow();
    expect(fake.asked.at(-1)).toMatchObject({ lang: "es-MX" });
    await expect(callTool("create_voiceover", { projectId: p.id, text: "我用 ChatGPT 写稿。" }, ctx)).rejects.toThrow();
    expect(fake.asked.at(-1)).toMatchObject({ lang: "zh-CN" });
    await expect(callTool("create_voiceover", { projectId: p.id, text: "x", lang: "English" }, ctx)).rejects.toThrow("lang");
  });

  it("writes down a read the platform never answered, and it still fails", async () => {
    const p = await services.store.create("没等到平台", { width: 1920, height: 1080 });
    const read = { projectId: p.id, text: "今天聊聊深夜还在改稿的人。", voice: "platform:minimax-speech::xiaoya" };
    try {
      fake.fail = new MaybeCharged("平台太久没有回应", { credits: 0.3, service: "minimax-speech", ref: "dub:lost", unsure: true });
      await expect(callTool("create_voiceover", read, { ...ctx, turnId: "turn_lost" })).rejects.toBe(fake.fail);
      const ledger = await readUsage(services.store.projectDir(p.id));
      expect(ledger).toMatchObject([{ kind: "voice", source: PRODUCT.platform.nameZh, model: "minimax-speech", credits: 0.3, ref: "dub:lost", label: "今天聊聊深夜还在改稿的人。（可能已扣费）", turnId: "turn_lost" }]);
      // a refusal charged nothing, so nothing is written
      fake.fail = new Error("余额不足");
      await expect(callTool("create_voiceover", read, ctx)).rejects.toThrow("余额不足");
      expect(await readUsage(services.store.projectDir(p.id))).toHaveLength(1);
      expect((await services.store.get(p.id)).assets).toHaveLength(0);
    } finally {
      fake.fail = null;
    }
  });

  it("records a platform voice in credits, with its voice, and reports them", async () => {
    const p = await services.store.create("平台配音", { width: 1920, height: 1080 });
    fake.read = { file: tone, seconds: 1, voice: "platform:minimax-speech::xiaoya", voiceName: "小雅", provider: "minimax-speech", credits: 0.3 };
    const r = await callTool("create_voiceover", { projectId: p.id, text: "今天聊聊深夜还在改稿的人。", voice: "platform:minimax-speech::xiaoya" }, { ...ctx, turnId: "turn_1" }) as Record<string, unknown>;
    // not `credits` next to the assetId: the AI's tool-cost reader would count it again as a generation
    expect(r).toMatchObject({ voice: "小雅", costCredits: 0.3 });
    expect(r).not.toHaveProperty("credits");
    fake.read = { file: tone, seconds: 1, voice: "clone:linxia", voiceName: "我的声音", provider: "minimax", costYuan: 0.04 };
    await callTool("create_voiceover", { projectId: p.id, text: "他们在等什么？", start: 2 }, ctx);
    fake.read = null;
    const voice = (await readUsage(services.store.projectDir(p.id))).filter((e) => e.kind === "voice");
    expect(voice).toEqual([
      expect.objectContaining({ source: PRODUCT.platform.nameZh, model: "minimax-speech", credits: 0.3, voiceName: "小雅", turnId: "turn_1", ref: `asset:${r.assetId as string}` }),
      expect.objectContaining({ source: "minimax", yuan: 0.04, voiceName: "我的声音" }),
    ]);
    expect(voice[0]).not.toHaveProperty("yuan");
  });

  it("lists every voice by service, with what it costs and the defaults", async () => {
    fake.setup = {
      voices: [
        { id: "clone:linxia", name: "林夏", kind: "clone", lang: "zh_CN", providers: [{ id: "minimax", label: "MiniMax", perMinute: 0.12 }] },
        { id: "Tingting", name: "Tingting", kind: "system", lang: "zh_CN" },
        { id: "Samantha", name: "Samantha", kind: "system", lang: "en_US" },
      ],
      defaultId: "clone:linxia", toolkit: { found: true, key: true },
    };
    await writeSettings({ voiceDefaults: { "en-US": "platform:eleven-v3::rachel" } });
    const p = await services.store.create("列声音", { width: 1920, height: 1080 });
    const all = await callTool("create_voiceover", { projectId: p.id, list: true }, ctx) as { defaultVoice: string; languageDefaults?: Record<string, string>; services: Array<{ service: string; cost: string; voices: Array<{ id: string }>; delivery?: string[] }> };
    expect(all.defaultVoice).toBe("clone:linxia");
    expect(all.languageDefaults).toEqual({ "en-US": "platform:eleven-v3::rachel" });
    // the platform's voices cloned there first
    expect(all.services.map((x) => x.service)).toEqual(["我的声音 · MiniMax", `${PRODUCT.platform.nameZh} · 我复刻的声音 · ElevenLabs v3`, `${PRODUCT.platform.nameZh} · MiniMax Speech`, `${PRODUCT.platform.nameZh} · ElevenLabs v3`, "Mac 系统声音"]);
    expect(all.services[0]!.cost).toContain("0.12 元/分钟");
    expect(all.services[1]!.voices).toEqual([{ id: "platform:eleven-v3::vc_1", name: "我的声音", lang: "multi", cloned: true }]);
    expect(all.services[2]).toMatchObject({ cost: expect.stringContaining("约 20 积分/万字"), voices: [{ id: "platform:minimax-speech::xiaoya" }] });
    expect(all.services[2]!.cost).toContain("国内");
    // the AI reads with any voice, and sees what each model can be told about reading a line
    expect(all.services[3]!.cost).toContain("境外");
    expect(all.services[3]!.cost).not.toContain("窗口");
    expect(all.services[3]!.delivery).toContain("tags");
    expect(all.services[2]!.delivery).toEqual(["speed"]);
    expect(all.services[0]).not.toHaveProperty("delivery");
    // Chinese Mac voices first when no language is asked for
    expect(all.services[4]!.voices.map((v) => v.id)).toEqual(["Tingting", "Samantha"]);
    // for English: only voices that speak it
    const en = await callTool("create_voiceover", { projectId: p.id, list: true, lang: "en-US" }, ctx) as typeof all;
    expect(en.services.map((x) => x.service)).toEqual(["我的声音 · MiniMax", `${PRODUCT.platform.nameZh} · 我复刻的声音 · ElevenLabs v3`, `${PRODUCT.platform.nameZh} · ElevenLabs v3`, "Mac 系统声音"]);
    expect(en.services.at(-1)!.voices.map((v) => v.id)).toEqual(["Samantha"]);
    fake.setup = { voices: [], defaultId: "x", toolkit: { found: false, key: false } };
  });
});

// each take goes through ffmpeg: several to a test, slow on a busy machine
describe("create_voiceover reads a line as the AI says (voice-delivery.md)", { timeout: 30_000 }, () => {
  let tone: string;
  beforeAll(async () => {
    tone = join(dir, "tone-delivery.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=330:duration=1", tone]);
  });
  afterAll(() => { fake.read = null; });

  const say = async (projectId: string, input: Record<string, unknown>) => {
    fake.read = { file: tone, seconds: 1, voice: "platform:eleven-v3::rachel", voiceName: "Rachel", provider: "eleven-v3", credits: 0.2 };
    try { return await callTool("create_voiceover", { projectId, ...input }, ctx) as { assetId: string; delivery?: unknown }; } finally { fake.read = null; }
  };

  it("passes the tone, the lines around it and the audio tags to the voice; the script has no tags", async () => {
    const p = await services.store.create("读法", { width: 1920, height: 1080 });
    await say(p.id, { text: "First, the opening line.", start: 0 });
    await say(p.id, { text: "Last, the closing line.", start: 8 });
    const r = await say(p.id, { text: "[sighs] And then it all went quiet.", start: 4, delivery: { tone: "gentle", stability: 0.35 } });
    expect(fake.spoken.at(-1)).toBe("[sighs] And then it all went quiet.");
    expect(fake.asked.at(-1)).toMatchObject({ delivery: { tone: "gentle", stability: 0.35 }, context: { previous: "First, the opening line.", next: "Last, the closing line." } });
    expect(r.delivery).toEqual({ tone: "gentle", stability: 0.35 });
    const asset = (await services.store.get(p.id)).assets.find((a) => a.id === r.assetId)!;
    expect(asset.code).toBe("And then it all went quiet.");
    expect(joinWords(asset.words!.map((w) => w.text))).toBe("And then it all went quiet.");
    // a line of tags only has nothing to read
    await expect(say(p.id, { text: "[laughs]", start: 12 })).rejects.toThrow("没有要读的文字");
    // an unknown tone or a number out of range is refused
    await expect(say(p.id, { text: "Hi.", start: 12, delivery: { tone: "angry" } })).rejects.toThrow("delivery");
    await expect(say(p.id, { text: "Hi.", start: 12, delivery: { stability: 2 } })).rejects.toThrow("delivery");
  });

  it("re-reads a line the way it was read, with the lines around it but not itself", async () => {
    const p = await services.store.create("重新配音读法", { width: 1920, height: 1080 });
    await say(p.id, { text: "One.", start: 0 });
    const mid = await say(p.id, { text: "Two, softly.", start: 3, delivery: { tone: "warm", style: 0.2 } });
    await say(p.id, { text: "Three.", start: 6 });
    const clip = (await services.store.get(p.id)).tracks.flatMap((t) => t.clips).find((c) => c.assetId === mid.assetId)!;
    const again = await say(p.id, { text: "Two, more softly.", replaceClipId: clip.id });
    expect(fake.asked.at(-1)).toMatchObject({ delivery: { tone: "warm", style: 0.2 }, context: { previous: "One.", next: "Three." } });
    expect(again.delivery).toEqual({ tone: "warm", style: 0.2 });
    // and the new take keeps it for the next re-read; a delivery given replaces it
    const clip2 = (await services.store.get(p.id)).tracks.flatMap((t) => t.clips).find((c) => c.assetId === again.assetId)!;
    await say(p.id, { text: "Two, at last.", replaceClipId: clip2.id, delivery: { tone: "serious" } });
    expect(fake.asked.at(-1)).toMatchObject({ delivery: { tone: "serious" } });
  });
});
