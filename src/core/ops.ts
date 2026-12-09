import { CanvasEdit, applyCanvasEdit, readCanvas } from "./canvas/model.ts";
import { BAR_TRACK } from "./progressbar/model.ts";
import { COVER_NAME, COVER_TRACK, Cover, isCoverTrack } from "./cover.ts";
import { followTimeline } from "./progressbar/timeline.ts";
import { captionYFor } from "./safe-area.ts";
import { nanoid } from "nanoid";
import { captionChars, captionLines, carryKeywords, type LineWord } from "./caption-lines.ts";
import { timeCaptions } from "./caption-timing.ts";
import { findTemplate } from "./captions.ts";
import { shiftFollow } from "./follow.ts";
import { isSpeakingClip } from "./speech-spans.ts";
import { wordGap } from "./word-text.ts";
import { z } from "zod";
import {
  Asset,
  Clip,
  ClipFormat,
  Micro,
  Settings,
  TextStyle,
  TextStylePatch,
  Track,
  TrackKind,
  Word,
  clipEnd,
  findClip,
  projectDuration,
  sourceToTimeline,
  type Project,
} from "./model.ts";

const Range = z.object({ start: Micro, end: Micro }).refine((r) => r.end > r.start, "end must be > start");
const ClipInput = Clip.partial({ id: true, in: true, speed: true, volume: true, fadeIn: true, fadeOut: true });

export const Op = z.discriminatedUnion("type", [
  z.object({ type: z.literal("addAssets"), assets: z.array(Asset) }),
  /** the storyboard (core/storyboard/model.ts ProjectStoryboard) replaced as a whole; null removes it. One storyboard change is one undo step */
  z.object({ type: z.literal("setStoryboard"), storyboard: z.record(z.string(), z.unknown()).nullable() }),
  /** canvas cards and groups added, replaced or removed by id (core/canvas/model.ts); one drag, one drop or one generated group is one undo step */
  z.object({ type: z.literal("editCanvas"), ...CanvasEdit.shape }),
  /** the canvas replaced as a whole; null removes it. Only for moving old data in and clearing */
  z.object({ type: z.literal("setCanvas"), canvas: z.record(z.string(), z.unknown()).nullable() }),
  /** the project's own assets (core/canvas/anchors.ts ProjectAnchor) replaced as a whole; null removes them */
  z.object({ type: z.literal("setAnchors"), anchors: z.array(z.record(z.string(), z.unknown())).nullable() }),
  z.object({
    type: z.literal("updateAsset"),
    assetId: z.string(),
    patch: Asset.pick({ name: true, role: true, tags: true, words: true, credit: true, code: true }).partial(),
  }),
  z.object({ type: z.literal("removeAsset"), assetId: z.string() }),
  z.object({ type: z.literal("addTrack"), kind: TrackKind, name: z.string().optional(), index: z.number().int().optional(), id: z.string().regex(/^trk_[A-Za-z0-9_-]+$/).optional() }),
  z.object({
    type: z.literal("updateTrack"),
    trackId: z.string(),
    patch: Track.pick({ name: true, muted: true, hidden: true, locked: true, volume: true }).partial(),
  }),
  z.object({ type: z.literal("removeTrack"), trackId: z.string() }),
  /** put a track at `index` in the track list (top first); the main picture stays under the picture-in-picture tracks */
  z.object({ type: z.literal("moveTrack"), trackId: z.string(), index: z.number().int().nonnegative() }),
  z.object({
    type: z.literal("addClip"),
    /** target track id; when omitted the first free track of `trackKind` is used (or created) */
    trackId: z.string().optional(),
    trackKind: TrackKind.optional(),
    clip: ClipInput,
  }),
  z.object({
    type: z.literal("updateClip"),
    clipId: z.string(),
    patch: Clip.omit({ id: true }).partial(),
  }),
  z.object({ type: z.literal("moveClip"), clipId: z.string(), start: Micro, trackId: z.string().optional() }),
  /** remove optional visual settings from a clip (e.g. take the mask off) */
  z.object({ type: z.literal("unsetClipFields"), clipId: z.string(), fields: z.array(z.enum(["mask", "fit", "backdrop", "backdropDim", "focus", "formats", "sync", "group", "transform", "follow", "transition"])).min(1) }),
  /** layout of a visual clip in one output size (format id like "9:16"); null clears it */
  z.object({ type: z.literal("setClipFormat"), clipId: z.string(), format: z.string().min(3).max(8), layout: ClipFormat.nullable() }),
  z.object({ type: z.literal("trimClip"), clipId: z.string(), side: z.enum(["start", "end"]), to: Micro }),
  z.object({ type: z.literal("splitClip"), clipId: z.string(), at: Micro }),
  z.object({ type: z.literal("removeClips"), clipIds: z.array(z.string()).min(1), ripple: z.boolean().default(false) }),
  /**
   * A cover over something burned into the picture (core/cover.ts): by default over the whole video. It goes on the first
   * cover track free at that time, made right above the main picture when there is none.
   */
  /** switch clips off or back on (停用 / 启用): they keep their place; switched off, nothing plays or is exported from them */
  z.object({ type: z.literal("setClipsDisabled"), clipIds: z.array(z.string()).min(1), disabled: z.boolean() }),
  z.object({ type: z.literal("addCover"), cover: Cover, start: Micro.optional(), duration: Micro.optional(), id: z.string().optional(), label: z.string().max(40).optional() }),
  /** cut a timeline range out of every unlocked track and close the gap */
  z.object({ type: z.literal("rippleDelete"), range: Range }),
  /** open a gap at `at` on every unlocked track (ripple insert), splitting clips that span it */
  z.object({ type: z.literal("insertGap"), at: Micro, duration: Micro.refine((d) => d > 0) }),
  /** cut source ranges of one asset (e.g. transcript words) everywhere it is used, rippling the timeline */
  z.object({ type: z.literal("cutSource"), assetId: z.string(), ranges: z.array(Range).min(1) }),
  z.object({ type: z.literal("updateSettings"), patch: Settings.partial() }),
  z.object({ type: z.literal("setCaptionStyle"), style: TextStylePatch }),
  /** switch caption template: resets the fine-tuned style to the template's look (keeps vertical position) */
  z.object({ type: z.literal("setCaptionTemplate"), id: z.string() }),
  z.object({
    type: z.literal("generateCaptions"),
    /** characters a line holds; left out, by the canvas: 16 landscape, 12 portrait (core/caption-lines.ts captionChars) */
    maxChars: z.number().int().min(4).max(40).optional(),
  }),
  /** how long caption lines stay on screen: "read" = long enough to read, "speech" = only while spoken (re-times the captions) */
  z.object({ type: z.literal("setCaptionHold"), mode: z.enum(["read", "speech"]) }),
  /** store translations for caption clips (language code like en / ja / ar) */
  z.object({ type: z.literal("setCaptionTranslations"), lang: z.string().min(2).max(10), items: z.array(z.object({ clipId: z.string(), text: z.string() })) }),
  z.object({ type: z.literal("removeCaptionLanguage"), lang: z.string() }),
  /** words to emphasize per caption clip */
  z.object({ type: z.literal("setCaptionKeywords"), items: z.array(z.object({ clipId: z.string(), keywords: z.array(z.string()).max(4) })) }),
  /** attach word timings from the transcript to caption lines that have none (e.g. imported captions) */
  z.object({ type: z.literal("alignCaptionWords") }),
  z.object({ type: z.literal("remember"), note: z.string().min(1) }),
  z.object({ type: z.literal("rename"), name: z.string().min(1) }),
]);
export type Op = z.infer<typeof Op>;
export type OpInput = z.input<typeof Op>;

export class OpError extends Error {}

const now = () => new Date().toISOString();
const sortClips = (t: Track) => t.clips.sort((a, b) => a.start - b.start);

function trackOf(p: Project, id: string): Track {
  const t = p.tracks.find((x) => x.id === id);
  if (!t) throw new OpError(`找不到轨道 ${id}`);
  return t;
}

function clipOf(p: Project, id: string) {
  const hit = findClip(p, id);
  if (!hit) throw new OpError(`找不到片段 ${id}`);
  return hit;
}

function overlaps(t: Track, start: number, end: number, ignoreId?: string): boolean {
  return t.clips.some((c) => c.id !== ignoreId && c.start < end && clipEnd(c) > start);
}

function assertFree(t: Track, start: number, end: number, ignoreId?: string) {
  if (overlaps(t, start, end, ignoreId)) throw new OpError(`「${t.name}」在该位置已有片段，请换个时间或轨道`);
}

function newTrack(p: Project, kind: TrackKind, name?: string, index?: number, id?: string): Track {
  const sameKind = p.tracks.filter((t) => t.kind === kind).length;
  const base = { caption: "字幕", text: "文字", overlay: "画中画", video: "主画面", voice: "人声", music: "音乐", sfx: "音效" }[kind];
  if (id && p.tracks.some((t) => t.id === id)) throw new OpError(`轨道 id 重复：${id}`);
  const track: Track = {
    id: id ?? `trk_${nanoid(8)}`,
    kind,
    name: name ?? (sameKind ? `${base} ${sameKind + 1}` : base),
    muted: false,
    hidden: false,
    locked: false,
    clips: [],
  };
  // keep same-kind tracks adjacent: insert after the last one of this kind
  const lastSame = p.tracks.map((t) => t.kind).lastIndexOf(kind);
  const at = index ?? (lastSame >= 0 ? lastSame + 1 : p.tracks.length);
  p.tracks.splice(Math.max(0, Math.min(at, p.tracks.length)), 0, track);
  return track;
}

function sourceSpan(c: Clip): number {
  return Math.round(c.duration * c.speed);
}

function checkSourceBounds(p: Project, c: Clip) {
  if (!c.assetId) return;
  const a = p.assets.find((x) => x.id === c.assetId);
  if (!a) throw new OpError(`找不到素材 ${c.assetId}`);
  if (a.kind === "image") return;
  if (c.in + sourceSpan(c) > a.duration + 1_000) throw new OpError(`片段超出素材「${a.name}」的长度`);
}

/** Cut [a,b) out of a single track, shifting later clips left. */
function rippleTrack(t: Track, a: number, b: number) {
  const len = b - a;
  const out: Clip[] = [];
  for (const c of t.clips) {
    const end = clipEnd(c);
    if (end <= a) out.push(c);
    else if (c.start >= b) out.push({ ...c, start: c.start - len });
    else {
      if (c.start < a) out.push({ ...c, duration: a - c.start, fadeOut: 0, transition: undefined });
      if (end > b) {
        const cutIntoClip = b - c.start;
        out.push({
          ...c,
          id: c.start < a ? `${c.id.split("~")[0]}~${nanoid(5)}` : c.id,
          start: a,
          in: c.in + Math.round(cutIntoClip * c.speed),
          duration: end - b,
          fadeIn: 0,
        });
      }
    }
  }
  t.clips = out;
}

/**
 * Close [a,b) on a "bed" track (music, text, overlay, sfx) without chopping it: clips that overlap the
 * range just get shorter, so a song keeps playing continuously instead of jumping.
 */
function shrinkTrack(t: Track, a: number, b: number) {
  const len = b - a;
  const out: Clip[] = [];
  for (const c of t.clips) {
    const end = clipEnd(c);
    if (end <= a) out.push(c);
    else if (c.start >= b) out.push({ ...c, start: c.start - len });
    else {
      const overlap = Math.min(end, b) - Math.max(c.start, a);
      const duration = c.duration - overlap;
      if (duration <= 40_000) continue;
      // a clip that starts inside the cut keeps its later part, so its source in-point moves forward
      const startsInside = c.start >= a;
      const advance = startsInside && c.assetId && c.text === undefined ? Math.round((b - c.start) * c.speed) : 0;
      out.push({ ...c, start: Math.min(c.start, a), duration, in: c.in + advance, fadeIn: startsInside ? 0 : c.fadeIn, fadeOut: Math.min(c.fadeOut, duration) });
    }
  }
  t.clips = out;
}

const CUT_TRACKS = new Set<Track["kind"]>(["video", "voice"]);

/** Clips that are cut like speech: everything on video / voice tracks, and synced copies of the speaker elsewhere. */
const cutsLikeSpeech = (t: Track, c: Clip) => CUT_TRACKS.has(t.kind) || c.sync === true;

function rippleAll(p: Project, a: number, b: number) {
  for (const t of p.tracks) {
    if (t.locked) continue;
    if (CUT_TRACKS.has(t.kind)) { rippleTrack(t, a, b); continue; }
    if (!t.clips.some((c) => c.sync)) { shrinkTrack(t, a, b); continue; }
    // a bed track holding a synced speaker copy: the copy is cut with the speech, the rest just gets shorter
    const synced: Track = { ...t, clips: t.clips.filter((c) => c.sync) };
    const rest: Track = { ...t, clips: t.clips.filter((c) => !c.sync) };
    rippleTrack(synced, a, b);
    shrinkTrack(rest, a, b);
    t.clips = [...synced.clips, ...rest.clips].sort((x, y) => x.start - y.start);
  }
}

const PUNCT = /[，。！？、；：,.!?;:…]/;

/** A main-picture track above a picture-in-picture track would hide it (tracks are stored top first). */
function mainCoversOverlay(p: Project): boolean {
  const main = p.tracks.findIndex((t) => t.kind === "video");
  return main >= 0 && p.tracks.some((t, i) => t.kind === "overlay" && i > main);
}

/**
 * The words heard in a clip, on the timeline. A word belongs to the clip that holds its middle (the transcript's rule,
 * src/web/panels/transcript-model.ts buildTranscript) and is clamped to it: recognised bounds are narrower than the
 * sound, so a cut placed by the sound (core/cut-points.ts) may sit a few ms inside a kept word, and a split may go
 * through one. Neither may take the word out of the captions.
 */
function heardWords(c: Clip, words: readonly Word[]): LineWord[] {
  const srcEnd = c.in + c.duration * c.speed;
  return words.flatMap((w) => {
    const mid = (w.start + w.end) / 2;
    if (mid < c.in || mid >= srcEnd) return [];
    return [{ s: sourceToTimeline(c, Math.max(c.in, w.start))!, e: sourceToTimeline(c, Math.min(srcEnd, w.end))!, text: w.text }];
  });
}

/**
 * Build caption clips from the transcribed words of every clip heard speaking (see isSpeakingClip). Lines follow
 * the meaning (core/caption-lines.ts): the words of all those clips in timeline order — an edit cuts inside
 * sentences — split into whole sentences, nearly always one line each.
 */
export function buildCaptions(p: Project, maxChars: number): Clip[] {
  const out: Clip[] = [];
  const old = p.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips).filter((c) => c.text);
  // keep translations / keywords of lines whose text did not change; re-split lines keep the keywords they still say
  const previous = new Map(old.map((c) => [c.text!, c]));
  const oldSpans = old.map((c) => ({ start: c.start, end: clipEnd(c), keywords: c.keywords }));
  const heard: LineWord[] = [];
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (!isSpeakingClip(t, c)) continue;
      heard.push(...heardWords(c, p.assets.find((x) => x.id === c.assetId)?.words ?? []));
    }
  }
  heard.sort((x, y) => x.s - y.s);
  // words of space-separated scripts need a space between them, after punctuation too (notice. Many / pace, but); CJK does not
  const words = heard.map((w, i) => (i && wordGap(heard[i - 1]!.text, w.text) ? { ...w, text: ` ${w.text}` } : w));
  for (const line of captionLines(words, { maxChars })) {
    const raw = line.map((w) => w.text).join("");
    if (!raw.replace(PUNCT, "").trim()) continue;
    const text = raw.replace(/[，。、；：,.;:]+$/u, "").trim();
    const start = line[0]!.s;
    const end = line[line.length - 1]!.e;
    // word pieces must join back to exactly `text` (trailing punctuation was trimmed, a leading space too)
    let rest = text;
    const pieces: Array<{ t: number; d: number; text: string }> = [];
    for (const w of line) {
      if (!rest) break;
      const piece = (pieces.length ? w.text : w.text.trimStart()).slice(0, rest.length);
      if (!piece || !rest.startsWith(piece)) break;
      pieces.push({ t: Math.max(0, w.s - start), d: Math.max(1, w.e - w.s), text: piece });
      rest = rest.slice(piece.length);
    }
    const same = previous.get(text);
    const keywords = same?.keywords ?? carryKeywords(oldSpans, start, end, text);
    out.push({
      ...(same?.translations ? { translations: same.translations } : {}),
      ...(keywords ? { keywords } : {}),
      words: pieces,
      id: `cap_${nanoid(8)}`,
      start,
      duration: Math.max(200_000, end - start),
      in: 0,
      speed: 1,
      volume: 1,
      fadeIn: 0,
      fadeOut: 0,
      text,
    });
  }
  out.sort((x, y) => x.start - y.start);
  // never overlap on one caption track
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1]!;
    const cur = out[i]!;
    if (clipEnd(prev) > cur.start) prev.duration = Math.max(1, cur.start - prev.start);
  }
  return timeCaptions(out, p.settings.captionHold ?? "read", pictureEnd(p));
}

/** End of everything but the captions: captions may stay a little longer, but not past the video. */
function pictureEnd(p: Project): number {
  return Math.max(0, ...p.tracks.filter((t) => t.kind !== "caption").flatMap((t) => t.clips.map(clipEnd)));
}

const norm = (s: string) => s.replace(/[\s，。！？、；：,.!?;:…"“”'']/g, "").toLowerCase();

/**
 * Give caption lines without word timing the transcript words that are spoken during them.
 * When the spoken text matches the caption (ignoring punctuation) the caption text is split along the words;
 * otherwise the line keeps even timing.
 */
function alignCaptionWords(p: Project): void {
  const spoken: Array<{ s: number; e: number; text: string }> = [];
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (!isSpeakingClip(t, c)) continue;
      spoken.push(...heardWords(c, p.assets.find((x) => x.id === c.assetId)?.words ?? []));
    }
  }
  spoken.sort((a, b) => a.s - b.s);
  for (const t of p.tracks) {
    if (t.kind !== "caption") continue;
    t.clips = t.clips.map((c) => {
      if (c.words?.length || !c.text) return c;
      const inside = spoken.filter((w) => w.s >= c.start - 150_000 && w.e <= clipEnd(c) + 150_000);
      if (!inside.length || norm(inside.map((w) => w.text).join("")) !== norm(c.text)) return c;
      // walk the caption text, assigning each spoken word its matching run of characters (punctuation included)
      const words: Array<{ t: number; d: number; text: string }> = [];
      let pos = 0;
      for (const [i, w] of inside.entries()) {
        const target = norm(w.text).length;
        let taken = 0;
        let piece = "";
        while (pos < c.text.length && (taken < target || (i === inside.length - 1))) {
          const ch = c.text[pos]!;
          piece += ch;
          if (norm(ch)) taken++;
          pos++;
          if (taken >= target && i < inside.length - 1) {
            while (pos < c.text.length && !norm(c.text[pos]!)) piece += c.text[pos++]!;
            break;
          }
        }
        if (piece) words.push({ t: Math.max(0, w.s - c.start), d: Math.max(1, w.e - w.s), text: piece });
      }
      return words.map((w) => w.text).join("") === c.text ? { ...c, words } : c;
    });
  }
}

function applyOne(p: Project, op: Op): void {
  switch (op.type) {
    case "addAssets": {
      for (const a of op.assets) {
        if (p.assets.some((x) => x.id === a.id || x.path === a.path)) continue;
        p.assets.push(a);
      }
      return;
    }
    case "updateAsset": {
      const a = p.assets.find((x) => x.id === op.assetId);
      if (!a) throw new OpError(`找不到素材 ${op.assetId}`);
      Object.assign(a, op.patch);
      return;
    }
    case "removeAsset": {
      p.assets = p.assets.filter((x) => x.id !== op.assetId);
      for (const t of p.tracks) t.clips = t.clips.filter((c) => c.assetId !== op.assetId);
      return;
    }
    case "addTrack":
      newTrack(p, op.kind, op.name, op.index, op.id);
      return;
    case "updateTrack":
      Object.assign(trackOf(p, op.trackId), op.patch);
      return;
    case "removeTrack":
      p.tracks = p.tracks.filter((t) => t.id !== op.trackId);
      return;
    case "moveTrack": {
      const track = trackOf(p, op.trackId);
      const coveredBefore = mainCoversOverlay(p);
      p.tracks = p.tracks.filter((t) => t !== track);
      p.tracks.splice(Math.min(op.index, p.tracks.length), 0, track);
      if ((track.kind === "video" || track.kind === "overlay") && mainCoversOverlay(p) && !coveredBefore) throw new OpError("主画面固定在画面最下面：画中画轨道要放在主画面上面");
      return;
    }
    case "addClip": {
      const clip = Clip.parse({ ...op.clip, id: op.clip.id ?? `clp_${nanoid(8)}` });
      checkSourceBounds(p, clip);
      if (p.tracks.some((t) => t.clips.some((c) => c.id === clip.id))) throw new OpError(`片段 id 重复：${clip.id}`);
      // the progress bar's track holds its segments and nothing else: a picture dropped on it goes on a track of its own;
      // cover tracks hold covers only, and covers go there only
      const coverTrack = op.trackId !== undefined && isCoverTrack({ id: op.trackId });
      if (clip.cover && !coverTrack) throw new OpError("遮挡块用 addCover 加，放在遮挡轨道上");
      const aimed = (op.trackId === BAR_TRACK && clip.assetId) || (coverTrack && !clip.cover) ? undefined : op.trackId;
      let track: Track;
      if (aimed) {
        track = trackOf(p, aimed);
        assertFree(track, clip.start, clipEnd(clip));
      } else {
        const kind = op.trackKind ?? inferKind(p, clip);
        track =
          p.tracks.find((t) => t.kind === kind && t.id !== BAR_TRACK && !isCoverTrack(t) && !t.locked && !overlaps(t, clip.start, clipEnd(clip))) ??
          newTrack(p, kind);
      }
      track.clips.push(clip);
      sortClips(track);
      return;
    }
    case "setClipsDisabled": {
      for (const id of op.clipIds) {
        const { track, clip, index } = clipOf(p, id);
        const { disabled: _was, ...rest } = clip;
        track.clips[index] = op.disabled ? { ...rest, disabled: true } : rest;
      }
      return;
    }
    case "addCover": {
      const start = op.start ?? 0;
      const end = op.duration !== undefined ? start + op.duration : projectDuration(p);
      if (end <= start) throw new OpError("遮挡块要落在片子时长以内：先放上视频");
      const id = op.id ?? `clp_${nanoid(8)}`;
      if (p.tracks.some((t) => t.clips.some((c) => c.id === id))) throw new OpError(`片段 id 重复：${id}`);
      let track = p.tracks.find((t) => isCoverTrack(t) && !t.locked && !overlaps(t, start, end));
      if (!track) {
        // right above the main picture: under picture-in-picture, the progress bar, texts and subtitles
        const covers = p.tracks.filter(isCoverTrack).length;
        const main = p.tracks.findIndex((t) => t.kind === "video");
        const at = covers ? p.tracks.findIndex(isCoverTrack) : main >= 0 ? main : p.tracks.length;
        let n = covers + 1;
        while (p.tracks.some((t) => t.id === (n === 1 ? COVER_TRACK : `${COVER_TRACK}_${n}`))) n++;
        track = newTrack(p, "overlay", n === 1 ? COVER_NAME : `${COVER_NAME} ${n}`, at, n === 1 ? COVER_TRACK : `${COVER_TRACK}_${n}`);
      }
      track.clips.push(Clip.parse({ id, start, duration: end - start, cover: op.cover, label: op.label ?? COVER_NAME }));
      sortClips(track);
      return;
    }
    case "updateClip": {
      const { track, clip, index } = clipOf(p, op.clipId);
      const next = Clip.parse({ ...clip, ...op.patch, style: op.patch.style ? { ...clip.style, ...op.patch.style } : clip.style });
      checkSourceBounds(p, next);
      assertFree(track, next.start, clipEnd(next), clip.id);
      track.clips[index] = next;
      sortClips(track);
      return;
    }
    case "moveClip": {
      const hit = clipOf(p, op.clipId);
      const target = op.trackId ? trackOf(p, op.trackId) : hit.track;
      if ((target.id === BAR_TRACK) !== (hit.track.id === BAR_TRACK)) throw new OpError("进度条的轨道只放分段：别的片段放不进去，分段也拖不出来");
      if (isCoverTrack(target) !== isCoverTrack(hit.track)) throw new OpError("遮挡轨道只放遮挡块：别的片段放不进去，遮挡块也拖不出来");
      const moved = { ...hit.clip, start: op.start };
      assertFree(target, moved.start, clipEnd(moved), moved.id);
      hit.track.clips.splice(hit.index, 1);
      target.clips.push(moved);
      sortClips(target);
      return;
    }
    case "unsetClipFields": {
      const { track, clip, index } = clipOf(p, op.clipId);
      const next: Record<string, unknown> = { ...clip };
      for (const f of op.fields) delete next[f];
      track.clips[index] = next as Clip;
      return;
    }
    case "setClipFormat": {
      const { track, clip, index } = clipOf(p, op.clipId);
      const formats = { ...clip.formats };
      if (op.layout === null) delete formats[op.format];
      else formats[op.format] = { ...formats[op.format], ...op.layout };
      track.clips[index] = { ...clip, formats: Object.keys(formats).length ? formats : undefined };
      return;
    }
    case "trimClip": {
      const { track, clip, index } = clipOf(p, op.clipId);
      let next: Clip;
      if (op.side === "start") {
        const delta = op.to - clip.start;
        if (op.to >= clipEnd(clip)) throw new OpError("裁剪后片段长度必须大于 0");
        next = { ...clip, start: op.to, duration: clip.duration - delta, in: clip.assetId ? clip.in + Math.round(delta * clip.speed) : clip.in };
        // a following clip keeps following the same moments
        if (clip.follow) next = { ...next, follow: shiftFollow(clip.follow, delta) };
        if (next.in < 0) throw new OpError("已到素材开头，无法再向前延伸");
      } else {
        if (op.to <= clip.start) throw new OpError("裁剪后片段长度必须大于 0");
        next = { ...clip, duration: op.to - clip.start };
      }
      checkSourceBounds(p, next);
      assertFree(track, next.start, clipEnd(next), clip.id);
      track.clips[index] = next;
      return;
    }
    case "splitClip": {
      const { track, clip, index } = clipOf(p, op.clipId);
      if (op.at <= clip.start || op.at >= clipEnd(clip)) throw new OpError("分割点必须在片段内部");
      // the transition into the next clip stays with the right half, which still touches it
      const left = { ...clip, duration: op.at - clip.start, fadeOut: 0, transition: undefined };
      const right: Clip = {
        ...clip,
        id: `clp_${nanoid(8)}`,
        start: op.at,
        duration: clipEnd(clip) - op.at,
        in: clip.assetId ? clip.in + Math.round((op.at - clip.start) * clip.speed) : clip.in,
        fadeIn: 0,
        ...(clip.follow ? { follow: shiftFollow(clip.follow, op.at - clip.start) } : {}),
      };
      track.clips.splice(index, 1, left, right);
      return;
    }
    case "removeClips": {
      const targets = op.clipIds.map((id) => clipOf(p, id));
      if (op.ripple) {
        const ranges = mergeRanges(targets.map((h) => [h.clip.start, clipEnd(h.clip)])).reverse();
        const ids = new Set(op.clipIds);
        for (const t of p.tracks) t.clips = t.clips.filter((c) => !ids.has(c.id));
        for (const [a, b] of ranges) rippleAll(p, a, b);
      } else {
        const ids = new Set(op.clipIds);
        for (const t of p.tracks) t.clips = t.clips.filter((c) => !ids.has(c.id));
      }
      return;
    }
    case "rippleDelete":
      rippleAll(p, op.range.start, op.range.end);
      return;
    case "insertGap": {
      for (const t of p.tracks) {
        if (t.locked) continue;
        const out: Clip[] = [];
        for (const c of t.clips) {
          const bed = !cutsLikeSpeech(t, c);
          if (c.start >= op.at) out.push({ ...c, start: c.start + op.duration });
          else if (clipEnd(c) > op.at && bed) {
            // inverse of shrinkTrack: a continuous bed (music, title) just plays longer
            const a = c.assetId ? p.assets.find((x) => x.id === c.assetId) : undefined;
            const room = a && a.kind !== "image" ? Math.max(0, Math.floor((a.duration - c.in) / c.speed) - c.duration) : op.duration;
            out.push({ ...c, duration: c.duration + Math.min(op.duration, room) });
          } else if (clipEnd(c) > op.at) {
            const leftDur = op.at - c.start;
            out.push({ ...c, duration: leftDur, fadeOut: 0, transition: undefined });
            out.push({ ...c, id: `${c.id.split("~")[0]}~${nanoid(5)}`, start: op.at + op.duration, duration: clipEnd(c) - op.at, in: c.in + Math.round(leftDur * c.speed), fadeIn: 0 });
          } else out.push(c);
        }
        t.clips = out.sort((x, y) => x.start - y.start);
      }
      return;
    }
    case "cutSource": {
      // translate source ranges to timeline ranges for every clip using the asset, then ripple right-to-left
      const timelineRanges: Array<[number, number]> = [];
      // clips playing a processed copy of the asset are cut too (its time is shifted by the copy's offset)
      const shift = new Map<string, number>([[op.assetId, 0]]);
      for (const a of p.assets) if (a.derivedFrom?.assetId === op.assetId) shift.set(a.id, a.derivedFrom.offset);
      for (const t of p.tracks) {
        for (const c of t.clips) {
          // synced copies follow the speech; their own placement must not add cuts
          const off = c.assetId ? shift.get(c.assetId) : undefined;
          if (off === undefined || c.sync) continue;
          const srcEnd = c.in + sourceSpan(c);
          for (const r0 of op.ranges) {
            const r = { start: r0.start - off, end: r0.end - off };
            const s = Math.max(r.start, c.in);
            const e = Math.min(r.end, srcEnd);
            if (e <= s) continue;
            const toT = (src: number) => Math.min(clipEnd(c), c.start + Math.round((src - c.in) / c.speed));
            timelineRanges.push([toT(s), toT(e)]);
          }
        }
      }
      for (const [a, b] of mergeRanges(timelineRanges).reverse()) rippleAll(p, a, b);
      return;
    }
    case "updateSettings": {
      const before = p.settings;
      p.settings = Settings.parse({ ...p.settings, ...op.patch });
      // captions nobody moved follow the canvas; a position someone chose stays
      if (!op.patch.captionStyle && before.captionStyle.y === captionYFor(before)) {
        p.settings.captionStyle = TextStyle.parse({ ...p.settings.captionStyle, y: captionYFor(p.settings) });
      }
      return;
    }
    case "setCaptionTemplate": {
      const tpl = findTemplate(op.id);
      if (!tpl) throw new OpError(`没有这个字幕模板：${op.id}`);
      p.settings.captionTemplate = tpl.id;
      p.settings.captionStyle = TextStyle.parse({ ...tpl.style, y: p.settings.captionStyle.y });
      // per-line style overrides (e.g. from an imported 剪映 draft) would hide the template: drop them
      for (const t of p.tracks) if (t.kind === "caption") t.clips = t.clips.map(({ style: _style, ...c }) => c);
      alignCaptionWords(p); // word-level templates need word timing; fill it in where the transcript allows
      return;
    }
    case "setCaptionStyle":
      p.settings.captionStyle = TextStyle.parse({ ...p.settings.captionStyle, ...op.style });
      return;
    case "setCaptionHold": {
      p.settings.captionHold = op.mode;
      for (const t of p.tracks) if (t.kind === "caption") t.clips = timeCaptions(t.clips, op.mode, pictureEnd(p));
      return;
    }
    case "generateCaptions": {
      // new captions stay long enough to read unless the user chose otherwise
      p.settings.captionHold ??= "read";
      const caps = buildCaptions(p, op.maxChars ?? captionChars(p.settings));
      let track = p.tracks.find((t) => t.kind === "caption");
      if (!track) track = newTrack(p, "caption", undefined, 0);
      for (const t of p.tracks) if (t.kind === "caption" && t !== track) t.clips = [];
      track.clips = caps;
      return;
    }
    case "setCaptionTranslations": {
      for (const it of op.items) {
        const hit = findClip(p, it.clipId);
        if (!hit || hit.track.kind !== "caption") continue;
        hit.clip.translations = { ...hit.clip.translations, [op.lang]: it.text };
      }
      return;
    }
    case "removeCaptionLanguage": {
      for (const t of p.tracks) for (const c of t.clips) {
        if (!c.translations?.[op.lang]) continue;
        const { [op.lang]: _drop, ...rest } = c.translations;
        c.translations = Object.keys(rest).length ? rest : undefined;
      }
      p.settings.captionLines = p.settings.captionLines.filter((l) => l !== op.lang);
      if (!p.settings.captionLines.length) p.settings.captionLines = ["src"];
      return;
    }
    case "setCaptionKeywords": {
      for (const it of op.items) {
        const hit = findClip(p, it.clipId);
        if (!hit) continue;
        const text = hit.clip.text ?? "";
        const kws = it.keywords.map((k) => k.trim()).filter((k) => k && text.includes(k));
        hit.clip.keywords = kws.length ? kws : undefined;
      }
      return;
    }
    case "alignCaptionWords":
      alignCaptionWords(p);
      return;
    case "remember":
      if (!p.memory.includes(op.note)) p.memory.push(op.note);
      return;
    case "rename":
      p.name = op.name;
      return;
    case "setStoryboard":
      if (op.storyboard) p.storyboard = op.storyboard;
      else delete p.storyboard;
      return;
    case "editCanvas": {
      const { type: _type, ...edit } = op;
      p.canvas = applyCanvasEdit(readCanvas(p.canvas), edit);
      return;
    }
    case "setCanvas":
      if (op.canvas) p.canvas = op.canvas;
      else delete p.canvas;
      return;
    case "setAnchors":
      if (op.anchors) p.anchors = op.anchors;
      else delete p.anchors;
      return;
  }
}

function inferKind(p: Project, c: Clip): TrackKind {
  if (c.text !== undefined) return "text";
  const a = p.assets.find((x) => x.id === c.assetId);
  if (!a) return "overlay";
  if (a.kind === "audio") return a.role === "music" ? "music" : a.role === "sfx" ? "sfx" : "voice";
  return p.tracks.some((t) => t.kind === "video" && t.clips.length) ? "overlay" : "video";
}

/**
 * Ops that put a previously cut source range of `assetId` back where it belongs:
 * right after the clip that ends at `start` (or before the clip that begins at `end`).
 */
export function restoreSourceOps(p: Project, assetId: string, start: number, end: number): OpInput[] {
  const ops: OpInput[] = [];
  let at: number | null = null;
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (c.assetId !== assetId || c.sync) continue;
      const srcEnd = c.in + sourceSpan(c);
      if (Math.abs(srcEnd - start) < 2_000) at = clipEnd(c);
      else if (at === null && Math.abs(c.in - end) < 2_000) at = c.start;
    }
  }
  if (at === null) throw new OpError("找不到这段内容原来的位置");
  const duration = end - start;
  ops.push({ type: "insertGap", at, duration });
  const tracks = p.tracks.filter((t) => t.clips.some((c) => c.assetId === assetId && !c.sync));
  for (const t of tracks) {
    const sample = t.clips.find((c) => c.assetId === assetId && !c.sync)!;
    ops.push({ type: "addClip", trackId: t.id, clip: { assetId, start: at, duration, in: start, volume: sample.volume, transform: sample.transform } });
  }
  // a speaker copy that spans the restore point, or was cut right there, gets the restored part too
  const point = at;
  const near = (x: number, y: number) => Math.abs(x - y) < 2_000;
  for (const t of p.tracks) {
    const copy = t.clips.find((c) => c.sync && c.assetId === assetId && ((c.start < point && clipEnd(c) > point)
      || (near(clipEnd(c), point) && near(c.in + sourceSpan(c), start)) || (near(c.start, point) && near(c.in, end))));
    if (!copy) continue;
    const { id: _id, ...rest } = copy;
    ops.push({ type: "addClip", trackId: t.id, clip: { ...rest, start: point, duration, in: start, fadeIn: 0, fadeOut: 0, transition: undefined } });
  }
  return ops;
}

export function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/**
 * zod fills `.default()` values even inside `.partial()` objects, which would silently reset fields the
 * caller never mentioned (e.g. a volume patch zeroing `in`). Keep only the keys present in the raw patch.
 */
function onlySentPatchKeys(op: Op, raw: unknown): Op {
  if (!("patch" in op) || !raw || typeof raw !== "object") return op;
  const rawPatch = (raw as { patch?: Record<string, unknown> }).patch ?? {};
  const patch = Object.fromEntries(Object.entries(op.patch).filter(([k]) => k in rawPatch));
  return { ...op, patch } as Op;
}

/** Apply ops atomically; returns a new project and never mutates the input. */
export function applyOps(project: Project, inputs: OpInput[]): Project {
  const next = structuredClone(project);
  for (const raw of inputs) {
    const parsed = Op.safeParse(raw);
    if (!parsed.success) throw new OpError(`操作格式错误：${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("；")}`);
    applyOne(next, onlySentPatchKeys(parsed.data, raw));
  }
  next.version = project.version + 1;
  next.updatedAt = now();
  return followTimeline(project, next);
}

export type { Word };
