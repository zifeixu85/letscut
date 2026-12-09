import { createReadStream, existsSync, statSync } from "node:fs";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { Readable } from "node:stream";
import type { Context } from "hono";
import { writeAtomic } from "../base/json-file.ts";
import { AppError } from "../base/app-error.ts";
import { localAbsolutePath } from "../base/os.ts";

/** Write JSON through a temporary file (base/json-file.ts writeAtomic), so a crash never leaves half a file. */
export async function atomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeAtomic(path, JSON.stringify(value, null, 1));
}

/** An absolute, real path (no symbolic link at the end; links in parents are resolved). */
export async function canonical(path: string): Promise<string> {
  if (!localAbsolutePath(path)) throw new AppError("voices.server.absolutePath");
  const p = resolve(path);
  if (await lstat(p).then((s) => s.isSymbolicLink()).catch(() => false)) throw new AppError("voices.server.noSymlink");
  return realpath(p);
}

const AUDIO: Record<string, string> = { ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac", ".ogg": "audio/ogg", ".aiff": "audio/aiff" };

/** Stream an audio file with HTTP Range support (the player seeks). */
export function sendAudio(c: Context, path: string): Response {
  if (!existsSync(path)) throw new AppError("voices.server.fileGone", { status: 404 });
  const size = statSync(path).size;
  const headers: Record<string, string> = { "content-type": AUDIO[extname(path).toLowerCase()] ?? "application/octet-stream", "accept-ranges": "bytes", "cache-control": "no-cache" };
  const m = /bytes=(\d*)-(\d*)/.exec(c.req.header("range") ?? "");
  if (m) {
    let start = m[1] ? Number(m[1]) : 0;
    let end = m[2] ? Number(m[2]) : size - 1;
    if (!m[1] && m[2]) { start = Math.max(0, size - Number(m[2])); end = size - 1; }
    end = Math.min(end, size - 1);
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers: { ...headers, "content-length": String(size) } });
}
