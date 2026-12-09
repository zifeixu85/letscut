import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { templateById } from "../core/captions.ts";
import { Project, projectDuration } from "../core/model.ts";
import { CANVAS_PRESETS, canvasForFootage, trimToRange } from "../core/project.ts";
import { SCENES, recommendScenes, sceneBrief, sceneById, type Scene } from "../core/scenes.ts";
import { MUSIC_STYLES, SFX_TYPES, VISUAL_STYLES } from "../core/styles.ts";
import { BASE_URL, EXPORTS_DIR } from "./config.ts";
import { modelOffer, PACKS, type ModelOffer } from "./enhance/packs.ts";
import { probe } from "./media.ts";
import { run } from "./process.ts";
import { renderProject } from "./render.ts";
import { readProjectMeta, TOOL_WAIT_MS, type Job, type Services } from "./services.ts";
import type { ProjectStore } from "./store.ts";
import { editorUrl, registerTool } from "./tools.ts";
import { writeAtomic } from "./base/json-file.ts";

/**
 * The editor's guided AI flow: scene styles, the canvas, a plan the user confirms, and a few-second sample
 * clip the user approves before the full job. Plan and sample cards are attached to the chat reply that is
 * being written (like offer_choices); a host app (Codex plugin) gets plain results instead.
 */

export interface ChatPlan { title: string; summary?: string; items: Array<{ label: string; value: string }>; next: "sample" | "full" }
export interface ChatSample {
  status: "rendering" | "ready" | "error";
  jobId?: string;
  /** timeline range of the original project, seconds */
  start: number;
  seconds: number;
  note?: string;
  url?: string;
  poster?: string;
  width?: number;
  height?: number;
  sampleProjectId?: string;
  error?: string;
}

/** The conversation moved to another project (a derived version): "out" on the source reply, "in" on the divider. */
export interface ChatHandoff { direction: "out" | "in"; projectId: string; name: string; reason?: string }

/** What the flow needs from the chat hub (src/server/agent.ts). */
export interface FlowHub {
  /** `turnId` finds the conversation that asked, even when the card is about another project (e.g. a new 竖屏版) */
  attach(projectId: string, patch: { plan?: ChatPlan; sample?: ChatSample; download?: ModelOffer }, turnId?: string): boolean;
  /** move the running conversation to `to` when this turn ends; false when no in-app turn is running */
  handOff(projectId: string, to: { id: string; name: string }, reason?: string, turnId?: string): boolean;
}

let hub: FlowHub | null = null;
export function connectHub(h: FlowHub): void { hub = h; }

export const SAMPLE_PREFIX = "样片｜";
const SAMPLE_TAG = "aicut:sample-of=";
const KEEP_SAMPLES = 3;
const ProjectId = z.string().describe("项目 id，如 prj_xxx");

const styleNames = (s: Scene) => ({
  caption: templateById(s.caption).name,
  visual: VISUAL_STYLES.find((v) => v.id === s.visual)?.name,
  music: MUSIC_STYLES.find((m) => m.id === s.music)?.name,
  sfx: s.sfx.map((id) => SFX_TYPES.find((x) => x.id === id)?.name ?? id),
});

/** The project's scene and its brief for the agent (empty when the project has none). */
export async function projectScene(store: ProjectStore, projectId: string): Promise<{ scene?: Scene; brief: string }> {
  const scene = sceneById((await readProjectMeta(store, projectId).catch(() => null))?.scene);
  return scene ? { scene, brief: `当前项目的场景风格（照着它拍、剪、包装；用户另有要求时以用户为准）：\n${sceneBrief(scene, styleNames(scene))}` } : { brief: "" };
}

/** Render a few seconds of the project at preview quality, as a separate sample project (the original is untouched). */
export async function makeSample(services: Services, projectId: string, startUs: number, lengthUs: number, report: (p: number, m?: string) => void) {
  const src = await services.store.get(projectId);
  const total = projectDuration(src);
  if (total <= 0) throw new Error("时间线是空的，先放上素材再出样片");
  const start = Math.max(0, Math.min(startUs, Math.max(0, total - 1_000_000)));
  const end = Math.min(total, start + lengthUs);
  const at = new Date().toISOString();
  const id = `prj_${nanoid(10)}`;
  const trimmed = trimToRange(src, start, end);
  const sample = Project.parse({
    ...trimmed, id, name: `${SAMPLE_PREFIX}${src.name}`, createdAt: at, updatedAt: at, version: 0,
    memory: [...src.memory.filter((m) => !m.startsWith(SAMPLE_TAG)), `${SAMPLE_TAG}${src.id}`],
  });
  const dir = services.store.projectDir(id);
  await mkdir(dir, { recursive: true });
  await writeAtomic(join(dir, "project.json"), JSON.stringify(sample, null, 1));
  await rememberSample(services, projectId, id);
  report(0.04, "正在准备样片");
  const out = join(dir, "sample.mp4");
  await renderProject(sample, { quality: "preview", output: out, onProgress: (x) => report(0.04 + x * 0.92, "正在合成样片") });
  const asset = { ...(await probe(out, "footage")), name: "样片.mp4" };
  await services.store.edit(id, [{ type: "addAssets", assets: [asset] }], { author: "system", label: "样片" });
  return {
    sampleProjectId: id, path: out, url: `/media/${id}/${asset.id}`, poster: `/media/${id}/${asset.id}/poster.jpg`,
    start: Math.round(start / 1e4) / 100, seconds: Math.round((end - start) / 1e4) / 100, width: src.settings.width, height: src.settings.height,
  };
}

/** Each project keeps its newest few samples; older sample projects are removed (they are generated data). */
async function rememberSample(services: Services, projectId: string, sampleId: string): Promise<void> {
  const file = join(services.store.projectDir(projectId), "samples.json");
  let list: string[] = [];
  try { list = JSON.parse(await readFile(file, "utf8")) as string[]; } catch { /* first sample */ }
  const next = [sampleId, ...list.filter((x) => x !== sampleId)];
  for (const old of next.slice(KEEP_SAMPLES)) {
    await services.store.remove(old).catch(() => {});
    await rm(join(EXPORTS_DIR, old), { recursive: true, force: true }).catch(() => {});
  }
  await writeAtomic(file, JSON.stringify(next.slice(0, KEEP_SAMPLES)));
}

/** Find dropped files on this Mac by name, size and modification time (the browser cannot reveal paths). */
export async function locateFiles(files: Array<{ name: string; size: number; modified?: number }>): Promise<Array<string | null>> {
  const matches = async (path: string, f: { size: number; modified?: number }) => {
    try {
      const st = await stat(path);
      return st.isFile() && st.size === f.size && (!f.modified || Math.abs(st.mtimeMs - f.modified) < 2500);
    } catch { return false; }
  };
  return Promise.all(files.map(async (f) => {
    const name = basename(f.name);
    if (!name || name.startsWith(".")) return null;
    const spotlight = await run("mdfind", ["-name", name], { check: false, signal: AbortSignal.timeout(6000) }).catch(() => null);
    const hits = (spotlight?.stdout ?? "").split("\n").filter((p) => p && basename(p) === name);
    for (const p of hits) if (await matches(p, f)) return p;
    // Spotlight may skip some folders: look in the usual places
    for (const root of ["Downloads", "Desktop", "Movies", "Documents", "Pictures", "Music"].map((d) => join(homedir(), d))) {
      if (!existsSync(root)) continue;
      const found = await run("find", [root, "-maxdepth", "4", "-type", "f", "-name", name], { check: false, signal: AbortSignal.timeout(6000) }).catch(() => null);
      for (const p of (found?.stdout ?? "").split("\n").filter(Boolean)) if (await matches(p, f)) return p;
    }
    return null;
  }));
}

registerTool({
  name: "list_scenes",
  title: "场景风格库",
  description: "List the scene styles (explainer, app promo, interview, vlog, anime look…). Each scene decides how to shoot, edit and package a video and comes with a caption template, visual style and music. Use it to recommend 2–4 scenes with offer_choices when the user has not chosen one.",
  input: z.object({}),
  handler: async () => SCENES.map((s) => ({ id: s.id, name: s.name, group: s.group, pitch: s.pitch, when: s.when, aspect: s.aspect })),
});

registerTool({
  name: "get_scene",
  title: "读取场景风格",
  description: "The project's scene style with full shooting / editing / packaging guidance (null when none), its canvas mode, caption emphasis mode, and up to three scenes that fit the footage and transcript.",
  input: z.object({ projectId: ProjectId }),
  handler: async (ctx, i) => {
    const meta = await ctx.services.meta(i.projectId);
    const p = await ctx.services.store.get(i.projectId);
    const scene = sceneById(meta.scene);
    return {
      scene: scene ? { ...scene, brief: sceneBrief(scene, styleNames(scene)) } : null,
      canvas: { width: p.settings.width, height: p.settings.height, mode: meta.canvas ?? (p.settings.width === 1920 && p.settings.height === 1080 ? "footage" : "manual") },
      emphasis: meta.emphasis,
      recommended: recommendScenes(p).map((r) => ({ ...r, name: sceneById(r.id)?.name })),
    };
  },
});

registerTool({
  name: "offer_model_download",
  title: "询问下载模型",
  description: `Ask the user before a model is downloaded: a card in the chat says what it is, its size and what it is for, and only the user's click in the window starts it. Models that can be downloaded: ${PACKS.map((p) => `${p.id}（${p.name}）`).join("、")}. why says in a few words what this download is for here. After it, stop and wait: the user's answer comes as the next message.`,
  input: z.object({ projectId: ProjectId, packId: z.string(), why: z.string().min(1).max(40) }),
  handler: async (ctx, i) => {
    if (!PACKS.some((p) => p.id === i.packId)) throw new Error(`「${i.packId}」不在可下载的模型列表里，不能下载。先用内置工具；做不到就告诉用户需要什么、多大、做什么用，等用户决定`);
    const download = await modelOffer(i.packId, i.why);
    if (!download) return { installed: true };
    const shown = hub?.attach(i.projectId, { download }, ctx.turnId) ?? false;
    return shown
      ? { shown: true, next: "卡片已经给用户看了。这一轮到这里结束，等用户的回复，不要自己去下载" }
      : { shown: false, next: "这里没有对话卡片：请用户到「设置 › 本机能力 › 可下载的模型」里下载" };
  },
});

registerTool({
  name: "set_scene",
  title: "设置场景风格",
  description: "Remember the project's scene style (scene id from list_scenes, or \"none\"). apply=true also switches captions to the scene's caption template. Returns the scene brief to follow.",
  input: z.object({ projectId: ProjectId, scene: z.string(), apply: z.boolean().default(false) }),
  mutates: true,
  handler: async (ctx, i) => {
    const scene = i.scene === "none" ? undefined : sceneById(i.scene);
    if (i.scene !== "none" && !scene) throw new Error(`没有这个场景风格：${i.scene}`);
    await ctx.services.setMeta(i.projectId, { scene: scene?.id });
    if (scene && i.apply) await ctx.services.store.edit(i.projectId, [{ type: "setCaptionTemplate", id: scene.caption }], { author: ctx.author, label: `风格「${scene.name}」：字幕${templateById(scene.caption).name}`, turnId: ctx.turnId });
    return scene ? { scene: scene.id, name: scene.name, brief: sceneBrief(scene, styleNames(scene)) } : { scene: null };
  },
});

const ASPECTS = ["9:16", "16:9", "1:1", "4:5", "4:3", "footage"] as const;

registerTool({
  name: "set_canvas",
  title: "画布比例",
  description: "Change the canvas: 9:16, 16:9, 1:1, 4:5, 4:3, or footage (follow the first footage's shape). Content is fitted, not cropped. The canvas can change at any time.",
  input: z.object({ projectId: ProjectId, aspect: z.enum(ASPECTS) }),
  mutates: true,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    let size: { width: number; height: number };
    let label: string;
    if (i.aspect === "footage") {
      const first = p.assets.find((a) => a.role === "footage" && (a.kind === "video" || a.kind === "image") && a.width && a.height);
      size = first ? canvasForFootage(first.width!, first.height!) : { width: p.settings.width, height: p.settings.height };
      label = "画布跟随素材";
    } else {
      const preset = CANVAS_PRESETS.find((x) => x.id === i.aspect)!;
      size = { width: preset.width, height: preset.height };
      label = `画布改为${preset.name}`;
    }
    await ctx.services.setMeta(i.projectId, { canvas: i.aspect === "footage" ? "footage" : "manual" });
    if (size.width !== p.settings.width || size.height !== p.settings.height) {
      await ctx.services.store.edit(i.projectId, [{ type: "updateSettings", patch: size }], { author: ctx.author, label, turnId: ctx.turnId });
    }
    return { width: size.width, height: size.height };
  },
});

registerTool({
  name: "confirm_plan",
  title: "确认方案",
  description: "Before a big change (packaging a whole video, a new style, a full edit from scratch), show the plan as a summary card the user confirms: a title, 2–8 short items (label + value, e.g. 字幕: 荧光笔重点), and next = sample (a few-second sample comes next) or full. Then END YOUR TURN and wait: the user answers 「确认方案」 or asks for changes. If it returns shown=false, list the plan in plain text instead.",
  input: z.object({
    projectId: ProjectId,
    title: z.string().min(1).max(40),
    summary: z.string().max(140).optional(),
    items: z.array(z.object({ label: z.string().min(1).max(10), value: z.string().min(1).max(90) })).min(2).max(8),
    next: z.enum(["sample", "full"]).default("sample"),
  }),
  handler: async (ctx, i) => {
    const shown = hub?.attach(i.projectId, { plan: { title: i.title, summary: i.summary, items: i.items, next: i.next } }, ctx.turnId) ?? false;
    return { shown, next: shown ? "方案卡已显示，结束这一轮，等用户确认或提出修改。" : "在对话里用列表写出方案，等用户确认。" };
  },
});

registerTool({
  name: "make_sample",
  title: "出样片",
  description: "Render a short sample (3–20 s, default 8 s from `start`) of the current edit at preview quality and show it in the chat with 「样片可以」/「再改改」 buttons. Use it after the user confirmed a plan and you applied it to the opening part, BEFORE doing the full job. Waits until rendered. Then END YOUR TURN and wait for the user's verdict. The original project is not changed.",
  input: z.object({ projectId: ProjectId, start: z.number().min(0).default(0), seconds: z.number().min(3).max(20).default(8), note: z.string().max(80).optional().describe("这段样片看什么，如『开头标题和字幕重点』") }),
  handler: async (ctx, i) => {
    const job = ctx.services.jobs.start(i.projectId, "sample", "出样片", (report) => makeSample(ctx.services, i.projectId, Math.round(i.start * 1e6), Math.round(i.seconds * 1e6), report));
    const base: ChatSample = { status: "rendering", jobId: job.id, start: i.start, seconds: i.seconds, note: i.note };
    const shown = hub?.attach(i.projectId, { sample: base }, ctx.turnId) ?? false;
    const finish = (d: Job) => {
      if (d.status === "error") { hub?.attach(i.projectId, { sample: { ...base, status: "error", error: d.message } }, ctx.turnId); return null; }
      const r = d.result as Awaited<ReturnType<typeof makeSample>>;
      hub?.attach(i.projectId, { sample: { ...base, status: "ready", url: r.url, poster: r.poster, start: r.start, seconds: r.seconds, width: r.width, height: r.height, sampleProjectId: r.sampleProjectId } }, ctx.turnId);
      return r;
    };
    const done = await ctx.services.jobs.settle(job.id, TOOL_WAIT_MS);
    if (done.status === "running") {
      // the card in the chat still updates when the render finishes
      void ctx.services.jobs.wait(job.id, 6 * 3600_000).then(finish).catch(() => {});
      return done;
    }
    const r = finish(done);
    if (!r) throw new Error(`样片没有做出来：${done.message ?? "未知错误"}`);
    return { shown, start: r.start, seconds: r.seconds, path: r.path, url: `${BASE_URL}${r.url}`, next: shown ? "样片已显示在对话里，结束这一轮，等用户说「样片可以」再做完整版。" : "把样片地址给用户看，等用户确认后再做完整版。" };
  },
});

registerTool({
  name: "set_caption_emphasis",
  title: "字幕重点",
  description: "Caption key-point emphasis is ON by default (numbers, quotes, key terms are highlighted per template). mode=off removes every emphasis and stops adding it; mode=auto marks every line again (ai=true lets the local AI pick them in the background). For per-line control use set_caption_keywords.",
  input: z.object({ projectId: ProjectId, mode: z.enum(["auto", "off"]), ai: z.boolean().default(false) }),
  mutates: true,
  handler: async (ctx, i) => {
    const r = await ctx.services.setEmphasis(i.projectId, i.mode, { author: ctx.author, turnId: ctx.turnId });
    if (i.mode === "auto" && i.ai) {
      const { pickKeywordsJob } = await import("./captions-ai.ts");
      pickKeywordsJob(ctx.services, i.projectId);
    }
    return r;
  },
});

registerTool({
  name: "locate_files",
  title: "定位拖入的文件",
  description: "Editor helper: find files dropped into the browser on this Mac by name, size (bytes) and modified time (ms). Returns absolute paths (null when not found).",
  input: z.object({ files: z.array(z.object({ name: z.string().min(1).max(255), size: z.number().int().nonnegative(), modified: z.number().optional() })).min(1).max(50) }),
  handler: async (_ctx, i) => ({ paths: await locateFiles(i.files) }),
});

registerTool({
  name: "switch_project",
  title: "转到新项目继续",
  description: "Continue this conversation in another project — typically a version you just made from this one (竖屏版, 方形版, 英文版, 精简版…). When this turn ends, the chat and your session move there (same context), the editor opens that project in a new window, and this project keeps a note pointing to it. Call it once, as the last step, then tell the user in one sentence that the conversation continues in the new project. Later edits then go to the new project (its id comes with the next message).",
  input: z.object({ projectId: ProjectId.describe("当前对话所在的项目 id"), to: z.string().describe("要转过去的项目 id"), reason: z.string().max(60).optional().describe("一句话说明，如『竖屏版已单独新建』") }),
  handler: async (ctx, i) => {
    if (i.to === i.projectId) throw new Error("已经在这个项目里了");
    const target = await ctx.services.store.get(i.to);
    const shown = hub?.handOff(i.projectId, { id: target.id, name: target.name }, i.reason, ctx.turnId) ?? false;
    const url = editorUrl(target.id, ctx.surface ?? "host");
    return shown
      ? { moved: true, name: target.name, next: "这一轮结束后，对话会转到新项目并在新窗口打开；之后的修改都在新项目里做。" }
      : { moved: false, editorUrl: url, next: "当前不在剪辑台的对话里：把新项目的地址给用户，请用户在那里继续。" };
  },
});
