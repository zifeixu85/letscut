import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Asset } from "../../core/model.ts";
import { FFMPEG } from "../../server/media.ts";
import { run } from "../../server/process.ts";
import type { Services } from "../../server/services.ts";

/**
 * 一镜的画面不够长时停住它的最后一帧：成片（film.ts）和把单做好的一镜换上时间线（place.ts）都用。
 * 以前在 compose.ts 里，那是旧的逐步流程的第 7 步合成，11-13 随旧流程删了，只留下这一个。
 */

/** 视频最后一帧（或这一镜用到的那截的最后一帧）做成一张图（生成的视频不够长时停住它） */
export async function lastFrame(services: Services, projectId: string, asset: Asset, shotId: string, endAt?: number): Promise<Asset> {
  const dir = join(services.store.projectDir(projectId), "storyboard");
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${shotId}-hold-${asset.id}${endAt !== undefined ? `-${Math.round(endAt * 1000)}` : ""}.png`);
  const seek = endAt !== undefined ? ["-ss", Math.max(0, endAt - 0.15).toFixed(3)] : ["-sseof", "-0.15"];
  await run(FFMPEG, ["-y", "-v", "error", ...seek, "-i", asset.path, "-frames:v", "1", "-update", "1", file]);
  const p = await services.store.get(projectId);
  const known = p.assets.find((a) => a.path === file);
  if (known) return known;
  const made = (await services.importMedia(projectId, [file], { place: false, keepCanvas: true, author: "system", tags: ["分镜"] })).assets[0];
  if (!made) throw new Error("停住最后一帧失败");
  return made;
}
