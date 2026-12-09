import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { nanoid } from "nanoid";
import { findTemplate } from "../../core/captions.ts";
import { US, type Asset, type Word } from "../../core/model.ts";
import { applyOps, type OpInput } from "../../core/ops.ts";
import { FIELDNOTES_ENGINE } from "../../core/edition/index.ts";
import { planStoryboard, type CaptionLine, type EngineBeat, type EngineChapter, type NarrationSegment, type ProjectPlan } from "../../core/fieldnotes/storyboard.ts";
import { TRACKS, fieldnotesTrackOps } from "../../core/fieldnotes/sync.ts";
import { probe } from "../media.ts";
import type { Services } from "../services.ts";
import type { Author } from "../store.ts";
import { assetFor } from "./graphics.ts";
import { renderInBackground, withSync } from "./service.ts";

/**
 * Import a video made with the 「现场手记」 16:9 engine (a folder with storyboard.mjs, timeline.json and the narration
 * clips) as an editor project: one scene clip per shot, the narration sentence by sentence, the captions,
 * the chapters and a music bed, with the background and progress bar generated from them. The source folder
 * is only read.
 *
 * Shots, chapters and captions come from player/data.js, which build-data.mjs compiles from storyboard.mjs (with
 * the checked captions). It is read as JSON and nothing in the folder is executed (AGENTS.md: material is
 * data); when it is older than storyboard.mjs the import asks for `node build-data.mjs` first.
 */

interface EngineData { header: string; name?: string; total?: number; beats: EngineBeat[]; chapters: EngineChapter[]; captions: CaptionLine[] }

/** caption template of the engine's look, once core/captions.ts has it; "bar" until then */
const CAPTION_TEMPLATE = "fieldnotes";

/** clip ids are fixed before the ops are planned and applied (withSync applies them twice) */
export const newId = () => `clp_${nanoid(8)}`;

const readJson = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, "utf8")) as T;

/** player/data.js is `window.DATA = {…};` — read as JSON, never executed. */
async function dataJs(file: string): Promise<EngineData> {
  const text = (await readFile(file, "utf8")).trim().replace(/^window\.DATA\s*=\s*/, "").replace(/;\s*$/, "");
  const d = JSON.parse(text) as { header: string; total: number; beats: Array<EngineBeat & { chapter?: string }>; chapters: Array<EngineChapter & { start: number }>; captions: CaptionLine[] };
  return { header: d.header, total: d.total, beats: d.beats.map((b) => ({ id: b.id, text: b.text, v: b.v, hold: b.hold })), chapters: d.chapters.map((c) => ({ no: c.no, title: c.title, sub: c.sub, from: c.from })), captions: d.captions };
}

export interface EngineFolder { data: EngineData; segments: NarrationSegment[]; total: number; music?: string }

export async function readEngineFolder(dir: string): Promise<EngineFolder> {
  const root = resolve(dir);
  const tlFile = join(root, "timeline.json");
  if (!existsSync(tlFile)) throw new Error(`找不到旁白时间轴：${tlFile}（先合成旁白）`);
  const tl = await readJson<{ total: number; segments: NarrationSegment[] }>(tlFile);
  // narration cleaned by clean-narration.mjs (same timing) when present
  const clean = join(root, "audio", FIELDNOTES_ENGINE.folder.cleanAudio);
  const segments = tl.segments.map((s) => {
    const own = isAbsolute(s.file) ? s.file : join(root, s.file);
    const cleaned = join(clean, basename(s.file));
    return { ...s, file: existsSync(cleaned) ? cleaned : own };
  });
  const sbFile = join(root, "storyboard.mjs");
  const dataFile = join(root, "player", "data.js");
  if (!existsSync(dataFile)) throw new Error(`找不到 ${dataFile}：先在该目录运行 node build-data.mjs`);
  if (existsSync(sbFile) && statSync(dataFile).mtimeMs < statSync(sbFile).mtimeMs) throw new Error("player/data.js 比 storyboard.mjs 旧：分镜改过后先在该目录运行 node build-data.mjs");
  const data = await dataJs(dataFile);
  const musicNote = join(root, "..", "tools", "music-v2.path");
  const music = existsSync(musicNote) ? (await readFile(musicNote, "utf8")).trim() : undefined;
  return { data, segments, total: tl.total, music: music && existsSync(music) ? music : undefined };
}

/** Transcript of one narration sentence (source time of its file): the caption lines spoken during it. */
function transcriptOf(v: ProjectPlan["voice"][number], captions: ProjectPlan["captions"], length: number): Word[] {
  const end = v.start + Math.min(v.duration, length);
  const words = captions
    .filter((c) => c.start < end && c.start + c.duration > v.start)
    .map((c) => ({ start: Math.max(0, c.start - v.start), end: Math.min(length, c.start + c.duration - v.start), text: c.text }))
    .filter((w) => w.end > w.start);
  return words;
}

/** Music bed: copies of the music on two tracks, each overlapping the next by 2 s with fades (a crossfade). */
export function musicOps(music: Asset, end: number, volume: number): OpInput[] {
  const ops: OpInput[] = [];
  const X = 2 * US;
  const len = music.duration;
  if (len <= X * 2) return ops;
  let at = 0;
  let k = 0;
  while (at < end) {
    const duration = Math.min(len, end - at);
    const last = at + duration >= end;
    ops.push({ type: "addClip", trackId: k % 2 ? "trk_fn_music2" : "trk_fn_music", clip: { id: newId(), assetId: music.id, start: at, duration, volume, fadeIn: X, fadeOut: last ? Math.min(4 * US, duration) : X, label: "配乐" } });
    at += len - X;
    k++;
  }
  return ops;
}

/**
 * The narration as assets, each sentence's file once, with its caption lines as transcript (the text is known,
 * so no speech recognition runs).
 */
export async function narrationAssets(plan: ProjectPlan): Promise<Map<string, Asset>> {
  const files = [...new Set(plan.voice.map((v) => v.file))];
  const assets = new Map<string, Asset>();
  for (let i = 0; i < files.length; i += 8) {
    await Promise.all(files.slice(i, i + 8).map(async (f) => assets.set(f, { ...(await probe(f, "voice")), tags: ["旁白"] })));
  }
  for (const v of plan.voice) {
    const a = assets.get(v.file)!;
    if (!a.words) assets.set(v.file, { ...a, words: transcriptOf(v, plan.captions, a.duration) });
  }
  return assets;
}

export interface ImportResult { projectId: string; name: string; scenes: number; captions: number; chapters: number; voice: number; skipped: string[]; music: boolean }

export async function importEngineFolder(services: Services, dir: string, opts: { name?: string; author?: Author; music?: boolean } = {}): Promise<ImportResult> {
  const folder = await readEngineFolder(dir);
  const plan = planStoryboard({ name: opts.name ?? folder.data.name ?? basename(resolve(dir)), header: folder.data.header, beats: folder.data.beats, chapters: folder.data.chapters, segments: folder.segments, total: folder.total, captions: folder.data.captions });
  const name = opts.name ?? `${folder.data.header || basename(resolve(dir))}（横版·可编辑）`;
  const created = await services.store.create(name, {
    // the engine's caption: dark rounded bar whose bottom sits 82 px above the frame's bottom, unspoken text dimmed
    width: 1920, height: 1080, fps: 30, duckTo: 0.1, captionTemplate: findTemplate(CAPTION_TEMPLATE) ? CAPTION_TEMPLATE : "bar",
    captionStyle: { font: "PingFang SC", size: 44, color: "#FFFFFF", strokeColor: "#000000", strokeWidth: 0, background: "#17181B", bold: true, y: (1080 - 82) / 1080, align: "center" },
  });
  try {
    const p0 = await services.store.get(created.id);
    const voiceAssets = await narrationAssets(plan);
    const music = opts.music !== false && folder.music ? { ...(await probe(folder.music, "music")), tags: ["配乐"] } : undefined;
    const make = assetFor({ width: 1920, height: 1080 });
    const sceneAssets = plan.scenes.map((s) => make({ template: s.template, params: s.params, seconds: s.duration / US, fps: 30, label: s.label }));
    const byKind = (k: string) => p0.tracks.find((t) => t.kind === k)!;
    // layout: captions, text, chapters (hidden), progress bar, scenes, grain, background, voice, music
    const unused = p0.tracks.filter((t) => t.kind === "overlay" || t.kind === "video").map((t): OpInput => ({ type: "removeTrack", trackId: t.id }));
    const ops: OpInput[] = [
      ...unused,
      { type: "updateTrack", trackId: byKind("caption").id, patch: { name: "字幕" } },
      ...fieldnotesTrackOps(applyOps(p0, unused)),
      { type: "addTrack", kind: "music", name: "配乐 A", id: "trk_fn_music", index: 8 },
      { type: "addTrack", kind: "music", name: "配乐 B", id: "trk_fn_music2", index: 9 },
      { type: "removeTrack", trackId: byKind("music").id },
      { type: "addAssets", assets: [...sceneAssets, ...voiceAssets.values(), ...(music ? [music] : [])] },
      ...plan.scenes.map((s, i): OpInput => ({ type: "addClip", trackId: TRACKS.scenes, clip: { id: newId(), assetId: sceneAssets[i]!.id, start: s.start, duration: s.duration, label: s.label } })),
      ...plan.chapters.map((c): OpInput => ({ type: "addClip", trackId: TRACKS.chapters, clip: { id: newId(), start: c.start, duration: c.duration, text: c.text, label: "章节" } })),
      ...plan.voice.map((v): OpInput => ({ type: "addClip", trackId: byKind("voice").id, clip: { id: newId(), assetId: voiceAssets.get(v.file)!.id, start: v.start, duration: Math.min(v.duration, voiceAssets.get(v.file)!.duration), label: v.beat } })),
      ...plan.captions.map((c): OpInput => ({ type: "addClip", trackId: byKind("caption").id, clip: { id: newId(), start: c.start, duration: c.duration, text: c.text } })),
      ...(music ? musicOps(music, Math.round(folder.total * US), 0.17) : []),
      { type: "remember", note: `从横版分镜导入（${resolve(dir)}，读取 player/data.js）。画面在「画面（现场手记）」轨，改文字用 edit_scene_graphic；章节在隐藏的「章节」轨；背景·声纹和章节·进度是自动生成的，不要手改。` },
    ];
    // one step: the timeline and the layers generated from it (brand line and voiceprint label from the storyboard)
    const all = await withSync(p0, ops, { brand: plan.brand, orb: plan.orb });
    // the 16:9 cut has no emphasised words in its captions
    await services.setMeta(created.id, { emphasis: "off" });
    await services.store.edit(created.id, all, { author: opts.author ?? "user", label: `导入横版分镜：${plan.scenes.length} 个镜头` });
    renderInBackground(services, created.id);
    return { projectId: created.id, name, scenes: plan.scenes.length, captions: plan.captions.length, chapters: plan.chapters.length, voice: plan.voice.length, skipped: plan.skipped, music: Boolean(music) };
  } catch (e) {
    await services.store.remove(created.id).catch(() => undefined);
    throw e;
  }
}
