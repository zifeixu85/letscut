import { findClip, type Clip, type Project } from "../model.ts";
import type { OpInput } from "../ops.ts";
import { masterFormatId, projectForFormat } from "./formats.ts";

/**
 * 背景压暗 (for a client's 「黑色调」 landscape versions): how much darker the blurred fill behind a
 * picture (`Clip.backdrop: "blur"`) is than the picture itself. 0 keeps its brightness, 1 is black. A clip without its
 * own value uses the default, which is the look the fill has had since 2026-11-07 (brightness 0.88), so older projects
 * look and export as before. Read by the preview (web/preview/MediaLayer.tsx), the export (server/visuals/blur-fill.ts)
 * and the 剪映 draft's notes (jianying/draft.ts); set with an ordinary updateClip, by hand, by the AI or by a workbench.
 */
export const BACKDROP_DIM_DEFAULT = 0.12;
export const BACKDROP_DIM_MAX = 1;
/** the fill is a little more colourful than the picture, so it reads as a backdrop and not as a washed-out copy */
export const BACKDROP_SATURATE = 1.15;

/** Named steps for the controls; any value in 0–1 works. */
export const BACKDROP_DIM_STEPS: ReadonlyArray<{ dim: number; name: string }> = [
  { dim: 0, name: "不压暗" },
  { dim: BACKDROP_DIM_DEFAULT, name: "默认" },
  { dim: 0.45, name: "偏暗" },
  { dim: 0.7, name: "黑色调" },
];

const clamp = (v: number) => Math.min(BACKDROP_DIM_MAX, Math.max(0, v));

/** How much a clip's blurred fill is darkened (0–1). */
export const backdropDim = (c: Pick<Clip, "backdropDim">): number => clamp(c.backdropDim ?? BACKDROP_DIM_DEFAULT);

/** The fill's brightness as a factor (CSS brightness(), and the export's grade). */
export const backdropBrightness = (c: Pick<Clip, "backdropDim">): number => Math.round((1 - backdropDim(c)) * 1000) / 1000;

/** The preview's colour treatment of the fill: CSS `saturate() brightness()`; the export does the same maths in YUV. */
export const backdropCssGrade = (c: Pick<Clip, "backdropDim">): string => `saturate(${BACKDROP_SATURATE}) brightness(${backdropBrightness(c)})`;

/** "压暗 45%" for labels. */
export const dimLabel = (dim: number): string => `${Math.round(clamp(dim) * 100)}%`;

/** The sizes in which a clip has a blurred fill: its own, or one a size version adds (a 9:16 picture in 16:9). */
export function blurFillSizes(p: Project, clipId: string): string[] {
  const own = findClip(p, clipId)?.clip.backdrop === "blur" ? [masterFormatId(p.settings)] : [];
  const versions = (p.settings.formats ?? []).map((f) => f.id).filter((id) => id !== masterFormatId(p.settings) && findClip(projectForFormat(p, id), clipId)?.clip.backdrop === "blur");
  return [...own, ...versions];
}

/**
 * The edits that set 背景压暗 on clips: the given ones, or every picture clip on the main video track (where a
 * blurred fill goes). The default value is stored as no value at all. Works whether or not the clips already have
 * a blurred fill: a fill a size version adds later (core/visuals/formats.ts) takes it from the clip.
 */
export function backdropDimOps(p: Project, dim: number, clipIds?: readonly string[]): OpInput[] {
  const want = clamp(dim);
  const ids = clipIds ?? p.tracks.filter((t) => t.kind === "video").flatMap((t) => t.clips.filter((c) => c.assetId).map((c) => c.id));
  const clips = new Map(p.tracks.flatMap((t) => t.clips).map((c) => [c.id, c]));
  return ids.flatMap((id): OpInput[] => {
    const c = clips.get(id);
    const asDefault = want === BACKDROP_DIM_DEFAULT;
    if (!c || (asDefault ? c.backdropDim === undefined : c.backdropDim === want)) return [];
    return asDefault
      ? [{ type: "unsetClipFields", clipId: id, fields: ["backdropDim"] }]
      : [{ type: "updateClip", clipId: id, patch: { backdropDim: want } }];
  });
}
