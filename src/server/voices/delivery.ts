/**
 * How a line is read: the AI picks a tone for what the line says and
 * may set a number of its own; only what the voice's model takes goes out (the platform lists it per model). People
 * don't set it yet — the AI does. The neighbouring lines go along as context, so a line is read as part of the whole.
 */

/** What a model can be told about reading a line (the platform's `/v1/models` `delivery`). */
export type DeliveryCap = "stability" | "similarity" | "style" | "speaker_boost" | "speed" | "context" | "tags" | "seed";

export interface VoiceSettings {
  /** 0–1: lower reads with more feeling and varies more, higher is steadier and flatter */
  stability?: number;
  /** 0–1: how closely to keep to the voice as recorded */
  similarity?: number;
  /** 0–1: exaggerate the recorded speaker's style (slower, a little less steady) */
  style?: number;
  speakerBoost?: boolean;
  /** 1 = as recorded */
  speed?: number;
  /** the same seed reads the same line about the same way again */
  seed?: number;
}

/** Starting values for each tone; numbers given with a tone override them. To be tuned by listening (see the request). */
export const TONES = {
  steady: { label: "平稳讲解", settings: { stability: 0.5, style: 0 } },
  warm: { label: "亲切聊天", settings: { stability: 0.4, style: 0.15 } },
  upbeat: { label: "热情推荐", settings: { stability: 0.3, style: 0.35, speed: 1.05 } },
  serious: { label: "严肃郑重", settings: { stability: 0.7, style: 0, speed: 0.95 } },
  gentle: { label: "舒缓抒情", settings: { stability: 0.4, style: 0.25, speed: 0.92 } },
} as const satisfies Record<string, { label: string; settings: VoiceSettings }>;
export type Tone = keyof typeof TONES;

export interface Delivery extends VoiceSettings {
  tone?: Tone;
}

export interface LineContext {
  previous?: string;
  next?: string;
}

/** A line ready for one model: its text, the settings it takes and the context, when it takes them. */
export interface Prepared {
  text: string;
  settings?: VoiceSettings;
  context?: LineContext;
}

/** Models the platform does not describe take a speed (接入协议 4.4g) and nothing else. */
export const BASIC: readonly DeliveryCap[] = ["speed"];
const CONTEXT_CHARS = 1000;

const clamp = (v: number | undefined, lo: number, hi: number) => (v === undefined || !Number.isFinite(v) ? undefined : Math.min(hi, Math.max(lo, v)));

/** The tone's settings with the numbers given on top, each within its range. */
export function settingsOf(d: Delivery | undefined): VoiceSettings {
  if (!d) return {};
  const { tone, ...own } = d;
  const s: VoiceSettings = { ...(tone ? TONES[tone]?.settings : undefined), ...own };
  const seed = clamp(s.seed, 0, 4_294_967_295);
  const out: VoiceSettings = {
    stability: clamp(s.stability, 0, 1), similarity: clamp(s.similarity, 0, 1), style: clamp(s.style, 0, 1),
    speakerBoost: s.speakerBoost, speed: clamp(s.speed, 0.5, 2), seed: seed === undefined ? undefined : Math.round(seed),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

/** ElevenLabs' audio tags (`[sighs]`, `[whispers]`): words in square brackets. */
const TAG = /\s*\[[A-Za-z][A-Za-z '-]{0,30}\]\s*/g;
/** The text with its audio tags taken out, for a voice that would read them aloud (and for the script). */
export const withoutTags = (s: string) => s.replace(TAG, " ").replace(/\s+([,.!?;:，。！？；：])/g, "$1").replace(/\s{2,}/g, " ").trim();

const SETTING: Record<keyof VoiceSettings, DeliveryCap> = {
  stability: "stability", similarity: "similarity", style: "style", speakerBoost: "speaker_boost", speed: "speed", seed: "seed",
};

/** What to send a model that takes `caps`: tags only where it reads them, and only the settings and context it takes. */
export function prepare(caps: readonly DeliveryCap[], text: string, d?: Delivery, context?: LineContext): Prepared {
  const takes = new Set(caps);
  const settings = Object.fromEntries(Object.entries(settingsOf(d)).filter(([k]) => takes.has(SETTING[k as keyof VoiceSettings]))) as VoiceSettings;
  // the end of the line before and the start of the line after are what carry over
  const near = (s: string | undefined, end: boolean) => { const t = s ? withoutTags(s) : ""; return (end ? t.slice(-CONTEXT_CHARS) : t.slice(0, CONTEXT_CHARS)) || undefined; };
  const ctx = takes.has("context") ? { previous: near(context?.previous, true), next: near(context?.next, false) } : {};
  return {
    text: takes.has("tags") ? text : withoutTags(text),
    ...(Object.keys(settings).length ? { settings } : {}),
    ...(ctx.previous || ctx.next ? { context: Object.fromEntries(Object.entries(ctx).filter(([, v]) => v)) as LineContext } : {}),
  };
}
