import { vi } from "vitest";
const temp = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-brand-tools-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  return { root };
});
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROJECTS_DIR } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool, type ToolContext } from "../src/server/tools.ts";
import { brandAnchors, factsRefFor } from "../src/server/brand/tools.ts";
import "../src/server/brand/index.ts";
import { skipWithout } from "./local-tools.ts";

const store = new ProjectStore(PROJECTS_DIR);
const services = new Services(store, new Jobs());
const ctx: ToolContext = { author: "claude", services };
let projectId = "";

beforeAll(async () => {
  await mkdir(temp.root, { recursive: true });
  projectId = (await store.create("工具测试")).id;
});
afterAll(async () => rm(temp.root, { recursive: true, force: true }));

describe("品牌事实的 AI 工具", () => {
  it("reads facts, lists what is missing for the plan, and keeps what the user said", async () => {
    const first = await callTool("read_brand_facts", { projectId }, ctx) as { missing: Array<{ kind: string }>; text: string };
    expect(first.missing.map((m) => m.kind)).toEqual(["logo", "color", "font"]);
    expect(first.text).toContain("缺的先问用户");
    const plan = await callTool("list_missing_facts", { projectId, need: { people: ["产品负责人"], colors: true } }, ctx) as { missing: Array<{ what: string }> };
    expect(plan.missing.map((m) => m.what)).toEqual(["品牌主色（色值）", "「产品负责人」的名字和职位怎么写"]);
    await callTool("remember_brand_fact", { projectId, said: "我们主色是 #2F6BFF", fact: { type: "color", name: "主色", hex: "#2f6bff", role: "main" } }, ctx);
    await callTool("remember_brand_fact", { projectId, said: "产品负责人叫张一鸣", fact: { type: "name", text: "张一鸣", kind: "person", title: "产品负责人" } }, ctx);
    const after = await callTool("list_missing_facts", { projectId, need: { people: ["产品负责人"], colors: true } }, ctx) as { missing: unknown[] };
    expect(after.missing).toEqual([]);
    expect(await factsRefFor(services, projectId)).toEqual({ colors: ["#2F6BFF"], words: ["张一鸣（产品负责人）"] });
  });

  it("refuses a fact without the user's words", async () => {
    await expect(callTool("remember_brand_fact", { projectId, said: "", fact: { type: "brand", name: "x" } }, ctx)).rejects.toThrow("参数错误");
  });

  it("puts the real logo file into the project, once", async () => {
    const logo = join(temp.root, "logo.png");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=orange:s=64x64", "-frames:v", "1", logo]);
    await callTool("remember_brand_fact", { projectId, scope: "global", said: "这是我们的 logo", fact: { type: "logo", path: logo, on: "dark" } }, ctx);
    const facts = await callTool("read_brand_facts", { projectId }, ctx) as { logos: Array<{ id: string; from: string }> };
    expect(facts.logos[0]).toMatchObject({ from: "global" });
    const a = await callTool("use_brand_files", { projectId, ids: [facts.logos[0]!.id] }, ctx) as { assets: Array<{ assetId: string }> };
    const b = await callTool("use_brand_files", { projectId, ids: [facts.logos[0]!.id] }, ctx) as { assets: Array<{ assetId: string }> };
    expect(b.assets[0]!.assetId).toBe(a.assets[0]!.assetId);
    const p = await store.get(projectId);
    expect(p.assets.filter((x) => x.tags.includes("brand"))).toHaveLength(1);
    expect(p.assets[0]!.path).not.toBe(logo);
    await expect(callTool("use_brand_files", { projectId, ids: ["nope"] }, ctx)).rejects.toThrow("没有这些品牌事实");
  });

  it("gives the storyboard anchors made from the facts, pointing at the logo already in the project", async () => {
    const anchors = await brandAnchors(services, projectId);
    const logo = anchors.find((a) => a.kind === "logo")!;
    const p = await store.get(projectId);
    expect(p.assets.find((a) => a.id === logo.refAssetIds[0])?.tags).toContain("brand");
    expect(anchors.map((a) => a.kind)).toEqual(["logo", "配色"]);
    expect((await brandAnchors(services, projectId, ["colors"])).map((a) => a.id)).toEqual(["brand:colors"]);
  });
});

describe("规则卡、小样和错题本的 AI 工具", () => {
  it("a project without a card says how to get one", async () => {
    expect(await callTool("read_rule_card", { projectId }, ctx)).toMatchObject({ card: null });
  });

  it("measures a reference, makes the project follow it, and reads it back", async () => {
    const ref = join(temp.root, "ref.mp4");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0xF08A3C:s=180x320:d=3:r=25", "-f", "lavfi", "-i", "sine=d=3", "-c:v", "mpeg4", "-c:a", "aac", "-shortest", ref]);
    const job = await callTool("measure_reference", { projectId, path: ref, name: "测试参考" }, ctx) as { status: string; result: { id: string; text: string } };
    expect(job.status).toBe("done");
    expect(job.result.text).toContain("参考「测试参考」");
    const read = await callTool("read_rule_card", { projectId }, ctx) as { card: { id: string } };
    expect(read.card.id).toBe(job.result.id);
  }, 60_000);

  it.skipIf(skipWithout("drawtext"))("the contact sheet is a picture the AI can look at, with what each tile is", async () => {
    const clipFile = join(temp.root, "clip.mp4");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x180:d=4:r=25", "-c:v", "mpeg4", clipFile]);
    await services.importMedia(projectId, [clipFile], { place: true, transcribe: false });
    const r = await callTool("review_sheet", { projectId }, ctx) as { sheet: string; tiles: Array<{ n: number; what: string }>; __images: unknown[]; from: string };
    expect(existsSync(r.sheet)).toBe(true);
    expect(r.tiles[0]).toMatchObject({ n: 1, what: "第一帧（封面）" });
    expect(r.tiles.at(-1)!.what).toBe("最后一帧");
    expect(r.__images).toHaveLength(1);
    expect(r.from).toContain("时间线");
  }, 60_000);

  it("keeps a mistake as a rule, and lists it with the built-in ones", async () => {
    await callTool("remember_mistake", { projectId, rule: "不说「赋能」", source: "用户 2026-11-10：别再写赋能", avoid: ["赋能"] }, ctx);
    await writeFile(join(temp.root, "x"), "");
    const r = await callTool("list_rules", { projectId }, ctx) as { builtIn: unknown[]; added: Array<{ rule: string }>; lookFor: string[] };
    expect(r.builtIn.length).toBeGreaterThan(10);
    expect(r.added.map((x) => x.rule)).toEqual(["不说「赋能」"]);
    expect(r.lookFor).toEqual([]);
  });
});
