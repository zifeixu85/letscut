import { z } from "zod";
import { US, clipEnd } from "../../core/model.ts";
import { TRACKS, chaptersOf, scenesOf } from "../../core/fieldnotes/sync.ts";
import { FIELDNOTES_ENGINE } from "../../core/edition/index.ts";
import { FIELDNOTES_TEMPLATES } from "../../core/fieldnotes/templates.ts";
import { TOOL_WAIT_MS } from "../services.ts";
import { editorUrl, registerTool } from "../tools.ts";
import { importEngineFolder } from "./importer.ts";
import { importComposition } from "../composition/import.ts";
import { registerFieldnotes } from "./register.ts";
import { addScene, editGraphic, exportJob, syncProject } from "./service.ts";
import { requestPath } from "../base/request-path.ts";

/** Agent tools for 「现场手记」 projects. Times are seconds for agents, integer µs inside. */

const ProjectId = z.string().describe("项目 id，如 prj_xxx");
const sec = (us: number) => Math.round(us / 1000) / 1000;
/** params the timeline fills in (shown to the agent only as context) */
const DERIVED = new Set(["cam", "chapters", "total", "parts", "phase"]);

registerTool({
  name: "import_fieldnotes_storyboard",
  title: "导入横版分镜",
  description: `Import a video made with the ${FIELDNOTES_ENGINE.folder.name} 16:9 engine (a folder with storyboard.mjs, timeline.json and the narration clips, e.g. ${FIELDNOTES_ENGINE.folder.example})` + " as a new editable project: one scene graphic per shot (text and data editable with edit_scene_graphic), the narration sentence by sentence, captions, chapters (a hidden text track) and music; the background with voiceprint and the chapter progress bar are generated from the timeline and follow every edit. The folder is only read. Graphics render in the background; export with export_fieldnotes.",
  input: z.object({ folder: requestPath(z.string().min(2)), name: z.string().max(80).optional(), music: z.boolean().default(true).describe("add the series' music bed when it is found") }),
  handler: async (ctx, i) => {
    registerFieldnotes(ctx.services);
    const r = await importEngineFolder(ctx.services, i.folder, { name: i.name, author: ctx.author, music: i.music });
    return { ...r, url: editorUrl(r.projectId, ctx.surface ?? "app") };
  },
});

registerTool({
  name: "list_scene_graphics",
  title: "列出画面",
  description: "The scene graphics of a 「现场手记」 project (clip id, time, layout, editable fields) and its chapters. Use it to find the clip to change before edit_scene_graphic. Fields such as cam / chapters / total / parts / phase are filled in from the timeline and are not listed.",
  input: z.object({ projectId: ProjectId, from: z.number().min(0).optional().describe("only scenes from this second"), to: z.number().min(0).optional() }),
  handler: async (ctx, i) => {
    registerFieldnotes(ctx.services);
    const p = await ctx.services.store.get(i.projectId);
    const scenes = scenesOf(p)
      .filter((h) => (i.from === undefined || clipEnd(h.clip) > i.from * US) && (i.to === undefined || h.clip.start < i.to * US))
      .map((h) => ({
        clipId: h.clip.id, start: sec(h.clip.start), end: sec(clipEnd(h.clip)), layout: h.visual.template,
        name: FIELDNOTES_TEMPLATES.find((t) => t.id === h.visual.template)?.name,
        fields: Object.fromEntries(Object.entries(h.visual.params).filter(([k]) => !DERIVED.has(k))),
      }));
    const chapters = chaptersOf(p).map((c) => ({ ...c, clipId: p.tracks.find((t) => t.id === TRACKS.chapters)?.clips.find((x) => Math.abs(x.start / US - c.start) < 0.002)?.id }));
    return { scenes, chapters, note: "改章节名：改「章节」轨道上那段文字（格式 01｜标题｜副标题）；背景·声纹和章节·进度是自动生成的。" };
  },
});

registerTool({
  name: "edit_scene_graphic",
  title: "改画面文字",
  description: `Change the text or data of a parameterised graphic clip — a 「现场手记」 scene or a chart / packaging card — and re-render it at the same length. \`params\` are merged over the current ones (top-level fields; give a list such as lines or items in full). Text in [[double brackets]] is highlighted. With \`layout\` a 现场手记 scene switches to another layout and \`params\` are that layout's fields (${FIELDNOTES_TEMPLATES.filter((t) => t.group === "scene").map((t) => `${t.id.slice(3)} ${t.name.replace(/^现场手记·/, "")}`).join("，")}). The background and progress bar follow automatically. One undoable change.`,
  input: z.object({ projectId: ProjectId, clipId: z.string(), params: z.record(z.string(), z.unknown()), layout: z.string().optional().describe("switch a 现场手记 scene to this layout, e.g. compare") }),
  mutates: true,
  handler: async (ctx, i) => {
    registerFieldnotes(ctx.services);
    const clean = Object.fromEntries(Object.entries(i.params).filter(([k]) => !DERIVED.has(k)));
    return editGraphic(ctx.services, i.projectId, i.clipId, clean, { author: ctx.author, label: i.layout ? "更换画面版式" : "修改画面文字", turnId: ctx.turnId }, i.layout);
  },
});

registerTool({
  name: "add_scene_graphic",
  title: "加一个画面",
  description: "Put a new 「现场手记」 shot (one of the layouts listed in edit_scene_graphic) on the scenes track from `start` for `duration` seconds; that stretch must be free of scenes. A project without the 现场手记 tracks gets them (plus a generated background with voiceprint and a chapter progress bar). Use it to build a 现场手记 video without the 16:9 engine, shot by shot over the narration.",
  input: z.object({ projectId: ProjectId, layout: z.string(), params: z.record(z.string(), z.unknown()), start: z.number().min(0), duration: z.number().min(0.5).max(600) }),
  mutates: true,
  handler: async (ctx, i) => {
    registerFieldnotes(ctx.services);
    return addScene(ctx.services, i.projectId, { layout: i.layout, params: i.params, start: Math.round(i.start * US), duration: Math.round(i.duration * US) }, { author: ctx.author, label: "加一个画面", turnId: ctx.turnId });
  },
});

registerTool({
  name: "sync_fieldnotes_layers",
  title: "更新背景与进度条",
  description: "Bring the generated parts of a 「现场手记」 project up to date with its timeline (background and voiceprint, chapter label and progress bar, table of contents, camera continuity, shots longer than 15 s split into continuing pieces). Runs by itself after every edit; call it after bulk changes or to check.",
  input: z.object({ projectId: ProjectId }),
  mutates: true,
  handler: async (ctx, i) => {
    registerFieldnotes(ctx.services);
    return syncProject(ctx.services, i.projectId, { author: ctx.author, turnId: ctx.turnId });
  },
});

registerTool({
  name: "import_composition",
  title: "导入代码合成",
  description: `Import a video whose picture was made by code outside the editor (now: a ${FIELDNOTES_ENGINE.folder.name} 16:9 engine folder with player/ and timeline.json, e.g. ${FIELDNOTES_ENGINE.folder.example})` + " as a project: the picture is one code composition clip (source and data readable and editable, previewed live), the narration a clip per sentence with its text, captions a track of their own (hidden: the composition draws them) and the music bed. `seconds` keeps only the start of the video. Export with export_parallel.",
  input: z.object({ folder: requestPath(z.string().min(2)), seconds: z.number().min(1).optional(), name: z.string().max(80).optional(), music: z.boolean().default(true) }),
  handler: async (ctx, i) => {
    registerFieldnotes(ctx.services);
    const r = await importComposition(ctx.services, i.folder, { name: i.name, seconds: i.seconds, author: ctx.author, music: i.music });
    return { ...r, url: editorUrl(r.projectId, ctx.surface ?? "app") };
  },
});

const exportTool = (name: string, title: string) => registerTool({
  name,
  title,
  description: "Export a project to MP4 (final = full size, preview = half size) the fast way for long, graphics-heavy videos: code compositions and generated graphics are rendered in pieces by several processes at once and cached, tracks of many short clips are joined into one file each, then the usual mix and delivery QA run. Use it for 「现场手记」 and code-composition projects. Waits up to 25 min per call; a longer export returns status \"running\" with the job id — continue with wait_job.",
  input: z.object({ projectId: ProjectId, quality: z.enum(["preview", "final"]).default("final"), wait: z.boolean().default(true) }),
  handler: async (ctx, i) => {
    registerFieldnotes(ctx.services);
    const job = exportJob(ctx.services, i.projectId, i.quality);
    return ctx.services.jobs.settle(job.id, i.wait ? TOOL_WAIT_MS : 0);
  },
});
exportTool("export_parallel", "分段并行导出");

exportTool("export_fieldnotes", "导出现场手记视频");
