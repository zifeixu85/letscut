import { createReadStream, existsSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { FORMATS } from "../../core/visuals/formats.ts";
import { PLACEMENTS } from "../../core/visuals/html.ts";
import { numberMoments, structureMarkers } from "../../core/visuals/numbers.ts";
import { TEMPLATES } from "../../core/visuals/templates.ts";
import { THEMES } from "../../core/visuals/themes.ts";
import { timelineSentences } from "../../core/visuals/transcript.ts";
import { VISUAL_STYLES } from "../../core/styles.ts";
import { EXPORTS_DIR } from "../config.ts";
import { poster } from "../media.ts";
import type { Services } from "../services.ts";
import { windowOnly } from "../window-gate.ts";
import { AvatarInput, FootageInput, MaskInput, WindowInput, addPhotoAvatar, addSpeakerWindow, addVisual, footageAsset, insertFootage, maskOps, type FootageSource } from "./actions.ts";
import { BrollQuery, previewAllowed, probeCached, searchBroll } from "./broll.ts";
import { defineFormatsTask, exportJianyingFormats, renderFormatsJob } from "./exports.ts";
import { publicVisualSettings, readVisualSettings, writeVisualSettings } from "./settings.ts";
import { registerSnapshotRoute } from "./snapshots.ts";
import { detectSubjects, focusOps, mainClipAt, sourceFrame } from "./subject.ts";
import { TalkChoices, TalkRefused, cancelTalkTask, defineTalkTask, openTalkTask, runningTalk, startTalkRun, talkTask } from "./talking-task.ts";
import { TalkInput, talkEstimate } from "./talking.ts";
import { registerThreeRoute } from "./three.ts";
import { refuse } from "../base/http-errors.ts";
import { requestPath } from "../base/request-path.ts";

const MIME: Record<string, string> = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".heic": "image/heic" };

/** Stream a file with Range support (video scrubbing). */
export function streamFile(c: Context, path: string): Response {
  if (!existsSync(path)) return refuse(c, "errors.visualsFileGone", 404);
  const size = statSync(path).size;
  const headers: Record<string, string> = { "content-type": MIME[extname(path).toLowerCase()] ?? "application/octet-stream", "accept-ranges": "bytes", "cache-control": "no-cache" };
  const range = /bytes=(\d*)-(\d*)/.exec(c.req.header("range") ?? "");
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers: { ...headers, "content-length": String(size) } });
}

const Source = z.union([
  z.object({ assetId: z.string() }),
  z.object({ path: requestPath(z.string().min(2)) }),
  z.object({ stock: z.object({ provider: z.enum(["pexels", "pixabay"]), id: z.string(), kind: z.enum(["video", "image"]), title: z.string(), thumb: z.string(), preview: z.string().optional(), download: z.string().url(), width: z.number(), height: z.number(), duration: z.number().optional(), author: z.string(), page: z.string(), license: z.string() }) }),
]);

export function registerVisualRoutes(app: Hono, services: Services): void {
  const { store, jobs } = services;
  // the talking photo and the export of every size are kinds of the task runner: defined before start-up picks up what the last run left
  defineTalkTask(services);
  defineFormatsTask(services);
  registerThreeRoute(app);
  registerSnapshotRoute(app);

  app.get("/api/visuals/catalog", (c) => c.json({
    templates: TEMPLATES.map((t) => ({ id: t.id, name: t.name, hint: t.hint, group: t.group, seconds: t.seconds })),
    styles: VISUAL_STYLES.map((v) => ({ id: v.id, name: v.name, hint: v.hint, accent: THEMES.find((t) => t.id === v.id)?.accent, panel: THEMES.find((t) => t.id === v.id)?.panel, text: THEMES.find((t) => t.id === v.id)?.text })),
    formats: FORMATS, placements: PLACEMENTS,
  }));

  app.get("/api/visuals/projects/:id/moments", async (c) => {
    const p = await store.get(c.req.param("id"));
    const list = timelineSentences(p);
    return c.json({ transcribed: list.length > 0, numbers: numberMoments(list, { maxCount: 20 }), structure: structureMarkers(list) });
  });

  app.post("/api/visuals/projects/:id/visual", async (c) => {
    const body = z.object({ template: z.string(), params: z.record(z.string(), z.unknown()), style: z.string().optional(), start: z.number().int().nonnegative(), seconds: z.number().min(1).max(15).optional(), label: z.string().optional() }).parse(await c.req.json());
    return c.json(await addVisual(services, c.req.param("id"), body, { author: "user" }));
  });

  app.post("/api/visuals/projects/:id/footage", async (c) => {
    const body = z.object({ source: Source, footage: FootageInput }).parse(await c.req.json());
    return c.json(await insertFootage(services, c.req.param("id"), body.source as FootageSource, body.footage, { author: "user" }));
  });

  app.post("/api/visuals/projects/:id/speaker-window", async (c) => {
    const body = WindowInput.extend({ start: z.number().int().nonnegative(), end: z.number().int().positive() }).parse(await c.req.json());
    return c.json(await addSpeakerWindow(services, c.req.param("id"), body, { author: "user" }));
  });

  app.post("/api/visuals/projects/:id/avatar", async (c) => {
    const body = z.object({ source: z.union([z.object({ assetId: z.string() }), z.object({ path: requestPath(z.string().min(2)) })]), avatar: AvatarInput }).parse(await c.req.json());
    return c.json(await addPhotoAvatar(services, c.req.param("id"), body.source, body.avatar, { author: "user" }));
  });

  /** What a talking-photo run would send and cost, with the models 平台 offers (only the length is sent). */
  app.get("/api/visuals/projects/:id/talking/estimate", async (c) => {
    const q = TalkInput.pick({ model: true, resolution: true }).extend({ scope: z.enum(["first", "all"]).default("first"), start: z.coerce.number().int().nonnegative().optional(), end: z.coerce.number().int().positive().optional() }).parse(c.req.query());
    const { start, end, ...rest } = q;
    return c.json(await talkEstimate(await store.get(c.req.param("id")), { ...rest, ...(start !== undefined && end !== undefined ? { scope: { start, end } } : {}) }));
  });

  /**
   * Make the photo talk with a lip-sync model on the platform (only with the user's consent for this run). It spends
   * credits, so only the app window may start it: the AI's own shell can reach this server too. A project makes one
   * at a time: a second click (another window, a panel that lost track) would pay again, as what is being made is not
   * in the cache until it is finished. The check and the start have nothing in between.
   */
  app.post("/api/visuals/projects/:id/talking", async (c) => {
    const refused = windowOnly(c);
    if (refused) return refused;
    const pid = c.req.param("id");
    const input = TalkInput.parse(await c.req.json());
    const running = runningTalk(jobs, pid);
    if (running) return refuse(c, "errors.visualsTalkRunning", 409, undefined, { code: "talk_running", job: running });
    return c.json(startTalkRun(services, pid, input));
  });

  /** A photo the user picked joins the project, so the panel can show what would be sent before they agree to send it. */
  app.post("/api/visuals/projects/:id/photo", async (c) => {
    const { path } = z.object({ path: requestPath(z.string().min(2)) }).parse(await c.req.json());
    if ((await probeCached(path))?.kind !== "image") return refuse(c, "errors.visualsPhotoOnlyHeic", 400);
    return c.json({ assetId: await footageAsset(services, c.req.param("id"), { path }, { author: "user", label: "导入头像照片" }) });
  });

  /** The project's talking task, on the 「AI 生成」 dock: what waits for the user, or the run going on. */
  const talkView = async (pid: string) => ({ task: await talkTask(services, pid), job: runningTalk(jobs, pid) });
  app.get("/api/visuals/projects/:id/talking/task", async (c) => c.json(await talkView(c.req.param("id"))));
  /** Open it or change a choice. It holds no agreement and starts nothing, so any page may. */
  app.post("/api/visuals/projects/:id/talking/task", async (c) => {
    const pid = c.req.param("id");
    try {
      await openTalkTask(services, pid, TalkChoices.parse(await c.req.json()));
    } catch (e) {
      if (e instanceof TalkRefused) return c.json({ error: e.message }, 400);
      throw e;
    }
    return c.json(await talkView(pid));
  });
  app.delete("/api/visuals/projects/:id/talking/task/:tid", async (c) => {
    if (await cancelTalkTask(services, c.req.param("id"), c.req.param("tid"))) return c.json({ ok: true });
    return refuse(c, "errors.visualsCannotCancel", 409, undefined, { code: "talk_running" });
  });

  app.post("/api/visuals/projects/:id/mask", async (c) => {
    const body = MaskInput.extend({ clipId: z.string() }).parse(await c.req.json());
    const { clipId, ...m } = body;
    const p = await store.get(c.req.param("id"));
    const ops = maskOps(p, clipId, m);
    if (!ops.length) return c.json({ version: p.version });
    const r = await store.edit(p.id, ops, { author: "user", label: m.shape === "none" ? "去掉画面形状" : "画面形状" });
    return c.json({ version: r.project.version });
  });

  app.post("/api/visuals/projects/:id/broll/search", async (c) => {
    const q = BrollQuery.parse(await c.req.json());
    const p = await store.get(c.req.param("id"));
    return c.json(await searchBroll(p, q));
  });

  app.post("/api/visuals/projects/:id/reframe", (c) => {
    const id = c.req.param("id");
    return c.json(jobs.start(id, "recommend", "AI 找画面主体", async (report) => {
      report(0.1, "正在看主画面");
      const p = await store.get(id);
      const r = await detectSubjects(p, undefined, { projectDir: store.projectDir(id), label: "找画面主体" });
      const ops = focusOps(p, r.focus);
      if (ops.length) await store.edit(id, ops, { author: "user", label: "记录画面主体位置" });
      return { clips: ops.length, notes: r.notes };
    }));
  });

  app.post("/api/visuals/projects/:id/render-formats", async (c) => {
    const body = z.object({ formats: z.array(z.string()).optional(), quality: z.enum(["preview", "final"]).default("final") }).parse(await c.req.json().catch(() => ({})));
    return c.json(renderFormatsJob(services, c.req.param("id"), body.formats, body.quality));
  });

  app.post("/api/visuals/projects/:id/jianying-formats", async (c) => {
    const body = z.object({ formats: z.array(z.string()).optional() }).parse(await c.req.json().catch(() => ({})));
    return c.json(await exportJianyingFormats(services, c.req.param("id"), body.formats));
  });

  /** The main picture at a timeline time (seconds), without overlays: backdrop for graphic previews. */
  app.get("/api/visuals/projects/:id/frame", async (c) => {
    const p = await store.get(c.req.param("id"));
    const us = Math.round(Number(c.req.query("t") ?? 0) * 1e6);
    const clip = mainClipAt(p, us) ?? p.tracks.find((t) => t.kind === "video")?.clips[0];
    const a = clip?.assetId ? p.assets.find((x) => x.id === clip.assetId) : undefined;
    if (!clip || !a || a.kind === "audio") return refuse(c, "errors.visualsNoPicture", 404);
    const src = clip.in + Math.max(0, Math.min(us, clip.start + clip.duration - 1) - clip.start) * clip.speed;
    const jpg = await sourceFrame(a, src / 1e6);
    return new Response(new Uint8Array(jpg), { headers: { "content-type": "image/jpeg", "cache-control": "max-age=300" } });
  });

  /** An exported file of this project (MP4 of a size version, a sample) for the built-in player. */
  app.get("/api/visuals/projects/:id/export-file", (c) => {
    const name = basename(c.req.query("name") ?? "");
    if (!/\.mp4$/i.test(name)) return refuse(c, "errors.visualsMp4Only", 400);
    return streamFile(c, join(EXPORTS_DIR, c.req.param("id"), name));
  });

  app.get("/api/visuals/settings", async (c) => c.json(publicVisualSettings(await readVisualSettings())));
  app.put("/api/visuals/settings", async (c) => {
    const body = z.object({ brollFolders: z.array(z.string()).max(30).optional(), pexelsKey: z.string().max(200).optional(), pixabayKey: z.string().max(200).optional() }).parse(await c.req.json());
    // an empty key string clears it
    const patch = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, v === "" ? undefined : v]));
    return c.json(publicVisualSettings(await writeVisualSettings(patch)));
  });

  /** Preview of a footage-library file: poster frame or the file itself (only inside footage folders). */
  app.get("/api/visuals/library/poster", async (c) => {
    const path = resolve(c.req.query("path") ?? "");
    const p = c.req.query("project") ? await store.get(c.req.query("project")!).catch(() => undefined) : undefined;
    if (!(await previewAllowed(path, p))) return refuse(c, "errors.visualsNotInMedia", 403);
    const a = await probeCached(path);
    if (!a) return refuse(c, "errors.visualsCannotRead", 404);
    return streamFile(c, await poster(a));
  });
  app.get("/api/visuals/library/file", async (c) => {
    const path = resolve(c.req.query("path") ?? "");
    const p = c.req.query("project") ? await store.get(c.req.query("project")!).catch(() => undefined) : undefined;
    if (!(await previewAllowed(path, p))) return refuse(c, "errors.visualsNotInMedia", 403);
    return streamFile(c, path);
  });
}
