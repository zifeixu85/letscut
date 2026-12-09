import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Hono } from "hono";
import { nanoid } from "nanoid";
import { z } from "zod";
import { placeGroup, readCanvas, type CanvasItem, type ItemPatch } from "../../core/canvas/model.ts";
import type { Asset, Project } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import type { Shot } from "../../core/storyboard/model.ts";
import { boards } from "../storyboard/store.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { placementOps, type Services } from "../services.ts";
import { AppError } from "../base/app-error.ts";
import type { Key } from "../../core/i18n/index.ts";

/**
 * 画布上的结果用回去：
 * - 放到时间线：几张卡接在主轨末尾（和导入的摆法一样），卡上记「时间线」；时间线和画布同一步，撤销一起退回。
 * - 换成第 N 镜：图片换成那一镜的分镜图，视频换成那一镜的视频；分镜、画布同一步。
 * - 取这一帧当图：视频卡在播放头那一秒截一张，放在视频右边，连一条线。
 */

const US = 1_000_000;
/** 能放到时间线、能换进分镜的卡：有素材的图片、视频、代码视频（声音只能放时间线） */
const PICTURE_KINDS = new Set(["image", "video", "code"]);

/** a canvas action refused, in table words (answered by app.onError: 400 and the page's language) */
export class CanvasUseError<K extends Key = Key> extends AppError<K> {}

const mark = (item: CanvasItem, where: string): ItemPatch => ({ id: item.id, used: [...(item.used ?? []).filter((w) => w !== where), where].slice(-8) });

function cardsWithMedia(p: Project, ids: readonly string[]): Array<{ item: CanvasItem; asset: Asset }> {
  const canvas = readCanvas(p.canvas);
  return ids.flatMap((id) => {
    const item = canvas.items[id];
    const asset = item?.media && !item.pending ? p.assets.find((a) => a.id === item.media) : undefined;
    return item && asset ? [{ item, asset }] : [];
  });
}

/** 放到时间线：按给的顺序接在主轨末尾；声音按用途放（配乐、音效、配音） */
export async function placeOnTimeline(services: Services, pid: string, ids: readonly string[]): Promise<{ placed: number; label: string }> {
  const p = await services.store.get(pid);
  const cards = cardsWithMedia(p, ids);
  if (!cards.length) throw new CanvasUseError("canvas.server.nothingToPlace");
  const ops: OpInput[] = placementOps(p, cards.map((c) => c.asset));
  if (!ops.length) throw new CanvasUseError("canvas.server.cannotPlace");
  const label = `画布：放到时间线 ${cards.length} 个`;
  await services.store.edit(pid, [...ops, { type: "editCanvas", change: cards.map((c) => mark(c.item, "时间线")) }], { author: "user", label });
  return { placed: cards.length, label };
}

/** 换成第 N 镜（N 从 1 数）：图片当分镜图，视频、代码视频当这一镜的视频 */
export async function useInShot(services: Services, pid: string, cardId: string, n: number): Promise<{ label: string }> {
  const p = await services.store.get(pid);
  const [card] = cardsWithMedia(p, [cardId]);
  if (!card || !PICTURE_KINDS.has(card.item.kind)) throw new CanvasUseError("canvas.server.onlyPictureToShot");
  const board = await boards().byProject(pid);
  if (!board) throw new CanvasUseError("canvas.server.noBoard");
  const shot = board.shots[n - 1];
  if (!shot) throw new CanvasUseError("canvas.server.noShot", { n, total: board.shots.length });
  const field: "frame" | "clip" = card.asset.kind === "image" ? "frame" : "clip";
  const where = `第 ${n} 镜`;
  const label = `画布：换成${where}的${field === "frame" ? "分镜图" : "视频"}`;
  await boards().update(board.id, (b) => ({
    ...b,
    shots: b.shots.map((s): Shot => (s.id === shot.id ? { ...s, [field]: { status: "ok", assetId: card.asset.id, n: (s[field].n ?? 0) + 1 } } : s)),
  }), { author: "user", label, ops: [{ type: "editCanvas", change: [mark(card.item, where)] }] });
  return { label };
}

/** 取这一帧当图：视频卡在第 at 秒截一张，放在视频右边（from 连线）；同一帧只截一次 */
export async function grabFrame(services: Services, pid: string, cardId: string, at: number): Promise<{ id: string; label: string }> {
  const p = await services.store.get(pid);
  const [card] = cardsWithMedia(p, [cardId]);
  if (!card || card.asset.kind !== "video") throw new CanvasUseError("canvas.server.onlyVideoFrame");
  const seconds = Math.max(0, Math.min(at, card.asset.duration / US - 0.04));
  const dir = join(services.store.projectDir(pid), "canvas", "frames");
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${createHash("sha256").update(`${card.asset.path}@${seconds.toFixed(2)}`).digest("hex").slice(0, 16)}.png`);
  if (!existsSync(file)) {
    const r = await run(FFMPEG, ["-y", "-v", "error", "-ss", seconds.toFixed(3), "-i", card.asset.path, "-frames:v", "1", file], { check: false });
    if (r.code !== 0 || !existsSync(file)) throw new CanvasUseError("canvas.server.frameMissed");
  }
  const label = `画布：取第 ${seconds.toFixed(1)} 秒当图`;
  const id = `cv_${nanoid(8)}`;
  await services.store.step(label, async () => {
    const imported = (await services.importMedia(pid, [file], { place: false, role: "image", transcribe: false, author: "user", keepCanvas: true, tags: ["画布截帧"] })).assets[0];
    const asset = imported ?? (await services.store.get(pid)).assets.find((a) => a.path === file);
    if (!asset) throw new CanvasUseError("canvas.server.frameNotImported");
    const canvas = readCanvas((await services.store.get(pid)).canvas);
    const [rect] = placeGroup(canvas, [card.item.id], [{ w: card.item.w, h: card.item.h }]);
    // the file is named by its content (one copy per frame); the project shows a readable name: 「水杯 · 第 3.0 秒」
    const name = `${(card.item.text ?? card.asset.name.replace(/\.[^.]+$/, "")).slice(0, 40)} · 第 ${seconds.toFixed(1)} 秒`;
    const item = { id, kind: "image" as const, ...rect!, media: asset.id, text: name, from: [card.item.id], by: "user" as const, at: new Date().toISOString() };
    await services.store.edit(pid, [
      ...(asset.name === `${name}.png` ? [] : [{ type: "updateAsset" as const, assetId: asset.id, patch: { name: `${name}.png` } }]),
      { type: "editCanvas", put: [item] },
    ], { author: "user", label });
  });
  return { id, label };
}

export function registerUseRoutes(app: Hono, services: Services): void {
  app.post("/api/canvas/:pid/use/timeline", async (c) => {
    const body = z.object({ cards: z.array(z.string()).min(1).max(50) }).parse(await c.req.json());
    return c.json(await placeOnTimeline(services, c.req.param("pid"), body.cards));
  });
  app.post("/api/canvas/:pid/use/shot", async (c) => {
    const body = z.object({ card: z.string(), n: z.number().int().min(1).max(200) }).parse(await c.req.json());
    return c.json(await useInShot(services, c.req.param("pid"), body.card, body.n));
  });
  app.post("/api/canvas/:pid/use/frame", async (c) => {
    const body = z.object({ card: z.string(), at: z.number().min(0).max(3600) }).parse(await c.req.json());
    return c.json(await grabFrame(services, c.req.param("pid"), body.card, body.at));
  });
  // 分镜有几镜（「换成第 N 镜」的菜单）
  app.get("/api/canvas/:pid/shots", async (c) => {
    const board = await boards().byProject(c.req.param("pid")).catch(() => undefined);
    return c.json({ shots: (board?.shots ?? []).map((s, k) => ({ n: k + 1, picture: s.picture.slice(0, 40), frame: s.frame.assetId ?? null, clip: s.clip.assetId ?? null })) });
  });
}
