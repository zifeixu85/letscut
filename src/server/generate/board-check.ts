import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ACTIVE_TAKE, type GenItem } from "../../core/generate/plan.ts";
import { anchorSheet, anchorsIn, tag, type BoardAnchor } from "../../core/generate/storyboard.ts";
import type { Asset, AssetKind, Project } from "../../core/model.ts";
import type { CastRef, PlaceRef, ShotReview } from "../../core/storyboard/contract.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import type { Services } from "../services.ts";
import { runStructured } from "../structured.ts";
import { centerFor } from "./center.ts";
import { frameAt, framesDir } from "./client.ts";

/**
 * The storyboard's checks that look at pictures: every picture a card
 * names must really be in the project before anything is sent (引用的素材必须真实存在，名字或占位路径不算数);
 * the consistency check of what was made against the anchors' sheets; and 出几版让 AI 挑一版. The last two ask the
 * user's AI: free of credits, their tokens counted in the ledger.
 */

/** A picture a card names, and what it is for (said when it is missing). */
export interface Wanted { id: string; what: string }

/** Pictures a card names that are not real pictures of the project: all of them, said at once. */
export class MissingPictures extends Error {
  constructor(readonly items: string[]) {
    super(`引用的素材要是项目里真实存在的文件，先导入或换掉再出卡：${items.join("；")}`);
  }
}

/** Every wanted picture is an asset of the project, of the right kind, and its file is there; otherwise MissingPictures. */
export function realPictures(project: Project, wanted: readonly Wanted[], kinds: readonly AssetKind[] = ["image"]): void {
  const bad: string[] = [];
  const seen = new Set<string>();
  for (const w of wanted) {
    if (seen.has(w.id)) continue;
    seen.add(w.id);
    const a = project.assets.find((x) => x.id === w.id);
    const id = w.id.length > 40 ? `${w.id.slice(0, 40)}…` : w.id;
    if (!a) bad.push(`${w.what}（「${id}」不是这个项目里的素材）`);
    else if (!kinds.includes(a.kind)) bad.push(`${w.what}（「${a.name}」不是${kinds.includes("video") ? "图片或视频" : "图片"}）`);
    else if (!existsSync(a.path)) bad.push(`${w.what}（「${a.name}」的文件已经不在了）`);
  }
  if (bad.length) throw new MissingPictures(bad);
}

/** One picture of a file: a picture itself, or the frame of a video at a point of it (µs). */
async function still(projectId: string, asset: Asset, atUs = 0): Promise<{ file: string; data: Buffer }> {
  if (asset.kind === "image") return { file: asset.path, data: await readFile(asset.path) };
  const { file } = await frameAt(projectId, asset, atUs);
  const path = join(framesDir(projectId), file);
  return { file: path, data: await readFile(path) };
}

/** The frames side by side in one picture (the small sheet a review shows, one candidate of a pick). */
async function sheetOf(projectId: string, files: string[]): Promise<string | undefined> {
  if (files.length <= 1) return files[0];
  const out = join(framesDir(projectId), `${createHash("sha1").update(files.join("|")).digest("hex").slice(0, 16)}.jpg`);
  const scale = files.map((_, k) => `[${k}]scale=-2:360[s${k}]`).join(";");
  const ins = files.map((_, k) => `[s${k}]`).join("");
  await run(FFMPEG, ["-y", "-v", "error", ...files.flatMap((f) => ["-i", f]), "-filter_complex", `${scale};${ins}hstack=inputs=${files.length}`, "-q:v", "3", out]);
  return out;
}

/** Where in a video (or a shot's part of it) the check looks: early, middle, late. */
const LOOKS = [0.15, 0.5, 0.85];

/** The points (seconds) a video is looked at, within [from, to] when a shot is a part of it. */
function lookTimes(asset: Asset, from?: number, to?: number): number[] {
  if (asset.kind !== "video") return [0];
  const end = asset.duration / 1e6;
  const a = Math.max(0, Math.min(from ?? 0, end));
  const b = Math.max(a, Math.min(to ?? end, end));
  return LOOKS.map((x) => Math.round((a + (b - a) * x) * 10) / 10);
}

const Findings = z.object({
  findings: z.array(z.object({
    at: z.number().min(0).optional(),
    what: z.string().min(1).max(300),
    kind: z.enum(["observed", "inferred", "unknown"]),
    fix: z.string().max(300).optional(),
  })).max(12),
});

/** What to check a shot against: its anchors (or the first version's characters and place). */
export interface CheckAsk {
  projectId: string;
  assetId: string;
  label: string;
  anchors?: BoardAnchor[];
  cast?: CastRef[];
  place?: PlaceRef;
  /** the shot's part of a video made with others (seconds), from BoardPiece */
  in?: number;
  out?: number;
  signal?: AbortSignal;
}

/** At most this many sheet pictures go to one check: two of each anchor, one of a place. */
const CHECK_REFS = 8;

/**
 * 一致性检查: a few frames of what was made (a storyboard frame, or a shot's video early, middle and late) set beside the
 * anchors' sheets, and the AI says where a person, a thing or the place drifted — what it saw, when, and the smallest fix
 * for a reroll. Anchors without pictures (a palette, a style) are checked by their words.
 */
export async function checkShot(services: Services, input: CheckAsk): Promise<ShotReview> {
  const project = await services.store.get(input.projectId);
  realPictures(project, [{ id: input.assetId, what: `要检查的「${input.label}」` }], ["image", "video"]);
  const asset = project.assets.find((a) => a.id === input.assetId)!;
  const anchors = anchorsIn(input);
  const sheets = anchors.flatMap((a) => {
    const sheet = anchorSheet(a.kind);
    if (sheet === "none") return [];
    return a.refAssetIds.slice(0, sheet === "place" ? 1 : 2).map((id, k) => ({ id, what: `${a.kind}「${tag(a).slice(1)}」的${sheet === "place" ? "参考图" : "设定图"}${k ? ` ${k + 1}` : ""}` }));
  }).slice(0, CHECK_REFS);
  realPictures(project, sheets);
  const worded = anchors.filter((a) => anchorSheet(a.kind) === "none").map((a) => `${tag(a)}：${a.look}`);
  if (!sheets.length && !worded.length) return { findings: [] };
  const refs = [];
  for (const s of sheets) refs.push({ what: s.what, data: (await still(project.id, project.assets.find((a) => a.id === s.id)!)).data });
  const times = lookTimes(asset, input.in, input.out);
  const start = asset.kind === "video" ? Math.max(0, input.in ?? 0) : 0;
  const frames = [];
  for (const t of times) frames.push(await still(project.id, asset, Math.round(t * 1e6)));
  const at = (t: number) => Math.round((t - start) * 10) / 10;
  const list = [...refs.map((r, k) => `第 ${k + 1} 张：${r.what}`), ...times.map((t, k) => `第 ${refs.length + k + 1} 张：这一镜${asset.kind === "video" ? `第 ${at(t)} 秒` : "的分镜图"}`)].join("\n");
  const prompt = [
    `你在检查 AI 生成的「${input.label}」和设定是否一致。图片依次是：`, list,
    worded.length ? `另外这些没有图，照文字守住：${worded.join("；")}` : "",
    "逐张对照参考图，只报告亲眼看到的问题：人物的脸型、发型、发色、服装、身材比例；物件和产品的形状、颜色、材质、标志；场景的布局、主要物件、光线色调；配色和画风。有没有多出来的文字、变形的手或脸、多出来的人。",
    "每个问题写：at（这一镜第几秒，分镜图写 0）、what（具体哪里不一样，用大白话）、kind（observed 亲眼看到 / inferred 推断 / unknown 拿不准）、fix（重抽时提示词里要加的一句话，写具体，如「红色短发、蓝色连帽卫衣」）。",
    "一致就返回空的 findings。",
  ].filter(Boolean).join("\n");
  const r = await runStructured(prompt, Findings, { images: [...refs.map((x) => x.data), ...frames.map((f) => f.data)], usage: { projectDir: services.store.projectDir(project.id), label: `一致性检查：${input.label}` }, ...(input.signal ? { signal: input.signal } : {}) });
  const sheet = await sheetOf(project.id, frames.map((f) => f.file)).catch(() => undefined);
  return { ...(sheet ? { sheet } : {}), findings: r.findings };
}

// ---------- 出几版让 AI 挑一版 ----------

const Pick = z.object({ best: z.number().int().min(1), why: z.string().min(1).max(200) });

const madeOf = (item: GenItem) => item.results.filter((t) => t.status === "done" && t.assetId);

/** The AI picked among every version finished so far (a version retried and made after the pick is weighed again). */
export const pickCurrent = (item: GenItem): boolean => Boolean(item.board?.picked && (item.board.picked.among ?? 0) >= madeOf(item).length);

/** An item asks the AI to pick among its versions, all of them are finished, and it has not picked among them yet. */
export const needsPick = (item: GenItem): boolean =>
  item.board?.choose === "ai" && !pickCurrent(item) && !item.results.some((t) => ACTIVE_TAKE.includes(t.status)) && madeOf(item).length > 0;

const picking = new Map<string, Promise<{ takeId: string; why: string } | null>>();

/**
 * 挑一版: the finished versions of an item side by side (a video as three of its frames), with the pictures it was made
 * from, and the AI says which one follows the words and the references best. Kept on the item, so it is asked once; when
 * the AI cannot answer, the newest version is used and the card says so.
 */
export function pickBest(services: Services, projectId: string, planId: string, itemId: string, signal?: AbortSignal): Promise<{ takeId: string; why: string } | null> {
  const key = `${projectId}/${planId}/${itemId}`;
  const running = picking.get(key);
  if (running) return running;
  const job = choose(services, projectId, planId, itemId, signal).finally(() => picking.delete(key));
  picking.set(key, job);
  return job;
}

async function choose(services: Services, projectId: string, planId: string, itemId: string, signal?: AbortSignal): Promise<{ takeId: string; why: string } | null> {
  const c = centerFor(services);
  const item = (await c.get(projectId, planId)).items.find((i) => i.id === itemId);
  if (!item?.board) return null;
  if (pickCurrent(item)) return item.board.picked!;
  if (!needsPick(item)) return null;
  const done = madeOf(item);
  let pick: { takeId: string; why: string; among: number };
  if (done.length === 1) pick = { takeId: done[0]!.id, why: "只有这一版做成了", among: 1 };
  else {
    try {
      pick = { ...await askPick(services, projectId, item, done.map((t) => ({ takeId: t.id, assetId: t.assetId! })), signal), among: done.length };
    } catch (e) {
      // stopped: nothing is kept, the next look asks again; otherwise the newest version, said plainly (no raw error or path)
      if (signal?.aborted) return null;
      console.error("storyboard pick failed", e);
      pick = { takeId: done.at(-1)!.id, why: "AI 没挑成，先用最新一版", among: done.length };
    }
  }
  await c.update(projectId, planId, (plan) => {
    const it = plan.items.find((i) => i.id === itemId);
    if (it?.board && !pickCurrent(it)) it.board.picked = pick;
  });
  return pick;
}

async function askPick(services: Services, projectId: string, item: GenItem, done: Array<{ takeId: string; assetId: string }>, signal?: AbortSignal): Promise<{ takeId: string; why: string }> {
  const project = await services.store.get(projectId);
  const dir = framesDir(projectId);
  const given = [...(item.first ? [item.first] : []), ...(item.references ?? [])].slice(0, 6);
  const refs = await Promise.all(given.map((f) => readFile(join(dir, f.file))));
  const candidates = [];
  for (const d of done) {
    const asset = project.assets.find((a) => a.id === d.assetId);
    if (!asset) throw new Error("有一版不在项目里了");
    const frames = [];
    for (const t of lookTimes(asset)) frames.push((await still(projectId, asset, Math.round(t * 1e6))).file);
    const file = await sheetOf(projectId, frames);
    candidates.push(await readFile(file!));
  }
  const list = [
    ...given.map((_, k) => `第 ${k + 1} 张：${item.first && k === 0 ? "首帧（视频从它开始）" : "参考图"}`),
    ...done.map((_, k) => `第 ${given.length + k + 1} 张：候选 ${k + 1}${item.kind === "video" ? "（前、中、后三帧）" : ""}`),
  ].join("\n");
  const prompt = [
    `同一个要求做了 ${done.length} 版，挑最好的一版。要求是：`, item.prompt.slice(0, 1500), "图片依次是：", list,
    "挑最照要求画、和参考图最一致（人物的脸和衣服、物件的形状和颜色、场景）、没有变形的手脸、没有多出来的文字的那一版。",
    `返回 best（候选的序号，1 到 ${done.length}）和 why（一句大白话，说它好在哪、别的差在哪）。`,
  ].join("\n");
  const r = await runStructured(prompt, Pick, { images: [...refs, ...candidates], usage: { projectDir: services.store.projectDir(projectId), label: `挑一版：${item.label}` }, ...(signal ? { signal } : {}) });
  if (!Number.isInteger(r.best) || r.best < 1 || r.best > done.length) return { takeId: done.at(-1)!.takeId, why: "AI 给的序号对不上，先用最新一版" };
  return { takeId: done[r.best - 1]!.takeId, why: r.why };
}
