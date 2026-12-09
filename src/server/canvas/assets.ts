import type { Hono } from "hono";
import { nanoid } from "nanoid";
import { z } from "zod";
import { folderOf, readAnchors, updateAnchor, type MyAsset, type ProjectAnchor } from "../../core/canvas/anchors.ts";
import { readCanvas } from "../../core/canvas/model.ts";
import type { Project } from "../../core/model.ts";
import { sendFile } from "../app.ts";
import { effectiveFacts } from "../brand/store.ts";
import type { Services } from "../services.ts";
import { addMine, isMineFile, mineFileByName, readMine, removeMine, updateMine } from "./mine.ts";
import { AppError } from "../base/app-error.ts";

/**
 * 资产库的接口（设计稿第 12 版「资产库」）：本片资产（project.anchors，一步可撤销）、
 * 我的资产（跨项目，src/server/canvas/mine.ts）、品牌（品牌事实，只读，改在设置里）。
 */

const KINDS = ["人物", "场景", "物品", "风格"] as const;
const Kind = z.enum(KINDS);
const Name = z.string().trim().min(1, "起个名字").max(40);

export interface AssetsView {
  own: Array<ProjectAnchor & { folder: string; newer?: number }>;
  mine: Array<MyAsset & { folder: string }>;
  brand: { name?: string; colors: string[]; logos: number; fonts: string[] } | null;
}

const setAnchors = (services: Services, pid: string, list: readonly ProjectAnchor[], label: string) =>
  services.store.edit(pid, [{ type: "setAnchors", anchors: list as unknown as Record<string, unknown>[] }], { author: "user", label });

const picturesOf = (p: Project, ids: readonly string[]): string[] =>
  ids.map((id) => p.assets.find((a) => a.id === id && a.kind === "image")?.path).filter((x): x is string => !!x);

/** 我的资产拿进项目：图片复制成这个项目的素材，再记一条本片资产（记下拿来的是哪一版） */
async function bringMine(services: Services, pid: string, mine: MyAsset): Promise<ProjectAnchor[]> {
  // only pictures kept in my assets' own folder: an edited anchors.json must not bring other files into the project
  const files = mine.files.filter(isMineFile);
  const imported = files.length ? (await services.importMedia(pid, files, { place: false, role: "image", transcribe: false, author: "user", keepCanvas: true, tags: ["资产"] })).assets : [];
  const refs = imported.map((a) => a.id);
  const list = readAnchors(await services.store.get(pid));
  const had = list.find((a) => a.mine?.id === mine.id);
  const fields = { kind: mine.kind, name: mine.name, look: mine.look, refAssetIds: refs, photos: refs, mine: { id: mine.id, rev: mine.rev } };
  if (had) return updateAnchor(list, had.id, fields).map((a) => (a.id === had.id ? { ...a, mine: fields.mine } : a));
  return [...list, { id: `an_${nanoid(8)}`, ...fields, rev: 1 } as ProjectAnchor];
}

export function registerAssetRoutes(app: Hono, services: Services): void {
  app.get("/api/canvas/:pid/assets", async (c) => {
    const pid = c.req.param("pid");
    const project = await services.store.get(pid);
    const mine = await readMine();
    const byId = new Map(mine.map((m) => [m.id, m]));
    const own = readAnchors(project).map((a) => {
      const newer = a.mine && (byId.get(a.mine.id)?.rev ?? 0) > a.mine.rev ? byId.get(a.mine.id)!.rev : undefined;
      return { ...a, folder: folderOf(a), ...(newer ? { newer } : {}) };
    });
    const f = await effectiveFacts(services.store, pid).catch(() => null);
    const brand = f && (f.brand || f.colors.length || f.logos.length || f.fonts.length)
      ? { ...(f.brand ? { name: f.brand } : {}), colors: f.colors.map((x) => x.hex), logos: f.logos.length, fonts: f.fonts.map((x) => x.family) }
      : null;
    const view: AssetsView = { own, mine: mine.map((m) => ({ ...m, folder: folderOf(m) })), brand };
    return c.json(view);
  });

  // 存成资产：画布上选中的几张（图片）存成一条，放在这条片子或我的资产
  app.post("/api/canvas/:pid/assets", async (c) => {
    const pid = c.req.param("pid");
    const body = z.object({ name: Name, kind: Kind, look: z.string().max(400).default(""), cards: z.array(z.string()).max(12).default([]), pinned: z.boolean().default(false), scope: z.enum(["project", "mine"]).default("project") }).parse(await c.req.json());
    const project = await services.store.get(pid);
    const canvas = readCanvas(project.canvas);
    const refs = body.cards.map((id) => canvas.items[id]).filter((i) => i?.kind === "image" && i.media).map((i) => i!.media!);
    if (body.scope === "mine") {
      const pictures = picturesOf(project, refs);
      const saved = await addMine({ kind: body.kind, name: body.name, look: body.look, pictures });
      return c.json({ mine: saved });
    }
    const anchor = { id: `an_${nanoid(8)}`, kind: body.kind, name: body.name, look: body.look, refAssetIds: refs, photos: refs, rev: 1, ...(body.pinned ? { pinned: true } : {}) } as ProjectAnchor;
    await setAnchors(services, pid, [...readAnchors(project), anchor], `资产：存了「${body.name}」`);
    return c.json({ own: anchor });
  });

  app.patch("/api/canvas/:pid/assets/:id", async (c) => {
    const pid = c.req.param("pid");
    const id = c.req.param("id");
    const body = z.object({ name: Name.optional(), kind: Kind.optional(), look: z.string().max(400).optional(), pinned: z.boolean().optional(), refAssetIds: z.array(z.string()).max(12).optional() }).parse(await c.req.json());
    const list = readAnchors(await services.store.get(pid));
    const old = list.find((a) => a.id === id);
    if (!old) throw new AppError("canvas.server.noAsset", { status: 404 });
    const patch = { ...body, ...(body.refAssetIds ? { photos: body.refAssetIds } : {}) };
    const what = body.pinned !== undefined && Object.keys(body).length === 1 ? (body.pinned ? "钉住" : "取消钉住") : "改了";
    await setAnchors(services, pid, updateAnchor(list, id, patch), `资产：${what}「${body.name ?? old.name}」`);
    return c.json({ ok: true });
  });

  app.delete("/api/canvas/:pid/assets/:id", async (c) => {
    const pid = c.req.param("pid");
    const list = readAnchors(await services.store.get(pid));
    const old = list.find((a) => a.id === c.req.param("id"));
    if (!old) throw new AppError("canvas.server.noAsset", { status: 404 });
    await setAnchors(services, pid, list.filter((a) => a.id !== old.id), `资产：删了「${old.name}」`);
    return c.json({ ok: true });
  });

  // 本片资产存进我的资产（以后的项目也能用）
  app.post("/api/canvas/:pid/assets/:id/to-mine", async (c) => {
    const pid = c.req.param("pid");
    const project = await services.store.get(pid);
    const a = readAnchors(project).find((x) => x.id === c.req.param("id"));
    if (!a) throw new AppError("canvas.server.noAsset", { status: 404 });
    const saved = await addMine({ kind: a.kind, name: a.name, look: a.look, pictures: picturesOf(project, a.refAssetIds) });
    await setAnchors(services, pid, readAnchors(project).map((x) => (x.id === a.id ? { ...x, mine: { id: saved.id, rev: saved.rev } } : x)), `资产：「${a.name}」存进我的资产`);
    return c.json({ mine: saved });
  });

  // 我的资产拿进这条片子；已经拿过的就换成新版（「我的资产有新版 · 更新」）
  app.post("/api/canvas/:pid/mine/:mid/use", async (c) => {
    const pid = c.req.param("pid");
    const mine = (await readMine()).find((m) => m.id === c.req.param("mid"));
    if (!mine) throw new AppError("canvas.server.noMine", { status: 404 });
    const label = `资产：用了「${mine.name}」`;
    await services.store.step(label, async () => { await setAnchors(services, pid, await bringMine(services, pid, mine), label); });
    return c.json({ ok: true });
  });

  app.patch("/api/canvas/mine/:mid", async (c) => {
    const body = z.object({ name: Name.optional(), kind: Kind.optional(), look: z.string().max(400).optional() }).parse(await c.req.json());
    return c.json({ mine: await updateMine(c.req.param("mid"), body) });
  });
  app.delete("/api/canvas/mine/:mid", async (c) => { await removeMine(c.req.param("mid")); return c.json({ ok: true }); });
  app.get("/api/canvas/mine/file/:name", (c) => {
    const file = mineFileByName(c.req.param("name"));
    if (!file) throw new AppError("canvas.server.notMinePicture", { status: 404 });
    return sendFile(c, file);
  });
}
