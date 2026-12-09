import { describe, expect, it } from "vitest";
import { Clip, US, type Asset, type Project } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { MAX_DURATION, TRANSITION_TYPES, directionOf, transitionLabel, transitionType } from "../src/core/transitions/catalog.ts";
import { layerOpacities, smoothstep, transitionLook, wipeAlpha } from "../src/core/transitions/looks.ts";
import { addTransitionOps, applyToTrackOps, makeTransition, removeTransitionOps, toggleTransitionOps, transitionOp, updateTransitionOps } from "../src/core/transitions/ops.ts";
import { TransitionGraph } from "../src/server/transitions/ffmpeg.ts";
import { draftTransition, draftTransitions, transitionNotes } from "../src/server/transitions/jianying.ts";
import {
  clipReach, progressAt, projectCuts, projectTransitions, roomAfter, roomBefore, sourceAt, targetCut, trackTransitions, transitionOf,
} from "../src/core/transitions/timing.ts";

/** Clip.transition arrives with the model patch; op round-trips need it. */
const merged = "transition" in Clip.shape;

const video = (id: string, seconds: number): Asset => ({ id, kind: "video", name: `${id}.mp4`, path: `/tmp/${id}.mp4`, duration: seconds * US, width: 1920, height: 1080, fps: 30, hasAudio: true, role: "footage", tags: [] });
const image: Asset = { id: "img", kind: "image", name: "still.png", path: "/tmp/still.png", duration: 0, width: 1920, height: 1080, hasAudio: false, role: "image", tags: [] };

/** A main track of three clips (0–4, 4–7, 7–12 s) and an overlay with one image; transitions set on the raw clips. */
function project(transitions: Record<string, unknown> = {}): Project {
  const p = createProject("转场测试");
  p.assets = [video("a", 10), video("b", 10), video("c", 5), image];
  const main = p.tracks.find((t) => t.kind === "video")!;
  const clip = (id: string, assetId: string, start: number, duration: number, inPoint: number) => ({
    id, assetId, start: start * US, duration: duration * US, in: inPoint * US, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, ...(transitions[id] ? { transition: transitions[id] } : {}),
  }) as Clip;
  // c1 plays 2–6 s of a, c2 plays 1–4 s of b, c3 plays 0–5 s of c (the whole file)
  main.clips = [clip("c1", "a", 0, 4, 2), clip("c2", "b", 4, 3, 1), clip("c3", "c", 7, 5, 0)];
  p.tracks.find((t) => t.kind === "overlay")!.clips = [clip("o1", "img", 1, 2, 0)];
  return p;
}
const main = (p: Project) => p.tracks.find((t) => t.kind === "video")!;

describe("catalog", () => {
  it("has the first batch of 8 with 剪映's default durations", () => {
    expect(TRANSITION_TYPES.map((t) => t.name)).toEqual(["叠化", "闪黑", "闪白", "推近", "拉远", "推移", "模糊", "擦除"]);
    const d = Object.fromEntries(TRANSITION_TYPES.map((t) => [t.name, t.duration / US]));
    expect(d).toEqual({ 叠化: 0.5, 闪黑: 0.5, 闪白: 0.5, 推近: 1, 拉远: 1, 推移: 1, 模糊: 0.5, 擦除: 0.5 });
  });

  it("gives a direction only to the types that move one way", () => {
    expect(directionOf(transitionType("slide")!, undefined)).toBe("left");
    expect(directionOf(transitionType("slide")!, "up")).toBe("up");
    expect(directionOf(transitionType("fade")!, "up")).toBeUndefined();
    expect(transitionLabel(transitionType("wipe")!, "right")).toBe("擦除 · 向右");
  });
});

describe("where transitions play", () => {
  it("finds the cuts where clips touch, not across a gap", () => {
    const cuts = projectCuts(project());
    expect(cuts.map((c) => `${c.a.id}>${c.b.id}@${c.at / US}`)).toEqual(["c1>c2@4", "c2>c3@7"]);
  });

  it("centres the window on the cut and keeps the timeline length", () => {
    const p = project({ c1: { type: "fade", duration: 500_000 } });
    const [x] = projectTransitions(p);
    expect([x!.from, x!.to]).toEqual([3_750_000, 4_250_000]);
    expect(clipReach([x!], "c1")).toEqual({ lead: 0, trail: 250_000 });
    expect(clipReach([x!], "c2")).toEqual({ lead: 250_000, trail: 0 });
    expect(progressAt(x!, 4_000_000)).toBe(0.5);
  });

  it("does nothing when the next clip is not touching", () => {
    const p = project({ c3: { type: "fade", duration: 500_000 } });
    expect(projectTransitions(p)).toEqual([]);
  });

  it("ignores unknown types and broken values", () => {
    expect(projectTransitions(project({ c1: { type: "spin", duration: 500_000 } }))).toEqual([]);
    expect(projectTransitions(project({ c1: { type: "fade", duration: -1 } }))).toEqual([]);
    expect(transitionOf({ id: "x" } as Clip)).toBeUndefined();
  });

  it("never runs longer than 2 s or half of the shorter clip", () => {
    const p = project({ c1: { type: "fade", duration: 2_000_000 }, c2: { type: "push-in", duration: 2_000_000 } });
    const [x, y] = trackTransitions(main(p), 30);
    // c2 is 3 s long: each transition gets at most 1.5 s, so c2 still plays on its own for 1.5 s
    expect([x!.duration, y!.duration]).toEqual([1_500_000, 1_500_000]);
    expect(y!.from - x!.to).toBe(1_500_000);
  });
});

describe("frames before and after a clip", () => {
  it("knows how much of the file is left on each side", () => {
    const p = project();
    const [c1, c2, c3] = main(p).clips;
    expect(roomAfter(c1!, p.assets[0])).toBe(4 * US); // a is 10 s, c1 ends at 6 s
    expect(roomBefore(c2!, p.assets[1])).toBe(1 * US);
    expect(roomBefore(c3!, p.assets[2])).toBe(0);
    expect(roomAfter(c3!, p.assets[2])).toBe(0);
    expect(roomAfter(p.tracks.find((t) => t.kind === "overlay")!.clips[0]!, image)).toBe(Number.POSITIVE_INFINITY);
  });

  it("uses the cut-away frames, and holds the first / last frame where the file has none", () => {
    const p = project();
    const [c1, , c3] = main(p).clips;
    expect(sourceAt(c1!, p.assets[0], 4_250_000, 30)).toBe(6_250_000); // past the out-point, still in the file
    expect(sourceAt(c3!, p.assets[2], 6_750_000, 30)).toBe(0); // before the file starts: first frame
    expect(sourceAt(c3!, p.assets[2], 12_200_000, 30)).toBe(5 * US - 33_333); // after it ends: last frame
  });
});

describe("the cut the library adds to", () => {
  it("prefers the selected transition, then the selected clip, then the playhead", () => {
    const p = project({ c2: { type: "fade", duration: 500_000 } });
    expect(targetCut(p, { transition: "c2", selection: [], playhead: 0 })?.a.id).toBe("c2");
    expect(targetCut(p, { selection: ["c1"], playhead: 9 * US })?.a.id).toBe("c1");
    expect(targetCut(p, { selection: ["c2"], playhead: 3 * US })?.a.id).toBe("c1");
    expect(targetCut(p, { selection: [], playhead: 6.5 * US })?.a.id).toBe("c2");
  });
});

describe("looks (shared by the preview and the export)", () => {
  it("starts on A and ends on B for every type", () => {
    for (const t of TRANSITION_TYPES) {
      const start = layerOpacities(transitionLook(t.id, "left", 0));
      const end = layerOpacities(transitionLook(t.id, "left", 1));
      const s0 = transitionLook(t.id, "left", 0);
      const s1 = transitionLook(t.id, "left", 1);
      // at the start A fills the frame untouched, at the end B does
      expect(start.a, t.id).toBeCloseTo(1);
      if (!s0.b.wipe && s0.b.x === 0 && s0.b.y === 0) expect(start.b, t.id).toBeCloseTo(0);
      expect(end.b, t.id).toBeCloseTo(1);
      expect([s0.a.scale, s0.a.x, s0.a.y, s0.a.blur], t.id).toEqual([1, 0, 0, 0]);
      expect(s1.b.scale, t.id).toBeCloseTo(1);
      expect([s1.b.x, s1.b.y, s1.b.blur], t.id).toEqual([0, 0, 0]);
    }
  });

  it("dips to the colour in the middle (闪黑, 闪白)", () => {
    // as xfade does it: A has gone into the colour a fifth of the way in, then B comes out of it
    const deepest = transitionLook("dip-black", undefined, 0.2);
    expect(deepest.flash).toBe("#000000");
    expect(deepest.a.weight + deepest.b.weight).toBeLessThan(0.05);
    expect(transitionLook("dip-white", undefined, 0.6).b.weight).toBeGreaterThan(transitionLook("dip-white", undefined, 0.4).b.weight);
    // layered: the colour gets exactly what A and B leave over an opaque A
    for (const q of [0.05, 0.2, 0.5, 0.9]) {
      const look = transitionLook("dip-black", undefined, q);
      const o = layerOpacities(look);
      const colour = (1 - o.b) * (1 - o.a) * o.flash;
      expect(colour + (1 - o.b) * o.a + o.b).toBeCloseTo(1);
      expect(colour).toBeCloseTo(1 - look.a.weight - look.b.weight);
    }
    expect(layerOpacities(transitionLook("dip-black", undefined, 0)).flash).toBe(0);
  });

  it("mixes evenly for 叠化, and the opacities give that mix over an opaque A", () => {
    const look = transitionLook("fade", undefined, 0.25);
    const o = layerOpacities(look);
    // B on top at its opacity, A under it: A's share is (1 - b) * a
    expect((1 - o.b) * o.a).toBeCloseTo(look.a.weight);
    expect(o.b).toBeCloseTo(0.25);
  });

  it("moves 推移 a whole canvas the chosen way", () => {
    expect(transitionLook("slide", "left", 0.5).a.x).toBe(-0.5);
    expect(transitionLook("slide", "left", 0.5).b.x).toBe(0.5);
    expect(transitionLook("slide", "down", 0.25).b.y).toBe(-0.75);
  });

  it("uncovers 擦除 from the right edge when it goes left", () => {
    const w = transitionLook("wipe", "left", 0.5).b.wipe!;
    expect(wipeAlpha(w, 1)).toBeGreaterThan(wipeAlpha(w, 0));
    const r = transitionLook("wipe", "right", 0.5).b.wipe!;
    expect(wipeAlpha(r, 0)).toBeGreaterThan(wipeAlpha(r, 1));
    expect(smoothstep(0, 1, 0.5)).toBe(0.5);
  });
});

describe("edits", () => {
  it("stores a known type with its default length, in range, with a direction only where it has one", () => {
    expect(makeTransition({ type: "push-in" })).toEqual({ type: "push-in", duration: 1_000_000 });
    expect(makeTransition({ type: "slide", direction: "up", duration: 9 * US })).toEqual({ type: "slide", duration: MAX_DURATION, direction: "up" });
    expect(makeTransition({ type: "fade", direction: "up" })).toEqual({ type: "fade", duration: 500_000 });
    expect(() => makeTransition({ type: "spin" })).toThrow("没有这种转场");
  });

  it("builds ordinary clip ops", () => {
    const p = project();
    const cut = projectCuts(p)[0]!;
    expect(addTransitionOps(cut, { type: "fade" })).toEqual([{ type: "updateClip", clipId: "c1", patch: { transition: { type: "fade", duration: 500_000 } } }]);
    expect(applyToTrackOps(p, main(p).id, { type: "dip-black" })).toHaveLength(2);
    expect(removeTransitionOps(["c1"])).toEqual([{ type: "unsetClipFields", clipId: "c1", fields: ["transition"] }]);
    expect(transitionOp("c1", null)).toEqual(removeTransitionOps(["c1"])[0]);
  });

  it("changing the type starts from the new type's default length", () => {
    const p = project({ c1: { type: "fade", duration: 800_000 } });
    expect(updateTransitionOps(p, "c1", { type: "push-in" })[0]).toMatchObject({ patch: { transition: { type: "push-in", duration: 1_000_000 } } });
    expect(updateTransitionOps(p, "c1", { duration: 300_000 })[0]).toMatchObject({ patch: { transition: { type: "fade", duration: 300_000 } } });
    expect(updateTransitionOps(p, "c2", { duration: 300_000 })).toEqual([]);
  });

  it.skipIf(!merged)("round-trips through the project ops, and a split keeps it on the right half", () => {
    let p = applyOps(project(), addTransitionOps(projectCuts(project())[0]!, { type: "fade" }));
    expect(projectTransitions(p).map((x) => x.a.id)).toEqual(["c1"]);
    p = applyOps(p, [{ type: "splitClip", clipId: "c1", at: 2 * US }]);
    const [left, right] = main(p).clips;
    expect(transitionOf(left!)).toBeUndefined();
    expect(transitionOf(right!)?.type).toBe("fade");
    expect(projectTransitions(p)).toHaveLength(1);
    p = applyOps(p, removeTransitionOps([right!.id]));
    expect(projectTransitions(p)).toEqual([]);
  });
});

describe("export graph (server/transitions/ffmpeg.ts)", () => {
  const graph = (t: Record<string, unknown>) => new TransitionGraph(project(t), { W: 960, H: 540, fps: 30 });

  it("reads clips past their ends from the file, and holds the edge frame where it runs out", () => {
    const g = graph({ c1: { type: "fade", duration: 500_000 }, c2: { type: "dip-black", duration: 1_000_000 } });
    const p = project();
    const [c1, c2, c3] = main(p).clips;
    expect(g.extent(c1!, p.assets[0]!)).toEqual({ lead: 0, trail: 233_333, head: 0, tail: 233_333 });
    // c3 starts at the beginning of its file: half a second before it is its first frame, held
    expect(g.extent(c3!, p.assets[2]!)).toMatchObject({ lead: 500_000, head: 0 });
    expect(g.holds(g.extent(c3!, p.assets[2]!))).toBe(",tpad=start_mode=clone:start_duration=0.500000");
    expect(g.holds(g.extent(c2!, p.assets[1]!))).toBe("");
  });

  it("puts windows on whole frames and leaves each clip its own part outside them", () => {
    const g = graph({ c1: { type: "fade", duration: 500_000 } });
    const [x] = g.pairs;
    // 3.75 s is frame 112.5: the window starts on a whole frame and lasts 15 frames
    expect([x!.from, x!.to]).toEqual([3_733_333, 4_233_333]);
    const p = project();
    expect(g.ownSpan(main(p).clips[0]!)).toEqual([0, 3_733_333 - 16_667]);
    expect(g.ownSpan(main(p).clips[1]!)).toEqual([4_233_333 - 16_667, 7 * US]);
  });

  it("mixes with xfade or our recipes, laid over the picture in the window only", () => {
    for (const [type, expected] of [["fade", "xfade=transition=fade"], ["slide", "xfade=transition=slideup"], ["wipe", "transition=smoothup"], ["pull-out", "eval=frame"], ["blur", "sendcmd="]] as const) {
      const g = graph({ c1: { type, duration: 500_000, direction: "up" } });
      const filters: string[] = [];
      const a = g.split("c1", "v1", "0", "0", filters);
      g.split("c2", "v2", "0", "0", filters);
      const base = g.mix("c2", "[b2]", filters);
      expect(a).toBe("v1_own");
      expect(base).toBe("[tx0mo]");
      expect(filters.join(";"), type).toContain(expected);
      expect(filters.join(";")).toContain("enable='between(t,");
    }
  });

  it("skips a transition whose clips are not both pictures", () => {
    const p = project({ c1: { type: "fade", duration: 500_000 } });
    p.assets = p.assets.filter((a) => a.id !== "b");
    expect(new TransitionGraph(p, { W: 960, H: 540, fps: 30 }).pairs).toEqual([]);
  });
});

describe("剪映 drafts (server/transitions/jianying.ts)", () => {
  it("writes each kind as 剪映's own free transition, with the length it plays", () => {
    const names: Record<string, string> = {};
    for (const t of TRANSITION_TYPES) {
      const pair = projectTransitions(project({ c1: { type: t.id, duration: 500_000, direction: "right" } }))[0]!;
      const d = draftTransition(pair);
      names[t.id] = d.name;
      expect(d.fallback, t.id).toBe(false);
      expect(d.material, t.id).toMatchObject({ type: "transition", name: d.name, duration: 500_000, platform: "all" });
      expect(String(d.material.effect_id)).toMatch(/^\d+$/);
      expect(String(d.material.resource_id)).toMatch(/^\d{19}$/);
    }
    expect(names).toEqual({ fade: "叠化", "dip-black": "闪黑", "dip-white": "闪白", "push-in": "推近", "pull-out": "拉远", slide: "向右", blur: "模糊", wipe: "向右擦除" });
  });

  it("falls back to 叠化 for a kind 剪映 does not have, and says so", () => {
    const pair = projectTransitions(project({ c1: { type: "fade", duration: 500_000 } }))[0]!;
    const odd = draftTransition({ ...pair, type: { ...pair.type, jianying: "旋转木马" } });
    expect([odd.name, odd.fallback]).toEqual(["叠化", true]);
    expect(transitionNotes([odd]).join()).toContain("1 个转场在剪映里没有同款，已换成叠化");
  });

  it("keys the materials by the clip they follow and reports them", () => {
    const p = project({ c1: { type: "dip-black", duration: 500_000 }, c2: { type: "wipe", duration: 500_000, direction: "up" } });
    const m = draftTransitions(p);
    expect([...m.keys()]).toEqual(["c1", "c2"]);
    const notes = transitionNotes(m.values());
    expect(notes[0]).toContain("2 个转场写成了剪映自带的同款（闪黑、向上擦除）");
    expect(notes.join()).toContain("重叠型");
    expect(transitionNotes([])).toEqual([]);
  });
});

describe("switched off (停用, V)", () => {
  const off = () => project({ c1: { type: "fade", duration: 500_000, disabled: true }, c2: { type: "dip-black", duration: 500_000 } });

  it("keeps the flag when read, and leaves the transition out of what plays", () => {
    expect(transitionOf(main(off()).clips[0]!)).toEqual({ type: "fade", duration: 500_000, disabled: true });
    expect(projectTransitions(off()).map((x) => x.type.id)).toEqual(["dip-black"]);
    // the timeline and the inspector still see it, marked
    expect(projectTransitions(off(), { withDisabled: true }).map((x) => `${x.type.id}:${x.disabled}`)).toEqual(["fade:true", "dip-black:false"]);
  });

  it("is skipped by the export and the 剪映 draft", () => {
    expect(new TransitionGraph(off(), { W: 960, H: 540, fps: 30 }).pairs.map((x) => x.type.id)).toEqual(["dip-black"]);
    expect([...draftTransitions(off()).keys()]).toEqual(["c2"]);
  });

  it("switches off and on again, and stays off while it is changed", () => {
    const p = off();
    expect(toggleTransitionOps(p, "c1")[0]).toMatchObject({ patch: { transition: { type: "fade", duration: 500_000 } } });
    expect((toggleTransitionOps(p, "c1")[0] as { patch: { transition: object } }).patch.transition).not.toHaveProperty("disabled");
    expect(toggleTransitionOps(p, "c2")[0]).toMatchObject({ patch: { transition: { type: "dip-black", disabled: true } } });
    expect(updateTransitionOps(p, "c1", { type: "blur" })[0]).toMatchObject({ patch: { transition: { type: "blur", disabled: true } } });
    expect(toggleTransitionOps(p, "c3")).toEqual([]);
  });

  it.skipIf(!merged)("round-trips through the project ops", () => {
    let p = applyOps(project(), addTransitionOps(projectCuts(project())[0]!, { type: "fade" }));
    p = applyOps(p, toggleTransitionOps(p, "c1"));
    expect(transitionOf(main(p).clips[0]!)?.disabled).toBe(true);
    expect(projectTransitions(p)).toEqual([]);
    p = applyOps(p, toggleTransitionOps(p, "c1"));
    expect(projectTransitions(p).map((x) => x.type.id)).toEqual(["fade"]);
  });
});
