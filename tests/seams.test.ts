import { describe, expect, it } from "vitest";
import { Asset, US, type Project, type Track } from "../src/core/model.ts";
import { applyOps, type OpInput } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { SEAM_FADE_US, audioFades, fadeGain, hardSeams, trackAudioFades } from "../src/core/seams.ts";

/** A project with one 10 s talking-head clip on the main picture, then the given edits. */
function talking(ops: OpInput[] = [], asset: Partial<Asset> = {}): Project {
  const p = createProject("seams");
  p.assets.push(Asset.parse({ id: "ast_talk", kind: "video", name: "talk.mp4", path: "/tmp/talk.mp4", duration: 10 * US, hasAudio: true, ...asset }));
  return applyOps(p, [{ type: "addClip", trackKind: "video", clip: { assetId: "ast_talk", start: 0, duration: 10 * US, in: 0 } }, ...ops]);
}
const main = (p: Project): Track => p.tracks.find((t) => t.kind === "video")!;
const fades = (p: Project) => main(p).clips.map((c) => [c.start / US, audioFades(p, main(p), c).fadeIn, audioFades(p, main(p), c).fadeOut]);

describe("seam fades", () => {
  it("fades both sides of a cut in speech, but not the source's own start and end", () => {
    const p = talking([{ type: "cutSource", assetId: "ast_talk", ranges: [{ start: 2 * US, end: 3 * US }] }]);
    expect(fades(p)).toEqual([[0, 0, SEAM_FADE_US], [2, SEAM_FADE_US, 0]]);
    // nothing is written into the clips themselves: the user's fades stay theirs
    expect(main(p).clips.map((c) => [c.fadeIn, c.fadeOut])).toEqual([[0, 0], [0, 0]]);
  });

  it("does not fade where a split clip simply carries on", () => {
    const p = talking();
    const id = main(p).clips[0]!.id;
    expect(fades(applyOps(p, [{ type: "splitClip", clipId: id, at: 4 * US }]))).toEqual([[0, 0, 0], [4, 0, 0]]);
  });

  it("keeps a longer fade the user set", () => {
    const p = talking([{ type: "cutSource", assetId: "ast_talk", ranges: [{ start: 2 * US, end: 3 * US }] }]);
    const right = main(p).clips[1]!;
    const q = applyOps(p, [{ type: "updateClip", clipId: right.id, patch: { fadeIn: 500_000 } }]);
    expect(fades(q)[1]![1]).toBe(500_000);
  });

  it("leaves a seam with a transition to the transition", () => {
    const p = talking([{ type: "cutSource", assetId: "ast_talk", ranges: [{ start: 2 * US, end: 3 * US }] }]);
    const left = main(p).clips[0]!;
    const q = applyOps(p, [{ type: "updateClip", clipId: left.id, patch: { transition: { type: "dissolve", duration: 400_000 } } }]);
    expect(fades(q)).toEqual([[0, 0, 0], [2, 0, 0]]);
    const off = applyOps(p, [{ type: "updateClip", clipId: left.id, patch: { transition: { type: "dissolve", duration: 400_000, disabled: true } } }]);
    expect(fades(off)).toEqual([[0, 0, SEAM_FADE_US], [2, SEAM_FADE_US, 0]]);
  });

  it("fades a clip trimmed into its source even with nothing next to it", () => {
    const p = talking();
    const id = main(p).clips[0]!.id;
    const q = applyOps(p, [{ type: "trimClip", clipId: id, side: "end", to: 6 * US }]);
    expect(fades(q)).toEqual([[0, 0, SEAM_FADE_US]]);
  });

  it("only touches sound: no fades for a silent video or a picture", () => {
    const silent = talking([{ type: "cutSource", assetId: "ast_talk", ranges: [{ start: 2 * US, end: 3 * US }] }], { hasAudio: false });
    expect(fades(silent)).toEqual([[0, 0, 0], [2, 0, 0]]);
  });

  it("never fades longer than half a short clip", () => {
    const p = talking([{ type: "cutSource", assetId: "ast_talk", ranges: [{ start: 30_000, end: 3 * US }] }]);
    const map = trackAudioFades(p, main(p));
    expect(map.get(main(p).clips[0]!.id)!.fadeOut).toBe(15_000);
  });
});

describe("hardSeams", () => {
  it("lists a cut in speech, not a split", () => {
    const cut = talking([{ type: "cutSource", assetId: "ast_talk", ranges: [{ start: 2 * US, end: 3 * US }] }]);
    expect(hardSeams(cut, main(cut)).map((s) => s.at)).toEqual([2 * US]);
    const base = talking();
    const split = applyOps(base, [{ type: "splitClip", clipId: main(base).clips[0]!.id, at: 4 * US }]);
    expect(hardSeams(split, main(split))).toEqual([]);
  });
});

describe("fadeGain", () => {
  it("ramps over the fades and is full in between", () => {
    const p = talking([{ type: "cutSource", assetId: "ast_talk", ranges: [{ start: 2 * US, end: 3 * US }] }]);
    const [left, right] = main(p).clips;
    const lf = audioFades(p, main(p), left!);
    const rf = audioFades(p, main(p), right!);
    expect(fadeGain(lf, left!, 1 * US)).toBe(1);
    expect(fadeGain(lf, left!, 2 * US - SEAM_FADE_US / 2)).toBeCloseTo(0.5, 5);
    expect(fadeGain(lf, left!, 2 * US)).toBe(0);
    expect(fadeGain(rf, right!, 2 * US + SEAM_FADE_US / 4)).toBeCloseTo(0.25, 5);
  });
});
