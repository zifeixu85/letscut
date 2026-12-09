/**
 * The change card's look back at an AI turn (改过的版本发一个片段到对话里，能直接看到效果，也能直接撤回用原始
 * 版本). When a turn that changed the project ends, the project as it was and as the turn left it are kept (the newest
 * KEEP_TURNS turns of each project), and the first changes are rendered at preview quality in the background: the
 * reply is there first, the clips arrive after it. Each change can be switched back on its own.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { nanoid } from "nanoid";
import { z } from "zod";
import { clipWindow, reviewChanges, type Change, type ChangeKind } from "../core/change-review.ts";
import { swapOps, type Version } from "../core/change-swap.ts";
import { Project, projectDuration } from "../core/model.ts";
import type { OpInput } from "../core/ops.ts";
import { createProject, trimToRange } from "../core/project.ts";
import { SAMPLE_PREFIX } from "./agent-flow.ts";
import { EXPORTS_DIR } from "./config.ts";
import { probe } from "./media.ts";
import { renderProject } from "./render.ts";
import { shouldRegenerateCaptions } from "./services.ts";
import type { Author, ProjectStore } from "./store.ts";
import { registerTool } from "./tools.ts";
import { writeAtomic } from "./base/json-file.ts";

/** how many AI turns of a project can still be switched back (最近 20 轮) */
export const KEEP_TURNS = 20;
/** changes rendered as soon as the turn ends; the rest when the user opens them */
const AUTO_CLIPS = 5;
const REVIEW_TAG = "aicut:review-of=";

export interface ReviewClip { status: "rendering" | "ready" | "error"; url?: string; poster?: string; error?: string }

/** One change as the chat shows it. */
export interface ReviewItem {
  id: string;
  kind: ChangeKind;
  summary: string;
  /** it changed what was there before the turn (原版已保留) */
  original: boolean;
  /** false: only 撤销这一轮 takes it back */
  alone: boolean;
  /** where it is now (seconds), for jumping there */
  at: number;
  /** which version the project shows */
  using: Version;
  clips?: Partial<Record<Version, ReviewClip>>;
}

export interface ChatReview { turnId: string; items: ReviewItem[]; keep: number; expired?: boolean }

/** What the chat needs from the conversation hub (src/server/agent.ts). */
export interface ReviewHub {
  /** update the reply of `turnId` in the project's conversation; false when it is no longer there */
  patchTurn(projectId: string, turnId: string, patch: { review: ChatReview }): Promise<boolean>;
}

let hub: ReviewHub | null = null;
export function connectReviewHub(h: ReviewHub): void { hub = h; }

interface Saved { turnId: string; at: string; before: Project; after: Project; changes: Change[]; review: ChatReview; clipsProjectId?: string }

const pack = promisify(gzip);
const unpack = promisify(gunzip);
const dirOf = (store: ProjectStore, projectId: string) => join(store.projectDir(projectId), "reviews");
const fileOf = (store: ProjectStore, projectId: string, turnId: string) => join(dirOf(store, projectId), `${turnId.replace(/[^\w-]/g, "")}.json.gz`);

/** Turns saved per project (newest first), and the work in flight, so two writes to one turn never cross. */
const saving = new Map<string, Promise<unknown>>();
const rendering = new Set<string>();
let renderQueue: Promise<void> = Promise.resolve();

async function load(store: ProjectStore, projectId: string, turnId: string): Promise<Saved> {
  const file = fileOf(store, projectId, turnId);
  if (!existsSync(file)) throw new Error(`这一轮太早了，原版已经不在（每个项目只保留最近 ${KEEP_TURNS} 轮）`);
  return JSON.parse((await unpack(await readFile(file))).toString("utf8")) as Saved;
}

async function save(store: ProjectStore, projectId: string, s: Saved): Promise<void> {
  await mkdir(dirOf(store, projectId), { recursive: true });
  await writeAtomic(fileOf(store, projectId, s.turnId), await pack(JSON.stringify(s)));
}

/** Change one turn's record (serialized per turn) and show the result in its reply. */
async function update(store: ProjectStore, projectId: string, turnId: string, change: (s: Saved) => void): Promise<Saved> {
  const key = `${projectId}:${turnId}`;
  const run = (saving.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const s = await load(store, projectId, turnId);
    change(s);
    await save(store, projectId, s);
    await hub?.patchTurn(projectId, turnId, { review: s.review });
    return s;
  });
  saving.set(key, run);
  void run.catch(() => {}).finally(() => { if (saving.get(key) === run) saving.delete(key); });
  return run;
}

/**
 * A turn ended: keep its original and edited project, put the list of changes on its reply and start rendering the
 * first few. Never fails the turn.
 */
export async function startReview(store: ProjectStore, projectId: string, turnId: string, before: Project, after: Project): Promise<ChatReview | null> {
  try {
    const changes = reviewChanges(before, after);
    if (!changes.length) return null;
    const first = new Set(changes.slice(0, AUTO_CLIPS).map((c) => c.id));
    const rendering: ReviewClip = { status: "rendering" };
    const review: ChatReview = {
      turnId, keep: KEEP_TURNS,
      items: changes.map((c) => ({
        id: c.id, kind: c.kind, summary: c.summary, original: c.original, alone: c.alone, at: Math.round(c.at.start / 1e4) / 100, using: "edited",
        ...(first.has(c.id) ? { clips: { edited: rendering, original: rendering } } : {}),
      })),
    };
    await save(store, projectId, { turnId, at: new Date().toISOString(), before, after, changes, review, clipsProjectId: `prj_${nanoid(10)}` });
    await prune(store, projectId, turnId);
    await hub?.patchTurn(projectId, turnId, { review });
    for (const id of first) queueClips(store, projectId, turnId, id, ["edited", "original"], false);
    return review;
  } catch (e) {
    console.error("change review not kept:", e);
    return null;
  }
}

/** Keep the newest KEEP_TURNS turns; older ones lose their versions and clips, and their cards say so. */
async function prune(store: ProjectStore, projectId: string, newest: string): Promise<void> {
  const file = join(dirOf(store, projectId), "index.json");
  let list: string[] = [];
  try { list = JSON.parse(await readFile(file, "utf8")) as string[]; } catch { /* the first turn */ }
  const next = [newest, ...list.filter((x) => x !== newest)];
  for (const old of next.slice(KEEP_TURNS)) {
    try {
      const s = await load(store, projectId, old);
      if (s.clipsProjectId) {
        await store.remove(s.clipsProjectId).catch(() => {});
        await rm(join(EXPORTS_DIR, s.clipsProjectId), { recursive: true, force: true }).catch(() => {});
      }
      await hub?.patchTurn(projectId, old, { review: { ...s.review, expired: true } });
    } catch { /* already gone */ }
    await rm(fileOf(store, projectId, old), { force: true });
  }
  await writeAtomic(file, JSON.stringify(next.slice(0, KEEP_TURNS)));
}

/** Render a change's clips one after another, behind whatever is already rendering (`announce`: mark them as rendering first). */
function queueClips(store: ProjectStore, projectId: string, turnId: string, changeId: string, versions: Version[], announce = true): void {
  for (const version of versions) {
    const key = `${projectId}:${turnId}:${changeId}:${version}`;
    if (rendering.has(key)) continue;
    rendering.add(key);
    if (announce) void update(store, projectId, turnId, (s) => setClip(s, changeId, version, { status: "rendering" })).catch(() => {});
    renderQueue = renderQueue.then(async () => {
      try {
        const clip = await renderClip(store, projectId, turnId, changeId, version);
        await update(store, projectId, turnId, (s) => setClip(s, changeId, version, { status: "ready", ...clip }));
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        await update(store, projectId, turnId, (s) => setClip(s, changeId, version, { status: "error", error })).catch(() => {});
      } finally {
        rendering.delete(key);
      }
    });
  }
}

function setClip(s: Saved, changeId: string, version: Version, clip: ReviewClip): void {
  s.review.items = s.review.items.map((i) => (i.id === changeId ? { ...i, clips: { ...i.clips, [version]: clip } } : i));
}

/** The stretch around one change, from the original or the edited project, at preview quality. */
async function renderClip(store: ProjectStore, projectId: string, turnId: string, changeId: string, version: Version): Promise<{ url: string; poster: string }> {
  const s = await load(store, projectId, turnId);
  const change = s.changes.find((c) => c.id === changeId);
  if (!change) throw new Error("找不到这一处改动");
  const clipsId = s.clipsProjectId ?? (await update(store, projectId, turnId, (x) => { x.clipsProjectId ??= `prj_${nanoid(10)}`; })).clipsProjectId!;
  await ensureClipsProject(store, clipsId, projectId);
  const source = version === "original" ? s.before : s.after;
  const win = clipWindow(change, { before: projectDuration(s.before), after: projectDuration(s.after) })[version === "original" ? "before" : "after"];
  // the stretch is a project of its own while it renders: the caption renderer loads it from the server by id
  const workId = `${clipsId}-${changeId}-${version}`;
  const work = Project.parse({ ...trimToRange(source, win.start, win.end), id: workId, name: `${SAMPLE_PREFIX}改动片段`, memory: [`${REVIEW_TAG}${projectId}`] });
  const out = join(store.projectDir(clipsId), `${turnId}-${changeId}-${version}.mp4`);
  try {
    await mkdir(store.projectDir(workId), { recursive: true });
    await writeAtomic(join(store.projectDir(workId), "project.json"), JSON.stringify(work));
    await renderProject(work, { quality: "preview", output: out });
  } finally {
    await store.remove(workId).catch(() => {});
    await rm(join(EXPORTS_DIR, workId), { recursive: true, force: true }).catch(() => {});
  }
  const asset = { ...(await probe(out, "footage")), name: `${version === "original" ? "原来的" : "改后的"}.mp4` };
  await store.edit(clipsId, [{ type: "addAssets", assets: [asset] }], { author: "system", label: "改动片段" });
  return { url: `/media/${clipsId}/${asset.id}`, poster: `/media/${clipsId}/${asset.id}/poster.jpg` };
}

/** The rendered clips live in a hidden project of their own (one per turn), so the media routes serve them. */
async function ensureClipsProject(store: ProjectStore, id: string, projectId: string): Promise<void> {
  const file = join(store.projectDir(id), "project.json");
  if (existsSync(file)) return;
  const base = createProject(`${SAMPLE_PREFIX}改动片段`);
  const p = Project.parse({ ...base, id, memory: [`${REVIEW_TAG}${projectId}`] });
  await mkdir(store.projectDir(id), { recursive: true });
  await writeAtomic(file, JSON.stringify(p, null, 1));
}

/**
 * Show one change as `version` in the project: 「用回原来的」 / 「换成改后的」. When what it touched was changed again
 * after the turn, nothing happens until `force` (the card asks first).
 */
export async function useVersion(store: ProjectStore, o: { projectId: string; turnId: string; changeId: string; version: Version; force: boolean; author: Author }): Promise<{ done: boolean; changedLater?: boolean; message?: string }> {
  const s = await load(store, o.projectId, o.turnId);
  const change = s.changes.find((c) => c.id === o.changeId);
  if (!change) throw new Error("找不到这一处改动");
  const current = await store.get(o.projectId);
  const swap = swapOps(change, s.before, s.after, current, o.version);
  if (swap.changedLater && !o.force) return { done: false, changedLater: true, message: "这一处后来又改过，换回会盖掉后来的改动" };
  const ops: OpInput[] = [...swap.ops];
  if (change.kind === "cut" && ops.length && shouldRegenerateCaptions(current)) ops.push({ type: "generateCaptions" });
  if (ops.length) {
    const what = change.summary.replace(/^[\d:–]+\s*/, "");
    await store.edit(o.projectId, ops, { author: o.author, label: `${o.version === "original" ? "用回原来的" : "换成改后的"}：${what.length > 24 ? `${what.slice(0, 24)}…` : what}` });
  }
  await update(store, o.projectId, o.turnId, (x) => { x.review.items = x.review.items.map((i) => (i.id === o.changeId ? { ...i, using: o.version } : i)); });
  return { done: true };
}

const ProjectId = z.string().describe("项目 id，如 prj_xxx");

registerTool({
  name: "use_change_version",
  title: "改动换回原来的 / 改后的",
  description: "Switch one change of an earlier AI turn between the original (as before that turn) and the edited version, on its own — the change card in the editor's chat calls this when the user clicks 「用回原来的」 / 「换成改后的」. `turnId` and `change` (e.g. c2) come from that card. Returns changedLater=true without changing anything when the place was edited again after the turn; call again with force=true only after the user agreed.",
  input: z.object({ projectId: ProjectId, turnId: z.string(), change: z.string(), version: z.enum(["original", "edited"]), force: z.boolean().default(false) }),
  mutates: true,
  handler: (ctx, i) => useVersion(ctx.services.store, { projectId: i.projectId, turnId: i.turnId, changeId: i.change, version: i.version, force: i.force, author: ctx.author }),
});

registerTool({
  name: "show_change_clip",
  title: "渲染改动的对比片段",
  description: "Render the before / after clips of one change of an earlier AI turn (the editor's change card asks for this when the user opens a change that has none yet). Rendering runs in the background at preview quality; the card shows the clips when they are ready.",
  input: z.object({ projectId: ProjectId, turnId: z.string(), change: z.string() }),
  handler: async (ctx, i) => {
    const s = await load(ctx.services.store, i.projectId, i.turnId);
    const item = s.review.items.find((x) => x.id === i.change);
    if (!item) throw new Error("找不到这一处改动");
    const missing = (["edited", "original"] as const).filter((v) => item.clips?.[v]?.status !== "ready");
    queueClips(ctx.services.store, i.projectId, i.turnId, i.change, missing);
    return { queued: missing };
  },
});
