import { readFile } from "node:fs/promises";
import { nanoid } from "nanoid";
import { z } from "zod";
import { MOTION_LIBS } from "../../core/motion/libs.ts";
import { BANNED_EVERYWHERE, MOTION_RULES, StyleSpec } from "../../core/motion/style.ts";
import { MOTION_TEMPLATES } from "../../core/motion/templates/index.ts";
import { MOTION_THEMES } from "../../core/motion/themes.ts";
import type { ShotSpec } from "../../core/storyboard/contract.ts";
import { TOOL_WAIT_MS } from "../services.ts";
import { registerTool } from "../tools.ts";
import { renderCodeShot, shotReviewOf, type CodePlan } from "./shot.ts";

/**
 * 剪辑台左侧 AI 对话里的代码动画工具：做一镜、看小样，以及（可选的）模板和库的目录。挂载：src/server/index.ts 里
 * import "./motion/tools.ts"。
 */

registerTool({
  name: "list_motion_templates",
  title: "代码动画的库和可选模板",
  description: "List the motion libraries (and how each is pinned to the frame time), the rules every code-animation page follows, and the optional starting-point templates. Templates are NOT the default: make_code_shot writes each shot freely for its own topic and style.",
  input: z.object({}),
  handler: async () => ({
    libs: MOTION_LIBS.map((l) => ({ id: l.id, name: l.name, version: l.version, license: l.license, seek: l.seek })),
    motionRules: MOTION_RULES,
    banned: BANNED_EVERYWHERE,
    optionalTemplates: MOTION_TEMPLATES.map((t) => ({ id: t.id, name: t.name, kind: t.kind, hint: t.hint, example: t.example })),
    fallbackThemes: MOTION_THEMES.map((t) => ({ id: t.id, name: t.name, hint: t.hint })),
  }),
});

const Beat = z.object({ at: z.number().nonnegative(), words: z.string(), mustSee: z.string().optional() });
const MustRead = z.object({ text: z.string(), from: z.number().nonnegative(), to: z.number().nonnegative(), visual: z.boolean().optional() });

registerTool({
  name: "make_code_shot",
  title: "做一镜代码动画",
  description: `Make one full-frame knowledge-explainer shot with code animation, rendered frame by frame to an MP4 asset. By default the AI writes the page freely for this topic (no template): pinned to the narration's timing, then checked by script (reproducible frames, text on screen long enough to read, no picture frozen over 3 s, nothing cut off / too small / under the platform buttons) and by a separate reviewer AI that never saw how the shot was made (≤3 issues per round, at most 5 fixes per kind of issue); what it could not fix comes back as findings.
Give style as numbers when you have them (colors, fonts, sizes, easing — see StyleSpec), otherwise a fallback theme id. Give mustRead: what the viewer must understand and when. Numbers, names and dates on screen must come from the user's material. html / template only to start from an existing page. Give start to also place it on the main video track (seconds).`,
  input: z.object({
    projectId: z.string(),
    picture: z.string().min(2).describe("画面说明：画面上有什么、发生了什么"),
    narration: z.string().default("").describe("这一镜的旁白"),
    seconds: z.number().min(1).max(30),
    beats: z.array(Beat).max(12).optional().describe("说到哪几个字（秒）时画面上发生什么"),
    mustRead: z.array(MustRead).max(4).optional().describe("观众这时必须读懂什么（秒）"),
    style: StyleSpec.optional(),
    theme: z.string().optional().describe("没有风格数字时的兜底风格：night / paper / signal"),
    html: z.string().max(60_000).optional(),
    template: z.string().optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    isOpening: z.boolean().default(false).describe("第一镜：第一帧要能当封面"),
    brandColors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(4).optional(),
    imageAssetIds: z.array(z.string()).max(6).optional().describe("要讲解的项目图片素材"),
    start: z.number().nonnegative().optional(),
    label: z.string().default("代码动画"),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const spec: ShotSpec = {
      projectId: i.projectId, storyboardId: "chat", shotId: nanoid(8), index: 1, method: "code", seconds: i.seconds,
      width: p.settings.width, height: p.settings.height, fps: Math.min(30, p.settings.fps),
      picture: i.picture, narration: i.narration, beats: i.beats, style: i.theme, isOpening: i.isOpening,
      facts: { colors: i.brandColors, assetIds: i.imageAssetIds },
    };
    const plan: CodePlan | undefined = i.html ? { html: i.html } : i.template ? { template: i.template, params: i.params ?? {}, theme: i.theme } : undefined;
    const job = ctx.services.jobs.start(i.projectId, "graphic", `代码动画：${i.label}`, async (report) => {
      const r = await renderCodeShot(ctx.services, spec, undefined, { plan, style: i.style, mustRead: i.mustRead, author: ctx.author, onProgress: (v, m) => report(v, m) });
      if (i.start !== undefined) {
        await ctx.services.store.edit(i.projectId, [{ type: "addClip", trackKind: "video", clip: { assetId: r.assetId, start: Math.round(i.start * 1e6), duration: Math.round(r.seconds * 1e6), label: i.label } }], { author: ctx.author, label: `放上代码动画：${i.label}`, turnId: ctx.turnId });
      }
      return { assetId: r.assetId, sheet: r.review?.sheet, findings: r.review?.findings ?? [] };
    });
    const done = await ctx.services.jobs.settle(job.id, TOOL_WAIT_MS);
    if (done.status === "running") return done;
    if (done.status === "error") throw new Error(done.message ?? "代码动画渲染失败");
    const result = done.result as { assetId: string; sheet?: string; findings: unknown[] };
    const image = result.sheet ? await readFile(result.sheet).catch(() => null) : null;
    return { ok: true, ...result, __images: image ? [{ mimeType: "image/jpeg", data: image.toString("base64") }] : [] };
  },
});

registerTool({
  name: "view_code_shot",
  title: "看代码动画小样",
  description: "Show the contact sheet of a code-animation shot, the problems its checks could not fix, and how it was made (the page and its style numbers).",
  input: z.object({ projectId: z.string(), assetId: z.string() }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const a = p.assets.find((x) => x.id === i.assetId);
    if (!a) throw new Error(`项目里没有这个素材：${i.assetId}`);
    const r = await shotReviewOf(a);
    if (!r) throw new Error("这个素材不是代码动画做的，或者自查结果已被清掉");
    const image = await readFile(r.sheet).catch(() => null);
    return { findings: r.findings, style: r.plan?.style, __images: image ? [{ mimeType: "image/jpeg", data: image.toString("base64") }] : [] };
  },
});
