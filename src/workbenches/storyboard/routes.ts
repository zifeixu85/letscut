import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { Sound, Source } from "../../core/storyboard/model.ts";
import { sendFile } from "../../server/app.ts";
import { EXPORTS_DIR } from "../../server/config.ts";
import type { Services } from "../../server/services.ts";
import { addShot, editOneShot, removeShot } from "./actions.ts";
import { exportAgainJob } from "./film.ts";
import { animateJob, editAndRedraw, askJob, boardOf, boardView, chooseEarlierJob, chooseJob, directionsJob, filmJob, restoreVersionJob, retryJob, soundJob, startFilm, stopJob, transitionJob } from "./flow.ts";
import { expectOf } from "./timings.ts";
import { boards } from "../../server/storyboard/store.ts";

/**
 * 分镜的接口：剪辑台的分镜看法按项目走，/api/projects/:pid/storyboard/…（一个项目一份分镜）。
 * 旧的分镜台页面已经并进编辑页，/api/wb/storyboard/where/:id 只给旧链接找到分镜所在的项目。这里不花钱。
 */

const PP = "/api/projects/:pid/storyboard";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const pp = (c: Context, key: string): string => c.req.param(key) ?? "";

async function body<S extends z.ZodTypeAny>(c: Context, schema: S): Promise<z.infer<S>> {
  const raw = await c.req.json().catch(() => ({}));
  const r = schema.safeParse(raw);
  if (!r.success) throw new Error(`参数错误：${r.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("；")}`);
  return r.data;
}

const ShotPatch = z.object({
  method: z.enum(["code", "generate", "footage", "avatar"]).optional(), picture: z.string().min(1).max(1000).optional(), narration: z.string().max(400).optional(),
  lines: z.array(z.string().max(60)).max(3).optional(),
  seconds: z.number().min(0.5).max(60).optional(), camera: z.string().max(80).optional(), anchorIds: z.array(z.string()).max(12).optional(),
  runsOn: z.boolean().optional(), source: Source.optional(),
  beats: z.array(z.object({ at: z.number().min(0), words: z.string().max(80).default(""), mustSee: z.string().max(120).optional() })).max(8).optional(),
});

export function registerRoutes(app: Hono, services: Services): void {
  const wrap = (fn: (c: Context) => Promise<unknown>) => async (c: Context) => {
    try { return c.json((await fn(c)) ?? { ok: true }); } catch (e) { return c.json({ error: errText(e) }, 400); }
  };
  registerProjectRoutes(app, services, wrap);
  // an old 分镜台 link (?wb=storyboard&s=<id>): which project holds it
  app.get("/api/wb/storyboard/where/:id", wrap(async (c) => ({ projectId: (await boards().get(pp(c, "id"))).projectId })));
}

type Wrap = (fn: (c: Context) => Promise<unknown>) => (c: Context) => Promise<Response>;

/** 剪辑台的分镜看法：按项目找分镜，三步的操作和旧页面一样 */
function registerProjectRoutes(app: Hono, services: Services, wrap: Wrap): void {
  const id = async (c: Context) => (await boardOf(pp(c, "pid"))).id;
  app.get(PP, wrap(async (c) => {
    const b = await boards().byProject(pp(c, "pid"));
    // no storyboard yet (the chat's AI is about to start one): how long the directions usually take
    return b ? { storyboard: await boardView(services, b.id) } : { storyboard: null, expect: await expectOf("directions") };
  }));
  app.post(`${PP}/start`, wrap(async (c) => {
    const i = await body(c, z.object({ topic: z.string().trim().min(1).max(200), seconds: z.number().min(15).max(300).optional(), notes: z.string().max(400).optional() }));
    const r = await startFilm(services, { ...i, projectId: pp(c, "pid") });
    return { job: r.job };
  }));
  app.post(`${PP}/directions`, wrap(async (c) => {
    const i = await body(c, z.object({ more: z.boolean().optional(), ask: z.string().max(400).optional() }));
    return { job: await directionsJob(services, await boardOf(pp(c, "pid")), i) };
  }));
  app.post(`${PP}/choose`, wrap(async (c) => {
    // replace: the page asked the user first (换方向会丢掉画好的镜头); batch: one of the earlier three (0 = the latest)
    const i = await body(c, z.object({ index: z.number().int().min(0).max(2), replace: z.boolean().optional(), batch: z.number().int().min(0).max(2).optional() }));
    const b = await boardOf(pp(c, "pid"));
    return { job: i.batch !== undefined ? await chooseEarlierJob(services, b, i.batch, i.index, { replace: i.replace }) : await chooseJob(services, b, i.index, { replace: i.replace }) };
  }));
  app.post(`${PP}/ask`, wrap(async (c) => {
    const i = await body(c, z.object({ text: z.string().trim().min(1).max(400), shotId: z.string().optional() }));
    return { job: await askJob(services, await id(c), i.text, i.shotId) };
  }));
  // placed: the timeline already has some shots put there by hand; keep them (fill in around) or start afresh.
  // others: another film is on the timeline (not from this storyboard); replace = the user said to take it away
  app.post(`${PP}/film`, wrap(async (c) => ({ job: await filmJob(services, await id(c), await body(c, z.object({ placed: z.enum(["keep", "fresh"]).optional(), others: z.enum(["replace"]).optional() }))) })));
  // 重新想：the AI took far longer than usual; stop this run and do the same again
  app.post(`${PP}/retry`, wrap(async (c) => ({ job: await retryJob(services, await id(c)) })));
  // shotId: only that shot's animation (先做这一镜的动画 → 停下这一镜)
  app.post(`${PP}/stop`, wrap(async (c) => ({ stopped: await stopJob(services, await id(c), (await body(c, z.object({ shotId: z.string().optional() }))).shotId) })));
  app.post(`${PP}/shots/:shot/animate`, wrap(async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { fine?: unknown };
    return { job: await animateJob(services, await id(c), pp(c, "shot"), { fine: body.fine === true }) };
  }));
  // an earlier version of the board (kept before a direction change or a big rewrite) comes back; the current one is kept too
  app.post(`${PP}/versions/:k/restore`, wrap(async (c) => {
    const k = Number(pp(c, "k"));
    if (!Number.isInteger(k) || k < 0 || k > 4) throw new Error("没有这一版分镜");
    return { board: await restoreVersionJob(services, await id(c), k) };
  }));
  app.post(`${PP}/transition`, wrap(async (c) => {
    const r = await transitionJob(services, await id(c), (await body(c, z.object({ transition: z.enum(["fade", "dip-black", "blur", "cut"]) }))).transition);
    return { ...(r.job ? { job: r.job } : {}), transition: r.board.compose.transition };
  }));
  // 重试 on the film card: the export after 换转场 / 换声音 did not finish (the app closed, it failed, it was stopped)
  app.post(`${PP}/reexport`, wrap(async (c) => ({ job: await exportAgainJob(services, await id(c)) })));
  app.post(`${PP}/sound`, wrap(async (c) => {
    const r = await soundJob(services, await id(c), (await body(c, z.object({ sound: Sound }))).sound);
    return { ...(r.job ? { job: r.job } : {}), sound: r.board.compose.sound };
  }));
  // a changed or added shot gets its still again (the others keep theirs)
  app.patch(`${PP}/shots/:shot`, wrap(async (c) => {
    const bid = await id(c);
    const shotId = pp(c, "shot");
    const patch = await body(c, ShotPatch);
    const n = (await boards().get(bid)).shots.findIndex((s) => s.id === shotId) + 1;
    return editAndRedraw(services, bid, `分镜：改第 ${n} 镜`, () => editOneShot(bid, shotId, patch), [shotId]);
  }));
  app.post(`${PP}/shots`, wrap(async (c) => {
    const i = await body(c, ShotPatch.extend({ picture: z.string().min(1).max(1000), after: z.string().optional() }));
    const { after, ...shot } = i;
    const bid = await id(c);
    return editAndRedraw(services, bid, "分镜：加一镜", () => addShot(bid, { ...shot, method: "code" }, after));
  }));
  app.delete(`${PP}/shots/:shot`, wrap(async (c) => {
    const bid = await id(c);
    const shotId = pp(c, "shot");
    const n = (await boards().get(bid)).shots.findIndex((s) => s.id === shotId) + 1;
    return editAndRedraw(services, bid, `分镜：删掉第 ${n} 镜`, () => removeShot(bid, shotId), [shotId]);
  }));
  /** 最近一次导出的成片（应用自己留的那份），给分镜看法播放 */
  app.get(`${PP}/video`, async (c) => {
    try {
      const b = await boards().byProject(pp(c, "pid"));
      const kept = b?.compose.exported?.path;
      const file = kept && kept.endsWith(".mp4") && existsSync(kept) ? kept : await newestExport(pp(c, "pid"));
      if (!file) return c.json({ error: "还没有导出过成片" }, 404);
      return sendFile(c, file);
    } catch (e) {
      return c.json({ error: errText(e) }, 400);
    }
  });
}

/** 这个项目最近导出的那份 mp4 */
async function newestExport(projectId: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error("无效的项目 id");
  const dir = join(EXPORTS_DIR, projectId);
  const files = existsSync(dir) ? (await readdir(dir)).filter((f) => f.endsWith(".mp4")) : [];
  const newest = (await Promise.all(files.map(async (f) => ({ f, t: (await stat(join(dir, f))).mtimeMs })))).sort((a, b) => b.t - a.t)[0];
  return newest ? join(dir, newest.f) : null;
}
