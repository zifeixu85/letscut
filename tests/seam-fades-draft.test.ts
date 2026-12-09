import { describe, expect, it } from "vitest";
import { Asset, US, type Project } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { SEAM_FADE_US } from "../src/core/seams.ts";
import { buildDraftInfo } from "../src/jianying/draft.ts";

/** The 剪映 draft carries the same short fades at hard seams as the preview and the export (src/core/seams.ts). */
function cutProject(): Project {
  const p = createProject("接缝", { width: 1920, height: 1080, fps: 30 });
  return applyOps(p, [
    { type: "addAssets", assets: [
      Asset.parse({ id: "ast_talk", kind: "video", name: "talk.mp4", path: "/tmp/talk.mp4", duration: 10 * US, width: 1920, height: 1080, fps: 30, hasAudio: true }),
      Asset.parse({ id: "ast_vo", kind: "audio", name: "vo.wav", path: "/tmp/vo.wav", duration: 10 * US, hasAudio: true, role: "voice" }),
    ] },
    { type: "addClip", trackKind: "video", clip: { assetId: "ast_talk", start: 0, duration: 10 * US, in: 0 } },
    { type: "addClip", trackKind: "voice", clip: { assetId: "ast_vo", start: 0, duration: 10 * US, in: 0 } },
    { type: "cutSource", assetId: "ast_talk", ranges: [{ start: 2 * US, end: 3 * US }] },
    { type: "cutSource", assetId: "ast_vo", ranges: [{ start: 5 * US, end: 6 * US }] },
  ]);
}

interface Seg { target_timerange: { start: number }; material_id: string; extra_material_refs: string[] }
function fadesOf(draft: Record<string, unknown>, kind: "videos" | "audios"): Array<[number, number, number]> {
  const materials = draft.materials as Record<string, Array<{ id: string; path?: string; fade_in_duration?: number; fade_out_duration?: number }>>;
  const own = new Set(materials[kind]!.map((m) => m.id));
  const fades = new Map(materials.audio_fades!.map((f) => [f.id, f]));
  const segs = (draft.tracks as Array<{ segments: Seg[] }>).flatMap((t) => t.segments).filter((s) => own.has(s.material_id));
  return segs.sort((a, b) => a.target_timerange.start - b.target_timerange.start).map((s) => {
    const f = s.extra_material_refs.map((r) => fades.get(r)).find(Boolean);
    return [s.target_timerange.start / US, f?.fade_in_duration ?? 0, f?.fade_out_duration ?? 0];
  });
}

// cutting a source cuts every speech track: both tracks end up with seams at 2 s and 4 s
const EXPECTED = [[0, 0, SEAM_FADE_US], [2, SEAM_FADE_US, SEAM_FADE_US], [4, SEAM_FADE_US, 0]];

describe("剪映 draft: seam fades", () => {
  it("fades the sound of a cut talking-head video on both sides of each seam", () => {
    expect(fadesOf(buildDraftInfo(cutProject(), "d", "/tmp/d", "5.9.0"), "videos")).toEqual(EXPECTED);
  });

  it("fades a cut voiceover on both sides of each seam", () => {
    expect(fadesOf(buildDraftInfo(cutProject(), "d", "/tmp/d", "5.9.0"), "audios")).toEqual(EXPECTED);
  });
});
