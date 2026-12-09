import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { z } from "zod";
import { readSettings, TOOL_WAIT_MS } from "../../services.ts";
import { registerTool } from "../../tools.ts";
import { importOverlay } from "../overlay.ts";
import { renderBlender, type BlenderJob } from "./index.ts";

/** render_3d: a 3D piece rendered by the user's Blender, placed full frame on the overlay track. */

const HEX = /^#[0-9a-fA-F]{6}$/;

registerTool({
  name: "render_3d",
  title: "Blender 渲染 3D",
  description: `Render a 3D piece with the user's own Blender (installed by the user; runs headless in a sandbox: no network, no other programs, writes only its job folder; a model or font file given by path is copied in) into a transparent clip, placed full frame on the overlay track at \`start\` (seconds) — one undoable change. Use this instead of running Blender from your own shell (Blender's GPU start crashes in your sandbox). Slower than create_motion_graphic (about 0.3 s per 1080p frame plus a few seconds to start), better for real 3D: bevelled materials, lights, imported models.
Templates:
- text3d: extruded 3D text that swings gently, with enter/exit. params: text (≤40 chars, Chinese fine), color (#RRGGBB), metallic 0–1, roughness 0–1, depth, bevel, swing (degrees), font (path to a .ttf/.otf/.ttc; default Hiragino Sans GB).
- turntable: a model file turning round. params: model (absolute path to .glb/.gltf/.obj/.fbx/.usdz — e.g. a generated or downloaded model), turns (default 1).
- script: your own bpy program (only when the user's AI access is 开放). It runs after the scene is reset; build the scene and animation in it; the frame range, size, fps, transparent film and PNG output are set for you afterwards. Globals: bpy, job, W, H, FPS, FRAMES, OUT.
Simple 3D (spinning logos, geometric shapes) is quicker with create_motion_graphic's three.js.`,
  input: z.object({
    projectId: z.string(),
    template: z.enum(["text3d", "turntable", "script"]),
    start: z.number().nonnegative(),
    duration: z.number().min(0.5).max(20).default(4),
    label: z.string().max(60).default("3D"),
    text: z.string().max(40).optional(),
    color: z.string().regex(HEX).optional(),
    metallic: z.number().min(0).max(1).optional(),
    roughness: z.number().min(0).max(1).optional(),
    depth: z.number().min(0).max(2).optional(),
    bevel: z.number().min(0).max(0.5).optional(),
    swing: z.number().min(0).max(90).optional(),
    font: z.string().max(4096).optional(),
    model: z.string().max(4096).optional(),
    turns: z.number().min(0).max(10).optional(),
    script: z.string().max(60_000).optional(),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    if (i.template === "script") {
      if ((await readSettings()).aiAccess !== "open") throw new Error("AI 权限是「受限」：只能用模板（text3d、turntable），不能运行自己写的 Blender 脚本");
      if (!i.script) throw new Error("template 为 script 时要给 script（bpy 程序）");
    }
    if (i.template === "text3d" && !i.text) throw new Error("text3d 要给 text");
    if (i.template === "turntable" && !(i.model && existsSync(i.model))) throw new Error("turntable 要给 model：模型文件的完整路径（.glb/.gltf/.obj/.fbx/.usdz）");
    if (i.font && !existsSync(i.font)) throw new Error(`找不到字体文件：${i.font}`);
    const p = await ctx.services.store.get(i.projectId);
    const scale = Math.min(1, 1920 / Math.max(p.settings.width, p.settings.height));
    const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
    const params = Object.fromEntries(Object.entries({ text: i.text, color: i.color, metallic: i.metallic, roughness: i.roughness, depth: i.depth, bevel: i.bevel, swing: i.swing, font: i.font, model: i.model, turns: i.turns }).filter(([, v]) => v !== undefined));
    const job: BlenderJob = { template: i.template, params, script: i.script, width: even(p.settings.width), height: even(p.settings.height), fps: Math.min(30, Math.round(p.settings.fps || 30)), duration: i.duration };
    const work = ctx.services.jobs.start(i.projectId, "graphic", `Blender 渲染：${i.label}`, async (report) => {
      const r = await renderBlender(job, report);
      try {
        report(0.92, "放上时间线");
        return await importOverlay(ctx.services, i.projectId, r.frames, { start: i.start, label: i.label, fps: job.fps, author: ctx.author, turnId: ctx.turnId });
      } finally {
        await rm(r.dir, { recursive: true, force: true });
      }
    });
    const done = await ctx.services.jobs.settle(work.id, TOOL_WAIT_MS);
    if (done.status === "error") throw new Error(done.message ?? "Blender 渲染失败");
    return done.status === "running" ? done : { ok: true, ...(done.result as object) };
  },
});
