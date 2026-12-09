import type { Asset, Project } from "../model.ts";
import { readCanvas, type AutoMeta, type CanvasEdit, type CanvasItem, type CanvasKind, type ItemPatch, type ProjectCanvas, type RegionState } from "./model.ts";

/**
 * 项目里做出来的东西自动上画布、按区域摆。
 *
 * 一个纯函数：项目 → 这一笔要给画布补的改动（加哪些卡、挪哪些、删哪些）。服务端在每次编辑里调用它
 * （./auto-hook.ts，同一步撤销），老项目打开画布时用 backfill 补一次。
 *
 * 规矩：只看进了项目素材（project.assets）的图片、视频、声音，按分镜里的引用、标签和 role 分到区域：
 * 分镜（每镜一列：分镜图 / 示意图、动画或视频、配音）、方向（当前这批三个方向的第 1 镜示意图）、
 * 之前的（换方向、重写分镜前那一版，和换三个以前那几批方向的图）、素材（用户导入的）、生成（AI 生成卡做的）、声音。
 * 缓存、小样拼图、复查截图都只是分镜目录里的文件，不是项目素材，本来就不会到这里。
 *
 * 用户挪过的卡（held）不再动；用户删掉的自动卡记在 auto.gone，不再摆回来；用户自己放上画布的素材不再另放一张。
 */

export const REGIONS = ["storyboard", "directions", "previous", "material", "generated", "sound"] as const;
export type RegionId = (typeof REGIONS)[number];
export const REGION_NAME: Readonly<Record<RegionId, string>> = {
  storyboard: "分镜", directions: "方向", previous: "之前的分镜", material: "素材", generated: "生成", sound: "声音",
};

/**
 * 还没定死的五件都在这一处，改主意时只改这里。
 * 现在的值是方案里的推荐。
 */
export interface AutoOptions {
  /** A. 同一镜换掉的旧图、旧动画：stack 收在那一镜下面「旧版 N」；hide 不上画布；spread 在那一列下面全摊开 */
  oldVersions: "stack" | "hide" | "spread";
  /** B. 换方向、重写分镜前那一版的图：pile 收进「之前的分镜」区（默认收起）；hide 不上画布 */
  previous: "pile" | "hide";
  /**
   * C. 标题、说话光圈、贴纸这些包装：hide 不上；material 放进素材区。整屏的动态图形不算包装（isFullScreenGraphic），
   * 照样进「生成」区（有的项目整条片子的画面就是 20 段动态图形）。
   */
  packaging: "hide" | "material";
  /** D. 一打开先看哪一区；素材、生成、声音没展开时各露几行 */
  openOn: RegionId;
  peekRows: number;
  /** E. 区域排法：rows 上下排（分镜在最上面横着）；columns 左右分栏 */
  layout: "rows" | "columns";
  /** 默认收起的区域 */
  closed: readonly RegionId[];
}

export const AUTO_DEFAULTS: AutoOptions = {
  oldVersions: "stack",
  previous: "pile",
  packaging: "hide",
  openOn: "storyboard",
  peekRows: 1,
  layout: "rows",
  closed: ["previous"],
};

/** 规则改了就加一：老项目打开画布时按新规则补摆一次 */
export const AUTO_VERSION = 4;

/** 不上画布的标签：别的东西的过程或副本，或者本来就是从画布 / 资产库来的 */
const SKIP_TAGS = new Set(["动画小样", "样片", "改动片段", "enhanced", "brand", "资产", "画布截帧"]);
/** AI 做的（卡下面写「AI 做的」） */
const AI_TAGS = new Set(["ai-generated", "示意图", "代码动画", "分镜", "讲解片"]);

// ---------- 卡片多大（界面拖进来的卡也用这一份，src/web/canvas/place.ts） ----------

export const CARD_W = 240;
export const AUDIO_H = 64;
export const kindOfAsset = (a: Pick<Asset, "kind">): CanvasKind => (a.kind === "image" ? "image" : a.kind === "audio" ? "audio" : "video");
/** 素材卡宽 240，高按素材的比例；还不知道比例就按 16:9，竖的不高过 360 */
export function sizeOfAsset(a: Pick<Asset, "kind" | "width" | "height">): { w: number; h: number } {
  if (a.kind === "audio") return { w: CARD_W, h: AUDIO_H };
  const ratio = a.width && a.height ? a.height / a.width : 9 / 16;
  const h = Math.round(CARD_W * ratio);
  if (h <= 360) return { w: CARD_W, h };
  return { w: Math.round(360 / ratio), h: 360 };
}

// ---------- 读分镜（project.storyboard 是不透明的一份数据，这里只读要用的几样，读不懂的跳过） ----------

interface BoardRefs {
  /** 素材 id → 现在的第几镜、哪一样 */
  current: Map<string, { shot: number; shotId: string; part: "frame" | "clip" | "voice" }>;
  shotIds: Map<string, number>;
  /** 素材 id → 当前这批的第几个方向 */
  directions: Map<string, { n: number; name: string; chosen: boolean }>;
  /** 换三个以前那几批方向的示意图 */
  earlier: Set<string>;
  /** 之前的几版分镜（storyboard.versions，新的在前）里用过的图和动画：第几版、第几镜、哪一样、版本 id */
  versions: Map<string, { v: number; shot: number; part: "frame" | "clip"; id: string }>;
  /** 每一镜现在的分镜图（给动画连线） */
  frameOf: Map<number, string>;
  chosenSample?: string;
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export function boardRefs(storyboard: unknown): BoardRefs {
  const b = rec(storyboard);
  const refs: BoardRefs = { current: new Map(), shotIds: new Map(), directions: new Map(), earlier: new Set(), versions: new Map(), frameOf: new Map() };
  arr(b.shots).forEach((raw, k) => {
    const s = rec(raw);
    const id = str(s.id);
    if (!id) return;
    refs.shotIds.set(id, k);
    for (const part of ["frame", "clip", "voice"] as const) {
      const assetId = str(rec(s[part]).assetId);
      if (assetId && !refs.current.has(assetId)) refs.current.set(assetId, { shot: k, shotId: id, part });
      if (assetId && part === "frame") refs.frameOf.set(k, assetId);
    }
  });
  const chosen = typeof b.chosen === "number" ? b.chosen : -1;
  const dirs = arr(b.directions);
  for (const [key, raw] of Object.entries(rec(b.samples))) {
    const n = Number(key);
    const assetId = str(rec(raw).assetId);
    if (!assetId || !Number.isInteger(n)) continue;
    refs.directions.set(assetId, { n, name: str(rec(dirs[n]).name) ?? `方向 ${n + 1}`, chosen: n === chosen });
    if (n === chosen) refs.chosenSample = assetId;
  }
  arr(b.versions).forEach((raw, v) => {
    const ver = rec(raw);
    const id = str(ver.id) ?? `v${v}`;
    arr(ver.shots).forEach((shotRaw, k) => {
      for (const part of ["frame", "clip"] as const) {
        const assetId = str(rec(rec(shotRaw)[part]).assetId);
        if (assetId && !refs.versions.has(assetId)) refs.versions.set(assetId, { v, shot: k, part, id });
      }
    });
  });
  for (const batch of arr(b.earlier)) for (const raw of Object.values(rec(rec(batch).samples))) {
    const assetId = str(rec(raw).assetId);
    if (assetId) refs.earlier.add(assetId);
  }
  return refs;
}

// ---------- 每个素材去哪 ----------

export interface Spot {
  assetId: string;
  region: RegionId;
  /** 区域里怎么排：分镜按 [第几镜, 哪一样]，别的按素材进项目的先后 */
  order: [number, number];
  /** 收在一叠里：old:<镜头 id>（同一镜的旧版）、same:<…>（同一句配音、同一个音效重做的几版） */
  stack?: string;
  /** 一叠的头（最新那一版）记它这一叠的 key：叠里的卡和它放在同一个位置 */
  head?: string;
  /** 连线：从哪些素材来（画到它们的卡） */
  from: string[];
  /** 卡上的名字（不给就用素材名） */
  text?: string;
  /** 区里的一小组：「之前的分镜」里属于哪一版（分镜的版本 id） */
  group?: string;
}

const PART_RANK = { frame: 0, clip: 1, voice: 2 } as const;
/** 「之前的分镜」里认不出属于哪一版的（版本记录以前的、换三个以前的方向图）排在各版后面 */
const LOOSE = 1000;
/** 声音区：配乐、配音、音效 */
const SOUND_RANK = { music: 0, voice: 1, sfx: 2 } as const;
const shotTag = (a: Asset): string | undefined => a.tags.find((t) => t.startsWith("shot:"))?.split("/")[1];
/** 画面多大：项目的设置（没有就当 1920×1080） */
export interface Frame { width: number; height: number }
const DEFAULT_FRAME: Frame = { width: 1920, height: 1080 };
const GRAPHIC_TAG = "AI 动态图形";

/**
 * 当主画面用的整屏动态图形：AI 写的一整段 HTML 动画（create_graphic：role graphic，只带「AI 动态图形」一个标签，
 * 不是模板做的），画面铺满（短边不小于画面短边的 9 成，横竖都算），2 秒以上。
 * 模板做的标题、字幕条（带 visual、第二个标签是模板名）、说话光圈（标签「头像光圈」）、小块贴纸都不是。
 */
export function isFullScreenGraphic(a: Asset, frame: Frame = DEFAULT_FRAME): boolean {
  if (a.kind !== "video" || a.role !== "graphic" || a.visual) return false;
  if (a.tags.length !== 1 || a.tags[0] !== GRAPHIC_TAG) return false;
  if (!a.width || !a.height) return false;
  return Math.min(a.width, a.height) >= 0.9 * Math.min(frame.width, frame.height) && a.duration >= 2e6;
}

const isPackaging = (a: Asset, frame: Frame): boolean =>
  !isFullScreenGraphic(a, frame) && (a.role === "graphic" || a.tags.includes("头像光圈") || (a.kind === "video" && !!a.altPath));

/** 一个素材去哪一区；不上画布是 null */
export function spotOf(a: Asset, index: number, refs: BoardRefs, opts: AutoOptions, frame: Frame = DEFAULT_FRAME): Spot | null {
  if (a.kind !== "image" && a.kind !== "video" && a.kind !== "audio") return null;
  if (a.tags.some((t) => SKIP_TAGS.has(t))) return null;
  if (isPackaging(a, frame) && opts.packaging === "hide") return null;
  const base = { assetId: a.id, from: [] as string[] };

  const cur = refs.current.get(a.id);
  if (cur) {
    const from = cur.part === "clip" && refs.frameOf.get(cur.shot) && refs.frameOf.get(cur.shot) !== a.id ? [refs.frameOf.get(cur.shot)!]
      : cur.part === "frame" && cur.shot === 0 && refs.chosenSample && refs.chosenSample !== a.id ? [refs.chosenSample] : [];
    return { ...base, region: "storyboard", order: [cur.shot, PART_RANK[cur.part]], from };
  }
  const dir = refs.directions.get(a.id);
  if (dir) return { ...base, region: "directions", order: [dir.n, 0], text: dir.chosen ? `${dir.name}（用的是这个）` : dir.name };

  // a picture or animation of an earlier version of the storyboard (storyboard.versions, newest first)
  const ver = refs.versions.get(a.id);
  if (ver) return opts.previous === "hide" ? null : { ...base, region: "previous", order: [ver.v, ver.shot * 10 + PART_RANK[ver.part]], group: ver.id };

  const shotId = shotTag(a);
  if (shotId !== undefined) {
    const k = refs.shotIds.get(shotId);
    if (k !== undefined) {
      // the same shot, an image or animation it no longer uses: an older version of that shot
      if (opts.oldVersions === "hide") return null;
      return { ...base, region: "storyboard", order: [k, 3 + index / 1e4], ...(opts.oldVersions === "stack" ? { stack: `old:${shotId}` } : {}) };
    }
    return opts.previous === "hide" ? null : { ...base, region: "previous", order: [LOOSE, index] };
  }
  // a sketch from an earlier batch of directions, or one nothing points at any more
  if (refs.earlier.has(a.id) || a.tags.includes("示意图")) return opts.previous === "hide" ? null : { ...base, region: "previous", order: [LOOSE, index] };
  if (a.kind === "audio" && (a.role === "voice" || a.role === "music" || a.role === "sfx")) return { ...base, region: "sound", order: [SOUND_RANK[a.role], index] };
  if (a.tags.includes("ai-generated") || a.tags.includes("分镜") || isFullScreenGraphic(a, frame)) return { ...base, region: "generated", order: [index, 0] };
  return { ...base, region: a.kind === "audio" ? "sound" : "material", order: [index, 0] };
}

// ---------- 收起、只露一行 ----------

/** 只露第一行的区（没点「展开」时；canvas.md 第七节第 6 条）：素材、生成、声音 */
const PEEK: ReadonlySet<RegionId> = new Set(["material", "generated", "sound"]);

/** 这一区收着吗：用户点过的照用户的，没点过的照默认（「之前的分镜」默认收起） */
export function isClosed(r: RegionId, regions: Readonly<Record<string, RegionState>>, opts: AutoOptions = AUTO_DEFAULTS): boolean {
  return regions[r]?.closed ?? opts.closed.includes(r);
}

/** 这一区只露第一行吗（没收起、没点「展开」的素材、生成、声音区） */
export function isPeek(r: RegionId, regions: Readonly<Record<string, RegionState>>, opts: AutoOptions = AUTO_DEFAULTS): boolean {
  return opts.peekRows > 0 && PEEK.has(r) && !isClosed(r, regions, opts) && !regions[r]?.open;
}

// ---------- 摆在哪 ----------

const PAD = 24;
const HEAD = 40;
/** 分镜区每一列上面「第 3 镜」那一行 */
export const COL_HEAD = 24;
const COL_GAP = 32;
const ROW_GAP = 40;
const REGION_GAP = 96;
/** 素材、生成区一行几张 */
const GRID = 6;
/** 声音区一行几条 */
const SOUND_ROW = 4;
/** 「之前的分镜」一行几张（一版一行，太长折行） */
const PREV_ROW = 12;
/** 自动摆的一整块和用户自己的卡之间留的空 */
const CLEAR = 200;

interface Box { x: number; y: number; w: number; h: number }
interface Laid { rects: Map<string, Box>; regions: Map<RegionId, Box> }

const cmp = (a: Spot, b: Spot) => a.order[0] - b.order[0] || a.order[1] - b.order[1];

/** 一个区域里的卡怎么排（相对区域左上角）；返回区域的宽高 */
function layoutRegion(region: RegionId, spots: Spot[], sizes: Map<string, { w: number; h: number }>): { rects: Map<string, Box>; w: number; h: number; peekH: number } {
  const rects = new Map<string, Box>();
  const sorted = [...spots].sort(cmp);
  let w = 0;
  let h = 0;
  let peek = 0;
  if (region === "storyboard") {
    // one column per shot: picture, animation, voice, then its older versions (a stack shares one place)
    const shots = new Map<number, Spot[]>();
    for (const s of sorted) shots.set(s.order[0], [...(shots.get(s.order[0]) ?? []), s]);
    let col = 0;
    for (const [, list] of [...shots.entries()].sort((a, b) => a[0] - b[0])) {
      const x = PAD + col * (CARD_W + COL_GAP);
      // under the region's title, a line for the column heads 「第 3 镜」 (./regions.ts)
      let y = HEAD + COL_HEAD;
      let stackAt: number | null = null;
      for (const s of list) {
        const size = sizes.get(s.assetId)!;
        if (s.stack) {
          if (stackAt === null) { stackAt = y; y += size.h + ROW_GAP; }
          rects.set(s.assetId, { x, y: stackAt, ...size });
          continue;
        }
        rects.set(s.assetId, { x, y, ...size });
        y += size.h + ROW_GAP;
      }
      h = Math.max(h, y - ROW_GAP + PAD);
      col++;
    }
    w = PAD * 2 + Math.max(0, col * (CARD_W + COL_GAP) - COL_GAP);
  } else {
    const perRow = region === "directions" ? 1 : region === "sound" ? SOUND_ROW : region === "previous" ? PREV_ROW : GRID;
    // 之前的分镜: each version starts a row of its own
    const newRow = (s: Spot, prev: Spot | undefined) => region === "previous" && !!prev && prev.order[0] !== s.order[0];
    // a stack shares its head's place: heads take the slots, members sit on them
    const slotOf = new Map<string, Box>();
    let rowH = 0;
    let y = HEAD;
    let k = 0;
    let used = 0;
    let last: Spot | undefined;
    let firstRow = 0;
    for (const s of sorted.filter((x) => !x.stack)) {
      const size = sizes.get(s.assetId)!;
      if (k && (k % perRow === 0 || newRow(s, last))) { if (!firstRow) firstRow = y + rowH; y += rowH + ROW_GAP; rowH = 0; used = Math.max(used, k); k = 0; }
      last = s;
      const box = { x: PAD + (k % perRow) * (CARD_W + COL_GAP), y, ...size };
      rects.set(s.assetId, box);
      if (s.head) slotOf.set(s.head, box);
      rowH = Math.max(rowH, size.h);
      k++;
    }
    for (const s of sorted.filter((x) => x.stack)) {
      const at = slotOf.get(s.stack!);
      if (at) rects.set(s.assetId, { ...at, ...sizes.get(s.assetId)! });
    }
    h = y + rowH + PAD;
    w = PAD * 2 + Math.min(perRow, Math.max(1, k, used)) * (CARD_W + COL_GAP) - COL_GAP;
    peek = (firstRow || y + rowH) + PAD;
  }
  return { rects, w: Math.max(w, CARD_W + PAD * 2), h: Math.max(h, HEAD + PAD), peekH: Math.max(peek || h, HEAD + PAD) };
}

/** 区域放哪（相对整块的原点）：rows 上下排，columns 左右分栏；用户整块挪过的区域用它记下的位置 */
function placeRegions(sizes: Map<RegionId, { w: number; h: number }>, opts: AutoOptions): Map<RegionId, { x: number; y: number }> {
  const at = new Map<RegionId, { x: number; y: number }>();
  const has = (r: RegionId) => sizes.has(r);
  const size = (r: RegionId) => sizes.get(r) ?? { w: 0, h: 0 };
  if (opts.layout === "rows") {
    // 方向 left of 分镜; 之前的 under 分镜; 素材, 生成, 声音 in a row under that
    const dirW = has("directions") ? size("directions").w + REGION_GAP : 0;
    if (has("directions")) at.set("directions", { x: 0, y: 0 });
    at.set("storyboard", { x: dirW, y: 0 });
    let y = Math.max(size("storyboard").h, size("directions").h) + (has("storyboard") || has("directions") ? REGION_GAP : 0);
    if (has("previous")) { at.set("previous", { x: dirW, y }); y += size("previous").h + REGION_GAP; }
    let x = 0;
    for (const r of ["material", "generated", "sound"] as const) {
      if (!has(r)) continue;
      at.set(r, { x, y });
      x += size(r).w + REGION_GAP;
    }
  } else {
    let x = 0;
    for (const r of ["directions", "storyboard", "material", "generated", "sound"] as const) {
      if (!has(r)) continue;
      at.set(r, { x, y: 0 });
      if (r === "storyboard" && has("previous")) at.set("previous", { x, y: size("storyboard").h + REGION_GAP });
      x += Math.max(size(r).w, r === "storyboard" ? size("previous").w : 0) + REGION_GAP;
    }
  }
  return at;
}

/**
 * 摆好每一区。obstacles 是不能压上去的东西（用户自己的卡、挪出来的自动卡）：一区压到了，就把它和排在它下面的区一起往下挪，
 * 直到不压（新加的内容自动摆上来，不要跟别的区域的内容重叠）。用户整块挪过的区域不动，别的区也绕开它。
 */
export function layout(spots: Spot[], assets: ReadonlyMap<string, Asset>, origin: { x: number; y: number }, regions: Readonly<Record<string, RegionState>>, opts: AutoOptions, obstacles: ReadonlyArray<Box & { region?: string }> = []): Laid {
  const sizes = new Map(spots.map((s) => [s.assetId, sizeOfAsset(assets.get(s.assetId)!)]));
  const inner = new Map<RegionId, ReturnType<typeof layoutRegion>>();
  for (const r of REGIONS) {
    const list = spots.filter((s) => s.region === r);
    if (!list.length) continue;
    const v = layoutRegion(r, list, sizes);
    // a closed region is only its title; a peeking one its first row: the regions below move up (their cards stay laid out, hidden)
    inner.set(r, { ...v, h: isClosed(r, regions, opts) ? HEAD : isPeek(r, regions, opts) ? v.peekH : v.h });
  }
  const at = placeRegions(new Map([...inner].map(([r, v]) => [r, { w: v.w, h: v.h }])), opts);
  const rects = new Map<string, Box>();
  const boxes = new Map<RegionId, Box>();
  const fixed = new Set<RegionId>();
  for (const [r, v] of inner) {
    const moved = regions[r];
    if (moved?.x !== undefined && moved.y !== undefined) fixed.add(r);
    const base = fixed.has(r) ? { x: moved!.x!, y: moved!.y! } : { x: origin.x + at.get(r)!.x, y: origin.y + at.get(r)!.y };
    boxes.set(r, { ...base, w: v.w, h: v.h });
  }
  // top to bottom: a region that would cover something moves down, and everything below it with it
  const order = [...boxes.keys()].filter((r) => !fixed.has(r)).sort((a, b) => boxes.get(a)!.y - boxes.get(b)!.y || boxes.get(a)!.x - boxes.get(b)!.x);
  // a card the user pulled out of a region blocks the other regions, not its own (nudging it inside does not push the region away)
  const blockers = (r: RegionId): Box[] => [...obstacles.filter((o) => o.region !== r), ...[...fixed].filter((f) => f !== r).map((f) => boxes.get(f)!)];
  for (let i = 0; i < order.length; i++) {
    const r = order[i]!;
    for (let tries = 0; tries < 200; tries++) {
      const box = boxes.get(r)!;
      const hit = blockers(r).filter((o) => touches(box, o));
      if (!hit.length) break;
      const dy = Math.max(...hit.map((o) => o.y + o.h)) + REGION_GAP - box.y;
      for (const below of order.slice(i)) {
        const b = boxes.get(below)!;
        if (below === r || b.y >= box.y) boxes.set(below, { ...b, y: b.y + dy });
      }
    }
  }
  for (const [r, v] of inner) {
    const base = boxes.get(r)!;
    for (const [id, b] of v.rects) rects.set(id, { ...b, x: Math.round(base.x + b.x), y: Math.round(base.y + b.y) });
  }
  return { rects, regions: boxes };
}

/** 两个框挨得太近（留一行标题的空）就算压到 */
const touches = (a: Box, b: Box): boolean => a.x < b.x + b.w + PAD && b.x < a.x + a.w + PAD && a.y < b.y + b.h + PAD && b.y < a.y + a.h + PAD;

/** 整块第一次摆在哪：用户自己的卡左边，和它们顶对齐；画布上没有别的就在原点 */
function firstOrigin(canvas: ProjectCanvas, width: number): { x: number; y: number } {
  const own = Object.values(canvas.items).filter((i) => !i.auto);
  if (!own.length) return { x: 0, y: 0 };
  return { x: Math.min(...own.map((i) => i.x)) - width - CLEAR, y: Math.min(...own.map((i) => i.y)) };
}

// ---------- 和画布比，得出这一笔要补的改动 ----------

/**
 * 同一句配音、同一个音效、同一段配乐重做了几版（声音区里 role 和名字都一样）：最新那一版露着，旧的收在它下面一叠。
 * 跟着 A 的取舍：hide 只留最新的，spread 全摊开。
 */
function stackRepeats(spots: Spot[], assets: ReadonlyMap<string, Asset>, opts: AutoOptions): Spot[] {
  const groups = new Map<string, Spot[]>();
  for (const s of spots) {
    const a = assets.get(s.assetId)!;
    const key = s.region === "sound" ? `same:${a.role}:${a.name}` : s.region === "generated" && a.role === "graphic" ? `same:graphic:${graphicBase(a.name)}` : null;
    if (key) groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  // a graphic and its revisions (「教学成片：入门」「教学成片：入门 · 阅读修订」): only a group with a revision in it is a stack
  for (const [key, list] of groups) {
    if (key.startsWith("same:graphic:") && !list.some((x) => /修订|修改|改版/.test(assets.get(x.assetId)!.name))) groups.delete(key);
  }
  const member = new Map<string, string>();
  const heads = new Map<string, string>();
  /** the newest version keeps the place of the first one (第一句 stays before 第二句) */
  const firstOrder = new Map<string, [number, number]>();
  for (const [key, list] of groups) {
    if (list.length < 2 || opts.oldVersions === "spread") continue;
    // which came into the project later: the sound region orders by [role, index], the others by [index, …]
    const at = (x: Spot): number => (x.region === "sound" ? x.order[1] : x.order[0]);
    const newest = list.reduce((a, b) => (at(b) > at(a) ? b : a));
    heads.set(newest.assetId, key);
    firstOrder.set(newest.assetId, list.reduce((a, b) => (at(b) < at(a) ? b : a)).order);
    for (const s of list) if (s !== newest) member.set(s.assetId, key);
  }
  return spots.flatMap((s): Spot[] => {
    const key = member.get(s.assetId);
    if (key) return opts.oldVersions === "hide" ? [] : [{ ...s, stack: key }];
    const head = heads.get(s.assetId);
    return [head ? { ...s, head, order: firstOrder.get(s.assetId) ?? s.order } : s];
  });
}

/** 「科幻教学 19 · 实验卡文字清晰修订.webm」→「科幻教学 19」：动态图形改过的版本和原来那段同一个名字开头 */
const graphicBase = (name: string): string => name.replace(/\.[a-z0-9]+$/i, "").split(" · ")[0]!.trim();

export const autoCardId = (assetId: string): string => `au_${assetId}`.slice(0, 40);
export const autoKey = (assetId: string): string => `a:${assetId}`;
const assetOfKey = (key: string): string => key.slice(2);

/**
 * 这个项目现在该有的自动卡，和画布上已有的比：缺的加上（put），位置、区域、连线、叠放变了的改（change），
 * 素材已经不在项目里、或者按规矩不该上了的删掉（remove；用户挪过的不删，除非素材没了）。
 * 没有要改的返回 null（不写一笔空的编辑）。
 */
export function planAuto(project: Pick<Project, "assets" | "storyboard" | "canvas"> & { settings?: Partial<Frame> }, now: string, opts: AutoOptions = AUTO_DEFAULTS): CanvasEdit | null {
  const frame: Frame = project.settings?.width && project.settings.height ? { width: project.settings.width, height: project.settings.height } : DEFAULT_FRAME;
  const canvas = readCanvas(project.canvas);
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  const refs = boardRefs(project.storyboard);
  const gone = new Set(canvas.auto?.gone ?? []);
  const autoCards = new Map<string, CanvasItem>();
  const ownCardOf = new Map<string, string>();
  for (const item of Object.values(canvas.items)) {
    if (item.auto) autoCards.set(assetOfKey(item.auto.key), item);
    else if (item.media && !ownCardOf.has(item.media)) ownCardOf.set(item.media, item.id);
  }

  const spots = stackRepeats(project.assets
    .map((a, k) => (gone.has(a.id) || ownCardOf.has(a.id) ? null : spotOf(a, k, refs, opts, frame)))
    .filter((s): s is Spot => s !== null), assets, opts);
  const wanted = new Set(spots.map((s) => s.assetId));

  const sizes = layout(spots, assets, { x: 0, y: 0 }, {}, opts);
  const width = Math.max(0, ...[...sizes.regions.values()].map((b) => b.x + b.w));
  const meta: AutoMeta | undefined = canvas.auto ?? (spots.length ? { v: AUTO_VERSION, ...firstOrigin(canvas, width), gone: [] } : undefined);
  if (!meta) return null;
  // what the automatic cards must not cover: the user's own cards, and automatic cards the user pulled out
  const obstacles = Object.values(canvas.items).filter((i) => !i.auto || i.held).map((i) => ({ x: i.x, y: i.y, w: i.w, h: i.h, ...(i.auto ? { region: i.auto.region } : {}) }));
  const laid = layout(spots, assets, meta, canvas.regions ?? {}, opts, obstacles);
  // a link goes to whatever card shows that asset: an automatic one, or the user's own
  const cardOf = (assetId: string): string | undefined => ownCardOf.get(assetId) ?? (wanted.has(assetId) || autoCards.has(assetId) ? autoCards.get(assetId)?.id ?? autoCardId(assetId) : undefined);

  const put: CanvasItem[] = [];
  const change: ItemPatch[] = [];
  for (const s of spots) {
    const a = assets.get(s.assetId)!;
    const r = laid.rects.get(s.assetId)!;
    const from = s.from.map(cardOf).filter((x): x is string => !!x);
    const auto = { region: s.region, key: autoKey(s.assetId), ...(s.group ? { group: s.group } : {}) };
    const old = autoCards.get(s.assetId);
    if (!old) {
      const id = autoCardId(s.assetId);
      if (canvas.items[id]) continue; // an id the user's own card took: leave it
      put.push({
        id, kind: kindOfAsset(a), x: r.x, y: r.y, w: r.w, h: r.h, media: a.id, from, by: a.tags.some((t) => AI_TAGS.has(t)) ? "ai" : "user", at: now, auto,
        ...(s.text ? { text: s.text } : {}), ...(s.stack ? { stack: s.stack } : {}),
      });
      continue;
    }
    const patch: ItemPatch = { id: old.id };
    if (!old.held && (old.x !== r.x || old.y !== r.y)) { patch.x = r.x; patch.y = r.y; }
    if (old.auto?.region !== s.region || old.auto?.group !== s.group) patch.auto = auto;
    if ((old.stack ?? null) !== (s.stack ?? null)) patch.stack = s.stack ?? null;
    if (from.join() !== old.from.join()) patch.from = from;
    if ((s.text ?? null) !== (old.text ?? null)) patch.text = s.text ?? null;
    if (Object.keys(patch).length > 1) change.push(patch);
  }
  const remove = [...autoCards.entries()]
    .filter(([assetId, item]) => !wanted.has(assetId) && (!assets.has(assetId) || !item.held))
    .map(([, item]) => item.id);

  const metaChanged = !canvas.auto || canvas.auto.v !== AUTO_VERSION;
  if (!put.length && !change.length && !remove.length && !metaChanged) return null;
  return {
    ...(put.length ? { put } : {}), ...(change.length ? { change } : {}), ...(remove.length ? { remove } : {}),
    ...(metaChanged ? { auto: { ...meta, v: AUTO_VERSION } } : {}),
  };
}
