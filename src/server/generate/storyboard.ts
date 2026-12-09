import { existsSync } from "node:fs";
import { nanoid } from "nanoid";
import { fitParams, nearestRatio, type ModelInfo } from "../../core/generate/models.ts";
import { groupOf, round2, type GenFrame, type GenItem, type GenUse } from "../../core/generate/plan.ts";
import { recommend } from "../../core/generate/recommend.ts";
import {
  anchorRef, anchorSheet, anchorsIn, BOARD_IMAGE_MODELS, castRef, framePrompt, leadsInto, MAX_BEST, maxReferences, MULTI_SHOT, placeRef,
  referencesNote, segmentPrompt, segmentsOf, SHEET_USE, sheetPrompt, shotPictures, shotRef, slicesOf, tag, unboundNames, videoPrompt,
  type BoardAnchor, type BoardPart, type BoardSlice, type BoardTag, type MultiShot,
} from "../../core/generate/storyboard.ts";
import type { Project } from "../../core/model.ts";
import type { AnchorRef, CastRef, PlaceRef, ShotSpec } from "../../core/storyboard/contract.ts";
import type { Services } from "../services.ts";
import type { ToolContext } from "../tools.ts";
import { realPictures, type Wanted } from "./board-check.ts";
import { centerFor, type GenerationCenter } from "./center.ts";
import { estimateCredits, generationModels, saveFrame, type GenerationModels } from "./client.ts";
import { card } from "./propose.ts";
import { generationRecords } from "./records.ts";
import { rerollItem } from "./reroll.ts";

export { boardPieces, shotResult, watchBoard, type BoardPiece, type BoardVersion } from "./board.ts";
export { checkShot, MissingPictures, pickBest, type CheckAsk } from "./board-check.ts";

/**
 * AI 生图生视频 for the storyboard workbench: a sheet for every anchor that
 * needs one (a person, a product, a mascot, a place; a state of one drawn from its pictures), one card with every shot's
 * storyboard frame (its anchors bound to their pictures by 「@名字」), one card turning the confirmed frames into video
 * (two to four small shots in one call where the model can, the next shot's frame as the last frame where the shots run
 * on), a reroll of one shot, and optionally a few versions for the AI to pick from. Nothing here spends: each function
 * puts a card in the dock and the user confirms it in the app window; results are found again by their ref.
 */

/** A card made for the storyboard: its id, what each item is for, and the anchors that got no sheet and why. */
export interface BoardCard {
  planId: string;
  items: Array<{ itemId: string; ref: string; part: BoardPart; label: string; credits: number | null; takes: number; notes?: string[]; refs?: string[] }>;
  skipped?: Array<{ ref: string; name: string; why: string }>;
}

/** Without a conversation the card shows in the dock only. */
const asUser = (services: Services): ToolContext => ({ author: "user", services, surface: "host" });

const pathOf = (p: Project, id: string): string => p.assets.find((x) => x.id === id)!.path;

/** The picture model for sheets and frames: the first of BOARD_IMAGE_MODELS this account has, else its default. */
function boardImageModel(catalog: GenerationModels): { model: string; name: string } {
  const info = catalog.canChoose ? BOARD_IMAGE_MODELS.map((k) => catalog.image.models.find((m) => m.key === k)).find(Boolean) : undefined;
  const model = info?.key ?? catalog.image.default ?? "image";
  return { model, name: info?.name ?? catalog.image.models.find((m) => m.key === model)?.name ?? model };
}

/** What a picture shows, for the model's record (a person over a product over a place). */
function useOf(anchors: readonly BoardAnchor[]): GenUse | undefined {
  const kinds = anchors.map((a) => anchorSheet(a.kind));
  return kinds.includes("living") ? "people" : kinds.includes("thing") ? "product" : kinds.includes("place") ? "scenery" : undefined;
}

/** 出几版让 AI 挑一版: N versions of the request, the AI picks one; the card says what the extra versions cost. */
function chooseAmong(item: GenItem, best?: number): GenItem {
  const n = Math.min(MAX_BEST, Math.max(1, Math.round(best ?? 1)));
  if (n < 2 || !item.board) return item;
  const more = item.credits === null ? `多花 ${n - 1} 倍` : `多花 ${round2(item.credits * (n - 1))} 积分`;
  return { ...item, takes: n, board: { ...item.board, choose: "ai" }, notes: [...(item.notes ?? []), `出 ${n} 版让 AI 挑一版：${more}`] };
}

interface PictureAsk { label: string; prompt: string; refs: string[]; ratio: string; use?: GenUse; board: BoardTag; best?: number; notes?: string[] }

async function pictureItem(project: Project, projectDir: string, catalog: GenerationModels, ask: PictureAsk): Promise<GenItem> {
  if (!catalog.image.enabled) throw new Error("这个账号还没开通 AI 图片");
  const { model, name } = boardImageModel(catalog);
  const info = catalog.image.models.find((m) => m.key === model);
  const notes: string[] = [...(ask.notes ?? [])];
  const note = referencesNote(model, name, ask.refs.length);
  if (note && !notes.includes(note)) notes.push(note);
  const references: GenFrame[] = [];
  for (const id of ask.refs.slice(0, maxReferences(model))) references.push(await saveFrame(project, pathOf(project, id), projectDir));
  const fit = fitParams(info, "image", { size: ask.ratio }, project.settings);
  notes.push(...fit.notes);
  const item: GenItem = {
    id: `gi_${nanoid(8)}`, label: ask.label, kind: "image", prompt: ask.prompt, model, params: fit.params, takes: 1, credits: null, status: "pending", results: [],
    board: ask.board, ...(ask.use ? { use: ask.use } : {}), ...(references.length ? { references } : {}), ...(notes.length ? { notes } : {}),
  };
  try { item.credits = await estimateCredits("image", model, item.params, { references: references.length, promptChars: item.prompt.length }); } catch (e) { item.estimateError = e instanceof Error ? e.message : String(e); }
  return chooseAmong(item, ask.best);
}

async function put(c: GenerationCenter, ctx: ToolContext, projectId: string, title: string, items: GenItem[], skipped?: BoardCard["skipped"]): Promise<BoardCard> {
  const r = await card(c, ctx, projectId, { title }, items);
  return {
    planId: r.plan.id,
    items: items.map((i) => ({
      itemId: i.id, ref: i.board!.ref, part: i.board!.part, label: i.label, credits: i.credits, takes: i.takes,
      ...(i.notes?.length ? { notes: i.notes } : {}), ...(i.board!.slices ? { refs: i.board!.slices.map((s) => s.ref) } : {}),
    })),
    ...(skipped?.length ? { skipped } : {}),
  };
}

/** What to make sheets for: anchors (any kind, states too), or the first version's characters and places. */
export interface SheetsAsk {
  projectId: string;
  storyboardId: string;
  anchors?: BoardAnchor[];
  /** other anchors of the storyboard that already have sheets: a state is drawn from the pictures of the anchor as it is */
  known?: AnchorRef[];
  cast?: CastRef[];
  places?: PlaceRef[];
  style?: string;
  /** 出几版让 AI 挑一版 (2–4; off by default) */
  best?: number;
}

/**
 * 锚点设定图: one sheet per anchor — a person, animal or mascot a turnaround with expressions, a product or thing a
 * turnaround of the object, a place a wide empty view; a palette or a style none (kept by its words). A state (a change
 * of clothes, damage) is drawn from the pictures of the anchor as it is, changed only as its look says. Pictures already
 * on an anchor (a photo of the real person, of the real product) go with it as references.
 */
export async function proposeSheets(services: Services, input: SheetsAsk, ctx = asUser(services)): Promise<BoardCard> {
  const project = await services.store.get(input.projectId);
  const sb = input.storyboardId;
  const asks: Array<{ a: BoardAnchor; ref: string; part: BoardPart; label: string }> = [
    ...(input.cast ?? []).map((x) => ({ a: { ...x, kind: "人物" }, ref: castRef(sb, x.id), part: "cast" as const, label: `角色卡：${x.name}` })),
    ...(input.places ?? []).map((x) => ({ a: { ...x, kind: "地点" }, ref: placeRef(sb, x.id), part: "place" as const, label: `场景卡：${x.name}` })),
    ...(input.anchors ?? []).map((a) => ({ a, ref: anchorRef(sb, a.id), part: "anchor" as const, label: `${a.kind}：${a.name}${a.state ? `（${a.state}）` : ""}` })),
  ];
  const pool = [...(input.anchors ?? []), ...(input.known ?? [])];
  const skipped: NonNullable<BoardCard["skipped"]> = [];
  const todo: Array<(typeof asks)[number] & { base?: AnchorRef; refs: string[] }> = [];
  for (const ask of asks) {
    const { a } = ask;
    const skip = (why: string) => skipped.push({ ref: ask.ref, name: tag(a).slice(1), why });
    if (anchorSheet(a.kind) === "none") { skip("配色、画风这类照文字保持，不出图"); continue; }
    const base = a.stateOf ? pool.find((x) => x.id === a.stateOf && x.id !== a.id) : undefined;
    if (a.stateOf && !base) { skip("找不到它原样的那条锚点"); continue; }
    if (base && !base.refAssetIds.length) { skip(`等「${base.name}」的设定图做好再出这个状态`); continue; }
    todo.push({ ...ask, ...(base ? { base } : {}), refs: [...new Set([...(base?.refAssetIds ?? []), ...a.refAssetIds])] });
  }
  realPictures(project, todo.flatMap((x) => x.refs.map((id): Wanted => ({ id, what: `${tag(x.a)} 的参考图` }))));
  if (!todo.length) throw new Error(skipped.length ? `没有要出设定图的：${skipped.map((s) => `${s.name}（${s.why}）`).join("；")}` : "没有要出设定图的锚点");
  const catalog = await generationModels();
  const dir = services.store.projectDir(project.id);
  const items: GenItem[] = [];
  for (const x of todo) {
    const sheet = anchorSheet(x.a.kind) as Exclude<ReturnType<typeof anchorSheet>, "none">;
    items.push(await pictureItem(project, dir, catalog, {
      label: x.label, prompt: sheetPrompt(x.a, input.style, x.base), refs: x.refs,
      ratio: sheet === "place" ? nearestRatio(project.settings.width, project.settings.height) : "16:9", use: SHEET_USE[sheet],
      board: { ref: x.ref, part: x.part }, ...(input.best ? { best: input.best } : {}),
    }));
  }
  const title = input.anchors?.length ? `设定图：${items.length} 张` : "角色卡和场景卡";
  return put(centerFor(services), ctx, project.id, title, items, skipped);
}

/** Shots of one storyboard, in order. */
function sameBoard(specs: readonly ShotSpec[]): { projectId: string; storyboardId: string } {
  const first = specs[0];
  if (!first) throw new Error("没有镜头");
  if (specs.some((s) => s.projectId !== first.projectId || s.storyboardId !== first.storyboardId)) throw new Error("一张卡只放同一个分镜的镜头");
  return { projectId: first.projectId, storyboardId: first.storyboardId };
}

/**
 * 分镜图: one card, an item per shot, each with the pictures of the anchors in it (most important first, as many as the
 * model takes) and its prompt naming which picture shows whom. Every picture named must be in the project.
 */
export async function proposeShotFrames(services: Services, specs: ShotSpec[], ctx = asUser(services), opts: { best?: number } = {}): Promise<BoardCard> {
  const { projectId } = sameBoard(specs);
  const project = await services.store.get(projectId);
  const catalog = await generationModels();
  const { model, name } = boardImageModel(catalog);
  const plans = specs.map((spec) => {
    // the previous shot's confirmed frame, when there is one already (a frame made again): its light and colour carry on
    const before = spec.previous ? specs.find((s) => s.shotId === spec.previous!.shotId)?.frameAssetId ?? spec.previous.assetId : undefined;
    const was = before ? project.assets.find((a) => a.id === before) : undefined;
    const previous = was?.kind === "image" && existsSync(was.path) ? before : undefined;
    const pictures = shotPictures(spec, previous);
    return { spec, pictures, sent: pictures.slice(0, maxReferences(model)) };
  });
  realPictures(project, plans.flatMap(({ spec, sent }) => sent.map((p): Wanted => ({ id: p.assetId, what: `镜 ${spec.index} 里 ${p.what} 的参考图` }))));
  const items: GenItem[] = [];
  for (const { spec, pictures, sent } of plans) {
    const left = referencesNote(model, name, pictures.length);
    const unbound = unboundNames(spec).map((n) => `「@${n}」不是这一镜的锚点，只按文字画`);
    const use = useOf(anchorsIn(spec));
    items.push(await pictureItem(project, services.store.projectDir(projectId), catalog, {
      label: `镜 ${spec.index} 分镜图`, prompt: framePrompt(spec, sent), refs: sent.map((p) => p.assetId), ratio: nearestRatio(spec.width, spec.height),
      ...(use ? { use } : {}), board: { ref: shotRef(spec.storyboardId, spec.shotId), part: "frame" },
      notes: [...(left ? [left] : []), ...unbound], ...(opts.best ? { best: opts.best } : {}),
    }));
  }
  return put(centerFor(services), ctx, projectId, `分镜图：${specs.length} 镜`, items);
}

/** How the shots of a video card go to the model. */
export interface VideoOptions {
  /**
   * off (default, until the storyboard places a shot by its in / out): one shot per call; auto: two to four small shots in
   * one call where a model can; or the shot ids per call, in order
   */
  together?: "auto" | "off" | string[][];
  /** 出几版让 AI 挑一版 (2–4; off by default) */
  best?: number;
}

/** How many shots and seconds one call of this model holds: its multi-shot limit, within the lengths it really makes. */
function limitOf(m: ModelInfo): MultiShot {
  const own = MULTI_SHOT[m.key] ?? { most: 1, seconds: 0 };
  const p = m.params?.find((x) => x.name === "duration");
  const lengths = (p?.values ?? []).filter((v): v is number => typeof v === "number");
  const max = p?.max ?? (lengths.length ? Math.max(...lengths) : own.seconds);
  return { most: own.most, seconds: Math.min(own.seconds, max) };
}

/** The widest limits of the multi-shot models offered (the shots of one call must fit the model chosen). */
const widest = (models: readonly ModelInfo[]): MultiShot => models.map(limitOf).reduce<MultiShot>((w, l) => ({ most: Math.max(w.most, l.most), seconds: Math.max(w.seconds, l.seconds) }), { most: 1, seconds: 0 });

const fitsIn = (group: readonly ShotSpec[], limit: MultiShot): boolean => group.length <= limit.most && group.reduce((s, x) => s + x.seconds, 0) <= limit.seconds + 0.001;

/** The shot ids per call the storyboard asked for: every shot once, in order, each call within the limits. */
function askedGroups(specs: readonly ShotSpec[], groups: readonly string[][], limit: MultiShot): ShotSpec[][] {
  const flat = groups.flat();
  if (groups.some((g) => !g.length) || flat.length !== specs.length || flat.some((id, k) => id !== specs[k]!.shotId)) throw new Error("together 要按镜头顺序，把每一镜正好放一次");
  let k = 0;
  return groups.map((g) => {
    const part = specs.slice(k, k + g.length);
    k += g.length;
    if (part.length > 1 && !fitsIn(part, limit)) {
      throw new Error(`镜 ${part[0]!.index}–${part.at(-1)!.index} 放不进一次调用：最多 ${limit.most} 镜、${limit.seconds} 秒`);
    }
    return part;
  });
}

interface VideoAsk { group: ShotSpec[]; next?: ShotSpec; model: string; resolution?: unknown; use?: GenUse; best?: number; notes?: string[] }

/** One call: a shot from its frame, or several small shots in time slices from the first one's frame. */
async function videoItem(project: Project, dir: string, catalog: GenerationModels, ask: VideoAsk): Promise<GenItem> {
  const { group, next, model } = ask;
  const lead = group[0]!;
  const tail = group.at(-1)!;
  const info = catalog.video.models.find((m) => m.key === model);
  if (info?.modes && !info.modes.includes("image")) throw new Error(`${info.name} 不能从分镜图生视频，换一个模型`);
  const frame = (s: ShotSpec) => saveFrame(project, pathOf(project, s.frameAssetId!), dir);
  const first = await frame(lead);
  const last = leadsInto(tail, next) ? await frame(next!) : undefined;
  const sum = group.reduce((s, x) => s + x.seconds, 0);
  const want = { duration: Math.max(1, Math.ceil(sum - 0.001)), aspect_ratio: nearestRatio(lead.width, lead.height), audio: false };
  const fit = fitParams(info, "video", { ...want, ...(ask.resolution ? { resolution: ask.resolution as string } : {}) }, project.settings, "final");
  const duration = Number(fit.params.duration ?? want.duration);
  const notes = [...(ask.notes ?? []), ...fit.notes];
  let slices: BoardSlice[] | undefined;
  if (group.length > 1) {
    if (duration + 0.5 < sum) throw new Error(`镜 ${lead.index}–${tail.index} 共 ${Math.round(sum * 10) / 10} 秒，${info?.name ?? model} 一次最长 ${duration} 秒，要分开出`);
    const parts = slicesOf(group, duration);
    slices = [];
    for (const [k, s] of group.entries()) {
      const after = group[k + 1] ?? next;
      const ends = leadsInto(s, after);
      slices.push({
        ref: shotRef(s.storyboardId, s.shotId), label: `镜 ${s.index}`, ...parts[k]!, prompt: videoPrompt(s, ends),
        first: k === 0 ? first : await frame(s), ...(ends ? { last: k === group.length - 1 ? last! : await frame(after!) } : {}),
      });
    }
    const others = group.slice(1).map((s) => `镜 ${s.index}`).join("、");
    notes.unshift(`一次出 ${group.length} 个小镜头，提示词按时间切片写；${others} 的分镜图只按文字参考（一次调用只收首尾两张图）`);
  }
  const item: GenItem = {
    id: `gi_${nanoid(8)}`, label: group.length > 1 ? `镜 ${lead.index}–${tail.index}（一次出 ${group.length} 镜）` : `镜 ${lead.index}`, kind: "video",
    prompt: group.length > 1 ? segmentPrompt(group, duration, Boolean(last)) : videoPrompt(lead, Boolean(last)), model, params: fit.params, stage: "final",
    takes: 1, credits: null, status: "pending", results: [], first, ...(last ? { last } : {}), ...(ask.use ? { use: ask.use } : {}),
    board: { ref: shotRef(lead.storyboardId, lead.shotId), part: "video", ...(slices ? { slices } : {}) }, ...(notes.length ? { notes } : {}),
  };
  try { item.credits = await estimateCredits("video", model, item.params, { first: true, last: Boolean(last), promptChars: item.prompt.length }); } catch (e) { item.estimateError = e instanceof Error ? e.message : String(e); }
  return chooseAmong(item, ask.best);
}

/**
 * 按分镜图生视频: one card. With `together`, consecutive small shots go two to four into one call where the account has a
 * model that makes several shots from time slices (8–15 seconds a call; MULTI_SHOT), the first shot's frame as the first
 * frame; otherwise one shot per call from its frame. A call the next shot runs on from ends on that shot's frame. Seconds, framing and camera
 * come from the spec; no sound (the narration comes later).
 */
export async function proposeShotVideos(services: Services, specs: ShotSpec[], ctx = asUser(services), opts: VideoOptions = {}): Promise<BoardCard> {
  const { projectId } = sameBoard(specs);
  const c = centerFor(services);
  const project = await services.store.get(projectId);
  const unframed = specs.find((s) => !s.frameAssetId);
  if (unframed) throw new Error(`镜 ${unframed.index} 还没有确认过的分镜图`);
  realPictures(project, specs.map((s) => ({ id: s.frameAssetId!, what: `镜 ${s.index} 的分镜图` })));
  const catalog = await generationModels();
  if (!catalog.video.enabled) throw new Error("这个账号还没开通 AI 视频");
  const records = await generationRecords(c).catch(() => ({}));
  const dir = services.store.projectDir(projectId);
  const use = useOf(specs.flatMap((s) => anchorsIn(s)));
  const together = opts.together ?? "off";
  const multi = catalog.canChoose && together !== "off" ? catalog.video.models.filter((m) => MULTI_SHOT[m.key] && (!m.modes || m.modes.includes("image"))) : [];
  let groups = !multi.length ? specs.map((s) => [s]) : Array.isArray(together) ? askedGroups(specs, together, widest(multi)) : segmentsOf(specs, widest(multi));
  const dropped = Array.isArray(together) && !multi.length && together.some((g) => g.length > 1) ? ["这个账号没有能一次出几个镜头的模型，照旧一镜一次"] : [];
  const ask = (seconds: number, models: readonly ModelInfo[]) =>
    recommend({ kind: "video", stage: "final", params: { duration: seconds, aspect_ratio: nearestRatio(specs[0]!.width, specs[0]!.height), audio: false }, stills: true, frames: true, ...(use ? { use } : {}) }, models, { canvas: project.settings, purpose: catalog.video.default, records }).pick;
  // shots made together share one multi-shot model (the same look in every call) that holds the longest of those calls;
  // a call that model cannot hold is split. A shot alone gets the model recommended for it, as before.
  const joined = groups.filter((g) => g.length > 1);
  let shared: { model: string; resolution?: unknown } | null = null;
  if (joined.length) {
    const longest = Math.max(...joined.map((g) => Math.ceil(g.reduce((s, x) => s + x.seconds, 0) - 0.001)));
    const most = Math.max(...joined.map((g) => g.length));
    const fitting = multi.filter((m) => limitOf(m).seconds >= longest && limitOf(m).most >= most);
    const pick = ask(longest, fitting.length ? fitting : multi);
    const model = multi.find((m) => m.key === pick?.model) ?? fitting[0] ?? multi[0]!;
    shared = { model: model.key, resolution: pick?.params.resolution };
    groups = groups.flatMap((g) => (g.length > 1 && !fitsIn(g, limitOf(model)) ? segmentsOf(g, limitOf(model)) : [g]));
  }
  const items: GenItem[] = [];
  let at = 0;
  for (const group of groups) {
    at += group.length;
    const own = group.length > 1 && shared ? shared : (() => { const p = ask(Math.max(1, Math.ceil(group[0]!.seconds - 0.001)), catalog.video.models); return p ? { model: p.model, resolution: p.params.resolution } : null; })();
    const model = own?.model ?? catalog.video.default ?? "video";
    const notes = items.length ? [] : dropped;
    items.push(await videoItem(project, dir, catalog, {
      group, ...(specs[at] ? { next: specs[at] } : {}), model, resolution: own?.resolution, ...(use ? { use } : {}), ...(opts.best ? { best: opts.best } : {}), ...(notes.length ? { notes } : {}),
    }));
  }
  return put(c, ctx, projectId, `按分镜图生视频：${specs.length} 镜`, items);
}

/**
 * 重抽一镜: a card for this shot's frame or video only, with the check's fix added to the prompt (or as it was). A shot
 * that was made with others is made again alone, from its own frame. Its versions run on from the shot's earlier ones.
 */
export async function proposeShotReroll(services: Services, input: { projectId: string; storyboardId: string; shotId: string; part: "frame" | "video"; fix?: string }, ctx = asUser(services)): Promise<BoardCard> {
  const c = centerFor(services);
  const ref = shotRef(input.storyboardId, input.shotId);
  const plans = await c.list(input.projectId);
  const base = plans.flatMap((p) => p.items).find((i) => i.board?.part === input.part && (i.board.ref === ref || i.board.slices?.some((s) => s.ref === ref)));
  if (!base) throw new Error("这一镜还没有生成过，先出卡生成");
  const fix = input.fix?.trim();
  const slice = base.board!.slices && base.board!.slices.length > 1 ? base.board!.slices.find((s) => s.ref === ref) : undefined;
  const item = slice
    ? await aloneItem(services, input.projectId, base, slice, fix)
    : await rerollItem(c, input.projectId, groupOf(base), fix ? { mode: "prompt", prompt: `${base.prompt}。这次要改：${fix}`.slice(0, 2000), takes: 1 } : { mode: "again", takes: 1 });
  return put(c, ctx, input.projectId, `重抽：${item.label}`, [item]);
}

/** One shot of a multi-shot video, made again on its own: its own words and frames, on the same model and settings. */
async function aloneItem(services: Services, projectId: string, base: GenItem, slice: BoardSlice, fix?: string): Promise<GenItem> {
  const project = await services.store.get(projectId);
  const catalog = await generationModels();
  const info = catalog.video.models.find((m) => m.key === base.model);
  const want = { duration: Math.max(1, Math.ceil(slice.to - slice.from - 0.001)), aspect_ratio: base.params.aspect_ratio, audio: false, ...(base.params.resolution ? { resolution: base.params.resolution } : {}) };
  const fit = fitParams(info, "video", want, project.settings, "final");
  const together = base.board!.slices!.map((s) => s.label).join("、");
  const item: GenItem = {
    id: `gi_${nanoid(8)}`, label: slice.label, kind: "video", prompt: fix ? `${slice.prompt}。这次要改：${fix}`.slice(0, 2000) : slice.prompt, model: base.model,
    params: fit.params, stage: "final", takes: 1, credits: null, status: "pending", results: [], first: slice.first, ...(slice.last ? { last: slice.last } : {}),
    ...(base.use ? { use: base.use } : {}), board: { ref: slice.ref, part: "video" }, notes: [`原来和${together} 一起出的，这次单独重抽这一镜`, ...fit.notes],
  };
  try { item.credits = await estimateCredits("video", item.model, item.params, { first: true, last: Boolean(item.last), promptChars: item.prompt.length }); } catch (e) { item.estimateError = e instanceof Error ? e.message : String(e); }
  return item;
}
