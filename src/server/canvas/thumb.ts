import { createHash } from "node:crypto";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Hono } from "hono";
import type { Asset } from "../../core/model.ts";
import { CACHE_DIR } from "../config.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import type { Services } from "../services.ts";
import { sendFile } from "../app.ts";
import { AppError } from "../base/app-error.ts";

/**
 * 画布卡片上透明动画（动态图形、带透明版的视频）的缩略图：
 * - 取中间一帧，不取开头（入场动画之前多半是空的）；
 * - 透明的地方垫一层浅灰棋盘格，亮色、暗色界面里都看得出画面在哪（普通封面会把透明的地方变成黑的）。
 * 360 高，存在缓存目录，按文件路径和修改时间认；同一张正在做时后来的请求等它，不再做一份。
 * - GET /api/canvas/:pid/thumb/:aid.jpg
 */

const DIR = join(CACHE_DIR, "canvas-thumbs");
const H = 360;
/** 棋盘格两种灰（YUV 的亮度）：浅，亮暗主题里都和卡片底色分得开 */
const CHECKER = "geq=lum='if(mod(floor(X/12)+floor(Y/12)\\,2)\\,206\\,234)':cb=128:cr=128";

/** 这个素材的卡片要不要用这里的缩略图（透明的视频） */
export const seeThrough = (a: Pick<Asset, "kind" | "role" | "altPath">): boolean => a.kind === "video" && (a.role === "graphic" || !!a.altPath);

const making = new Map<string, Promise<string>>();

export function canvasThumb(asset: Asset): Promise<string> {
  return stat(asset.path).then((st) => {
    const key = createHash("sha1").update(`${asset.path}|${st.mtimeMs}|${H}|v1`).digest("hex").slice(0, 20);
    const out = join(DIR, `${key}.jpg`);
    const pending = making.get(out);
    if (pending) return pending;
    const job = stat(out).then(() => out, () => make(asset, out)).finally(() => making.delete(out));
    making.set(out, job);
    return job;
  });
}

async function make(asset: Asset, out: string): Promise<string> {
  await mkdir(DIR, { recursive: true });
  const at = Math.max(0, asset.duration / 2e6);
  const tmp = `${out}.${process.pid}.${Date.now()}.jpg`;
  // libvpx keeps a webm's alpha (ffmpeg's own vp9 decoder drops it and the picture comes out black)
  const decoder = asset.path.toLowerCase().endsWith(".webm") ? ["-c:v", "libvpx-vp9"] : [];
  const graph = `[0:v]scale=-2:${H},format=rgba[fg];color=c=gray:s=16x16,format=yuv420p,${CHECKER}[bg0];[bg0][fg]scale2ref[bg][fg2];[bg][fg2]overlay=format=auto,format=yuv420p`;
  try {
    await run(FFMPEG, ["-y", "-v", "error", "-ss", at.toFixed(3), ...decoder, "-i", asset.path, "-filter_complex", graph, "-frames:v", "1", "-q:v", "4", tmp]);
    await rename(tmp, out);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  return out;
}

export function registerThumbRoutes(app: Hono, services: Services): void {
  app.get("/api/canvas/:pid/thumb/:file", async (c) => {
    const aid = c.req.param("file").replace(/\.jpg$/, "");
    const project = await services.store.get(c.req.param("pid"));
    const asset = project.assets.find((a) => a.id === aid);
    if (!asset || asset.kind !== "video") throw new AppError("canvas.server.noVideo", { status: 404 });
    return sendFile(c, await canvasThumb(asset));
  });
}
