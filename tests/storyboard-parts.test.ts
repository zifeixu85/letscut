import { describe, expect, it } from "vitest";
import { Shot, Storyboard, boardFromProject, boardToProject, restoreDirections, restoreVersion, shelveBoard, shelveDirections } from "../src/core/storyboard/model.ts";
import { Part, isLong, outlineSeconds, outlineText, partEnergy, partLabel, partOfShot, partProgress, partSeconds, partsOf, wantsParts, withPartShots } from "../src/core/storyboard/parts.ts";

// 分镜的分段长片：数据和纯函数

const shot = (id: string, x: Partial<Shot> = {}): Shot => Shot.parse({ id, method: "code", picture: `第 ${id} 镜的画面`, narration: `第 ${id} 镜的旁白。`, seconds: 5, ...x });
const part = (id: string, title: string, seconds = 40): Part => Part.parse({ id, title, goal: `讲清${title}`, seconds });
/** 11-13 真档那样的老分镜：12 镜，没有段、没有大纲，早先七步留下的 step: "brief" */
const OLD = {
  id: "sb_3036c7h5", projectId: "prj_old", name: "一堂五步法", createdAt: "2026-11-13T05:22:02.971Z", updatedAt: "2026-11-13T10:20:09.843Z", rev: 39,
  mode: "quick", step: "brief", confirmed: {}, brief: { topic: "一堂五步法科普教学", seconds: 75, ratio: "16:9" },
  chosen: 0, chosenName: "早餐店先验证什么", directions: [], scripts: {}, samples: {}, versions: [], earlier: [], chat: [], avoid: [], asks: [],
  shots: Array.from({ length: 12 }, (_, i) => ({ id: `shot_${i}`, method: "code", picture: `画面 ${i}`, narration: `旁白 ${i}`, seconds: 4.5, mood: i === 6 ? "反差" : "铺垫" })),
  compose: { sound: "music", captions: true, music: "none", transition: "cut", clipIds: [] }, producing: false,
};
const board = (x: Record<string, unknown> = {}): Storyboard => Storyboard.parse({ ...OLD, ...x });

describe("老分镜原样读写（不迁移）", () => {
  it("an old board reads as a short film: no parts, no outlines, one group of all its shots, the same on the way back", () => {
    const b = board();
    expect(b.parts).toEqual([]);
    expect(b.outlines).toEqual({});
    expect(isLong(b)).toBe(false);
    expect(b.shots.every((s) => s.partId === undefined)).toBe(true);
    const groups = partsOf(b);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ part: null, index: 0, from: 0 });
    expect(groups[0]!.shots.map((s) => s.id)).toEqual(b.shots.map((s) => s.id));
    expect(partOfShot(b, "shot_3")).toBeNull();
    // into the project and back: nothing gained, nothing lost
    expect(boardFromProject(b.projectId, boardToProject(b) as unknown as Record<string, unknown>)).toEqual(b);
  });

  it("a long board keeps its parts and every shot's part on the way back, in its versions too", () => {
    const parts = [part("part_a", "需求"), part("part_b", "解决方案")];
    const b = board({ parts, shots: [shot("1", { partId: "part_a" }), shot("2", { partId: "part_b" })] });
    const back = boardFromProject(b.projectId, boardToProject(b) as unknown as Record<string, unknown>);
    expect(back.parts).toEqual(parts);
    expect(back.shots.map((s) => s.partId)).toEqual(["part_a", "part_b"]);
    // kept as an earlier version and brought back: the outline comes back with its shots
    const at = "2026-11-16T10:00:00.000Z";
    const shelved = { ...b, ...shelveBoard(b, "大改", at), parts: [], shots: [shot("x")] };
    expect(shelved.versions[0]!.parts).toEqual(parts);
    const restored = restoreVersion(shelved, 0, at);
    expect(restored.parts).toEqual(parts);
    expect(restored.shots.map((s) => s.id)).toEqual(["1", "2"]);
    // the short one put away by it comes back short
    expect(restored.versions[0]!.parts).toEqual([]);
  });

  it("an old version (before parts) comes back as a short film", () => {
    const b = board({ versions: [{ id: "ver_old", at: "2026-11-12T00:00:00.000Z", why: "换方向", shots: [OLD.shots[0]], compose: OLD.compose }] });
    expect(b.versions[0]!.parts).toEqual([]);
    expect(restoreVersion({ ...b, parts: [part("part_a", "需求")] }, 0, "2026-11-16T00:00:00.000Z").parts).toEqual([]);
  });

  it("the directions put away by 换三个 keep their pre-written outlines and bring them back", () => {
    const outline = [part("part_a", "需求"), part("part_b", "方案"), part("part_c", "壁垒")];
    // three directions out, the first one's outline written while picking
    const dirs = { ...board(), outlines: { "0": outline }, directions: [{ name: "早餐店", oneLine: "先试卖", style: STYLE, music: MUSIC }] } as unknown as Storyboard;
    const put = shelveDirections(dirs, "2026-11-16T00:00:00.000Z");
    expect(put.earlier[0]!.outlines).toEqual({ "0": outline });
    const back = restoreDirections({ ...dirs, ...put, outlines: {} }, 0, "2026-11-16T00:01:00.000Z");
    expect(back.outlines).toEqual({ "0": outline });
  });
});

describe("按段分镜头", () => {
  const parts = [part("part_a", "需求"), part("part_b", "解决方案"), part("part_c", "商业模式")];

  it("groups by the outline's order; a shot whose part is unknown follows the shot before it; a part with no shots is there, empty", () => {
    const b = { parts, shots: [shot("1"), shot("2", { partId: "part_a" }), shot("3", { partId: "part_c" }), shot("4", { partId: "gone" }), shot("5", { partId: "part_c" })] };
    const g = partsOf(b);
    expect(g.map((x) => x.part!.id)).toEqual(["part_a", "part_b", "part_c"]);
    // the first shot has no part: the first part's
    expect(g[0]!.shots.map((s) => s.id)).toEqual(["1", "2"]);
    expect(g[1]!.shots).toEqual([]);
    expect(g[2]!.shots.map((s) => s.id)).toEqual(["3", "4", "5"]);
    expect(g.map((x) => x.from)).toEqual([0, 2, 2]);
    expect(partOfShot(b, "4")!.part!.title).toBe("商业模式");
  });

  it("puts a written part back in its place, tagged with its part; the other parts not touched; an unknown part changes nothing", () => {
    const b = { parts, shots: [shot("1", { partId: "part_a" }), shot("3", { partId: "part_c" })] };
    const written = withPartShots(b, "part_b", [shot("b1"), shot("b2")]);
    expect(written.map((s) => `${s.id}:${s.partId}`)).toEqual(["1:part_a", "b1:part_b", "b2:part_b", "3:part_c"]);
    const again = withPartShots({ parts, shots: written }, "part_b", [shot("b9")]);
    expect(again.map((s) => s.id)).toEqual(["1", "b9", "3"]);
    expect(withPartShots(b, "nope", [shot("z")]).map((s) => s.id)).toEqual(["1", "3"]);
  });

  it("says how long, how far, which number; long means more than 90 seconds", () => {
    expect(partSeconds([shot("1", { seconds: 4.25 }), shot("2", { seconds: 6.1 })])).toBe(10.4);
    expect(partProgress([
      shot("1", { frame: { status: "ok" }, clip: { status: "ok" } }),
      shot("2", { frame: { status: "ok" }, clip: { status: "working" } }),
      shot("3", { frame: { status: "working" } }),
      shot("4", { frame: { status: "ok" }, clip: { status: "ok" }, stale: ["clip"] }),
    ])).toEqual({ shots: 4, stills: 3, clips: 1, working: 2 });
    expect(partLabel(1, { title: "解决方案" })).toBe("02 / 解决方案");
    expect(wantsParts(undefined)).toBe(false);
    expect(wantsParts(90)).toBe(false);
    expect(wantsParts(91)).toBe(true);
    expect(outlineSeconds(parts)).toBe(120);
  });

  it("shapes a long film's music by part: a part after the first starts lower, its landing is its fullest; a short film as written", () => {
    const e = (partId: string | undefined, energy: number, landing = false) => ({ partId, energy, landing });
    expect(partEnergy([e(undefined, 0.8), e(undefined, 0.3, true)])).toEqual([0.8, 0.3]);
    // the film's opening (part 1) keeps its strength; part b starts at 0.4 and lands at its fullest (0.9);
    // a part of one shot is its own landing
    expect(partEnergy([e("a", 0.7), e("a", 0.5), e("a", 0.6, true), e("b", 0.8), e("b", 0.9), e("b", 0.5, true), e("c", 0.3)])).toEqual([0.7, 0.5, 0.7, 0.4, 0.9, 0.9, 0.3]);
    // no landing marked: the part's last shot lands
    expect(partEnergy([e("a", 0.2), e("b", 0.6), e("b", 0.3)])).toEqual([0.2, 0.4, 0.6]);
  });

  it("writes the outline for the AI: how many parts, each with its length, what it makes clear and what to remember", () => {
    const text = outlineText([{ ...part("part_a", "需求"), takeaway: "先问再做" }, part("part_b", "方案", 70)]);
    expect(text).toBe("这是一条分 2 段的长片，全片大纲：\n1. 需求（约 40 秒）：讲清需求｜记住：先问再做\n2. 方案（约 70 秒）：讲清方案");
  });
});

const STYLE = { name: "夜", world: "夜里的实验室", colors: { bg: "#101014", surface: "#1A1A20", ink: "#F4F4F5", ink2: "#B4B4BB", main: "#E8742E", accent: "#8A8A93" }, fonts: { display: "PingFang SC", body: "PingFang SC", mono: "Menlo" }, sizes: { hero: 112, title: 78, body: 56, label: 44, caption: 40 }, easing: "cubic-bezier(0.16, 1, 0.3, 1)", motion: "缓", texture: "颗粒" };
const MUSIC = { bpm: 96, root: "C", scale: "major", progression: [1, 6, 4, 5], palette: "warm", seed: 11 };
