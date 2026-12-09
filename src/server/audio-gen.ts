import { PRODUCT } from "../core/product.ts";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { clipEnd, projectDuration, US, type Asset, type Project } from "../core/model.ts";
import { mergeReadings, readAloud, type Reading } from "../core/readings.ts";
import { audioRenderBudgetMs } from "../core/render-budget.ts";
import { isVoiceover } from "../core/script-words.ts";
import { MUSIC_STYLES, SFX_TYPES } from "../core/styles.ts";
import { textLang } from "../core/word-text.ts";
import type { OpInput } from "../core/ops.ts";
import { DATA_ROOT, PORT, WEB_DIST } from "./config.ts";
import { rendererCommand } from "./graphics.ts";
import { FFMPEG } from "./media.ts";
import { run } from "./process.ts";
import { projectReadings } from "./readings.ts";
import { readSettings } from "./services.ts";
import { fromCache, quoteSpeak, speak, voiceSetup } from "./voice.ts";
import { TONES, withoutTags, type Delivery, type LineContext, type Tone } from "./voices/delivery.ts";
import { sharedVoices } from "./voices/index.ts";
import { voiceEntry } from "./voices/lines.ts";
import { notePaidRead, settleInterruptedReads } from "./voices/paid-reads.ts";
import { MaybeCharged } from "./voices/types.ts";
import { registerTool } from "./tools.ts";
import { recordUsage } from "./usage.ts";
import { registerVoiceKind, type VoiceAsk, type VoiceUse } from "./generate/kinds.ts";
import { readOrCard } from "./generate/voice-card.ts";
import type { Services } from "./services.ts";
import type { Author } from "./store.ts";
import { voiceoverWords } from "./voiceover-words.ts";
import { keptKind } from "./base/tasks/kept.ts";

/**
 * AI sound: music and sound effects are small Tone.js programs written by the agent and rendered offline in a
 * sandboxed offscreen page; voiceover uses the macOS speech voices. Results are loudness-normalized WAVs placed
 * on the music / sfx / voice tracks.
 */

const AUDIO_DIR = join(DATA_ROOT, "audio");
const LIMITS = { music: 300, sfx: 12 } as const;

export class ProgramError extends Error {}

/**
 * Render a Tone.js program to WAV (throws ProgramError with the program's own error message). The page stops
 * the render after audioRenderBudgetMs(seconds); the renderer process gets a minute more to start and hand over.
 */
async function renderProgram(code: string, seconds: number, dir: string): Promise<string> {
  if (!existsSync(join(WEB_DIST, "index.html"))) throw new Error("缺少编辑器网页文件，无法渲染声音（开发环境请先 pnpm build）");
  const origin = `http://127.0.0.1:${PORT}/`;
  const jobFile = join(dir, "job.json");
  await writeFile(jobFile, JSON.stringify({ mode: "audio", url: `${origin}?surface=audio`, allow: origin, code, duration: seconds, outDir: dir, width: 320, height: 200 }));
  const r = rendererCommand();
  const budget = audioRenderBudgetMs(seconds);
  try {
    await run(r.cmd, r.args(jobFile), { env: r.env, signal: AbortSignal.timeout(budget + 60_000), nice: true });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") throw new ProgramError(`${seconds} 秒的声音渲染超过 ${Math.round(budget / 1000)} 秒仍没完成，请简化程序，或写一段较短的循环用 loop 铺满`);
    throw e;
  }
  if (existsSync(join(dir, "error.txt"))) throw new ProgramError(await readFile(join(dir, "error.txt"), "utf8"));
  const wav = join(dir, "audio.wav");
  if (!existsSync(wav)) throw new Error("声音没有渲染出来");
  return wav;
}

/**
 * Loudness-normalize (and fade music, unless it is going to loop), then report what came out so the agent can
 * judge it without ears.
 */
async function master(src: string, kind: "music" | "sfx" | "voice", seconds: number, out: string, bakeFades = kind === "music"): Promise<{ lufs: number; peak: number; silent: number }> {
  const target = kind === "music" ? -18 : kind === "voice" ? -16 : -15;
  const fades = bakeFades ? `,afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, seconds - 1.5).toFixed(2)}:d=1.5` : "";
  await run(FFMPEG, ["-y", "-v", "error", "-i", src, "-af", `loudnorm=I=${target}:TP=-1.5:LRA=11,aresample=48000${fades}`, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", out], { nice: true });
  const probe = await run(FFMPEG, ["-v", "info", "-i", out, "-af", "ebur128=peak=true,silencedetect=n=-45dB:d=0.5", "-f", "null", "-"], { check: false });
  const summary = probe.stderr.split("Summary:").pop() ?? "";
  const lufs = Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1] ?? NaN);
  const peak = Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)?.[1] ?? NaN);
  const silent = [...probe.stderr.matchAll(/silence_duration: ([\d.]+)/g)].reduce((n, m) => n + Number(m[1]), 0);
  return { lufs, peak, silent: Math.round(silent * 10) / 10 };
}

function audioAsset(id: string, path: string, kind: "music" | "sfx" | "voice", name: string, duration: number, code: string): Asset {
  const tag = kind === "music" ? "AI 配乐" : kind === "sfx" ? "AI 音效" : "AI 配音";
  return { id, kind: "audio", name, path, duration, hasAudio: true, role: kind, code, tags: [tag] };
}

/** Sample rate of mastered WAVs. */
const RATE = 48_000;

/** Sample frames in a mastered (16-bit stereo PCM) WAV, read from its data chunk. */
async function wavFrames(path: string): Promise<number> {
  const fh = await open(path, "r");
  try {
    const head = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    for (let at = 12; at + 8 <= bytesRead;) {
      const size = head.readUInt32LE(at + 4);
      if (head.toString("ascii", at, at + 4) === "data") return Math.floor(size / 4);
      at += 8 + size + (size & 1);
    }
  } finally {
    await fh.close();
  }
  throw new Error("读不出声音长度");
}

/**
 * Make a mastered WAV loop without a seam: its last `fadeSeconds` are cross-faded (equal power) into its start,
 * so a copy laid right after another continues exactly where the previous one left off — no dip, no click. The
 * loop is a whole number of milliseconds long, so the copies on the timeline meet on exact samples.
 * Returns the loop's duration in µs.
 */
export async function makeLoopable(src: string, out: string, fadeSeconds = 2): Promise<number> {
  const total = await wavFrames(src);
  const fade = Math.min(Math.round(fadeSeconds * RATE), Math.floor(total / 4));
  const loop = Math.floor((total - fade) / 48) * 48;
  const end = loop + fade;
  const filter = [
    "[0:a]asplit=3[h][t][b]",
    `[h]atrim=end_sample=${fade},asetpts=N/SR/TB,afade=t=in:ns=${fade}:curve=qsin[hin]`,
    `[t]atrim=start_sample=${end - fade}:end_sample=${end},asetpts=N/SR/TB,afade=t=out:ns=${fade}:curve=qsin[tout]`,
    "[hin][tout]amix=inputs=2:normalize=0[seam]",
    `[b]atrim=start_sample=${fade}:end_sample=${end - fade},asetpts=N/SR/TB[rest]`,
    "[seam][rest]concat=n=2:v=0:a=1[out]",
  ].join(";");
  await run(FFMPEG, ["-y", "-v", "error", "-i", src, "-filter_complex", filter, "-map", "[out]", "-ar", String(RATE), "-ac", "2", "-c:a", "pcm_s16le", out], { nice: true });
  return (loop / 48) * 1000;
}

export interface MusicClip { start: number; duration: number; fadeIn: number; fadeOut: number }

/**
 * Where AI music goes (µs): one clip from `start`, or — looping — copies end to end until the program ends
 * (stopping when less than a second would be left). Only the outer edges fade; the seams between copies stay
 * untouched because the file itself loops seamlessly.
 */
export function musicClips(assetDuration: number, start: number, programEnd: number, loop: boolean): MusicClip[] {
  const spans: Array<{ start: number; duration: number }> = [];
  let at = start;
  do {
    const room = programEnd > at ? programEnd - at : assetDuration;
    const duration = Math.min(assetDuration, room);
    spans.push({ start: at, duration });
    at += duration;
  } while (loop && at < programEnd - US);
  return spans.map((s, k) => ({ ...s, fadeIn: k === 0 ? 800_000 : 0, fadeOut: k === spans.length - 1 ? Math.min(1_500_000, s.duration) : 0 }));
}

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;

/**
 * How far an offline render of `seconds` of music or sound is after `elapsedMs` (0–1 of the render's share of the
 * bar), and what to say. It usually takes about 1.1× the sound's length; past that it waits short of the end instead
 * of running ahead.
 */
export function synthProgress(elapsedMs: number, seconds: number): { fraction: number; message: string } {
  const expected = Math.max(1000, Math.round(seconds * 1100));
  return elapsedMs > expected
    ? { fraction: 0.95, message: `已用 ${clock(elapsedMs)}，比预计慢一点` }
    : { fraction: Math.min(0.95, elapsedMs / expected), message: `已用 ${clock(elapsedMs)}，预计 ${clock(expected)}` };
}

const ProjectId = z.string();
const musicList = MUSIC_STYLES.map((m) => `${m.name}（${m.bpm} BPM，${m.recipe}）`).join("；");
const sfxList = SFX_TYPES.map((s) => `${s.name}：${s.recipe}`).join("；");

const AudioAsk = z.object({
  projectId: ProjectId,
  kind: z.enum(["music", "sfx"]),
  label: z.string().min(1).max(40),
  code: z.string().min(20).max(40_000),
  duration: z.number().min(0.2).max(LIMITS.music),
  start: z.number().nonnegative().default(0),
  /** sound effects: timeline times (s) to place it at */
  at: z.array(z.number().nonnegative()).max(40).optional(),
  /** music: repeat it seamlessly to the end of the video when it is shorter */
  loop: z.boolean().default(false),
  volume: z.number().min(0).max(2).optional(),
});

/** what create_audio asked, and who asked: kept with the task, so 重试 after a restart makes the same sound */
type AudioInput = z.infer<typeof AudioAsk> & { author: Author; turnId?: string };

/** Make the sound and place it (the work of one create_audio task). */
async function makeAudio(services: Services, i: AudioInput, report: (x: number, message?: string) => void) {
  const seconds = Math.min(i.duration, LIMITS[i.kind]);
  const what = i.kind === "music" ? "配乐" : "音效";
  const id = `ast_aud_${nanoid(8)}`;
  const dir = join(AUDIO_DIR, id);
  await mkdir(dir, { recursive: true });
  const began = Date.now();
  report(0.1, `正在合成 ${seconds} 秒${what}`);
  // the offscreen render reports nothing until it is done: the bar moves by the time it usually takes
  const tick = setInterval(() => {
    const p = synthProgress(Date.now() - began, seconds);
    report(0.1 + 0.6 * p.fraction, `正在合成 ${seconds} 秒${what}（${p.message}）`);
  }, 2_000);
  const raw = await renderProgram(i.code, seconds, dir)
    .catch(async (e: unknown) => { await rm(dir, { recursive: true, force: true }); throw e; })
    .finally(() => clearInterval(tick));
  report(0.7, "正在调整响度");
  // milliseconds, so looped copies meet on exact samples
  const start = Math.round(i.start * 1000) * 1000;
  const seamless = i.kind === "music" && i.loop && projectDuration(await services.store.get(i.projectId)) - start > Math.round(seconds * US);
  const out = join(dir, `${i.label.replace(/[/\\:*?"<>|]/g, "_")}.wav`);
  const mastered = seamless ? join(dir, "mastered.wav") : out;
  const stats = await master(raw, i.kind, seconds, mastered, i.kind === "music" && !seamless);
  await rm(raw, { force: true });
  let duration = Math.round(seconds * US);
  if (seamless) {
    report(0.85, "正在做无缝循环");
    duration = await makeLoopable(mastered, out);
    await rm(mastered, { force: true });
  }
  await writeFile(join(dir, "program.js"), i.code);
  const asset = audioAsset(id, out, i.kind, `${i.label}.wav`, duration, i.code);
  const p = await services.store.get(i.projectId);
  const ops: OpInput[] = [{ type: "addAssets", assets: [asset] }];
  const volume = i.volume ?? (i.kind === "music" ? 0.6 : 1);
  if (i.kind === "music") {
    for (const c of musicClips(asset.duration, start, projectDuration(p), seamless)) ops.push({ type: "addClip", trackKind: "music", clip: { assetId: asset.id, ...c, volume } });
  } else {
    for (const t of i.at?.length ? i.at : [i.start]) ops.push({ type: "addClip", trackKind: "sfx", clip: { assetId: asset.id, start: Math.round(t * US), duration: asset.duration, volume } });
  }
  const r = await services.store.edit(i.projectId, ops, { author: i.author, label: `AI ${what}：${i.label}`, turnId: i.turnId });
  const placed = r.project.tracks.flatMap((t) => t.clips).filter((c) => c.assetId === asset.id);
  return { version: r.project.version, assetId: asset.id, seconds, ...(seamless ? { seamlessLoop: true, loopSeconds: asset.duration / US } : {}), loudnessLUFS: stats.lufs, truePeakDb: stats.peak, silentSeconds: stats.silent, clips: placed.map((c) => ({ start: c.start / US, end: clipEnd(c) / US })) };
}

/**
 * Kept on disk (base/tasks/kept.ts): cut off by a restart it says 「上次没做完」, and 重试 makes it again from the
 * same program. The AI's call that waited for it has ended by then; the result lands on the timeline as before.
 */
const AUDIO = keptKind<AudioInput>({ key: "audio.create", kind: "audio", run: (services, ctx) => makeAudio(services as Services, ctx.input, (x, m) => ctx.report(x, m)) });

registerTool({
  name: "create_audio",
  title: "生成配乐 / 音效",
  description: `Compose background music or a sound effect by writing a Tone.js (v15) program; it is rendered offline, loudness-normalized and placed on the music or sfx track.
The program is the body of an async function with \`Tone\` and \`opts = { duration }\` in scope. Create instruments/effects, connect them to the destination (\`.toDestination()\`); \`await reverb.ready\` before scheduling when you use Tone.Reverb. Schedule notes (per instrument strictly in ascending time order) on the transport (\`const t = Tone.getTransport(); t.bpm.value = 96; new Tone.Part(...)/Tone.Loop/Tone.Sequence ... .start(0); t.start();\`, or call \`synth.triggerAttackRelease(note, dur, time)\` with explicit times in seconds). Everything after \`opts.duration\` seconds is cut. No network, no samples or audio files: synthesize everything (PolySynth, FMSynth, AMSynth, MonoSynth, MembraneSynth for kicks, NoiseSynth for snares/hats/whooshes, MetalSynth, PluckSynth; effects Reverb, FeedbackDelay, Chorus, Filter/AutoFilter, Distortion, BitCrusher, Compressor). End the chain with a Tone.Limiter(-1) to avoid clipping.
Music: give it a structure (intro / main / outro over the duration), a clear chord progression and groove that fit the video's mood; keep it under the voice (mid-low energy, no busy leads in the speech range) unless the user wants it upfront. Style recipes: ${musicList}.
Long videos: rendering takes about as long as the music itself (a 300 s program with reverb ≈ 5–7 min), so prefer a 60–120 s loopable section (no intro/outro, ends where it can start again) with \`loop: true\`: it repeats seamlessly to the end of the video (its last 2 s are cross-faded into its start; only the very start and end fade).
Sound effects: short (0.2–3 s), clean, punchy; one effect per call, place it at several times with \`at\`. Recipes: ${sfxList}.
The result reports loudness and silence so you can tell if it worked; if the program throws you get the error to fix.`,
  input: AudioAsk,
  mutates: true,
  handler: async (ctx, i) => {
    const seconds = Math.min(i.duration, LIMITS[i.kind]);
    const what = i.kind === "music" ? "配乐" : "音效";
    const view = AUDIO.start(ctx.services, { topic: i.projectId, label: `生成${what}：${i.label}`, input: { ...i, author: ctx.author, ...(ctx.turnId ? { turnId: ctx.turnId } : {}) } });
    const job = { id: view.id };
    const done = await ctx.services.jobs.wait(job.id, audioRenderBudgetMs(seconds) + 10 * 60_000);
    if (done.status === "error") throw new Error(done.message ?? "声音生成失败");
    return { ok: true, ...(done.result as object) };
  },
});

export { listVoices } from "./voice.ts";

/** A BCP 47 language code, like en-US or ja-JP. */
const Lang = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);
const MAX_LISTED = 12;

const Unit = z.number().min(0).max(1);
/**
 * How a line is read: a tone for what it says, numbers on top when
 * needed. Only the AI sets it; a voice gets what its model takes.
 */
const DeliveryInput = z.object({
  tone: z.enum(Object.keys(TONES) as [Tone, ...Tone[]]).optional().describe(Object.entries(TONES).map(([k, t]) => `${k} ${t.label}`).join("、")),
  stability: Unit.optional().describe("0–1，低更有起伏，0.3 以下容易不稳；高更平"),
  similarity: Unit.optional().describe("0–1，贴近录音本人的程度"),
  style: Unit.optional().describe("0–1，放大说话人的风格，从 0 起"),
  speakerBoost: z.boolean().optional(),
  speed: z.number().min(0.5).max(2).optional().describe("1 = 原速"),
  seed: z.number().int().min(0).max(4_294_967_295).optional().describe("同一个 seed 读同一句，读法尽量一样"),
}).strict();

/** A voiceover keeps the reading it was made with (a tag on its asset), so 重新配音 reads it the same way. */
const DELIVERY_TAG = "delivery:";

function deliveryOf(a: Asset | undefined): Delivery | undefined {
  const tag = a?.tags.find((t) => t.startsWith(DELIVERY_TAG));
  if (!tag) return undefined;
  try {
    const r = DeliveryInput.safeParse(JSON.parse(tag.slice(DELIVERY_TAG.length)));
    return r.success ? r.data : undefined;
  } catch { return undefined; }
}

/**
 * The voiceover lines just before and after `at` on the voice tracks (not clip `except`), as the voice reads them:
 * a model that takes context reads the line as part of the whole. Only the lines' scripts, never read aloud.
 */
function neighbours(p: Project, at: number, readings: Reading[], except?: string): LineContext {
  const lines = p.tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips)
    .filter((c) => c.id !== except)
    .flatMap((c) => { const a = p.assets.find((x) => x.id === c.assetId); return a && isVoiceover(a) ? [{ start: c.start, script: a.code! }] : []; })
    .sort((a, b) => a.start - b.start);
  const before = lines.filter((l) => l.start < at).at(-1);
  const after = lines.find((l) => l.start > at);
  return { ...(before ? { previous: readAloud(before.script, readings) } : {}), ...(after ? { next: readAloud(after.script, readings) } : {}) };
}

interface ListedService { service: string; cost: string; voices: Array<{ id: string; name: string; lang: string; cloned?: true }>; more?: number; delivery?: readonly string[] }

/** Every voice create_voiceover reads with (配音中心), by service, with what it costs; `lang` keeps those that speak it. */
async function voiceList(lang: string | undefined): Promise<Record<string, unknown>> {
  const [setup, settings] = await Promise.all([voiceSetup(), readSettings()]);
  const services: ListedService[] = [];
  const add = (service: string, cost: string, voices: ListedService["voices"], delivery?: readonly string[]) => {
    if (voices.length) services.push({ service, cost, voices: voices.slice(0, MAX_LISTED), ...(voices.length > MAX_LISTED ? { more: voices.length - MAX_LISTED } : {}), ...(delivery?.length ? { delivery } : {}) });
  };
  for (const v of setup.voices.filter((x) => x.kind === "clone")) {
    const p = v.providers?.find((x) => x.id === setup.provider) ?? v.providers?.[0];
    add(`我的声音 · ${p?.label ?? "本机配音工具"}`, `约 ${p?.perMinute ?? "0.1–0.25"} 元/分钟，返回 costYuan`, [{ id: v.id, name: v.name, lang: "multi", cloned: true }]);
  }
  let platform: string | undefined;
  try {
    const hub = sharedVoices();
    const platformVoices = hub.provider("platform");
    const list = (await hub.ready(platformVoices)) ? await hub.voices("platform", lang) : [];
    const groups = new Map<string, typeof list>();
    for (const v of list) groups.set(v.group ?? "平台配音", [...(groups.get(v.group ?? "平台配音") ?? []), v]);
    // voices cloned on the platform first, as 设置 › 配音 lists them
    for (const [group, vs] of [...groups].sort(([, a], [, b]) => Number(Boolean(b[0]?.cloned)) - Number(Boolean(a[0]?.cloned)))) {
      const abroad = vs.some((v) => v.abroad);
      add(`${PRODUCT.platform.nameZh} · ${group.split(" · ").filter((x) => !x.startsWith("约 ") && x !== "境外").join(" · ")}`,
        `${group.split(" · ").find((x) => x.startsWith("约 ")) ?? "按字数扣积分"}，算进「云端生成」的每日上限，返回 costCredits；${abroad ? "境外（ElevenLabs），文字会出境" : "国内"}`,
        vs.map((v) => ({ id: `platform:${v.id}`, name: v.name, lang: v.locale, ...(v.cloned ? { cloned: true as const } : {}) })),
        await platformVoices.delivery?.(vs[0]!.id).catch(() => []));
    }
  } catch (e) {
    platform = e instanceof Error ? e.message : String(e);
  }
  const base = lang?.split("-")[0]!.toLowerCase();
  const mac = setup.voices.filter((v) => v.kind === "system");
  const speaks = (v: (typeof mac)[number]) => v.lang.replace("_", "-").toLowerCase().split("-")[0] === (base ?? "zh");
  add("Mac 系统声音", "免费，本机离线；rate 调语速", [...mac.filter(speaks), ...(lang ? [] : mac.filter((v) => !speaks(v)))].map((v) => ({ id: v.id, name: v.name, lang: v.lang })));
  return {
    defaultVoice: setup.defaultId,
    ...(settings.voiceDefaults && Object.keys(settings.voiceDefaults).length ? { languageDefaults: settings.voiceDefaults } : {}),
    services,
    ...(setup.toolkit.detail ? { ownVoice: setup.toolkit.detail } : {}),
    ...(platform ? { platform: `平台声音读不到：${platform}` } : {}),
  };
}

registerTool({
  name: "create_voiceover",
  title: "AI 配音",
  description: `Read text aloud and place it on the voice track at \`start\` seconds; the text, timed word by word, appears in the transcript (口播稿) and can be cut there like recorded speech. A paid voice (the user's own cloned voice, a platform voice) is not read at once when you call this: the line goes on a confirmation card (配音卡, the same card as propose_generation) and is read only after the user confirms it in the ${PRODUCT.name} window — the result then has card: true, the planId and what it waits for; say a card is waiting, never that the line is done, and use wait_generation to get it. Do not switch to another voice or tool to get around the card. A free macOS voice and a line read before with the same voice are read at once. Default voice: the one the user chose in 设置 › 配音 — normally the user's own cloned voice (voice id \`clone:<name>\`, a paid cloud service at a few fen per sentence; the result reports costYuan), a platform voice (credits, reported as costCredits) or a free offline macOS voice. Keep the default voice and its model; pass \`voice\` only when the user asks for a different one: list=true shows every voice by service (我的声音, ${PRODUCT.platform.toolNameEn}'s MiniMax / ElevenLabs voices \`platform:<model>::<voice>\` billed in credits within the daily limit, the Mac's own), what each costs, which reading settings each platform model takes (\`delivery\`: stability, similarity, style, speaker_boost, speed, context, tags, seed), the default and the user's default for each foreign language (languageDefaults). Any voice reads for you, ElevenLabs too. \`lang\` (BCP 47, e.g. en-US) is the language of \`text\`, worked out from it when left out (Latin letters count as English: say es-MX, fr-FR… for other languages). \`rate\` (words per minute, Mandarin ≈180–220) only affects macOS voices. \`delivery\`: how the line is read, from what it says and what the picture shows — a \`tone\` (steady 平稳讲解, warm 亲切聊天, upbeat 热情推荐, serious 严肃郑重, gentle 舒缓抒情) and, only when needed, numbers on top (stability 0–1: lower varies more, below 0.3 gets unsteady; style 0–1 from 0; similarity 0–1; speed 1 = as recorded; seed to read a line the same way again); a voice only gets what its model takes, so it is safe to pass for any voice. For a model that takes \`tags\` (ElevenLabs v3 / v4) \`text\` may carry audio tags like [sighs], [laughs], [whispers] where the feeling clearly changes, not on every line; they are read, never shown in the transcript or captions, and other voices drop them. The lines before and after on the voice track go along by themselves so a line is read as part of the whole. Split long narration into sentences placed where they belong. \`replaceClipId\`: read new text for an existing voiceover clip, in its place (the clip takes the new take's length; it keeps the line's delivery unless you pass another). Names the voice would misread (foreign titles, people, terms): write them as usual in \`text\` and add \`readings\` ({ text: \"Il mio tesoro\", say: \"eel MEE-oh teh-ZOH-roh\" }): the voice reads the respelling, the transcript and captions keep the written name, and the project remembers it for later voiceovers and re-reads (voice_readings lists them). Never put a respelling in \`text\` itself.`,
  input: z.object({ projectId: ProjectId, text: z.string().max(4000).optional(), start: z.number().nonnegative().default(0), voice: z.string().optional(), rate: z.number().min(90).max(360).optional(), label: z.string().max(40).optional(), lang: Lang.optional(), delivery: DeliveryInput.optional(), list: z.boolean().default(false), replaceClipId: z.string().optional(), readings: z.array(z.object({ text: z.string().min(1).max(80), say: z.string().min(1).max(160) })).max(40).optional() }),
  mutates: true,
  handler: async (ctx, i) => {
    if (i.list || !i.text?.trim()) return voiceList(i.lang);
    const line: VoiceAsk = { ...i, text: i.text };
    // a paid voice is read once the user confirms it in the app window (配音确认卡): asked by the
    // AI, or from a page outside the window, it goes on the generation card. Read now: a click in the window; a free
    // voice, with exactly the voice that was priced; a line read before, only from its cached file (gone: a card)
    return readOrCard(ctx, line, (use) => readLine(ctx.services, line, { author: ctx.author, turnId: ctx.turnId, ...(use ? { use } : {}) }));
  },
});

/**
 * What a line is read with: the clip it reads again, the reading it keeps, the project's respellings and its
 * neighbours on the voice track. `remember`: the line's own respellings go in the project's 读音表 (when it is read;
 * a price asked for a card does not change the table).
 */
async function lineSetup(services: Services, i: VoiceAsk, remember: boolean) {
  const p = await services.store.get(i.projectId);
  const voiceTrack = i.replaceClipId ? p.tracks.find((t) => t.kind === "voice" && t.clips.some((c) => c.id === i.replaceClipId)) : undefined;
  const replace = voiceTrack?.clips.find((c) => c.id === i.replaceClipId);
  if (i.replaceClipId && !replace) throw new Error("要重新配音的片段不在人声轨上了");
  // audio tags ([sighs]) are for the voice: the script, the transcript and the captions are without them
  const script = withoutTags(i.text.trim());
  if (!script) throw new Error("只有音频标签，没有要读的文字");
  // a re-read keeps the reading the line was made with (voice-delivery.md)
  const delivery = (i.delivery as Delivery | undefined) ?? (replace ? deliveryOf(p.assets.find((a) => a.id === replace.assetId)) : undefined);
  // the script keeps names as written; the voice gets the project's respellings (读音表)
  const own = i.readings ?? [];
  const readings = remember ? await projectReadings(services, i.projectId, own) : mergeReadings(await projectReadings(services, i.projectId), own);
  const context = neighbours(p, replace ? replace.start : Math.round(i.start * US), readings, replace?.id);
  const label = i.label ?? script.slice(0, 16);
  const opts = { voice: i.voice, rate: i.rate, lang: i.lang ?? textLang(script), delivery, context };
  return { p, voiceTrack, replace, script, delivery, label, said: readAloud(i.text.trim(), readings), opts };
}

/** Read a line and put it on the voice track, its cost in the project's ledger (create_voiceover, and a confirmed card). */
async function readLine(services: Services, i: VoiceAsk, meta: { author: Author; turnId?: string; use?: VoiceUse; assetId?: string }) {
  const { p, voiceTrack, replace, script, delivery, label, said, opts } = await lineSetup(services, i, true);
  // a confirmed card's line has the id its version gave it: a read a restart cut off after placing it is found in the
  // project, not read and placed again (generate/voice-take.ts, task-runner.md 十 V2)
  const id = meta.assetId ?? `ast_vo_${nanoid(8)}`;
  const dir = join(AUDIO_DIR, id);
  await mkdir(dir, { recursive: true });
  // a line allowed without a card because it was read before comes from that file only (never synthesized); a free
  // line is read with the voice it was priced with
  const use = meta.use;
  const voiceOpts = use?.voiceId ? { ...opts, voice: use.voiceId } : opts;
  // a paid line not read before is noted first: a stop in the middle of it still reaches the ledger, as 可能已扣费
  // (voices/paid-reads.ts, task-runner.md 十 V1); the note goes once the line is in the ledger or the read ended
  const noted = use?.file ? null : await notePaid(services, i.projectId, id, said, voiceOpts, label, meta.turnId);
  const ended = () => noted?.().catch((e: unknown) => console.error("配音：没能收起这一句的在读记录", e));
  const read = use?.file ? fromCache(use.file, use.voiceId ?? i.voice ?? "", use.voiceName ?? "") : speak(said, voiceOpts);
  const spoken = await read.catch(async (e: unknown) => {
    // the service never answered, so this may have been charged: the ledger says so, and the read still failed
    if (e instanceof MaybeCharged) {
      const entry = { ...voiceEntry(e.charge, i.voice ?? "默认声音", label), ...(meta.turnId ? { turnId: meta.turnId } : {}) };
      await recordUsage(services.store.projectDir(i.projectId), entry).catch((err: unknown) => console.error("voiceover cost not recorded", err));
    }
    await ended();
    throw e;
  });
  const out = join(dir, `${label.replace(/[/\\:*?"<>|\s]/g, "_")}.wav`);
  const stats = await master(spoken.file, "voice", spoken.seconds, out);
  const made = audioAsset(id, out, "voice", `配音：${label}.wav`, Math.round(spoken.seconds * US), script);
  const draft = delivery ? { ...made, tags: [...made.tags, `${DELIVERY_TAG}${JSON.stringify(delivery)}`] } : made;
  // the transcript shows it at once (spread over where it has sound); alignment to recognition follows in the background
  const asset = { ...draft, words: (await voiceoverWords(draft, draft.code!, { recognize: false })).words };
  // a new take swaps in place when it fits before the next clip; a longer one goes to a free voice track at the
  // same time (nothing else moves) and the result says how much it overlaps
  const next = replace ? Math.min(...voiceTrack!.clips.filter((c) => c.start > replace.start).map((c) => c.start)) : Infinity;
  const overlap = replace ? Math.max(0, replace.start + asset.duration - next) : 0;
  const place: OpInput[] = !replace
    ? [{ type: "addClip", trackKind: "voice", clip: { assetId: asset.id, start: Math.round(i.start * US), duration: asset.duration, volume: 1 } }]
    : overlap
      ? [{ type: "removeClips", clipIds: [replace.id] }, { type: "addClip", trackKind: "voice", clip: { assetId: asset.id, start: replace.start, duration: asset.duration, volume: replace.volume } }]
      : [{ type: "updateClip", clipId: replace.id, patch: { assetId: asset.id, in: 0, duration: asset.duration, speed: 1 } }];
  const r = await services.store.edit(i.projectId, [{ type: "addAssets", assets: [asset] }, ...place], { author: meta.author, label: replace ? `重新配音：${label}` : `AI 配音：${label}`, turnId: meta.turnId });
  services.alignVoiceoversSoon(i.projectId, [asset.id]);
  // a paid voice is recorded here, with its asset and the conversation turn, whoever asked: the chat, Codex through
  // the plugin, the 「AI 配音」 panel, a confirmed 配音确认卡 (the generation dock lists them); a platform voice in credits
  const paid = spoken.credits && spoken.credits > 0 ? { source: PRODUCT.platform.nameZh, model: spoken.provider, credits: spoken.credits }
    : spoken.costYuan && spoken.costYuan > 0 ? { source: spoken.provider ?? "voice", yuan: spoken.costYuan } : null;
  if (paid) {
    const entry = { kind: "voice" as const, ...paid, voiceName: spoken.voiceName, ref: `asset:${asset.id}`, label, ...(meta.turnId ? { turnId: meta.turnId } : {}) };
    await recordUsage(services.store.projectDir(i.projectId), entry).catch((e: unknown) => console.error("voiceover cost not recorded", e));
  }
  await ended();
  const track = overlap ? r.project.tracks.find((t) => t.clips.some((c) => c.assetId === asset.id)) : undefined;
  return { version: r.project.version, assetId: asset.id, voice: spoken.voiceName, ...(overlap ? { overlapSeconds: Math.round(overlap / 100_000) / 10, track: track?.name } : {}), ...(spoken.provider ? { service: spoken.provider } : {}), ...(spoken.costYuan !== undefined ? { costYuan: spoken.costYuan } : {}), ...(spoken.credits ? { costCredits: spoken.credits } : {}), ...(delivery ? { delivery } : {}), seconds: Math.round(spoken.seconds * 10) / 10, loudnessLUFS: stats.lufs };
}

/** A paid read about to be sent is noted first (voices/paid-reads.ts): what it may cost, as the card would price it. */
async function notePaid(services: Services, projectId: string, assetId: string, said: string, opts: Parameters<typeof quoteSpeak>[1], label: string, turnId?: string): Promise<(() => Promise<void>) | null> {
  let q: Awaited<ReturnType<typeof quoteSpeak>>;
  try {
    q = await quoteSpeak(said, opts);
  } catch (e) {
    // not priced: read as before, without a note (a stop in the middle of this one stays out of the ledger)
    console.warn("配音：没能估价，这一句不记在读", e);
    return null;
  }
  if (!q.paid || q.cached) return null;
  const charge = q.credits ? { credits: q.credits, service: q.voice, ref: "", unsure: true } : { yuan: q.yuan ?? 0, ref: "", unsure: true };
  return notePaidRead(services, projectId, assetId, { ...voiceEntry(charge, q.voiceName, label), ...(turnId ? { turnId } : {}) });
}

// the generation card prices a line and reads it once the user confirms it (src/server/generate/voice-card.ts)
registerVoiceKind({
  quote: async (services, ask) => {
    const { said, opts } = await lineSetup(services, ask, false);
    const q = await quoteSpeak(said, opts);
    return { paid: q.paid, cached: q.cached, voiceName: q.voiceName, voiceId: q.voice, file: q.file, ...(q.credits !== undefined ? { credits: q.credits } : {}), ...(q.yuan !== undefined ? { yuan: q.yuan } : {}), ...(q.seconds !== undefined ? { seconds: q.seconds } : {}) };
  },
  read: async (services, ask, meta) => {
    const r = await readLine(services, ask, meta);
    return { assetId: r.assetId, seconds: r.seconds, ...(r.costYuan !== undefined ? { yuan: r.costYuan } : {}), ...(r.costCredits ? { credits: r.costCredits } : {}) };
  },
  recover: settleInterruptedReads,
});
