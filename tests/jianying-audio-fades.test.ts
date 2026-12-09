import { describe, expect, it } from "vitest";
import { Asset, US, type Project } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { buildDraftInfo } from "../src/jianying/draft.ts";

/**
 * Sound fades in a 剪映 draft are written as 剪映 itself saves them (2026-11-18, S2; read from decrypted copies of the
 * drafts on this Mac, the drafts themselves untouched):
 * - the material: { id, type: "audio_fade", fade_in_duration, fade_out_duration } in µs (剪映 11.6.0 leaves out a
 *   field that is 0; fade_type 0 is what it reads for none);
 * - a segment points at it right after its speed and placeholder: audio segments
 *   speeds, placeholder_infos, audio_fades, beats, sound_channel_mappings, vocal_separations (剪映 11.6.0, 4 drafts);
 *   video segments speeds, placeholder_infos, audio_fades, canvases, sound_channel_mappings, material_colors,
 *   vocal_separations (剪映 11.0.0-beta9, 「演示视频」 — the only video segment with a sound fade it saved here).
 */

function project(): Project {
  const p = createProject("声音淡变", { width: 1080, height: 1920, fps: 30 });
  return applyOps(p, [
    { type: "addAssets", assets: [
      Asset.parse({ id: "ast_talk", kind: "video", name: "talk.mp4", path: "/tmp/talk.mp4", duration: 10 * US, width: 1080, height: 1920, fps: 30, hasAudio: true }),
      Asset.parse({ id: "ast_vo", kind: "audio", name: "vo.wav", path: "/tmp/vo.wav", duration: 10 * US, hasAudio: true, role: "voice" }),
    ] },
    { type: "addClip", trackKind: "video", clip: { assetId: "ast_talk", start: 0, duration: 10 * US, in: 0, fadeOut: 600_000 } },
    { type: "addClip", trackKind: "voice", clip: { assetId: "ast_vo", start: 10 * US, duration: 10 * US, in: 0, fadeIn: 300_000 } },
    { type: "cutSource", assetId: "ast_talk", ranges: [{ start: 4 * US, end: 6 * US }] },
  ]);
}

type Materials = Record<string, Array<Record<string, unknown> & { id: string }>>;
interface Seg { material_id: string; extra_material_refs: string[]; target_timerange: { start: number } }

/** each segment of a kind of material: where it starts, its references by kind, its sound fade */
function segments(draft: Record<string, unknown>, kind: "videos" | "audios") {
  const materials = draft.materials as Materials;
  const kindOf = new Map<string, string>();
  for (const [k, list] of Object.entries(materials)) if (Array.isArray(list)) for (const m of list) kindOf.set(m.id, k);
  const fades = new Map(materials.audio_fades!.map((f) => [f.id, f]));
  return (draft.tracks as Array<{ segments: Seg[] }>).flatMap((t) => t.segments)
    .filter((s) => kindOf.get(s.material_id) === kind)
    .sort((a, b) => a.target_timerange.start - b.target_timerange.start)
    .map((s) => ({
      start: s.target_timerange.start / US,
      refs: s.extra_material_refs.map((r) => kindOf.get(r)),
      fade: s.extra_material_refs.map((r) => fades.get(r)).find(Boolean),
    }));
}

describe("剪映 draft: sound fades as 剪映 saves them", () => {
  const draft = buildDraftInfo(project(), "d", "/tmp/d", "11.6.0");

  it("a video's own sound: the fade right after speed and placeholder, before the canvas", () => {
    const video = segments(draft, "videos");
    expect(video.length).toBe(2);
    for (const s of video) expect(s.refs).toEqual(["speeds", "placeholder_infos", "audio_fades", "canvases", "sound_channel_mappings", "material_colors", "vocal_separations"]);
    // the user's fade-out on the last piece; the seam between the pieces gets the short one
    expect(video.map((s) => [s.fade?.fade_in_duration, s.fade?.fade_out_duration])).toEqual([[0, 20_000], [20_000, 600_000]]);
  });

  it("a voiceover: the same order as before (it matched already)", () => {
    const [vo] = segments(draft, "audios");
    expect(vo!.refs).toEqual(["speeds", "placeholder_infos", "audio_fades", "beats", "sound_channel_mappings", "vocal_separations"]);
    expect(vo!.fade).toMatchObject({ type: "audio_fade", fade_in_duration: 300_000, fade_out_duration: 0 });
  });

  it("the fade material has the fields 剪映 reads, in µs", () => {
    const [s] = segments(draft, "videos");
    expect(Object.keys(s!.fade!).sort()).toEqual(["fade_in_duration", "fade_out_duration", "fade_type", "id", "type"]);
    expect(s!.fade).toMatchObject({ type: "audio_fade", fade_type: 0 });
  });

  it("a video without sound, or without any fade: no fade reference at all", () => {
    const silent = applyOps(project(), [{ type: "addAssets", assets: [Asset.parse({ id: "ast_broll", kind: "video", name: "broll.mp4", path: "/tmp/broll.mp4", duration: 5 * US, width: 1080, height: 1920, fps: 30, hasAudio: false })] },
      { type: "addClip", trackKind: "overlay", clip: { assetId: "ast_broll", start: 0, duration: 5 * US, in: 0, fadeIn: 500_000 } }]);
    const d = buildDraftInfo(silent, "d", "/tmp/d", "11.6.0");
    const broll = segments(d, "videos").filter((s) => !s.refs.includes("audio_fades"));
    expect(broll.length).toBe(1);
    expect(broll[0]!.refs).toEqual(["speeds", "placeholder_infos", "canvases", "sound_channel_mappings", "material_colors", "vocal_separations"]);
  });
});
