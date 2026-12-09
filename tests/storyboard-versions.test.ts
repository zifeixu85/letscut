import { describe, expect, it } from "vitest";
import { bigChange, restoreVersion, shelveBoard, shotFromVibe, Storyboard, versionProgress, type Shot } from "../src/core/storyboard/model.ts";

/** 之前的分镜（「老的分镜应该还可以看吧？它还可以加载回来的嘛」）：留、换回、留几版 */

const shot = (narration: string, clip?: { assetId: string }, frame = true): Shot => ({
  ...shotFromVibe({ role: "铺垫", lines: [narration.slice(0, 4)], narration, picture: `${narration}的画面`, beats: [], energy: 0.5 }),
  frame: frame ? { status: "ok", assetId: `still-${narration}` } : { status: "none" },
  clip: clip ? { status: "ok", assetId: clip.assetId } : { status: "none" },
});

const board = (name: string, shots: Shot[], extra: Partial<Storyboard> = {}): Storyboard => Storyboard.parse({
  id: "sb_test", projectId: "prj_test", name: "测试", createdAt: "t", updatedAt: "t",
  brief: { topic: "为什么天空是蓝的", ratio: "16:9" }, chosen: 0, chosenName: name, shots, ...extra,
});

describe("之前的分镜", () => {
  it("keeps the whole board before a rewrite: shots with their stills and animations, the direction, the film", () => {
    const b = board("甲", [shot("一", { assetId: "anim-1" }), shot("二")], { film: { at: "f1", seconds: 30, sfx: 3, notes: [] } });
    const kept = shelveBoard(b, "换方向", "t1");
    expect(kept.versions).toHaveLength(1);
    expect(kept.versions[0]).toMatchObject({ why: "换方向", at: "t1", chosenName: "甲", ratio: "16:9", film: { at: "f1" } });
    expect(kept.versions[0]!.shots.map((s) => s.clip.assetId)).toEqual(["anim-1", undefined]);
    // nothing to keep before there is a board
    expect(shelveBoard(board("甲", []), "换方向", "t1").versions).toHaveLength(0);
  });

  it("keeps the last five, newest first, and counts the ones dropped", () => {
    let b = board("v0", [shot("零")]);
    for (let i = 1; i <= 6; i++) b = { ...b, ...shelveBoard(b, "大改", `t${i}`), chosenName: `v${i}` };
    expect(b.versions.map((v) => v.chosenName)).toEqual(["v5", "v4", "v3", "v2", "v1"]);
    expect(b.versionsDropped).toBe(1);
  });

  it("brings one back and keeps the current one; the timeline's clips stay the current ones", () => {
    const old = board("甲", [shot("一", { assetId: "anim-1" })], { film: { at: "f1", seconds: 30, sfx: 3, notes: [] } });
    const now = { ...board("乙", [shot("新的一")]), ...shelveBoard(old, "换方向", "t1"), compose: { ...old.compose, clipIds: ["clp_now"], at: "f2" } } as Storyboard;
    const back = restoreVersion(now, 0, "t2");
    expect(back.chosenName).toBe("甲");
    expect(back.shots[0]!.clip.assetId).toBe("anim-1");
    expect(back.film?.at).toBe("f1");
    expect(back.compose.clipIds).toEqual(["clp_now"]);
    expect(back.compose.at).toBe("f2");
    expect(back.versions).toHaveLength(1);
    expect(back.versions[0]).toMatchObject({ chosenName: "乙", why: "换回之前那一版" });
    expect(() => restoreVersion(now, 3, "t2")).toThrow("没有这一版分镜");
  });

  it("says how far a version got", () => {
    expect(versionProgress({ shots: [shot("一")], film: { at: "f", seconds: 1, sfx: 0, notes: [] } })).toBe("有成片");
    expect(versionProgress({ shots: [shot("一", { assetId: "a" }), shot("二", { assetId: "b" }), shot("三")] })).toBe("动画做了 2 镜");
    expect(versionProgress({ shots: [shot("一")] })).toBe("只有示意图");
    expect(versionProgress({ shots: [shot("一", undefined, false)] })).toBe("只有字");
  });

  it("a rewrite counts from three shots or a third of them; one or two is a small change", () => {
    expect(bigChange(1, 12)).toBe(false);
    expect(bigChange(2, 12)).toBe(false);
    expect(bigChange(3, 12)).toBe(false);
    expect(bigChange(4, 12)).toBe(true);
    expect(bigChange(3, 6)).toBe(true);
    expect(bigChange(2, 2)).toBe(true);
  });
});
