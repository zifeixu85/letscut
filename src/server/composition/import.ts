import { createHash } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { US, type Asset } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import { COMPOSITION_TEMPLATE, bundleComposition, type CompositionSource } from "../../core/composition/bundle.ts";
import { planStoryboard } from "../../core/fieldnotes/storyboard.ts";
import { CACHE_DIR } from "../config.ts";
import { probe } from "../media.ts";
import type { Services } from "../services.ts";
import type { Author } from "../store.ts";
import { musicOps, narrationAssets, newId, readEngineFolder } from "../fieldnotes/importer.ts";
import { engineComposition } from "./engine16x9.ts";

/**
 * A video made by code outside the editor (first: the FDE 16:9 engine) as an editor project: the picture is one
 * code composition clip (its source and data stay readable and editable), the narration is a clip per sentence
 * with its text, captions are a track of their own and the music is a bed under the voice.
 */

export const COMPOSITION_TAG = "代码合成";
const COMP_DIR = join(CACHE_DIR, "composition");

/** A composition as a project asset: content-addressed by its page; the file is made when exporting. */
export function compositionAsset(source: CompositionSource, size: { width: number; height: number }, seconds: number, fps = 30): Asset {
  const html = bundleComposition(source, size, seconds, { fps });
  const key = createHash("sha1").update(`${size.width}x${size.height}@${fps}|${seconds.toFixed(3)}|${html}`).digest("hex").slice(0, 16);
  return {
    id: `ast_comp_${key}`, kind: "video", name: `${source.title ?? "代码合成"}.mp4`, path: join(COMP_DIR, `${key}.mp4`), html,
    visual: { template: COMPOSITION_TEMPLATE, params: source as unknown as Record<string, unknown> },
    duration: Math.round(seconds * US), width: size.width, height: size.height, fps, hasAudio: false, role: "graphic", tags: [COMPOSITION_TAG],
  };
}

export interface CompositionImport { projectId: string; name: string; seconds: number; voice: number; captions: number; music: boolean; htmlKB: number }

/**
 * Import the 16:9 engine folder as a composition project. `seconds` keeps only the start of the video (the
 * picture is still the whole composition, trimmed on the timeline).
 */
export async function importComposition(services: Services, dir: string, opts: { name?: string; seconds?: number; author?: Author; music?: boolean } = {}): Promise<CompositionImport> {
  const { source, total } = await engineComposition(dir);
  const folder = await readEngineFolder(dir);
  const end = Math.round(Math.min(total, opts.seconds ?? total) * US);
  const plan = planStoryboard({ name: opts.name ?? basename(resolve(dir)), header: folder.data.header, beats: folder.data.beats, chapters: folder.data.chapters, segments: folder.segments, total: folder.total, captions: folder.data.captions });
  const name = opts.name ?? `${folder.data.header || basename(resolve(dir))}（代码合成${opts.seconds ? ` · 前 ${Math.round(end / US)} 秒` : ""}）`;
  const created = await services.store.create(name, { width: 1920, height: 1080, fps: 30, duckTo: 0.1 });
  try {
    const p0 = await services.store.get(created.id);
    const voiceAssets = await narrationAssets(plan);
    const music = opts.music !== false && folder.music ? { ...(await probe(folder.music, "music")), tags: ["配乐"] } : undefined;
    const comp = compositionAsset(source, { width: 1920, height: 1080 }, total);
    const byKind = (k: string) => p0.tracks.find((t) => t.kind === k)!;
    const voice = plan.voice.filter((v) => v.start < end);
    const captions = plan.captions.filter((c) => c.start < end);
    const ops: OpInput[] = [
      // the composition draws its own captions; the caption track keeps the text (editable, for drafts) but is hidden
      { type: "updateTrack", trackId: byKind("caption").id, patch: { name: "字幕（合成里已画出）", hidden: true } },
      { type: "updateTrack", trackId: byKind("video").id, patch: { name: "合成画面" } },
      { type: "removeTrack", trackId: byKind("overlay").id },
      { type: "addTrack", kind: "music", name: "配乐 A", id: "trk_fn_music", index: 5 },
      { type: "addTrack", kind: "music", name: "配乐 B", id: "trk_fn_music2", index: 6 },
      { type: "removeTrack", trackId: byKind("music").id },
      { type: "addAssets", assets: [comp, ...new Set(voice.map((v) => voiceAssets.get(v.file)!)), ...(music ? [music] : [])] },
      { type: "addClip", trackId: byKind("video").id, clip: { id: newId(), assetId: comp.id, start: 0, duration: end, label: comp.name.replace(/\.mp4$/, "") } },
      ...voice.map((v): OpInput => {
        const a = voiceAssets.get(v.file)!;
        return { type: "addClip", trackId: byKind("voice").id, clip: { id: newId(), assetId: a.id, start: v.start, duration: Math.min(v.duration, a.duration, end - v.start), label: v.beat } };
      }),
      ...captions.map((c): OpInput => ({ type: "addClip", trackId: byKind("caption").id, clip: { id: newId(), start: c.start, duration: Math.min(c.duration, end - c.start), text: c.text } })),
      ...(music ? musicOps(music, end, 0.17) : []),
      { type: "remember", note: `从代码合成导入（${resolve(dir)}，横版引擎）。画面是一段「代码合成」，源码和数据在素材的 visual.params 里；字幕由合成画出，字幕轨保留文字但隐藏；人声按句。` },
    ];
    await services.setMeta(created.id, { emphasis: "off" });
    await services.store.edit(created.id, ops, { author: opts.author ?? "user", label: "导入代码合成" });
    return { projectId: created.id, name, seconds: end / US, voice: voice.length, captions: captions.length, music: Boolean(music), htmlKB: Math.round(comp.html!.length / 1024) };
  } catch (e) {
    await services.store.remove(created.id).catch(() => undefined);
    throw e;
  }
}
