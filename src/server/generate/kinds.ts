import type { MusicParams, MusicPlace } from "../../core/generate/plan.ts";
import type { OpInput } from "../../core/ops.ts";
import type { Services } from "../services.ts";
import type { Author } from "../store.ts";
import type { Task } from "./client.ts";

/**
 * Kinds made by other sessions' code plug in here instead of being imported, so neither side waits for the other's
 * commit. Music comes from the AI 音乐 session (src/server/music; ./music.ts registers its steps). Until it is registered the music kind stays hidden: no models offered, no cards.
 */

/** A placement or swap: the ops, and (from the AI 音乐 fitting) a plan whose `why` the card shows. */
export type MusicOps = OpInput[] | { ops: OpInput[]; plan?: { why?: string } };

/**
 * Times in ops are whole microseconds: a fitting that computes 4.2e6 / 3 must not make the whole edit fail. A clip's
 * end is rounded rather than its length, so segments laid back to back (a cut or a looped piece) cannot overlap.
 */
const TIME_KEYS = new Set(["start", "duration", "in", "fadeIn", "fadeOut", "offset"]);
function wholeMicros<T>(v: T, key?: string): T {
  if (typeof v === "number" && key && TIME_KEYS.has(key)) return Math.round(v) as T;
  if (Array.isArray(v)) return v.map((x) => wholeMicros(x)) as T;
  if (v && typeof v === "object") {
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, wholeMicros(x, k)])) as Record<string, unknown>;
    const raw = v as Record<string, unknown>;
    if (typeof raw.start === "number" && typeof raw.duration === "number") o.duration = Math.max(1, Math.round(raw.start + raw.duration) - Math.round(raw.start));
    return o as T;
  }
  return v;
}

export const opsOf = (r: MusicOps): { ops: OpInput[]; why?: string } => (Array.isArray(r) ? { ops: wholeMicros(r) } : { ops: wholeMicros(r.ops), why: r.plan?.why });

export interface MusicHooks {
  /** the body for POST /v1/music/generations */
  requestBody(item: { model: string; prompt: string; label: string; music: MusicParams }, maxCredits: number, clientRef: string): Record<string, unknown>;
  /** every piece a finished task returned (Suno: two per request, one price) */
  resultUrls(task: Task): Array<{ url: string; seconds?: number; title?: string }>;
  /** import a downloaded piece as a music asset (tags, loudness, vocals and beat check, the AI 音乐 library) */
  /** `onProgress`: each step of bringing one piece in (0–1 of that piece), for the version's progress line */
  importTake(services: Services, projectId: string, file: string, meta: { label: string; model: string; prompt: string; credits?: number; author: Author; turnId?: string; commercial?: boolean | null; onProgress?: (fraction: number, message: string) => void }): Promise<{ assetId: string; vocals: boolean | null; bpm?: number; seconds?: number }>;
  /** put a piece on the music track, fitted to bars (it may place a fitted copy: an asset derived from the piece) */
  placeOps(services: Services, projectId: string, assetId: string, place: MusicPlace): MusicOps | Promise<MusicOps>;
  /** show another piece in these clips: same start, volume and fades, length fitted again */
  swapOps(services: Services, projectId: string, clipIds: string[], toAssetId: string): MusicOps | Promise<MusicOps>;
}

let music: MusicHooks | null = null;

/** null takes them away again (tests) */
export function registerMusicKind(hooks: MusicHooks | null): void {
  music = hooks;
}

export const musicHooks = (): MusicHooks | null => music;

// ---------- 配音（a line read by a paid voice）----------

/**
 * A line create_voiceover was asked to read: what it says, with which voice, where it goes (the tool's own input, kept
 * on the card until the user confirms it in the window).
 */
export interface VoiceAsk {
  projectId: string;
  text: string;
  voice?: string;
  start: number;
  replaceClipId?: string;
  lang?: string;
  rate?: number;
  delivery?: Record<string, unknown>;
  readings?: Array<{ text: string; say: string }>;
  label?: string;
}

/** What reading a line costs now: nothing for a free voice or a line read before (its cache), else credits or 元. */
export interface VoiceQuote {
  /** a paid voice (我的声音, the platform's): it goes on a card unless the window asked */
  paid: boolean;
  /** read before with this voice: costs nothing again */
  cached: boolean;
  voiceName: string;
  /** platform credits (or, with own keys, the API units) */
  credits?: number;
  /** 我的声音: 元 at its service */
  yuan?: number;
  seconds?: number;
  /** the voice it was priced with (the default resolved): a line read without a card is read with exactly this one */
  voiceId?: string;
  /** the cached file this line would be read from: 「读过」 means this file, and a line read for it comes from it */
  file?: string;
}

/**
 * How a line read without a card must be read (配音确认卡: 「读过」的判断和「不出卡直接读」必须是同一个来源):
 * `file` — only from this cached file, never synthesized (gone: NeedsCard); `voiceId` — with exactly the voice that was
 * priced (a free one). Absent: as the user confirmed it.
 */
export interface VoiceUse { voiceId?: string; voiceName?: string; file?: string }

/** A line that cannot be read the way it was allowed without a card (its cache is gone): it goes on a card instead. */
export class NeedsCard extends Error {
  readonly code = "voice_needs_card";
}

/**
 * The voice steps, registered by the voiceover code (src/server/audio-gen.ts, its own session) so the generation
 * card can quote a line and read it once confirmed. Reading records its own cost in the project's ledger (as
 * create_voiceover always has), so the runner does not.
 */
export interface VoiceHooks {
  quote(services: Services, ask: VoiceAsk): Promise<VoiceQuote>;
  /**
   * read the line, place it and record its cost; says what it cost (nothing when it was read before). `assetId`: the
   * id the line's asset gets (a confirmed card's line: one per version, so a read a restart cut off after it was placed
   * is found in the project instead of read and placed again — task-runner.md 十 V2)
   */
  read(services: Services, ask: VoiceAsk, meta: { author: Author; turnId?: string; use?: VoiceUse; assetId?: string }): Promise<{ assetId: string; seconds: number; credits?: number; yuan?: number }>;
  /**
   * when the server starts again (resumeAll, before any version of the project carries on): paid reads an earlier run
   * was stopped in the middle of go in the project's ledger as 可能已扣费 — the voice services take no idempotency key,
   * so such a read may have been paid (task-runner.md 十 V1). Says how many.
   */
  recover?(services: Services, projectId: string): Promise<number>;
}

let voice: VoiceHooks | null = null;

export function registerVoiceKind(hooks: VoiceHooks | null): void {
  voice = hooks;
}

export const voiceHooks = (): VoiceHooks | null => voice;
