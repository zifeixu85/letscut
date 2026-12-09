import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { mediaKind } from "../media.ts";
import { fromWindow, windowOnly } from "../window-gate.ts";
import { sendAudio } from "./files.ts";
import type { Voices } from "./hub.ts";
import { sharedVoices } from "./index.ts";
import { AppError } from "../base/app-error.ts";

/**
 * Routes of a voice hub under `prefix`: services, voices, previews, cloned voices, 我的录音. The app's own hub is at
 * /api/voices (设置 › 配音); 多语言台 mounts the same routes under its own path. What costs money or cannot be
 * undone — a paid preview, cloning, deleting a cloned voice — only from the app window
 * (只在窗口里确认). Recordings are free and stay on this Mac.
 */

/** Write the request body to `path` (a new file), refusing more than `max` bytes. */
export async function receive(c: Context, path: string, max: number, tooBig: string): Promise<void> {
  const body = c.req.raw.body;
  if (!body) throw new AppError("voices.server.noFileBody");
  let count = 0;
  await pipeline(Readable.fromWeb(body as never), new Transform({ transform(chunk: Buffer, _e, cb) { count += chunk.length; cb(count > max ? new Error(tooBig) : null, chunk); } }), createWriteStream(path, { flags: "wx" }));
}

const fileName = (s: string) => s.normalize("NFC").replace(/[\x00-\x1f/\\:*?"<>|{}]/g, "_").replace(/^\.+/, "").trim().slice(0, 90) || "录音";
const Provider = z.string().min(1).max(40);
/** largest recording file taken (cloning uses the first 5 minutes) */
const MAX_UPLOAD = 500 * 1024 ** 2;

export interface VoiceRouteOptions {
  /** the sentence a preview reads when none is written */
  sample?: (lang: string) => string;
}

export function registerVoiceRoutes(app: Hono, prefix: string, voices: Voices, opts: VoiceRouteOptions = {}): void {
  app.get(`${prefix}/providers`, async (c) => c.json(await voices.catalog()));
  // whether paid clicks need the window here (false only on a dev server with the gate off): a page outside the
  // window says where to confirm instead of offering a button the server would refuse
  app.get(`${prefix}/gate`, (c) => c.json({ windowOnly: !fromWindow(undefined) }));
  app.get(`${prefix}/list`, async (c) => {
    const provider = Provider.parse(c.req.query("provider") ?? "macos");
    return c.json(await voices.voices(provider, c.req.query("lang") || undefined, c.req.query("fresh") === "1"));
  });
  app.get(`${prefix}/default`, async (c) => c.json(await voices.defaultVoice(c.req.query("lang") ?? "en-US")));
  app.post(`${prefix}/preview`, async (c) => {
    const b = z.object({ provider: Provider, voiceId: z.string().min(1), name: z.string().optional(), lang: z.string(), text: z.string().max(300).optional() }).parse(await c.req.json());
    const refused = voices.costs(b) ? windowOnly(c) : null;
    if (refused) return refused;
    const text = b.text?.trim() || opts.sample?.(b.lang) || "";
    const file = await voices.preview({ provider: b.provider, voiceId: b.voiceId, name: b.name }, b.lang, text);
    return c.json({ url: `${prefix}/audio/${basename(file)}` });
  });
  app.get(`${prefix}/audio/:file`, (c) => {
    const file = c.req.param("file");
    if (!/^[a-f0-9]{24}\.wav$/.test(file)) throw new AppError("voices.server.badFile");
    return sendAudio(c, join(voices.cacheDir, file));
  });

  app.get(`${prefix}/cloned`, async (c) => c.json(await voices.cloned()));
  app.get(`${prefix}/clone-vendors`, async (c) => c.json(await voices.cloneVendors(Provider.parse(c.req.query("provider")))));
  app.post(`${prefix}/clone`, async (c) => {
    const refused = windowOnly(c);
    if (refused) return refused;
    const b = z.object({ provider: Provider, vendor: z.string().max(80).optional(), name: z.string().min(1).max(60), samplePath: z.string().min(1).optional(), recordingId: z.string().optional(), lang: z.string(), consent: z.unknown() }).parse(await c.req.json());
    const samplePath = b.recordingId ? await voices.recordings.path(b.recordingId) : b.samplePath;
    if (!samplePath) throw new AppError("voices.server.pickRecording");
    return c.json(await voices.clone(b.provider, { ...b, samplePath }));
  });
  // deleting a cloned voice cannot be undone (the service deletes it too): only from the window, like cloning
  app.delete(`${prefix}/cloned/:provider/:id`, async (c) => {
    const refused = windowOnly(c);
    if (refused) return refused;
    await voices.removeCloned(Provider.parse(c.req.param("provider")), c.req.param("id"));
    return c.json({ ok: true });
  });

  // 我的录音: takes kept on this Mac to clone from — read aloud in the window, or a file a client sent. Free and
  // local: nothing is uploaded until a clone (above, with consent).
  app.get(`${prefix}/recordings`, async (c) => c.json(await voices.recordings.list()));
  app.post(`${prefix}/recordings`, async (c) => {
    const q = z.object({ filename: z.string().max(200).default("录音.wav"), name: z.string().max(60).optional(), owner: z.string().max(80).default(""), lang: z.string().max(20).default("zh"), source: z.enum(["mic", "file"]).default("file") }).parse(c.req.query());
    const original = fileName(q.filename);
    const ext = extname(original).toLowerCase();
    const kind = mediaKind(original);
    if (kind !== "audio" && kind !== "video") throw new AppError("voices.server.recordingOrVideo");
    if (Number(c.req.header("content-length") ?? 0) > MAX_UPLOAD) throw new AppError("voices.server.over500", { status: 413 });
    const rec = voices.recordings;
    const tmp = await rec.incoming(ext);
    try {
      await receive(c, tmp, MAX_UPLOAD, "文件超过 500 MB");
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    const name = q.name?.trim() || basename(original, ext).slice(0, 60) || "录音";
    return c.json(await rec.add(tmp, { name, owner: q.owner, lang: q.lang, source: q.source, ...(q.source === "file" ? { originalName: original } : {}) }));
  });
  app.put(`${prefix}/recordings/:id`, async (c) => c.json(await voices.recordings.update(c.req.param("id"), await c.req.json())));
  app.delete(`${prefix}/recordings/:id`, async (c) => { await voices.recordings.remove(c.req.param("id")); return c.json({ ok: true }); });
  app.get(`${prefix}/recordings/:id/audio`, async (c) => sendAudio(c, await voices.recordings.path(c.req.param("id"))));
}

/** The app's voice hub at /api/voices/… (设置 › 配音, and every workbench's voice picker). */
export function registerVoices(app: Hono): void {
  registerVoiceRoutes(app, "/api/voices", sharedVoices());
}
