import { createReadStream, existsSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, posix, resolve } from "node:path";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Asset } from "../core/model.ts";
import { restoreSourceOps } from "../core/ops.ts";
import { inside } from "./base/paths.ts";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { errorReply } from "./base/http-errors.ts";
import { AppError, errorWords, userText } from "./base/app-error.ts";
import { requestLang } from "./base/words.ts";
import { defineEnhanceKind } from "./enhance/tasks.ts";
import { EXPORTS_DIR, WEB_DIST } from "./config.ts";
import { retireGraphics } from "./graphics-retire.ts";

const BUILD = (() => { try { return Math.round(statSync(process.argv[1] ?? "").mtimeMs); } catch { return 0; } })();
import { diskSize, moveToTrash } from "./files.ts";
import { filmstrip, peaks, poster } from "./media.ts";
import { run } from "./process.ts";
import { IS_WINDOWS, openPath, pickOnWindows } from "./base/os.ts";
import { requestPath } from "./base/request-path.ts";
import { readSettings, shouldRegenerateCaptions, writeSettings, type Services } from "./services.ts";
import type { Author } from "./store.ts";
import { callTool, editorUrl, toolCatalog } from "./tools.ts";
import { WINDOW_HEADER, WINDOW_ONLY, fromWindow, guardedChanges, hasWindowSecret } from "./window-gate.ts";

const MIME: Record<string, string> = {
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg", ".flac": "audio/flac", ".aiff": "audio/aiff",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif",
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json",
};

/** Stream a file with HTTP Range support (needed for video seeking). */
export function sendFile(c: Context, path: string): Response {
  if (!existsSync(path)) throw new AppError("errors.fileMissing", { status: 404 });
  const size = statSync(path).size;
  const type = MIME[extname(path).toLowerCase()] ?? "application/octet-stream";
  const range = c.req.header("range");
  const headers: Record<string, string> = { "content-type": type, "accept-ranges": "bytes", "cache-control": "no-cache" };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m?.[1] ? Number(m[1]) : 0;
    let end = m?.[2] ? Number(m[2]) : size - 1;
    if (!m?.[1] && m?.[2]) { start = Math.max(0, size - Number(m[2])); end = size - 1; }
    end = Math.min(end, size - 1);
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    const stream = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream;
    return new Response(stream, { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers: { ...headers, "content-length": String(size) } });
}

export function isLocalOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Public library files for motion graphics (three.js at /vendor/three/): the sandboxed preview frames load them
 * with `Origin: null`. Only GET / HEAD, only when the routed path starts with the prefix and its decoded form is
 * already normalized (no dot segments, no backslashes), so encoded tricks cannot reach another route.
 */
const PUBLIC_VENDOR = "/vendor/three/";
export function isPublicVendor(method: string, path: string): boolean {
  if ((method !== "GET" && method !== "HEAD") || !path.startsWith(PUBLIC_VENDOR)) return false;
  try {
    const decoded = decodeURIComponent(path);
    return !decoded.includes("\\") && posix.normalize(decoded) === decoded && decoded.startsWith(PUBLIC_VENDOR);
  } catch {
    return false;
  }
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The built page's file a request path asks for, or null: only a file inside `dir` (a path with `..` that lands in a
 * sibling folder such as …/web-s2 next to …/web, outside it, or absolute, gets nothing). `dir` may be written untidily.
 */
export function webFile(dir: string, path: string): string | null {
  const file = resolve(dir, path === "/" ? "index.html" : path.slice(1));
  return inside(dir, file) && existsSync(file) && statSync(file).isFile() ? file : null;
}

export function createApp(services: Services, extra: (app: Hono) => void = () => {}): Hono {
  const { store, jobs } = services;
  // kinds kept on disk must be known before the runner looks at what the last run left (index.ts recovers after this)
  defineEnhanceKind(services);
  const app = new Hono();

  // every failure answers { error, code?, params? } in the asking page's language and leaves a line in the log (base/http-errors.ts)
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    const { status, body } = errorReply(err, requestLang(c.req.header("x-aicut-lang")), `${c.req.method} ${c.req.path}`);
    return c.json(body, status as ContentfulStatusCode);
  });

  // Local-only guard: reject DNS-rebinding hosts and cross-site requests. Mutations also need a custom
  // header, which browsers cannot send cross-origin without a (never granted) CORS preflight.
  app.use("*", async (c, next) => {
    const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) return c.text("forbidden host", 403);
    const origin = c.req.header("origin");
    if (origin && !isLocalOrigin(origin) && !isPublicVendor(c.req.method, c.req.path)) return c.text("forbidden origin", 403);
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("x-aicut-client") !== "1") throw new AppError("errors.notFromApp", { status: 403 });
    await next();
  });

  // build identifies the server code (its entry file's mtime) so an updated app can replace an older server;
  // window = the desktop app handed this server its window secret (src/server/window-gate.ts)
  app.get("/api/health", (c) => c.json({ ok: true, app: "ai-cut", version: "2.0.0-alpha.1", build: BUILD, pid: process.pid, busy: services.jobs.busy(), window: hasWindowSecret() }));

  app.get("/api/projects", async (c) => {
    const list = await store.list();
    // size = project data + its exports (shared media caches are not counted)
    const sized = await Promise.all(list.map(async (p) => ({ ...p, sizeBytes: (await diskSize(store.projectDir(p.id))) + (await diskSize(join(EXPORTS_DIR, p.id))) })));
    return c.json(sized);
  });
  // projects whose project.json cannot be read: listed with what is wrong, not left out without a word
  app.get("/api/projects/unreadable", async (c) => c.json(await store.unreadable()));
  // not /restore: that path is 「恢复删掉的口播」 further down, and the first route registered wins
  app.post("/api/projects/:id/recover", async (c) => c.json(await store.restore(c.req.param("id"))));
  app.post("/api/projects", async (c) => {
    const body = z.object({ name: z.string().min(1).default("未命名项目"), aspect: z.enum(["16:9", "9:16", "1:1", "4:3"]).default("16:9"), media: z.array(z.string()).optional() }).parse(await c.req.json());
    const r = (await callTool("create_project", body, { author: "user", services })) as { projectId: string };
    return c.json(await store.get(r.projectId));
  });
  app.get("/api/projects/:id", async (c) => {
    const id = c.req.param("id");
    const project = await store.get(id);
    // a project a newer version wrote opens read-only (store.readOnly): the page greys what would change it and says why
    const readOnly = await store.readOnly(id);
    return c.json(readOnly ? { ...project, readOnly } : project);
  });
  /** Delete = move the project folder, its exports and the graphics only it used to the Trash (recoverable). Source media is never touched. */
  app.delete("/api/projects/:id", async (c) => {
    const id = c.req.param("id");
    const dir = store.projectDir(id);
    if (!existsSync(dir)) throw new AppError("errors.projectMissing", { status: 404 });
    const project = await store.get(id).catch(() => null); // a project that cannot be read can still be deleted
    const freed = (await diskSize(dir)) + (await diskSize(join(EXPORTS_DIR, id)));
    store.forget(id);
    await moveToTrash(dir);
    await moveToTrash(join(EXPORTS_DIR, id));
    // the project is gone by now: graphics left behind only cost space, so a failure here does not fail the delete
    const graphics = project ? await retireGraphics(project).catch((e: unknown) => {
      process.stderr.write(`项目 ${id} 的动态图形没有移到废纸篓：${errorMessage(e)}\n`);
      return 0;
    }) : 0;
    return c.json({ ok: true, freedBytes: freed + graphics });
  });
  app.post("/api/projects/:id/reveal", async (c) => {
    const body = z.object({ target: z.enum(["project", "exports"]).default("project") }).parse(await c.req.json().catch(() => ({})));
    const id = c.req.param("id");
    const dir = body.target === "exports" ? join(EXPORTS_DIR, id) : store.projectDir(id);
    if (!existsSync(dir)) throw new AppError(body.target === "exports" ? "errors.noExportsYet" : "errors.projectFolderMissing", { status: 404 });
    await openPath(dir, { macOpen: "open" });
    return c.json({ ok: true });
  });
  app.get("/api/projects/:id/exports", async (c) => {
    const dir = join(EXPORTS_DIR, c.req.param("id"));
    if (!existsSync(dir)) return c.json([]);
    const files = (await readdir(dir)).filter((f) => f.endsWith(".mp4"));
    return c.json(await Promise.all(files.map(async (f) => ({ name: f, path: join(dir, f), sizeBytes: await diskSize(join(dir, f)), modified: (await stat(join(dir, f))).mtimeMs }))));
  });
  app.post("/api/projects/:id/exports/delete", async (c) => {
    const body = z.object({ name: z.string().regex(/^[^/\\]+\.mp4$/) }).parse(await c.req.json());
    await moveToTrash(join(EXPORTS_DIR, c.req.param("id"), body.name));
    return c.json({ ok: true });
  });

  app.post("/api/projects/:id/ops", async (c) => {
    // merge: edits sent one after another with the same key are one undo step (the canvas: a run of moves)
    const body = z.object({ ops: z.array(z.record(z.string(), z.unknown())).min(1), label: z.string(), baseVersion: z.number().int().optional(), merge: z.string().max(80).optional() }).parse(await c.req.json());
    const r = await store.edit(c.req.param("id"), body.ops as never, { author: "user", label: body.label, baseVersion: body.baseVersion, merge: body.merge });
    return c.json({ version: r.project.version, tx: r.tx });
  });
  app.post("/api/projects/:id/undo", async (c) => {
    const body = z.object({ turnId: z.string().optional() }).parse(await c.req.json().catch(() => ({})));
    return c.json({ version: (await store.undo(c.req.param("id"), body)).version });
  });
  app.post("/api/projects/:id/redo", async (c) => c.json({ version: (await store.redo(c.req.param("id"))).version }));
  app.get("/api/projects/:id/history", async (c) => c.json(await store.history(c.req.param("id"))));

  app.post("/api/projects/:id/import", async (c) => {
    const body = z.object({ paths: z.array(requestPath(z.string())).min(1), place: z.boolean().default(false), role: z.enum(["footage", "music", "sfx", "voice", "image"]).optional() }).parse(await c.req.json());
    const r = await services.importMedia(c.req.param("id"), body.paths, { place: body.place, role: body.role });
    return c.json({ assets: r.assets.map((a) => a.id), jobId: r.jobId });
  });
  app.post("/api/projects/:id/transcribe", async (c) => {
    const body = z.object({ assetIds: z.array(z.string()).min(1) }).parse(await c.req.json());
    return c.json(services.transcribeAssets(c.req.param("id"), body.assetIds));
  });
  app.get("/api/projects/:id/clean-plan", async (c) => {
    const pauseOver = Number(c.req.query("pauseOver") ?? 0.7) * 1e6;
    const keepPause = Number(c.req.query("keepPause") ?? 0.25) * 1e6;
    return c.json(await services.cleanSpeechPlan(c.req.param("id"), { pauseOver, keepPause }));
  });
  /** hard seams where speech runs into the cut (read-only, from the current timeline): for a listener to check */
  app.get("/api/projects/:id/seams", async (c) => c.json(await services.speechSeams(c.req.param("id"))));
  app.post("/api/projects/:id/cuts", async (c) => {
    const body = z.object({ cuts: z.array(z.object({ assetId: z.string(), start: z.number().int(), end: z.number().int() })).min(1), label: z.string() }).parse(await c.req.json());
    const r = await services.applyCuts(c.req.param("id"), body.cuts, { author: "user", label: body.label });
    return c.json({ version: r.project.version });
  });
  app.post("/api/projects/:id/restore", async (c) => {
    const body = z.object({ assetId: z.string(), start: z.number().int(), end: z.number().int() }).parse(await c.req.json());
    const p = await store.get(c.req.param("id"));
    const ops = restoreSourceOps(p, body.assetId, body.start, body.end);
    if (shouldRegenerateCaptions(p)) ops.push({ type: "generateCaptions", maxChars: 16 });
    const r = await store.edit(p.id, ops, { author: "user", label: "恢复删掉的口播" });
    return c.json({ version: r.project.version });
  });
  app.post("/api/projects/:id/audio", async (c) => {
    const body = z.object({ path: requestPath(z.string()), role: z.enum(["music", "sfx", "voice"]), start: z.number().int().optional(), duration: z.number().int().optional() }).parse(await c.req.json());
    const r = await services.addAudio(c.req.param("id"), body, { author: "user" });
    return c.json({ version: r.project.version });
  });
  app.put("/api/projects/:id/ui", async (c) => {
    const body = z.object({ playhead: z.number(), selection: z.array(z.string()), transcriptSelection: z.object({ assetId: z.string(), start: z.number(), end: z.number(), text: z.string() }).optional() }).parse(await c.req.json());
    services.ui.set(c.req.param("id"), body);
    return c.json({ ok: true });
  });
  app.get("/api/projects/:id/jobs", (c) => c.json(jobs.list(c.req.param("id"))));

  app.get("/api/library", async (c) => c.json(await services.library()));
  app.get("/api/library/file", async (c) => {
    const id = c.req.query("id") ?? "";
    const item = (await services.library()).find((x) => x.id === id);
    if (!item) throw new AppError("errors.notFound", { status: 404 });
    return sendFile(c, item.path);
  });

  app.get("/api/settings", async (c) => c.json(await readSettings()));
  app.put("/api/settings", async (c) => {
    const patch = await c.req.json();
    // spending limits, the AI's permissions and the programs the server starts change only from the window
    const guarded = patch && typeof patch === "object" ? guardedChanges(await readSettings(), patch) : [];
    if (guarded.length && !fromWindow(c.req.header(WINDOW_HEADER))) return c.json({ error: WINDOW_ONLY, code: "window_only", fields: guarded }, 403);
    const s = await writeSettings(patch);
    services.invalidateLibrary();
    return c.json(s);
  });

  /** Native file picker, run by the local server (the browser cannot reveal absolute paths): macOS's, or Windows's. */
  app.post("/api/pick", async (c) => {
    const body = z.object({ kind: z.enum(["files", "folder"]).default("files"), prompt: z.string().max(80).default("选择素材") }).parse(await c.req.json().catch(() => ({})));
    if (IS_WINDOWS) return c.json({ paths: await pickOnWindows(body.kind, body.prompt) });
    body.prompt = body.prompt.replace(/["\\\n\r]/g, " ");
    const script = body.kind === "folder"
      ? `set f to choose folder with prompt "${body.prompt}"\nreturn POSIX path of f`
      : `set fs to choose file with prompt "${body.prompt}" with multiple selections allowed\nset out to ""\nrepeat with f in fs\nset out to out & POSIX path of f & linefeed\nend repeat\nreturn out`;
    const r = await run("osascript", ["-e", script], { check: false });
    if (r.code !== 0) return c.json({ paths: [] });
    return c.json({ paths: r.stdout.split("\n").map((s) => s.trim()).filter(Boolean) });
  });

  app.get("/api/tools", (c) => c.json(toolCatalog()));
  app.post("/api/tools/:name", async (c) => {
    // only callers the store knows by name; "system" is the server's own and cannot be claimed from outside
    const named = c.req.header("x-aicut-author");
    const author: Author = named === "user" || named === "codex" || named === "claude" ? named : "host";
    const surface = c.req.header("x-aicut-surface") === "app" ? "app" : "host";
    try {
      const result = await callTool(c.req.param("name"), await c.req.json().catch(() => ({})), { author, turnId: c.req.header("x-aicut-turn") || undefined, services, surface, window: fromWindow(c.req.header(WINDOW_HEADER)) });
      return c.json({ ok: true, result });
    } catch (e) {
      // the page and the AI read one sentence in the asking language; the AI (not the app's own pages) also gets what
      // the program said, which it can act on; the log has it either way
      const lang = requestLang(c.req.header("x-aicut-lang"));
      const words = errorWords(e);
      process.stderr.write(`[工具出错] ${c.req.param("name")}（${author}）：${errorMessage(e)}\n`);
      return c.json({ ok: false, error: userText(e, lang), ...(words ? { code: words.key, ...(words.params ? { params: words.params } : {}) } : {}), ...(surface !== "app" && e instanceof AppError && e.detail ? { detail: e.detail } : {}) });
    }
  });
  app.get("/api/editor-url", (c) => c.json({ url: editorUrl(c.req.query("project"), c.req.query("surface") === "host" ? "host" : "app") }));

  const assetOf = async (c: Context): Promise<Asset | null> => {
    const p = await store.get(c.req.param("pid") ?? "");
    return p.assets.find((a) => a.id === c.req.param("aid")) ?? null;
  };
  app.get("/media/:pid/:aid", async (c) => { const a = await assetOf(c); if (!a) throw new AppError("errors.notFound", { status: 404 }); return sendFile(c, a.path); });
  app.get("/media/:pid/:aid/strip.jpg", async (c) => { const a = await assetOf(c); return a ? sendFile(c, await filmstrip(a)) : c.notFound(); });
  app.get("/media/:pid/:aid/poster.jpg", async (c) => { const a = await assetOf(c); return a ? sendFile(c, await poster(a)) : c.notFound(); });
  app.get("/media/:pid/:aid/peaks.json", async (c) => { const a = await assetOf(c); return a ? c.json(JSON.parse(await readFile(await peaks(a), "utf8"))) : c.notFound(); });

  extra(app);

  // production: serve the built editor
  app.get("*", (c) => {
    const file = webFile(WEB_DIST, c.req.path);
    if (file) return sendFile(c, file);
    const index = join(WEB_DIST, "index.html");
    return existsSync(index) ? sendFile(c, index) : c.text("编辑器尚未构建：开发时请访问 http://127.0.0.1:5317 ，或运行 pnpm build", 404);
  });

  return app;
}
