import { serverLang, wordsOf } from "../base/words.ts";
/**
 * 自带 Key (docs/keys.md): the user's own accounts at the services the platform already uses, called straight from this
 * Mac. The router (router.ts) answers the platform's protocol (ai-platform docs/接入协议.md) so the cards, voices and
 * talking photos work unchanged; each vendor adapter here turns those requests into its service's API.
 *
 * Prices are US$ (what the service charges the user). Catalog entries carry them already converted to the app's unit
 * with usdToUnits (src/core/keys/units.ts), in the same fields the platform uses (per_second, per_image, per_call,
 * per_10k_chars), so the existing parsers read them as they are.
 */

export type VendorId = "evolink" | "elevenlabs" | "minimax" | "dashscope" | "heygen" | "wavespeed";

/** What a vendor's account can do here. */
export type Capability = "image" | "video" | "music" | "speech" | "clone" | "talking";

/** MiniMax and 阿里云百炼 have separate China and international accounts, with different addresses. */
export type Region = "cn" | "intl";

export interface VendorKey { key: string; region?: Region }

/** One model as /v1/models lists it (the platform's shape; only the fields the app reads). */
export interface CatalogEntry {
  key: string;
  kind: "image" | "video" | "music" | "talking" | "speech";
  display_name: string;
  vendor: string;
  intro?: string;
  modes?: string[];
  params?: Array<{ name: string; values?: unknown[]; default?: unknown; min?: number; max?: number; priced?: boolean }>;
  per_second?: Record<string, number>;
  per_image?: number;
  per_tier?: Record<string, number>;
  per_call?: number;
  outputs_per_call?: number;
  exact_duration?: boolean;
  typical_seconds?: number;
  commercial?: boolean | null;
  license_note?: string;
  /** speech */
  per_10k_chars?: number;
  han_weight?: number;
  languages?: string[];
  max_input_chars?: number;
  cloning?: boolean;
  clone_credits?: number;
  voices_per_client?: number;
  delivery?: string[];
  /** talking */
  max_audio_seconds?: number;
  /** the service is outside China: what is sent leaves the country */
  cross_border?: boolean;
}

/** A generation request as the platform takes it (接入协议 4.4, 4.4b, 4.4e, 4.4f): the body the app sends. */
export type GenKindHere = "image" | "video" | "music" | "talking";

export interface TaskState {
  status: "queued" | "running" | "succeeded" | "failed";
  progress?: number;
  /** result addresses at the service (https) */
  urls?: string[];
  /** music: seconds and titles of each song, when the service says */
  songs?: Array<{ seconds?: number; title?: string }>;
  error?: string;
}

export interface VoiceListing { id: string; name?: string; language?: string; gender?: string; tags?: string[]; preview_url?: string; kind?: "builtin" | "cloned" }

export interface AdapterContext {
  key: VendorKey;
  /** fetch, replaceable in tests */
  fetch: typeof fetch;
}

export interface VendorAdapter {
  id: VendorId;
  /** shown in 「我的 Key」 */
  name: string;
  caps: Capability[];
  /** regions the account can be in; absent = one address only */
  regions?: Region[];
  /** where to get a key, shown beside the field */
  keyHelp: string;
  /**
   * Whether this adapter has made a real generation with a real key. Not yet = the UI marks the vendor 「测试中」.
   * Flipped only after the paid check has been approved and run (docs/keys.md).
   */
  verified: boolean;
  /** Cheap check that the key works (no charge): the models it opens, or why not. */
  check(ctx: AdapterContext): Promise<{ ok: true; models: string[] } | { ok: false; message: string }>;
  /** The models this vendor offers here, with prices in the app's unit. */
  catalog(region?: Region): CatalogEntry[];
  /** US$ for one request, or null when the model is not this vendor's. */
  estimate?(kind: GenKindHere, body: Record<string, unknown>): number | null;
  create?(kind: GenKindHere, body: Record<string, unknown>, ctx: AdapterContext): Promise<{ taskId: string }>;
  status?(kind: GenKindHere, taskId: string, ctx: AdapterContext): Promise<TaskState>;
  /** 配音: one line, read at once */
  speech?(body: Record<string, unknown>, ctx: AdapterContext): Promise<{ audio: Buffer; format: "mp3" | "wav"; usd: number }>;
  voices?(model: string, ctx: AdapterContext): Promise<VoiceListing[]>;
  clone?(body: Record<string, unknown>, ctx: AdapterContext): Promise<{ id: string; name?: string; model: string; usd: number }>;
  /** a part that would not go (a recording beside the voice) comes back as a warning, not an error */
  deleteVoice?(id: string, ctx: AdapterContext): Promise<void | { warning: string }>;
}

/** An error the router turns into the platform's error shape (PlatformError in client.ts). */
export class VendorError extends Error {
  /** the same as table words (errors.keys*), so the page and the card can say it in their language */
  readonly words?: { key: string; params?: Record<string, string | number> };
  constructor(message: string, readonly code: string, readonly status = 0, words?: { key: string; params?: Record<string, string | number> }) {
    super(message);
    if (words) this.words = words;
  }
}

/** a VendorError whose message is the table's sentence in the server's language */
export function vendorError(key: string, code: string, status = 0, params?: Record<string, string | number>): VendorError {
  return new VendorError(wordsOf(serverLang(), key, params), code, status, { key, ...(params ? { params } : {}) });
}
