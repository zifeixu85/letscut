import { nanoid } from "nanoid";
import { z } from "zod";
import { factsText, factsWords, FactNeed, missingFacts, type BrandFacts, type EffectiveFacts, type ProjectFacts } from "../../core/brand/facts.ts";
import { anchorsFromFacts } from "../../core/brand/anchors.ts";
import type { AnchorRef, FactsRef } from "../../core/storyboard/contract.ts";
import type { Services } from "../services.ts";
import { registerTool } from "../tools.ts";
import { effectiveFacts, factFilesDir, keepFactFile, readGlobalFacts, readProjectFacts, writeGlobalFacts, writeProjectFacts } from "./store.ts";
import { requestPath } from "../base/request-path.ts";

/** The AI's side of 品牌事实: read them, list what is missing, keep what the user says, use the real files. */

const ProjectId = z.string();

/** The facts for a storyboard shot: colours and exact words, and the logo / screenshot files as project assets. */
export async function factsRefFor(services: Services, projectId: string, opts: { files?: boolean } = {}): Promise<FactsRef> {
  const f = await effectiveFacts(services.store, projectId);
  const { colors, words } = factsWords(f);
  const assetIds = opts.files ? await brandAssets(services, projectId, f, [...f.logos, ...f.screenshots].map((x) => x.id)) : [];
  return { colors, words, ...(assetIds.length ? { assetIds: assetIds.map((a) => a.assetId) } : {}) };
}

/**
 * Brand facts as storyboard anchors (core/brand/anchors.ts): logos and product screens with their real files imported
 * as image assets, colours and fonts as one anchor each. `only` = fact ids (and "colors" / "fonts") to make anchors
 * of; all when unset.
 */
export async function brandAnchors(services: Services, projectId: string, only?: readonly string[]): Promise<AnchorRef[]> {
  const f = await effectiveFacts(services.store, projectId);
  const files = [...f.logos, ...f.screenshots].map((x) => x.id).filter((id) => !only || only.includes(id));
  const assets = files.length ? await brandAssets(services, projectId, f, files) : [];
  return anchorsFromFacts(f, new Map(assets.map((a) => [a.id, a.assetId])), only);
}

/** Logo and screenshot facts as image assets of the project (imported once; the kept copy, never a redrawn one). */
export async function brandAssets(services: Services, projectId: string, f: EffectiveFacts, ids: readonly string[]): Promise<Array<{ id: string; assetId: string }>> {
  const files = [...f.logos, ...f.screenshots].filter((x) => ids.includes(x.id));
  const unknown = ids.filter((id) => !files.some((x) => x.id === id));
  if (unknown.length) throw new Error(`没有这些品牌事实：${unknown.join("、")}（先用 read_brand_facts 看有哪些）`);
  const project = await services.store.get(projectId);
  const missing = files.filter((x) => !project.assets.some((a) => a.path === x.file));
  if (missing.length) await services.importMedia(projectId, missing.map((x) => x.file), { role: "image", transcribe: false, keepCanvas: true, tags: ["brand"], author: "system" });
  const now = await services.store.get(projectId);
  return files.flatMap((x) => {
    const a = now.assets.find((y) => y.path === x.file);
    return a ? [{ id: x.id, assetId: a.id }] : [];
  });
}

registerTool({
  name: "read_brand_facts",
  title: "读品牌事实",
  description: "The brand facts for this project (global ones plus this project's changes): logo files, brand colours (hex), fonts, how names, titles and products are written (and wrong spellings), product screenshots, and the reference video's rule card if one is chosen. These are facts: use them exactly, never invent a logo, colour, name, title, number or product screen. Read them before writing titles, captions, graphics or a storyboard. Returns text (a summary to follow), the lists, and missing (basics not provided yet).",
  input: z.object({ projectId: ProjectId }),
  handler: async (ctx, i) => {
    const f = await effectiveFacts(ctx.services.store, i.projectId);
    return {
      text: factsText(f),
      brand: f.brand,
      colors: f.colors.map(({ id, name, hex, role, use, from }) => ({ id, name, hex, role, use, from })),
      fonts: f.fonts.map(({ id, role, family, weight, from }) => ({ id, role, family, weight, from })),
      logos: f.logos.map(({ id, on, note, from }) => ({ id, on, note, from })),
      names: f.names.map(({ id, text, kind, title, wrong, from }) => ({ id, text, kind, title, wrong, from })),
      screenshots: f.screenshots.map(({ id, what, from }) => ({ id, what, from })),
      ruleCard: f.ruleCard,
      missing: missingFacts(f),
    };
  },
});

registerTool({
  name: "list_missing_facts",
  title: "列出缺的事实",
  description: "Before making titles, graphics or a storyboard: say what the video will show (a logo on a dark/light background, brand colours, fonts, the people it names as the script refers to them, products, product screens) and get back the facts that are not provided. Ask the user for every missing one (offer_choices or plain text) BEFORE making those parts: never draw a stand-in logo or screen, never make up a name, title or number. If the user says it is not needed, leave that thing out of the video instead.",
  input: z.object({ projectId: ProjectId, need: FactNeed }),
  handler: async (ctx, i) => {
    const missing = missingFacts(await effectiveFacts(ctx.services.store, i.projectId), i.need);
    return {
      missing,
      next: missing.length
        ? "先把这些问用户要（一次问完），拿到后用 remember_brand_fact 记下；用户说不用，就让那几镜不出现它。不要画替身、不要编名字。"
        : "需要的事实都有了：照 read_brand_facts 的内容原样使用。",
    };
  },
});

const Fact = z.discriminatedUnion("type", [
  z.object({ type: z.literal("brand"), name: z.string().min(1).max(40) }),
  z.object({ type: z.literal("color"), name: z.string().min(1).max(20), hex: z.string(), role: z.enum(["main", "accent", "background", "caption", "text", "other"]).default("other"), use: z.string().max(40).default("") }),
  z.object({ type: z.literal("name"), text: z.string().min(1).max(60), kind: z.enum(["person", "product", "org", "number", "term"]), title: z.string().max(40).optional(), wrong: z.array(z.string().min(1).max(60)).max(20).default([]) }),
  z.object({ type: z.literal("font"), role: z.enum(["title", "body", "other"]), family: z.string().min(1).max(60), weight: z.number().int().min(100).max(900).optional() }),
  z.object({ type: z.literal("logo"), path: requestPath(z.string().min(1)), on: z.enum(["dark", "light", "any"]).default("any"), note: z.string().max(60).default("") }),
  z.object({ type: z.literal("screenshot"), path: requestPath(z.string().min(1)), what: z.string().min(1).max(60) }),
]);
type Fact = z.infer<typeof Fact>;

/** Add one fact to a set of facts (a name or colour with the same text replaces the old one). */
async function withFact<T extends BrandFacts>(facts: T, fact: Fact, filesDir: string): Promise<T> {
  const id = `f_${nanoid(8)}`;
  switch (fact.type) {
    case "brand": return { ...facts, brand: fact.name };
    case "color": return { ...facts, colors: [...facts.colors.filter((c) => c.name !== fact.name), { id, name: fact.name, hex: fact.hex, role: fact.role, use: fact.use }] } as T;
    case "name": return { ...facts, names: [...facts.names.filter((n) => n.text !== fact.text), { id, text: fact.text, kind: fact.kind, title: fact.title, wrong: fact.wrong }] };
    case "font": return { ...facts, fonts: [...facts.fonts.filter((x) => x.role !== fact.role), { id, role: fact.role, family: fact.family, weight: fact.weight }] };
    case "logo": return { ...facts, logos: [...facts.logos, { id, file: await keepFactFile(fact.path, filesDir, "image"), on: fact.on, note: fact.note }] };
    case "screenshot": return { ...facts, screenshots: [...facts.screenshots, { id, file: await keepFactFile(fact.path, filesDir, "image"), what: fact.what }] };
  }
}

registerTool({
  name: "remember_brand_fact",
  title: "记下品牌事实",
  description: "Keep a brand fact THE USER gave (a colour value, how a name/title/product is written, a font, a logo or screenshot file path, the brand name). `said` = the user's own words it comes from; never store something you guessed or looked up. scope project = only this video (default), global = all projects (only when the user says it is their brand's).",
  input: z.object({ projectId: ProjectId, scope: z.enum(["project", "global"]).default("project"), said: z.string().min(2).max(400).describe("用户的原话"), fact: Fact }),
  handler: async (ctx, i) => {
    const store = ctx.services.store;
    if (i.scope === "global") {
      const next = await withFact(await readGlobalFacts(), i.fact, factFilesDir(store));
      await writeGlobalFacts(next);
    } else {
      const next = await withFact<ProjectFacts>(await readProjectFacts(store, i.projectId), i.fact, factFilesDir(store, i.projectId));
      await writeProjectFacts(store, i.projectId, next);
    }
    return { saved: i.fact.type, scope: i.scope, text: factsText(await effectiveFacts(store, i.projectId)) };
  },
});

registerTool({
  name: "use_brand_files",
  title: "用品牌文件",
  description: "Put the real logo or product screenshot files (ids from read_brand_facts) into the project as image assets and return their asset ids, to place with the usual tools. Use these files as they are: no redrawing, recolouring or AI-generated stand-ins.",
  input: z.object({ projectId: ProjectId, ids: z.array(z.string()).min(1).max(20) }),
  mutates: true,
  handler: async (ctx, i) => ({ assets: await brandAssets(ctx.services, i.projectId, await effectiveFacts(ctx.services.store, i.projectId), i.ids) }),
});
