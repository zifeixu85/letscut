import { existsSync, readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { VOICE_TOOLKIT } from "../../core/edition/index.ts";
import { BUNDLED } from "../config.ts";
import { paidMode, sayStandIn, standInSeconds, standInWav } from "../dev-ai.ts";
import { FFMPEG, FFPROBE } from "../media.ts";
import { run } from "../process.ts";
import { AppError } from "../base/app-error.ts";

/**
 * 我的声音: the user's own cloned voice through the local voice toolkit (profiles in a folder the build names, src/core/edition; the
 * 百炼 key in the Keychain, read only by that toolkit). The app never sees the key; it runs the toolkit's speak
 * script, which also applies the user's pronunciation table, caches by text, logs the cost and refuses estimates
 * above its own spending limit. Every workbench reads through here, so they all wait and retry the same way.
 */

// where the toolkit lives comes from the build: the share build has none (docs/keys.md), so 「我的声音」 never shows there.
// AICUT_VOICE_TOOLKIT_HOME (tests, development) wins over the toolkit's own variable, then its default folder.
const VOICE_HOME = VOICE_TOOLKIT ? process.env.AICUT_VOICE_TOOLKIT_HOME ?? process.env[VOICE_TOOLKIT.homeEnv] ?? join(homedir(), ...VOICE_TOOLKIT.home) : "";
const SCRIPT_DIRS = VOICE_TOOLKIT ? VOICE_TOOLKIT.scripts.map((parts) => join(homedir(), ...parts)) : [];
/** Services, best first, with the model and price per minute of narration at 1.2× (from the toolkit's notes). */
const SERVICES: Record<string, { label: string; perMinute: number }> = {
  minimax: { label: "MiniMax（最自然）", perMinute: 0.25 },
  cosyvoice: { label: "CosyVoice（更便宜）", perMinute: 0.11 },
};

export interface ToolkitVoice {
  /** `clone:<profile>` */
  id: string;
  name: string;
  kind: "clone";
  lang: "zh_CN";
  /** services the voice is available on, best first */
  providers: Array<{ id: string; label: string; model?: string; perMinute?: number }>;
  consent?: string;
  speed?: number;
}

export interface ToolkitState {
  /** cloned voices, whether or not the key is there */
  voices: ToolkitVoice[];
  found: boolean;
  key: boolean;
  dir?: string;
  /** why the user's own voice cannot be used yet */
  detail?: string;
  /** the toolkit's own default voice (`clone:<profile>`) */
  defaultVoice?: string;
}

const toolkitDir = () => SCRIPT_DIRS.find((d) => existsSync(join(d, "speak.mjs")));

interface Profiles { default_voice?: string; default_provider?: string; voices?: Record<string, { name?: string; kind?: string; consent?: string; providers?: Record<string, { model?: string; status?: string; speed?: number; rate?: number; type?: string }> }> }

function readProfiles(): Profiles | null {
  try { return JSON.parse(readFileSync(join(VOICE_HOME, "voices.json"), "utf8")) as Profiles; } catch { return null; }
}

/** Node for the toolkit's scripts: the app's own runtime (Electron runs as Node when asked). */
const nodeLaunch = () => ({ cmd: process.execPath, env: { ...process.env, ...(BUNDLED ? { ELECTRON_RUN_AS_NODE: "1" } : {}), FFMPEG, FFPROBE, ...(VOICE_TOOLKIT ? { [VOICE_TOOLKIT.homeEnv]: VOICE_HOME } : {}) } });

let keyCache: { at: number; ok: boolean } | null = null;
async function keyFound(dir: string): Promise<boolean> {
  if (keyCache && Date.now() - keyCache.at < 60_000) return keyCache.ok;
  const n = nodeLaunch();
  const r = await run(n.cmd, [join(dir, "key-check.mjs")], { env: n.env, check: false, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  keyCache = { at: Date.now(), ok: r?.code === 0 };
  return keyCache.ok;
}

function cloneVoices(p: Profiles): ToolkitVoice[] {
  return Object.entries(p.voices ?? {}).filter(([, v]) => v.kind === "clone").map(([id, v]) => {
    const providers = Object.entries(v.providers ?? {})
      .filter(([sid, s]) => SERVICES[sid] && (!s.status || s.status === "OK"))
      .map(([sid, s]) => ({ id: sid, label: SERVICES[sid]!.label, model: s.model, perMinute: SERVICES[sid]!.perMinute }))
      .sort((a, b) => (a.id === p.default_provider ? -1 : b.id === p.default_provider ? 1 : 0));
    const first = v.providers?.[providers[0]?.id ?? ""];
    return { id: `clone:${id}`, name: `${v.name ?? id}（我的声音）`, kind: "clone" as const, lang: "zh_CN" as const, providers, consent: v.consent, speed: first?.speed ?? first?.rate };
  }).filter((v) => v.providers.length);
}

export async function toolkitState(): Promise<ToolkitState> {
  const dir = toolkitDir();
  const profiles = readProfiles();
  const voices = profiles ? cloneVoices(profiles) : [];
  const key = dir && voices.length ? await keyFound(dir) : false;
  const detail = !dir ? "没有找到本机配音工具" : !profiles ? `没有声音档案（${join(VOICE_HOME, "voices.json")}）` : !voices.length ? "声音档案里还没有复刻的声音" : !key ? "没找到百炼 API Key：按本机配音工具的说明放进钥匙串" : undefined;
  return { voices, found: Boolean(dir), key, dir, ...(detail ? { detail } : {}), ...(profiles?.default_voice ? { defaultVoice: `clone:${profiles.default_voice}` } : {}) };
}

/** The service a voice reads with: the one asked for when the voice has it, otherwise its best. */
export const serviceOf = (voice: ToolkitVoice, wanted?: string) => (voice.providers.find((p) => p.id === wanted) ?? voice.providers[0])!.id;

/** Lines read at once: the AI may ask for a dozen together, and MiniMax answers a crowd with HTTP 500. */
const AT_ONCE = 2;
/** Waits before the two retries of a line the service failed on its side. */
export const RETRY_MS = [1_500, 4_000];
/**
 * 百炼 refuses lines that come faster than its per-minute quota with HTTP 429 (Throttling.RateQuota) before reading
 * them, so nothing is charged: a long video read line after line hits it after about 30 lines in a minute. Wait for
 * the quota to refill and read the line again instead of failing.
 */
export const RATE_LIMIT_WAITS_MS = [20_000, 40_000, 60_000];

/**
 * Worth trying again: the service's own error or a dropped connection. A refusal (key, balance, spending limit,
 * the text itself) or a hang (the 5-minute timeout) is not retried.
 */
export function retryableSpeakError(output: string): boolean {
  return /HTTP 5\d\d|InternalError|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed/i.test(output);
}
export const rateLimited = (e: unknown): boolean => /HTTP 429|Throttling|rate ?limit/i.test(e instanceof Error ? e.message : String(e));

/** Runs at most `n` jobs at a time; the others wait, and a job that finishes hands its slot to the next. */
export function limiter(n: number): <T>(job: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async (job) => {
    if (active < n) active++;
    else await new Promise<void>((go) => waiting.push(go));
    try { return await job(); } finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
}

const slot = limiter(AT_ONCE);

export const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((done, fail) => {
  if (signal?.aborted) { fail(signal.reason); return; }
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); done(); }, ms);
  const stop = () => { clearTimeout(timer); fail(signal!.reason); };
  signal?.addEventListener("abort", stop, { once: true });
});

export interface ToolkitRead { text: string; profile: string; service: string; out: string; signal?: AbortSignal }
export interface Ran { code: number | null; stdout: string; stderr: string }

/** One run of the toolkit's speak script; the text goes in a file (its argument parser has no "--", and text may start with "-"). */
async function speakScript(i: ToolkitRead): Promise<Ran> {
  const kit = toolkitDir();
  if (!kit) throw new AppError("voices.server.noToolkit", { status: 503 });
  const n = nodeLaunch();
  const textFile = `${i.out}.${nanoid(5)}.txt`;
  await writeFile(textFile, i.text);
  try {
    const timeout = AbortSignal.timeout(5 * 60_000);
    return await run(n.cmd, [join(kit, "speak.mjs"), "--file", textFile, "--voice", i.profile, "--provider", i.service, "--out", i.out], { env: n.env, nice: true, check: false, signal: i.signal ? AbortSignal.any([i.signal, timeout]) : timeout });
  } finally {
    await rm(textFile, { force: true });
  }
}

export interface ReadDeps { script: (i: ToolkitRead) => Promise<Ran>; retries: number[]; waits: number[] }

/**
 * Read `text` with the user's own voice into `out` (whatever the toolkit writes: wav or mp3). Two lines at most at
 * once; the service's own errors are tried twice more, a per-minute quota refusal (429) waits 20, 40, 60 seconds.
 * Returns the cost the toolkit reported.
 */
export async function readWithToolkit(i: ToolkitRead, deps: ReadDeps = { script: speakScript, retries: RETRY_MS, waits: RATE_LIMIT_WAITS_MS }): Promise<{ costYuan?: number; standIn?: true }> {
  // a dev data folder reads a stand-in unless paid voices were switched on there: nothing is sent
  if (paidMode() === "fake") {
    sayStandIn();
    await writeFile(i.out, standInWav(standInSeconds(i.text)));
    return { standIn: true };
  }
  return slot(async () => {
    let failed = 0;
    let limited = 0;
    for (;;) {
      const r = await deps.script(i);
      if (r.code === 0 && existsSync(i.out)) {
        const m = /本次花费约\s*([\d.]+)\s*元/.exec(r.stdout);
        return m ? { costYuan: Number(m[1]) } : {};
      }
      const said = `${r.stderr}\n${r.stdout}`;
      if (retryableSpeakError(said) && failed < deps.retries.length) await pause(deps.retries[failed++]!, i.signal);
      else if (rateLimited(said) && limited < deps.waits.length) await pause(deps.waits[limited++]!, i.signal);
      else throw new AppError("voices.server.myVoiceFailed", { reason: (r.stderr || r.stdout).trim().split("\n").slice(-2).join(" ").slice(0, 300) }, { status: 502 });
    }
  });
}
