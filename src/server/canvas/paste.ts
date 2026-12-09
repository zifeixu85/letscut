import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Hono } from "hono";
import type { Services } from "../services.ts";
import { AppError } from "../base/app-error.ts";

/**
 * 粘贴到画布（⌘V，或空白处菜单里的「粘贴」）：剪贴板里的图片、视频、声音没有文件路径，先存进项目目录的 canvas/pasted/，
 * 返回路径；画布再像拖进来的文件一样导入、摆在那个位置。文件名就是项目里看到的名字：「粘贴的图片 11-12 17.05.png」；
 * 同样的内容粘两次用同一个文件。
 */

const MAX_BYTES = 200 * 1024 * 1024;
const EXT: Readonly<Record<string, string>> = {
  "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "image/heic": ".heic",
  "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm",
  "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/x-m4a": ".m4a", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/aac": ".aac",
};

const KIND_NAME: Readonly<Record<string, string>> = { image: "粘贴的图片", video: "粘贴的视频", audio: "粘贴的声音" };
const two = (n: number) => String(n).padStart(2, "0");
/** 11-12 17.05（文件名里不用冒号） */
export const stamp = (d: Date): string => `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;

function freeName(dir: string, base: string, ext: string): string {
  for (let k = 1; ; k++) {
    const file = join(dir, `${base}${k > 1 ? ` (${k})` : ""}${ext}`);
    if (!existsSync(file)) return file;
  }
}

/** 已经粘过一样的内容：用那个文件（比对大小再比对内容的 sha256） */
async function sameContent(dir: string, data: Buffer, ext: string): Promise<string | null> {
  const want = createHash("sha256").update(data).digest("hex");
  for (const name of await readdir(dir)) {
    if (!name.endsWith(ext)) continue;
    const file = join(dir, name);
    if ((await stat(file).catch(() => null))?.size !== data.length) continue;
    const body = await readFile(file).catch(() => null);
    if (body && createHash("sha256").update(body).digest("hex") === want) return file;
  }
  return null;
}

export function registerPasteRoutes(app: Hono, services: Services): void {
  app.post("/api/canvas/:pid/paste", async (c) => {
    const pid = c.req.param("pid");
    await services.store.get(pid); // a project that does not exist: its own error
    const type = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const ext = EXT[type];
    if (!ext) throw new AppError("canvas.server.pasteKinds", { status: 415 });
    const data = Buffer.from(await c.req.arrayBuffer());
    if (!data.length) throw new AppError("canvas.server.clipboardEmpty");
    if (data.length > MAX_BYTES) throw new AppError("canvas.server.pasteTooBig", { status: 413 });
    const dir = join(services.store.projectDir(pid), "canvas", "pasted");
    await mkdir(dir, { recursive: true });
    const same = await sameContent(dir, data, ext);
    if (same) return c.json({ path: same });
    const file = freeName(dir, `${KIND_NAME[type.split("/")[0]!] ?? "粘贴的文件"} ${stamp(new Date())}`, ext);
    await writeFile(file, data);
    return c.json({ path: file });
  });
}
