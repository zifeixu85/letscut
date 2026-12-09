/**
 * A voiceover service (配音中心): the free macOS voices on this Mac, the user's own cloned
 * voice (the local voice toolkit), or the voices on the AI platform (its accounts with MiniMax, ElevenLabs… live there,
 * never in this app). Every workbench reads through the same services. A service returns audio at the voice's natural
 * pace; what a workbench does with it (fit to subtitles, place on the timeline) is its own business.
 */

import type { DeliveryCap, LineContext, VoiceSettings } from "./delivery.ts";

export type VoiceProviderId = "macos" | "app" | "platform";

export interface VoiceInfo {
  id: string;
  name: string;
  /** BCP 47 locale the voice is made for, or "multi" for multilingual voices */
  locale: string;
  provider: VoiceProviderId;
  gender?: "female" | "male";
  tags: string[];
  /** a voice cloned from a recording (needs the owner's consent) */
  cloned?: boolean;
  /** remote preview recording, when the provider offers one */
  previewUrl?: string;
  /** heading the voice is listed under (the platform's model and its price) */
  group?: string;
  /** for a multilingual voice: the base languages it can speak (`en`, `ar`…); absent = any */
  speaks?: string[];
  /** the text read with this voice leaves China (ElevenLabs) */
  abroad?: boolean;
}

export interface Synthesized {
  data: Buffer;
  ext: "mp3" | "wav" | "aiff";
  /** platform credits this line was charged (平台配音) */
  credits?: number;
  /** yuan the toolkit reported for this line (我的声音) */
  costYuan?: number;
  /** the platform model, or 我的声音's service */
  service?: string;
  /** the name the service knows this charge by */
  ref?: string;
  /** read by the dev stand-in (src/server/dev-ai.ts): nothing was sent, nothing charged */
  standIn?: true;
}

/** What reading a line or cloning a voice cost, for the ledger (src/server/usage.ts). */
export interface Charge {
  credits?: number;
  yuan?: number;
  /** the platform model, or 我的声音's service */
  service?: string;
  /** the name this charge goes by: the same name is charged, and counted, once */
  ref: string;
  /** the service never answered: it may or may not have been charged */
  unsure?: boolean;
}

/** A paid call the service never answered. It stays counted against the daily limit, and goes in the ledger as unsure. */
export class MaybeCharged extends Error {
  constructor(message: string, readonly charge: Charge, options?: ErrorOptions) {
    super(message, options);
  }
}

export interface SynthesizeInput {
  text: string;
  voiceId: string;
  /** BCP 47 language of the text */
  lang: string;
  /** words per minute; only the macOS voices take it (a cloned voice keeps the speed set in its profile) */
  rate?: number;
  /** how to read it, only what the voice's model takes (`delivery()`; see delivery.ts `prepare`) */
  settings?: VoiceSettings;
  /** the lines around it, for a model that reads a line as part of the whole */
  context?: LineContext;
}

/** A service that clones voices, as the clone form offers it. */
export interface CloneVendor {
  /** the service's name: what the form shows and `clone` is told */
  name: string;
  /** credits one clone costs; 0 = free */
  credits: number;
  /** outside China: the recording and later the text leave the country */
  abroad: boolean;
  /** what picking it means, for under the form's choice */
  note: string;
  /** why it cannot be picked right now */
  blocked?: string;
}

export interface CloneInput {
  /** which service makes the voice: one of `cloneVendors()` */
  vendor: string;
  name: string;
  /** recording of the voice owner (wav / mp3 / m4a) */
  sample: Buffer;
  sampleName: string;
  /** market code the voice will mostly speak */
  lang: string;
  /** what the user confirmed: whose voice it is and the statement they agreed to */
  consent: { owner: string; relation: "self" | "authorized"; statement: string };
  /** refs of paid clones since deleted: the same recording again is a new voice and a new charge, not a resend */
  retired?: readonly string[];
}

export interface VoiceProvider {
  id: VoiceProviderId;
  name: string;
  vendor: string;
  /** runs on this Mac, free and offline */
  local: boolean;
  /** one line for the provider card */
  blurb: string;
  /** how cloning works with this provider; absent = no cloning here */
  cloning?: string;
  /** for a provider whose cloning depends on its service (the platform): the cloning note, or null when it cannot */
  canClone?(): Promise<string | null>;
  /** the services it clones with: a voice belongs to the one that made it */
  cloneVendors?(): Promise<CloneVendor[]>;
  /** readiness for providers that depend on something outside this app (the platform, the toolkit) */
  status?(): Promise<{ ready: boolean; detail?: string }>;
  voices(signal?: AbortSignal): Promise<VoiceInfo[]>;
  synthesize(input: SynthesizeInput, signal?: AbortSignal): Promise<Synthesized>;
  /** what reading this line (as synthesize gets it) would cost, without reading it; absent = free (配音确认卡) */
  price?(voiceId: string, text: string): Promise<number>;
  /** the text read with this voice leaves China (ElevenLabs) */
  abroad?(voiceId: string): Promise<boolean>;
  /** what this voice can be told about reading a line; absent = nothing (tags are taken out) */
  delivery?(voiceId: string): Promise<readonly DeliveryCap[]>;
  clone?(input: CloneInput, signal?: AbortSignal): Promise<VoiceInfo & { charge?: Charge }>;
  /** delete a voice cloned here, at the service too */
  removeVoice?(voiceId: string): Promise<void>;
}

/** What the user confirms before a voice is cloned (shown on the clone form, stored with the voice). */
export const CONSENT_TEXT = "我确认：这段录音是我本人的声音，或我已取得声音本人的书面授权；复刻的声音只用于这些视频的配音，不会用来冒充他人或制作对方未同意的内容。";

/** The hub's service and voice for a `speak()` id (`platform:<model>::<voice>`, `clone:<profile>`, a Mac voice name). */
export function refOf(id: string): { provider: VoiceProviderId; voiceId: string } {
  if (id.startsWith("platform:")) return { provider: "platform", voiceId: id.slice("platform:".length) };
  if (id.startsWith("clone:")) return { provider: "app", voiceId: id };
  return { provider: "macos", voiceId: id };
}

/** `ar-SA` → `ar`. */
export const baseLang = (code: string) => code.split("-")[0]!.toLowerCase();
