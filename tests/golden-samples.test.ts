import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { US } from "../src/core/model.ts";
import { loadGolden } from "../src/server/parity/golden.ts";

/**
 * Golden samples of the parity check are data (GoldenSampleDef): a made-up short loads from its folder, and a sample
 * that is not there says so. The check that no real series is in the open tree goes with the private edition.
 */

const ROOT = join(import.meta.dirname, "..");

describe("golden samples are data", () => {
  const root = mkdtempSync(join(tmpdir(), "aicut-golden-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(ROOT, "tests/golden/coffee-shop-short"), join(root, "shorts/coffee"), { recursive: true });
  const projects = join(root, "projects");
  mkdirSync(join(projects, "prj_coffee_short"), { recursive: true });
  const bed = join(root, "bed.m4a");
  writeFileSync(bed, "");
  writeFileSync(join(projects, "prj_coffee_short", "project.json"), JSON.stringify({ assets: [
    { id: "ast_open", html: "<p>开店第一年</p>", width: 1080, height: 1920, duration: 4 * US },
    { id: "ast_hours", html: "<p>8:00–10:00</p>", duration: 2 * US },
    { id: "ast_bed", path: bed },
  ] }));
  const set = {
    root,
    samples: [{ id: "coffee-short", kind: "shots" as const, name: "竖版短视频 · 咖啡馆", note: "虚构样例", dir: "shorts/coffee", video: "成片/coffee.mp4", projects }],
  };

  it("a short made shot by shot: script from the narration, captions as shown, one page per shot, the bed", async () => {
    const g = await loadGolden("coffee-short", set);
    expect(g).toMatchObject({ id: "coffee-short", name: "竖版短视频 · 咖啡馆", note: "虚构样例", video: join(root, "成片/coffee.mp4"), bed });
    expect(g.script).toBe("很多人觉得，开咖啡馆就是买一台好机器。我开店第一年才明白，机器只占成本的一小块。真正决定能不能活下来的，是早上八点到十点那两个小时。所以我先数客流，再定菜单。");
    expect(g.captions.startsWith("很多人觉得开咖啡馆就是买一台好机器")).toBe(true);
    expect(g.pages.map((p) => [p.name, p.width, p.height, p.times])).toEqual([["s1", 1080, 1920, [2.8]], ["s2", 1080, 1920, [1.4]]]);
  });

  it("a sample that is not there says so", async () => {
    await expect(loadGolden("fde-s03", set)).rejects.toThrow(/没有这个金样本.*coffee-short/);
    expect(existsSync(join(ROOT, "tests/golden/fde-s03.json"))).toBe(false);
  });
});
