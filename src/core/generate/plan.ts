import { t } from "../i18n/index.ts";
import { z } from "zod";
import type { Clip, Project } from "../model.ts";
import type { BoardTag } from "./storyboard.ts";
import type { Msg } from "../tasks.ts";

/**
 * Paid generation goes through one gate: the AI proposes a card of items,
 * the user approves it on the card (a page endpoint the AI cannot call), and the server makes exactly what was
 * approved. These shapes are shared by the server (src/server/generate) and the card (src/web/generate).
 */

/** What an item makes. Music is made by the AI 音乐 session's hooks (src/server/generate/kinds.ts). */
export const GenKind = z.enum(["video", "image", "music"]);
export type GenKind = z.infer<typeof GenKind>;

/** The model parameters the platform prices by, named as in /v1/models `params`. */
export const GenParams = z.object({
  resolution: z.string().max(16).optional(),
  /** video seconds (1–30; each model allows its own lengths) */
  duration: z.number().int().min(1).max(30).optional(),
  aspect_ratio: z.string().max(16).optional(),
  audio: z.boolean().optional(),
  size: z.string().max(24).optional(),
  quality: z.string().max(16).optional(),
});
export type GenParams = z.infer<typeof GenParams>;

/** Longest lyrics a song may carry (the platform's limit, 接入协议 4.4e). */
export const MUSIC_LYRICS_MAX = 5000;

/** A piece of music: what the AI 音乐 session's hooks need to ask for it. */
export const MusicParams = z.object({
  /** seconds, 10–360; the card proposes the video's length */
  duration: z.number().int().min(10).max(360).optional(),
  /** no singing (default true; false when there are lyrics) */
  instrumental: z.boolean().optional(),
  /** the words to sing (a song with vocals: 带人声唱词的歌不能拦着): original or the user's own, never a copied song */
  lyrics: z.string().max(MUSIC_LYRICS_MAX).optional(),
  bpm: z.number().int().min(40).max(240).optional(),
  key: z.string().max(24).optional(),
  /** what to keep out (instruments, moods) */
  avoid: z.string().max(200).optional(),
  title: z.string().max(60).optional(),
});
export type MusicParams = z.infer<typeof MusicParams>;

/**
 * Longest music prompt a card may carry. The platform allows 1000 characters together with the tempo, key and sections
 * it writes into the style (接入协议 4.4e); the AI 音乐 steps keep the prompt itself within 900, so a longer one is
 * refused before the user approves rather than cut afterwards.
 */
export const MUSIC_PROMPT_MAX = 900;

/** The words a song sings, or "" for instrumental music. */
export const lyricsOf = (music: MusicParams | undefined): string => music?.lyrics?.trim() ?? "";

/**
 * What the platform would refuse about a piece of music (接入协议 4.4e), said before anything is approved: a voice needs
 * words (the platform takes no voice without lyrics, humming included: write the humming as lyrics), words are not
 * instrumental, and lyrics stay within MUSIC_LYRICS_MAX.
 */
export function musicProblem(label: string, prompt: string, music: MusicParams | undefined): string | null {
  if (prompt.length > MUSIC_PROMPT_MAX) return `「${label}」的音乐提示词 ${prompt.length} 字，最多 ${MUSIC_PROMPT_MAX} 字：写短一点（风格、情绪、乐器、用在哪）`;
  return voiceProblem(label, music);
}

/** The voice rules alone (a request body checks these; a long prompt is cut there, not refused). */
export function voiceProblem(label: string, music: MusicParams | undefined): string | null {
  const lyrics = lyricsOf(music);
  if (lyrics.length > MUSIC_LYRICS_MAX) return `「${label}」的歌词 ${lyrics.length} 字，最多 ${MUSIC_LYRICS_MAX} 字`;
  if (lyrics && music?.instrumental === true) return `「${label}」写了歌词又选了纯音乐：要唱就关掉纯音乐，只要配乐就去掉歌词`;
  if (!lyrics && music?.instrumental === false) return `「${label}」要人声就要给歌词（哼唱也写成歌词，比如「嗯——」「啦啦啦」）`;
  return null;
}

/** Where a finished piece goes on the music track (seconds); the hooks fit it to bars. */
export const MusicPlace = z.object({
  start: z.number().min(0).optional(),
  end: z.number().min(0).optional(),
  /** default 0.6 */
  volume: z.number().min(0).max(4).optional(),
  /** end with the last words, or with the video */
  ending: z.enum(["speech", "end"]).optional(),
});
export type MusicPlace = z.infer<typeof MusicPlace>;

/** What a picture or video shows, set by the AI: the user's record is kept per model and need. */
export const GenUse = z.enum(["people", "product", "scenery", "animation"]);
export type GenUse = z.infer<typeof GenUse>;
export const USE_NAME: Record<GenUse, string> = { people: "人物", product: "产品", scenery: "空镜", animation: "动画" };

/** draft = a cheap model to judge framing and motion first; final = the model for the finished video */
export const GenStage = z.enum(["draft", "final"]);
export type GenStage = z.infer<typeof GenStage>;

/** A still sent with the request (first / last frame, reference image), saved when the card was made. */
export interface GenFrame {
  /** file name in the project's generated/frames folder */
  file: string;
  /** timeline seconds it was taken from */
  at?: number;
  /** the picture file it came from */
  from?: string;
}

export type TakeStatus = "approved" | "submitting" | "queued" | "running" | "downloading" | "done" | "failed";
export const ACTIVE_TAKE: readonly TakeStatus[] = ["approved", "submitting", "queued", "running", "downloading"];

/** One version of an item: one platform task, paid once. */
export interface GenTake {
  id: string;
  /** version number within the item: 1, 2, … */
  n: number;
  status: TakeStatus;
  /** the price the user approved for this version (sent as max_credits) */
  credits: number;
  jobId?: string;
  taskId?: string;
  assetId?: string;
  /** the downloaded file (generated/<project>/…): brought back into the project when its asset was taken out (an undo) */
  file?: string;
  /** what the platform billed */
  billed?: number;
  /** made by the same request as this version (a music request returns two songs for one price): it costs nothing */
  from?: string;
  error?: string;
  /** the same as table words: the page says it in its own language (old cards have only `error`) */
  errorMsg?: Msg;
  /** why it failed: failed (the platform made nothing; a retry makes a new task) · over_budget (back on the card for a new
   * price) · stale (a submission older than the platform's 24 h client_ref memory: needs a new card) · after_paid (made
   * and paid, then download or import failed: a retry fetches the same task again) */
  code?: "failed" | "over_budget" | "stale" | "after_paid" | "unknown";
  /** when it was first sent to the platform (a resubmission after 20 h might be paid twice) */
  submittedAt?: string;
  /** placing it on the timeline failed (the version itself is fine and in the project) */
  placeError?: string;
  placeErrorMsg?: Msg;
  /** a music version: length, tempo, whether singing or talking was heard, how it was fitted to the edit */
  music?: { seconds?: number; bpm?: number; vocals?: boolean | null; why?: string };
  at: string;
  doneAt?: string;
  /** it was put into a clip in place of another version: how that clip was, so 「撤销」 can put it back exactly */
  swap?: GenSwap;
  /**
   * made and paid, but its line in the project's usage ledger could not be written then: kept here with the time it was
   * paid, and written later (src/server/generate/ledger.ts) so 「AI 消耗」 still counts it
   */
  unrecorded?: { at: string; line: Record<string, unknown> };
}

/** A clip before a version was swapped into it, and its fingerprint right after (taken back exactly only while equal). */
export interface GenSwap { clipId: string; was: Pick<Clip, "assetId" | "in" | "duration" | "focus">; after: string }

/** What one version of an item is called: a song (首) for music, a take (版) for the rest. */
export const versionWord = (kind: ItemKind): string => (kind === "music" ? "首" : kind === "voice" ? "条" : "版");

/** A failed version 重试 may send again: not when the price changed or the platform would no longer recognise it. */
export const retryable = (t: Pick<GenTake, "status" | "code">): boolean => t.status === "failed" && t.code !== "over_budget" && t.code !== "stale";

export type ItemStatus = "pending" | "approved" | "declined";

/**
 * A reroll started from a clip on the timeline: its first finished version goes into that clip — unless the clip was
 * changed meanwhile (moved, trimmed, swapped, deleted), when the version only joins the version strip.
 */
export interface GenReplace {
  clipId: string;
  /** the clip as it was when the reroll was asked for */
  fingerprint: string;
  /** the version that went into the clip */
  takeId?: string;
  /** why it did not: 「你改过这个片段」 */
  skipped?: string;
  skippedMsg?: Msg;
}

/**
 * An extension asked from a clip: the first finished version goes right after
 * that clip on its track, as long as was dragged past the end of its file — or over the edit at `at` when the clip is
 * gone or the place after it was taken meanwhile (`moved` says which).
 */
export interface GenAfter {
  clipId: string;
  /** what the clip is called: 「生产线」 */
  of: string;
  /** how long the new part is (µs) */
  length: number;
  /**
   * dragged past the start of the file instead (µs): no model can make what comes before a first frame, so the clip
   * moves this much earlier and the new part follows it, ending where the clip used to end
   */
  shift?: number;
  /** why it went elsewhere: 「原片段后面被占了」 (over the edit), 「原片段前面被占了」 (left in the media) */
  moved?: string;
  movedMsg?: Msg;
}

/** What an item on a card makes: a platform generation (GenKind), or a line read by a paid voice. */
export type ItemKind = GenKind | "voice";

/**
 * A line read by a paid voice (先加配音确认卡): what create_voiceover was asked, kept on the card until
 * the user confirms it in the window. Free voices (the Mac's) are read at once and never come here.
 */
export interface GenVoice {
  /** the words read (audio tags kept; the transcript shows them without) */
  text: string;
  /** the voice as asked (a voice id, or the default); voiceName is how the card names it */
  voice?: string;
  voiceName: string;
  /** where it goes on the timeline (seconds), or the voiceover clip it reads again */
  start: number;
  replaceClipId?: string;
  lang?: string;
  rate?: number;
  delivery?: Record<string, unknown>;
  /** how it is read, as the card says it (「平稳讲解」) */
  tone?: string;
  readings?: Array<{ text: string; say: string }>;
  /** read before with this voice: nothing to pay */
  cached?: boolean;
  /** 我的声音 is paid in 元 at its service: the price as said (the card's credits are this × 10, 1 元 = 10 积分) */
  yuan?: number;
  /** about how long it reads (seconds) */
  seconds?: number;
}

/** An item the platform generates (image, video, music): everything but a line read by a paid voice. */
export type GenerationItem = GenItem & { kind: GenKind };
export type VoiceItem = GenItem & { kind: "voice"; voice: GenVoice };
export const isGeneration = (i: GenItem): i is GenerationItem => i.kind !== "voice";
export const isVoiceItem = (i: GenItem): i is VoiceItem => i.kind === "voice" && Boolean(i.voice);

export interface GenItem {
  id: string;
  /** what it is for, in a few words: 「00:03 深夜城市空镜」 */
  label: string;
  kind: ItemKind;
  prompt: string;
  /** model key from /v1/models (or the purpose "video" / "image" when the account cannot choose) */
  model: string;
  params: GenParams;
  /** video: the draft or the final tier (as proposed, or as the user switched it on the card) */
  stage?: GenStage;
  /** what it shows (the user's record per model × need) */
  use?: GenUse;
  /** a picture with words (cover, poster): the model that writes Chinese well is recommended */
  text?: boolean;
  /** the version group: the item this one rerolls (absent: the item starts its own group); version numbers run on */
  group?: string;
  /** a reroll asked for from a clip: the first finished version goes into it */
  replace?: GenReplace;
  /** an extension of a clip: the first finished version goes right after it */
  after?: GenAfter;
  /** made for a storyboard (src/core/generate/storyboard.ts): which shot or anchor and which part (results are found again by it), the shots of a multi-shot video, the AI's pick */
  board?: BoardTag;
  first?: GenFrame;
  last?: GenFrame;
  references?: GenFrame[];
  /** kind voice: the line, its voice and where it goes */
  voice?: GenVoice;
  /** kind music: what to make */
  music?: MusicParams;
  /** kind music: where the first finished piece goes */
  place?: MusicPlace;
  /** how many requests the next approval makes (a music request may return several pieces) */
  takes: number;
  /** place the first finished version over the edit at this timeline time (seconds) */
  at?: number;
  /** volume of a placed video (default 0: it plays under the speech) */
  volume?: number;
  /** price of one version in credits; null when the platform could not price it */
  credits: number | null;
  estimateError?: string;
  /** what was adjusted to fit the model (「时长只能是 4 / 6 / 8 秒，按 6 秒生成」) */
  notes?: string[];
  status: ItemStatus;
  results: GenTake[];
}

export interface GenApproval { at: string; by: "user" | "allowance"; items: string[]; total: number }

export interface GenPlan {
  id: string;
  projectId: string;
  title: string;
  /** the AI's one-line reason */
  note?: string;
  createdAt: string;
  /** who proposed it (codex / claude / host / user) */
  by: string;
  turnId?: string;
  surface: "app" | "host";
  items: GenItem[];
  approvals: GenApproval[];
}

/** The version group an item belongs to: every version of the same place in the edit. */
export const groupOf = (item: Pick<GenItem, "id" | "group">): string => item.group ?? item.id;

/** The items of a version group across a project's cards, oldest first. */
export function groupItems(plans: readonly GenPlan[], group: string): Array<{ plan: GenPlan; item: GenItem }> {
  return plans.flatMap((plan) => plan.items.filter((item) => groupOf(item) === group).map((item) => ({ plan, item })))
    .sort((a, b) => (a.plan.createdAt < b.plan.createdAt ? -1 : a.plan.createdAt > b.plan.createdAt ? 1 : 0));
}

/** The number the next version of a group gets (v1, v2, … run on across rerolls). */
export const nextVersion = (plans: readonly GenPlan[], group: string): number =>
  Math.max(0, ...groupItems(plans, group).flatMap(({ item }) => item.results.map((t) => t.n))) + 1;

/** pending: waiting for the user · partial: some approved, some still waiting · running · done · declined */
export type PlanStatus = "pending" | "partial" | "running" | "done" | "declined";

export const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Credits of an item at its current version count (0 while it cannot be priced). */
export const itemCost = (item: Pick<GenItem, "credits" | "takes">): number => round2((item.credits ?? 0) * item.takes);

export const pendingItems = (plan: GenPlan): GenItem[] => plan.items.filter((i) => i.status === "pending");
export const pendingTotal = (plan: GenPlan): number => round2(pendingItems(plan).reduce((s, i) => s + itemCost(i), 0));
export const activeTakes = (plan: GenPlan): GenTake[] => plan.items.flatMap((i) => i.results.filter((t) => ACTIVE_TAKE.includes(t.status)));
export const spentOn = (plan: GenPlan): number => round2(plan.items.reduce((s, i) => s + i.results.reduce((a, t) => a + (t.status === "done" ? (t.billed ?? t.credits) : 0), 0), 0));

export function planStatus(plan: GenPlan): PlanStatus {
  const waiting = pendingItems(plan).length > 0;
  const approved = plan.items.some((i) => i.status === "approved");
  if (waiting) return approved ? "partial" : "pending";
  if (activeTakes(plan).length) return "running";
  return approved ? "done" : "declined";
}

/** What the card may change on an item before approving it. */
export const ItemEdit = z.object({
  id: z.string().max(40),
  model: z.string().min(1).max(80).optional(),
  params: GenParams.optional(),
  prompt: z.string().trim().min(2).max(8000).optional(),
  takes: z.number().int().min(1).max(4).optional(),
  music: MusicParams.optional(),
  /** the tier the user switched the item to (with the model and parameters of that tier) */
  stage: GenStage.optional(),
  /** the price of one version the card showed for this item: approval is refused when the platform's price differs */
  credits: z.number().min(0).optional(),
});
export type ItemEdit = z.infer<typeof ItemEdit>;

export interface SpendLimits {
  /** most one approval (one card) may cost; 0 turns generation off */
  perCard: number;
  perDay: number;
  /** already counted today (approved, running or done) */
  spentToday: number;
}

export type SpendCheck = { ok: true } | { ok: false; code: "off" | "card" | "day"; message: string };

/** Whether an approval of `total` credits fits the limits in the settings. */
export function checkSpend(total: number, l: SpendLimits): SpendCheck {
  if (l.perCard <= 0) return { ok: false, code: "off", message: t("generate.limit.off") };
  if (total > l.perCard) return { ok: false, code: "card", message: t("generate.limit.card", { total: round2(total), cap: l.perCard }) };
  if (l.spentToday + total > l.perDay) {
    const left = round2(Math.max(0, l.perDay - l.spentToday));
    return { ok: false, code: "day", message: t("generate.limit.day", { spent: round2(l.spentToday), left, total: round2(total) }) };
  }
  return { ok: true };
}

/** How many of `costs`, taken in order, fit under `room` credits (for 「先生成前 N 条」). */
export function leadingFit(costs: readonly number[], room: number): number {
  let used = 0;
  let n = 0;
  for (const c of costs) {
    if (used + c > room + 1e-9) break;
    used += c;
    n++;
  }
  return n;
}

/**
 * The clips that show one of these versions on the timeline: the version itself, or a copy derived from it (music
 * fitted to the edit, footage that was cleaned up), so a fitted piece still counts as its version.
 */
export function clipsShowing(p: Project, versions: ReadonlySet<string>): Array<{ clip: Clip; version: string }> {
  const source = new Map(p.assets.map((a) => [a.id, a.derivedFrom?.assetId ?? a.id]));
  return p.tracks.flatMap((t) => t.clips).flatMap((clip) => {
    const version = clip.assetId ? source.get(clip.assetId) : undefined;
    return version && versions.has(version) ? [{ clip, version }] : [];
  });
}
