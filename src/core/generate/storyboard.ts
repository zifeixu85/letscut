import { shotRef, type AnchorRef, type CastRef, type PlaceRef, type ShotSpec } from "../storyboard/contract.ts";
import type { GenFrame, GenUse } from "./plan.ts";

/**
 * AI 生图生视频 for the storyboard (先脚本和分镜说明，确认后出分镜图，
 * 分镜图确认后再图生视频，前后一致；第二轮：要固定的东西由内容定，一次视频调用可以放几个小镜头). What every card item for a
 * storyboard is built from: which shot or anchor it is for, the words sent to the model, and the reference pictures that
 * keep people, things and places the same from shot to shot. The platform takes no seed, so sameness comes from the
 * references (bound in the prompt by 「@名字」), one model and one set of settings for the whole card, and the same style
 * line in every prompt.
 */

/** what an item makes for the storyboard: a sheet (cast / place from the first version, anchor since), a frame, a video */
export type BoardPart = "cast" | "place" | "anchor" | "frame" | "video";

/** the shot, character, place or anchor an item is for, as card items and results name it (shots use shotRef from the contract) */
export const castRef = (storyboardId: string, castId: string): string => `cast:${storyboardId}/${castId}`;
export const placeRef = (storyboardId: string, placeId: string): string => `place:${storyboardId}/${placeId}`;
export const anchorRef = (storyboardId: string, anchorId: string): string => `anchor:${storyboardId}/${anchorId}`;
export { shotRef };

/** every ref of one storyboard starts with one of these */
export const boardPrefixes = (storyboardId: string): string[] => ["shot", "cast", "place", "anchor"].map((x) => `${x}:${storyboardId}/`);

/** An anchor; a state (a change of clothes, damage) is its own anchor with `state` and `stateOf`, drawn from the anchor as it is. */
export type BoardAnchor = AnchorRef;

/**
 * What kind of sheet an anchor gets, by its kind (one word the storyboard's AI chose): a living one (person, animal,
 * mascot) a turnaround with expressions, a place a wide empty view, any other thing a turnaround of the object; palettes,
 * styles and fonts no picture (they are kept by their words). The storyboard can ask this instead of keeping its own rule.
 */
export type SheetKind = "living" | "place" | "thing" | "none";
export function anchorSheet(kind: string): SheetKind {
  if (/配色|色板|颜色|画风|风格|字体|色调|调色|声音|音乐/.test(kind)) return "none";
  if (/地点|场景|场所|房间|街|城市|室内|室外|环境|背景|建筑/.test(kind)) return "place";
  if (/人|角色|动物|宠物|吉祥物|主持|演员|生物|猫|狗|鸟/.test(kind)) return "living";
  return "thing";
}
export const SHEET_USE: Record<Exclude<SheetKind, "none">, GenUse> = { living: "people", place: "scenery", thing: "product" };

/** the anchors of a shot: its anchors, or (a storyboard of the first version) its characters and its place */
export function anchorsIn(spec: Pick<ShotSpec, "anchors" | "cast" | "place">): BoardAnchor[] {
  if (spec.anchors?.length) return spec.anchors;
  return [...(spec.cast ?? []).map((c) => ({ ...c, kind: "人物" })), ...(spec.place ? [{ ...spec.place, kind: "地点" }] : [])];
}

/** how prompts name an anchor: 「@小林」, 「@小林（换上西装）」 */
export const tag = (a: Pick<BoardAnchor, "name" | "state">): string => `@${a.name}${a.state ? `（${a.state}）` : ""}`;

/** Reference pictures an image model takes at most (the platform's spec; unknown models: the platform's default 4). */
export const MAX_REFERENCES: Readonly<Record<string, number>> = { "seedream-5-pro": 10, "gpt-image-2.5-sunburst": 16, "evolink-image": 16 };
export const maxReferences = (model: string): number => MAX_REFERENCES[model] ?? 4;

/**
 * The picture model for sheets and storyboard frames, in order: Seedream 5.0 Pro takes ten references and is priced per
 * picture (a reference adds little), GPT Image 2.5 takes sixteen and is priced by tokens. Not yet proven with real money:
 * a paid comparison is the open step (the research note says how).
 */
export const BOARD_IMAGE_MODELS = ["seedream-5-pro", "gpt-image-2.5-sunburst", "evolink-image"] as const;

const NO_TEXT = "画面里不要出现任何文字、字幕、水印";
const styleLine = (style?: string): string => (style?.trim() ? `风格：${style.trim()}。` : "");
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The words of a sheet for one anchor; a state is drawn from the pictures of the anchor as it is, changed only as said. */
export function sheetPrompt(a: BoardAnchor, style?: string, base?: Pick<AnchorRef, "name">): string {
  const sheet = anchorSheet(a.kind);
  const change = a.state ? `这是「${base?.name ?? a.name}」的另一个状态：${a.state}。` : "";
  const keep = a.state ? `除了这里说的变化，${sheet === "living" ? "脸、发型、身材" : "形状、比例、标志"}和其余部分都和参考图一样。` : "";
  const end = `${styleLine(style)}${NO_TEXT}`;
  if (sheet === "place") return `场景参考图：${a.name}，广角全景，看清整体布局、主要物件、光线和色调，画面里没有人。${change}${a.look}。${keep}${end}`;
  if (sheet === "living") {
    return `角色设定图，同一个${a.kind === "人物" ? "人" : a.kind}：正面半身、侧面、正面全身，再加三个表情（平静、微笑、惊讶），从左到右排开，纯白背景，光线均匀，五官和服装每一格都一样。${change}${a.name}：${a.look}。${keep}${end}`;
  }
  return `物件设定图，同一个${a.kind}：正面、侧面、45 度、背面，再加一张细节特写，从左到右排开，纯白背景，光线均匀，形状、比例、颜色、材质、标志的位置每一格都一样。${change}${a.name}：${a.look}。${keep}${end}`;
}

/** A character sheet (the first version's words; anchors of a living kind get the same). */
export const castPrompt = (cast: CastRef, style?: string): string => sheetPrompt({ ...cast, kind: "人物" }, style);
/** A place sheet: the place itself, wide and empty, so every shot can put people in it. */
export const placePrompt = (place: PlaceRef, style?: string): string => sheetPrompt({ ...place, kind: "地点" }, style);

/** A reference picture sent with a frame, and what it shows (「@小林」, 「上一镜的分镜图」). */
export interface ShotPicture { assetId: string; anchorId?: string; what: string }

/**
 * The reference pictures for a shot's frame, most important first: each anchor's first picture, then the anchors' other
 * pictures, and last the previous shot's frame (light and colour carried on). A picture named twice goes once. The
 * caller sends as many as the model takes.
 */
export function shotPictures(spec: Pick<ShotSpec, "anchors" | "cast" | "place">, previousFrame?: string): ShotPicture[] {
  const pictured = anchorsIn(spec).filter((a) => anchorSheet(a.kind) !== "none");
  const order: ShotPicture[] = [
    ...pictured.flatMap((a) => (a.refAssetIds[0] ? [{ assetId: a.refAssetIds[0], anchorId: a.id, what: tag(a) }] : [])),
    ...pictured.flatMap((a) => a.refAssetIds.slice(1).map((id) => ({ assetId: id, anchorId: a.id, what: tag(a) }))),
    ...(previousFrame ? [{ assetId: previousFrame, what: "上一镜的分镜图" }] : []),
  ];
  const seen = new Set<string>();
  return order.filter((p) => !seen.has(p.assetId) && Boolean(seen.add(p.assetId)));
}

/** The ids of the first `max` reference pictures (shotPictures). */
export const frameReferences = (spec: Pick<ShotSpec, "anchors" | "cast" | "place">, max: number, previousFrame?: string): string[] =>
  shotPictures(spec, previousFrame).slice(0, Math.max(0, max)).map((p) => p.assetId);

/** Each anchor in the shot with the reference pictures that show it (「图1、图3」), and the ones kept by their words. */
function anchorLines(spec: Pick<ShotSpec, "anchors" | "cast" | "place">, sent: readonly ShotPicture[]): { pictured: string; worded: string } {
  const pictured: string[] = [];
  const worded: string[] = [];
  for (const a of anchorsIn(spec)) {
    const nums = sent.flatMap((p, k) => (p.anchorId === a.id ? [`图${k + 1}`] : []));
    const line = `${tag(a)}（${a.kind}${nums.length ? `，${nums.join("、")}` : ""}）：${a.look}`;
    (anchorSheet(a.kind) === "none" || !nums.length ? worded : pictured).push(line);
  }
  return { pictured: pictured.join("；"), worded: worded.join("；") };
}

/** 「@名字」 in a shot's words that name no anchor of the shot (said on the card: drawn from the words only). */
export function unboundNames(spec: Pick<ShotSpec, "picture" | "anchors" | "cast" | "place">): string[] {
  // Chinese has no spaces: an @ is bound when a known name follows it, otherwise the word after it (a few characters) is reported
  const names = anchorsIn(spec).map((a) => a.name).sort((a, b) => b.length - a.length);
  const out: string[] = [];
  for (const m of spec.picture.matchAll(/@/g)) {
    const rest = spec.picture.slice(m.index + 1);
    if (names.some((n) => rest.startsWith(n))) continue;
    const word = /^[^\s@，。、；：,.;:！？!?（）()「」【】]{1,8}/.exec(rest)?.[0];
    if (word && !out.includes(word)) out.push(word);
  }
  return out;
}

/** What a card item made for a storyboard carries (GenItem.board): what it is for, and how its result is chosen. */
export interface BoardTag {
  ref: string;
  part: BoardPart;
  /** a video of several shots made in one call: each shot's part of it (the first is `ref`) */
  slices?: BoardSlice[];
  /** 出几版让 AI 挑一版: the AI picks among the versions of this request */
  choose?: "ai";
  /** the version the AI picked, why, and among how many finished versions (a version made after it is weighed again) */
  picked?: { takeId: string; why: string; among?: number };
}

/**
 * A storyboard frame: what the shot shows, framed as its camera says, with every anchor bound to the reference pictures
 * that show it (「@小林（人物，图1、图3）」) and the ones without pictures kept by their words.
 */
export function framePrompt(spec: ShotSpec, sent: readonly ShotPicture[] = shotPictures(spec)): string {
  const { pictured, worded } = anchorLines(spec, sent);
  const before = sent.findIndex((p) => !p.anchorId);
  return [
    `分镜第 ${spec.index} 镜：${spec.picture}`,
    spec.camera ? `景别：${spec.camera}` : "",
    pictured ? `出场的要和参考图一样：${pictured}` : "",
    worded ? `照文字保持：${worded}` : "",
    before >= 0 ? `图${before + 1} 是上一镜的分镜图，只用来接光线和色调` : "",
    styleLine(spec.style),
    NO_TEXT,
  ].filter(Boolean).join("。").replace(/。。/g, "。");
}

/** What must not change in a video: every anchor of the shots, by its words. */
function keepLine(specs: readonly ShotSpec[]): string {
  const seen = new Set<string>();
  const all = specs.flatMap((s) => anchorsIn(s)).filter((a) => !seen.has(a.id) && Boolean(seen.add(a.id)));
  return all.length ? `这些从头到尾不变：${all.map((a) => `${tag(a)}：${a.look}`).join("；")}` : "";
}

/** The video of a shot: its storyboard frame comes alive as the camera says; when it leads into the next shot, it ends there. */
export function videoPrompt(spec: ShotSpec, endsOnNext: boolean): string {
  return [
    `从这张分镜图开始：${spec.picture}`,
    spec.camera ? `景别和运镜：${spec.camera}` : "镜头稳定",
    keepLine([spec]),
    endsOnNext ? "最后停在下一镜分镜图的画面上，动作连贯" : "",
    styleLine(spec.style),
    "动作自然流畅，不切换镜头",
    NO_TEXT,
  ].filter(Boolean).join("。").replace(/。。/g, "。");
}

/** Does this shot lead straight into the next one? The next shot says so by naming it as its previous. */
export const leadsInto = (spec: ShotSpec, next: ShotSpec | undefined): boolean => Boolean(next && next.previous?.shotId === spec.shotId && next.frameAssetId);

/** The pictures a sheet or a frame wanted but its model leaves out, said on the card. */
export function referencesNote(model: string, modelName: string, wanted: number): string | null {
  const max = maxReferences(model);
  if (wanted <= max) return null;
  return max === 0 ? `${modelName} 不能带参考图：前后可能不一致` : `${modelName} 最多带 ${max} 张参考图，只带了最要紧的 ${max} 张（共 ${wanted} 张）`;
}

// ---------- 一次调用放几个小镜头 ----------

/**
 * Video models that make several shots in one call from a prompt cut into time slices (「0–3 秒……，3–6 秒切到……」), and
 * how many and how long. Seedance 2.x is known for
 * it; neither the platform nor EvoLink has a parameter for it, so the cuts follow the words. 可灵 V3 / O3 have a real
 * multi-shot parameter upstream that the platform does not pass yet (a suggestion to the platform); 万相 3.0, MiniMax H3 and
 * Veo 3.1 are not listed: one shot per call.
 */
export interface MultiShot { most: number; seconds: number }
export const MULTI_SHOT: Readonly<Record<string, MultiShot>> = {
  "seedance-2.5": { most: 4, seconds: 15 },
  "seedance-2.0": { most: 4, seconds: 15 },
  "seedance-2.0-fast": { most: 4, seconds: 15 },
  "seedance-2.0-mini": { most: 4, seconds: 15 },
};

/** A shot longer than this goes on its own: a small shot is a few seconds. */
export const SMALL_SHOT = 6;

/**
 * Consecutive shots that go into one call: as many as fit (at most `most` shots, `seconds` in all, each a small shot),
 * in order. A shot alone is a group of one (made as before).
 */
export function segmentsOf<T extends Pick<ShotSpec, "seconds">>(specs: readonly T[], limit: MultiShot, small = SMALL_SHOT): T[][] {
  const groups: T[][] = [];
  for (const spec of specs) {
    const cur = groups.at(-1);
    const sum = cur?.reduce((s, x) => s + x.seconds, 0) ?? 0;
    const fits = cur && cur.length < limit.most && sum + spec.seconds <= limit.seconds + 0.001 && spec.seconds <= small && cur.every((x) => x.seconds <= small);
    if (fits) cur.push(spec);
    else groups.push([spec]);
  }
  return groups;
}

/** One shot's part of a video made with others: its ref, its planned seconds in the video, and what makes it again alone. */
export interface BoardSlice {
  ref: string;
  label: string;
  from: number;
  to: number;
  /** the shot alone: its words and frames, for 「只重抽这一镜」 */
  prompt: string;
  first: GenFrame;
  last?: GenFrame;
}

/** Where each shot of a group lies in the video made for them (seconds; the last runs to the end of the call). */
export function slicesOf(specs: readonly Pick<ShotSpec, "seconds">[], duration: number): Array<{ from: number; to: number }> {
  let at = 0;
  return specs.map((s, k) => {
    const from = at;
    at = Math.round((at + s.seconds) * 10) / 10;
    return { from, to: k === specs.length - 1 ? duration : at };
  });
}

const t = (n: number): string => String(Math.round(n * 10) / 10);

/** Several shots in one video: one line per time slice, each with its picture and camera, then what must not change. */
export function segmentPrompt(specs: readonly ShotSpec[], duration: number, endsOnNext: boolean): string {
  const slices = slicesOf(specs, duration);
  const lines = specs.map((s, k) => {
    const when = `${t(slices[k]!.from)}–${t(slices[k]!.to)} 秒`;
    const how = k === 0 ? "镜头 1，就是首帧这张分镜图" : s.previous?.shotId === specs[k - 1]!.shotId ? `镜头 ${k + 1}，接着上一个镜头，不切` : `切到镜头 ${k + 1}`;
    return `${when}，${how}：${clip(s.picture, 200)}${s.camera ? `；${s.camera}` : ""}`;
  });
  return [
    `一段 ${duration} 秒的视频，${specs.length} 个镜头，按时间切换，镜头之间干净地硬切`,
    ...lines,
    endsOnNext ? "最后停在尾帧这张图的画面上，动作连贯" : "",
    keepLine(specs),
    styleLine(specs[0]!.style),
    "每个镜头里动作自然流畅",
    NO_TEXT,
  ].filter(Boolean).join("。\n").replace(/。。/g, "。");
}

/**
 * Where the cuts really are: each planned boundary (scaled to the length the model made) moved to a cut measured in the
 * video when one is near, so each shot starts on its own picture. Each measured cut is used once, the points keep their
 * order, and every shot keeps at least `gap` seconds.
 */
export function cutPoints(planned: readonly number[], asked: number, made: number, measured: readonly number[], near = 1, gap = 0.5): number[] {
  const scale = asked > 0 && made > 0 ? made / asked : 1;
  const used = new Set<number>();
  const out: number[] = [];
  let prev = 0;
  for (const [k, b] of planned.entries()) {
    const want = b * scale;
    // room for the shots after this point, each at least `gap`
    const hi = made > 0 ? made - gap * (planned.length - k) : Number.POSITIVE_INFINITY;
    let best: number | null = null;
    for (const [i, c] of measured.entries()) {
      if (used.has(i) || Math.abs(c - want) > near || c < prev + gap - 1e-9 || c > hi + 1e-9) continue;
      if (best === null || Math.abs(c - want) < Math.abs(measured[best]! - want)) best = i;
    }
    if (best !== null) used.add(best);
    const at = Math.min(Math.max(best !== null ? measured[best]! : want, prev + gap), Math.max(hi, prev + gap));
    prev = Math.round(at * 100) / 100;
    out.push(prev);
  }
  return out;
}

/** 出几版让 AI 挑一版: at most this many (the card's own limit). */
export const MAX_BEST = 4;

/** A reroll's tag: the same shot, shots and choice, without the earlier request's pick. */
export function freshBoard(b: BoardTag): BoardTag {
  const { picked: _, ...rest } = b;
  return rest;
}
