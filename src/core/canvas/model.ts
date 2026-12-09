import { fmt, t } from "../i18n/index.ts";
import { z } from "zod";
import { INTERRUPTED_TEXT } from "../tasks.ts";

/**
 * 画布（编辑页的第三种看法）：一个项目一张画布，上面一直出东西，挑哪些用进分镜和时间线。
 * 存在 project.canvas 里，和时间线、分镜共用撤销。只放类型和纯函数，前后端共用；从不改传进来的对象。
 *
 * 平时不画线；悬停或选中时，用卡片的 from 画出「从哪来」「生成了什么」（linksOf）。
 * 「已用在第 2 镜」「已在时间线上」不存，打开时从分镜和时间线算。看到哪、缩放多少只记在本机，不进项目。
 */

/** spec 文件的 id：内容的 sha256 前 16 位，同样的 spec 只存一份 */
export const SPEC_ID = /^[a-f0-9]{16}$/;

export const CANVAS_KINDS = ["image", "video", "code", "text", "audio"] as const;
/** 生成能选的比例 */
export const GEN_ASPECTS = ["16:9", "9:16", "1:1"] as const;
export type GenAspect = (typeof GEN_ASPECTS)[number];

/** 生成出来的卡多大：按比例，宽 240；文本卡 240×88（占位卡和生成中、做好的卡同一个大小） */
export function genCardSize(kind: CanvasKind, aspect: GenAspect): { w: number; h: number } {
  if (kind === "text") return { w: 240, h: 88 };
  if (aspect === "9:16") return { w: 152, h: 270 };
  if (aspect === "1:1") return { w: 200, h: 200 };
  return { w: 240, h: 135 };
}

/**
 * 占位卡（照 TapNow）：在加号菜单里选了一种，先在画布上放一张占位卡，生成框挂在它旁边。
 * 卡的 kind 是要生成的种类，from 是参考卡；这里记生成框里的其余东西。关掉生成框卡留着，再点回来都在；
 * 点了发送才变成「生成中」（服务端拿这张卡来用，见 src/server/canvas/generate.ts）。这里不记价钱：价钱每次按发送键上的算。
 */
export const CanvasDraft = z.object({
  prompt: z.string().max(2000).default(""),
  /** 点名带上的本片资产 */
  anchors: z.array(z.string()).max(16).default([]),
  count: z.union([z.literal(1), z.literal(2)]).default(1),
  aspect: z.enum(GEN_ASPECTS).default("16:9"),
  seconds: z.number().int().min(2).max(15).default(6),
  model: z.string().max(80).optional(),
  /** AI 在对话里准备的：写给用户的一句话 */
  note: z.string().max(200).optional(),
});
export type CanvasDraft = z.infer<typeof CanvasDraft>;
export const isDraft = (item: Pick<CanvasItem, "draft" | "pending" | "media">): boolean => !!item.draft && !item.pending && !item.media;

/** 视频、代码视频在生成栏上能选的长度（秒）；AI 准备的也落在这几个上，免得生成栏显示的和发出去的不一样 */
/** 卡上「中断了」的那句（docs/glossary.md 第七节）：服务重启、或没人在做的转圈卡，卡上给「重试」「删掉」 */
export const INTERRUPTED = INTERRUPTED_TEXT;
/** 卡上「停下了」的那句（服务端写进卡里；页面认出它、按界面语言显示） */
export const STOPPED = "已停止";

/** 画布生成在任务运行器上的三种任务（src/server/canvas/tasks.ts）；topic 是项目 id，ref 是 `group:<组 id>` */
export const CANVAS_TASKS = { text: "canvas.text", code: "canvas.code", follow: "canvas.follow" } as const;
export const groupRef = (groupId: string): string => `group:${groupId}`;

/** 页面上一张还在转圈的卡该怎么显示：它那一组的任务还在做就转圈带「在做什么」；任务已经结束（卡还没写上）就照任务的结局显示 */
export function pendingShown(task: { status: string; message?: string } | undefined): { spinning: true; step?: string } | { spinning: false; error: string } {
  if (!task || task.status === "queued" || task.status === "running") return { spinning: true, ...(task?.message ? { step: task.message } : {}) };
  if (task.status === "done") return { spinning: true };
  if (task.status === "cancelled") return { spinning: false, error: STOPPED };
  if (task.status === "interrupted") return { spinning: false, error: INTERRUPTED };
  return { spinning: false, error: task.message ?? "没做成" };
}

export const CANVAS_SECONDS = [4, 6, 8, 10] as const;
export const nearestSeconds = (s: number): number => CANVAS_SECONDS.reduce((a, b) => (Math.abs(b - s) < Math.abs(a - s) ? b : a));
export const CanvasKind = z.enum(CANVAS_KINDS);
export type CanvasKind = z.infer<typeof CanvasKind>;
export const KIND_NAME: Readonly<Record<CanvasKind, string>> = { image: "图片", video: "视频", code: "代码视频", text: "文本", audio: "声音" };

/** 一张卡片 */
export const CanvasItem = z.object({
  id: z.string().min(1).max(40),
  kind: CanvasKind,
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().positive().max(10_000),
  h: z.number().positive().max(10_000),
  /** 图片、视频、声音、做好的代码视频：项目素材 id */
  media: z.string().optional(),
  /** 文本卡的字；别的卡可以有一个名字 */
  text: z.string().max(4000).optional(),
  /**
   * 代码视频的做法（ShotSpec）存在项目目录旁边的只读文件里（src/server/canvas/specs.ts），卡上只记它的 id：
   * 每一步撤销都存一份整个项目，spec 放在卡里会把撤销记录撑大（300 张卡里 50 份 spec 就占了画布的 3/4）。
   * 重渲出新卡，旧 spec 不改，撤销回到旧卡时照样读得到。
   */
  spec: z.string().regex(SPEC_ID).optional(),
  /** 一次生成出来的一组（CanvasGroup.id）；上传、手写的没有 */
  group: z.string().optional(),
  /** 从哪几张卡来的（参考），用来画线；原卡删了也留着，界面写「已删除」 */
  from: z.array(z.string()).max(32).default([]),
  by: z.enum(["user", "ai"]).default("user"),
  /** 还在生成：生成卡片 id 或任务 id，画布上显示占位和进度 */
  pending: z.string().optional(),
  /** 没做出来：为什么（画布上这张卡写着原因，可以删掉再来） */
  error: z.string().max(400).optional(),
  /** 自动摆上来的（项目里做出来的东西，见 ./auto.ts）：在哪一区、认哪个素材（key 是 a:<素材 id>）；
   * group 是区里的一小组（「之前的分镜」里属于哪一版：分镜的版本 id） */
  auto: z.object({ region: z.string().max(20), key: z.string().max(80), group: z.string().max(60).optional() }).optional(),
  /** 用户挪过这张自动摆的卡：以后不再自动摆回去 */
  held: z.boolean().optional(),
  /** 占位卡：还没发出去的生成（见 CanvasDraft） */
  draft: z.lazy(() => CanvasDraft).optional(),
  /** 收在一叠里（同一镜的旧版「old:<镜头 id>」）：界面上只露那一叠，点开才铺开 */
  stack: z.string().max(80).optional(),
  /** 用到了哪里：「时间线」「第 3 镜」（放到时间线、换成第 N 镜时和那边的改动同一步写，撤销一起退回） */
  used: z.array(z.string().max(20)).max(8).optional(),
  at: z.string(),
});
export type CanvasItem = z.infer<typeof CanvasItem>;

/** 一组里记下用到的资产和当时的版本：资产后来改了（rev 变大）就标「资产改过」 */
export const AnchorUse = z.object({ id: z.string(), rev: z.number().int().positive() });
export type AnchorUse = z.infer<typeof AnchorUse>;

/** 一次生成：出 1 个或 2 个（一次出一组，默认 1 个） */
export const CanvasGroup = z.object({
  id: z.string().min(1).max(40),
  kind: CanvasKind,
  /** 第几组：同样的种类、同样的来源，从 1 数起；标题是「视频 · 第 2 组 · 来自 冰块特写」 */
  n: z.number().int().positive(),
  prompt: z.string().max(4000).default(""),
  model: z.string().max(80).optional(),
  count: z.union([z.literal(1), z.literal(2)]).default(1),
  from: z.array(z.string()).max(32).default([]),
  anchors: z.array(AnchorUse).max(32).default([]),
  /** 花积分的：生成卡（GenPlan）的 id。服务重启后靠它把平台后来做好的版本认回这几张卡 */
  plan: z.string().optional(),
  /** 花积分的：批准时的总价，撤销记录和卡上说「花了 N 积分」 */
  credits: z.number().nonnegative().optional(),
  at: z.string(),
});
export type CanvasGroup = z.infer<typeof CanvasGroup>;

/** 一个区域（分镜、素材……，见 ./auto.ts）：用户整块挪过就记下位置；收起只剩标题 */
/** 一区的状态：整块挪过（x、y）、收起（closed）、露一行的区点了「展开」（open） */
export const RegionState = z.object({ x: z.number().finite().optional(), y: z.number().finite().optional(), closed: z.boolean().optional(), open: z.boolean().optional() });
export type RegionState = z.infer<typeof RegionState>;

/** 自动摆的记录：按哪一版规则摆过（老项目补摆用）、整块从哪里开始、用户删掉的自动卡（素材 id，不再摆回来） */
export const AutoMeta = z.object({ v: z.number().int().nonnegative(), x: z.number().finite(), y: z.number().finite(), gone: z.array(z.string()).max(2000).default([]) });
export type AutoMeta = z.infer<typeof AutoMeta>;

/** project.canvas 的样子：按 id 存，改一张不用整块替换 */
export const ProjectCanvas = z.object({
  items: z.record(z.string(), CanvasItem).default({}),
  groups: z.record(z.string(), CanvasGroup).default({}),
  regions: z.record(z.string(), RegionState).optional(),
  auto: AutoMeta.optional(),
});
export type ProjectCanvas = z.infer<typeof ProjectCanvas>;

/**
 * 按 id 只改一张卡的几样：拖动只改 x / y（op 里的字段叫 change），生成做完只填 media、去掉 pending（null 是去掉）。
 * 不像 put 整张换掉，所以生成中用户拖过的位置不会被回填盖回去。没写的字段不动；卡已经删了就不管。
 */
export const ItemPatch = z.object({
  id: z.string(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  w: z.number().positive().max(10_000).optional(),
  h: z.number().positive().max(10_000).optional(),
  media: z.string().nullable().optional(),
  text: z.string().max(4000).nullable().optional(),
  spec: z.string().regex(SPEC_ID).nullable().optional(),
  pending: z.string().nullable().optional(),
  error: z.string().max(400).nullable().optional(),
  used: z.array(z.string().max(20)).max(8).nullable().optional(),
  from: z.array(z.string()).max(32).optional(),
  auto: z.object({ region: z.string().max(20), key: z.string().max(80), group: z.string().max(60).optional() }).nullable().optional(),
  held: z.boolean().nullable().optional(),
  stack: z.string().max(80).nullable().optional(),
  kind: z.enum(CANVAS_KINDS).optional(),
  draft: z.lazy(() => CanvasDraft).nullable().optional(),
});
export type ItemPatch = z.infer<typeof ItemPatch>;

/** 一步编辑（op editCanvas）：拖完松手、框选一起拖、删几张、出一组，都是一步。顺序：先删，再 put，再 change（不叫 patch：ops.ts 把带 patch 的 op 当成一个对象的补丁）*/
export const CanvasEdit = z.object({
  put: z.array(CanvasItem).max(500).optional(),
  change: z.array(ItemPatch).max(500).optional(),
  remove: z.array(z.string()).max(500).optional(),
  groups: z.array(CanvasGroup).max(50).optional(),
  /** 区域：整块挪、收起；null 是回到自动排的位置 */
  regions: z.record(z.string(), RegionState.nullable()).optional(),
  auto: AutoMeta.optional(),
});
export type CanvasEdit = z.infer<typeof CanvasEdit>;
export type CanvasEditInput = z.input<typeof CanvasEdit>;

export const emptyCanvas = (): ProjectCanvas => ({ items: {}, groups: {} });

/**
 * 读 project.canvas：坏掉的卡片、组各自丢掉，不让一张坏卡毁了整张画布。
 * 没有画布就是空画布。
 */
export function readCanvas(raw: unknown): ProjectCanvas {
  if (!raw || typeof raw !== "object") return emptyCanvas();
  const r = raw as { items?: unknown; groups?: unknown; regions?: unknown; auto?: unknown };
  const regions = z.record(z.string(), RegionState).safeParse(r.regions);
  const auto = AutoMeta.safeParse(r.auto);
  return {
    items: keepGood(r.items, CanvasItem), groups: keepGood(r.groups, CanvasGroup),
    ...(regions.success && Object.keys(regions.data).length ? { regions: regions.data } : {}),
    ...(auto.success ? { auto: auto.data } : {}),
  };
}

function keepGood<T extends { id: string }>(raw: unknown, schema: z.ZodType<T>): Record<string, T> {
  const out: Record<string, T> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw)) {
    const parsed = schema.safeParse(value);
    if (parsed.success && parsed.data.id === key) out[key] = parsed.data;
  }
  return out;
}

/**
 * 做一步编辑，返回新的画布。put 是加或整张换掉；remove 删卡；groups 加或换组。
 * 一组的卡全删了，这一组也去掉（标题没有卡可挂）。卡的 from 指向删掉的卡时照样留着。
 */
export function applyCanvasEdit(canvas: ProjectCanvas, edit: CanvasEdit): ProjectCanvas {
  const removed = new Set(edit.remove ?? []);
  const items: Record<string, CanvasItem> = {};
  for (const [id, item] of Object.entries(canvas.items)) if (!removed.has(id)) items[id] = item;
  for (const item of edit.put ?? []) items[item.id] = item;
  for (const change of edit.change ?? []) {
    const old = items[change.id];
    if (old) items[change.id] = patchItem(old, change);
  }
  const groups: Record<string, CanvasGroup> = { ...canvas.groups };
  for (const g of edit.groups ?? []) groups[g.id] = g;
  const used = new Set(Object.values(items).map((i) => i.group).filter((g): g is string => !!g));
  for (const id of Object.keys(groups)) if (!used.has(id)) delete groups[id];
  let regions = canvas.regions;
  if (edit.regions) {
    const next: Record<string, RegionState> = { ...(canvas.regions ?? {}) };
    for (const [id, st] of Object.entries(edit.regions)) { if (st === null) delete next[id]; else next[id] = { ...next[id], ...st }; }
    regions = Object.keys(next).length ? next : undefined;
  }
  const auto = edit.auto ?? canvas.auto;
  return { items, groups, ...(regions ? { regions } : {}), ...(auto ? { auto } : {}) };
}

function patchItem(item: CanvasItem, change: ItemPatch): CanvasItem {
  const { id: _id, ...fields } = change;
  const next: Record<string, unknown> = { ...item };
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return next as CanvasItem;
}

const MOVE_KEYS = new Set(["id", "x", "y", "w", "h"]);

/**
 * 这一步只是挪位置、改大小：编辑页连着挪的几下用同一个 merge 键，撤销记录里并成一步
 * （store 的 merge），免得在画布上摆几十下把时间线和分镜的撤销挤掉。
 */
export function isMoveOnly(edit: CanvasEdit): boolean {
  if (edit.put?.length || edit.remove?.length || edit.groups?.length || !edit.change?.length) return false;
  return edit.change.every((p) => Object.keys(p).every((k) => MOVE_KEYS.has(k)));
}

/** 修改记录里只改了画布、资产的一步怎么说：「画布：加了 2 张、挪了 3 张」「改了资产」；没变是空字符串 */
export function canvasChange(before: { canvas?: unknown; anchors?: unknown }, after: { canvas?: unknown; anchors?: unknown }): string {
  const parts: string[] = [];
  const a = readCanvas(before.canvas).items;
  const b = readCanvas(after.canvas).items;
  let added = 0;
  let moved = 0;
  let changed = 0;
  for (const [id, item] of Object.entries(b)) {
    const old = a[id];
    if (!old) added++;
    else if (JSON.stringify(old) !== JSON.stringify(item)) {
      const { x: _x1, y: _y1, w: _w1, h: _h1, ...restOld } = old;
      const { x: _x2, y: _y2, w: _w2, h: _h2, ...restNew } = item;
      if (JSON.stringify(restOld) === JSON.stringify(restNew)) moved++;
      else changed++;
    }
  }
  const removed = Object.keys(a).filter((id) => !(id in b)).length;
  const counts = [[added, "加了"], [moved, "挪了"], [changed, "改了"], [removed, "删了"]] as const;
  const said = counts.filter(([n]) => n > 0).map(([n, verb]) => `${verb} ${n} 张`);
  if (said.length) parts.push(`画布：${said.join("、")}`);
  if (JSON.stringify(before.anchors ?? null) !== JSON.stringify(after.anchors ?? null)) parts.push("改了资产");
  return parts.join(" · ");
}

/** 生成时一张参考卡用不用得上：用得上是 null，用不上写原因（不偷偷丢掉，用不上的要在栏里标出来） */
export function refProblem(kind: Exclude<CanvasKind, "audio">, card: Pick<CanvasItem, "kind" | "media" | "text" | "pending" | "error">): string | null {
  if (card.pending) return "还在生成，等它做好";
  if (card.error) return "这张没做出来";
  if (card.kind === "image") return card.media ? null : "还没有图";
  if (card.kind === "text") return kind === "text" || kind === "code" ? (card.text?.trim() ? null : "没有字") : `文字不能当${KIND_NAME[kind]}参考，写进要求里`;
  return `${KIND_NAME[card.kind]}不能当${KIND_NAME[kind]}参考`;
}

/** 悬停一张卡时画的线：往左是它从哪来（还在画布上的），往右是用它生成的 */
export function linksOf(canvas: ProjectCanvas, id: string): { from: string[]; to: string[] } {
  const self = canvas.items[id];
  if (!self) return { from: [], to: [] };
  const from = self.from.filter((f) => f in canvas.items);
  const to = Object.values(canvas.items).filter((i) => i.from.includes(id)).map((i) => i.id);
  return { from, to };
}

/** 同样的种类、同样的来源，下一组是第几组 */
export function nextGroupNumber(canvas: ProjectCanvas, kind: CanvasKind, from: readonly string[]): number {
  const key = [...from].sort().join("\n");
  let n = 0;
  for (const g of Object.values(canvas.groups)) if (g.kind === kind && [...g.from].sort().join("\n") === key) n = Math.max(n, g.n);
  return n + 1;
}

/** 组的标题：「视频 · 第 2 组 · 出 2 个 · 来自 冰块特写、一杯水」；来源删了写「（已删除）」 */
/** a group's title on its first card (the page only: it reads the interface language) */
export function groupTitle(canvas: ProjectCanvas, g: CanvasGroup, nameOf: (item: CanvasItem) => string): string {
  const parts = [t(`canvas.kind.${g.kind}`), t("canvas.groupNo", { n: g.n })];
  if (g.count > 1) parts.push(t("canvas.groupCount", { n: g.count }));
  if (g.from.length) {
    const names = g.from.map((id) => (canvas.items[id] ? nameOf(canvas.items[id]) : t("canvas.deleted")));
    parts.push(t("canvas.groupFrom", { names: fmt.list(names) }));
  }
  return parts.join(" · ");
}

/**
 * Why a card cannot be a reference, in the interface language (the page). refProblem above says the same in Chinese for
 * the server and the AI tools (on the server the interface language is not known).
 */
export function refProblemText(kind: Exclude<CanvasKind, "audio">, card: Pick<CanvasItem, "kind" | "media" | "text" | "pending" | "error">): string | null {
  if (card.pending) return t("canvas.ref.pending");
  if (card.error) return t("canvas.ref.error");
  if (card.kind === "image") return card.media ? null : t("canvas.ref.noPicture");
  if (card.kind === "text") return kind === "text" || kind === "code" ? (card.text?.trim() ? null : t("canvas.ref.noWords")) : t("canvas.ref.textFor", { kind: t(`canvas.kind.${kind}`) });
  return t("canvas.ref.kindFor", { card: t(`canvas.kind.${card.kind}`), kind: t(`canvas.kind.${kind}`) });
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 新的一组离来源多远、同组上下隔多少（留出卡片下面那行字） */
export const GROUP_GAP_X = 64;
export const ITEM_GAP_Y = 40;
/** 一组挪到别的卡下面时留的空：上面那张的名字一行，加这一组的标题一行，再空一点（11-11 走查：40 会叠字） */
export const GROUP_GAP_Y = 64;
const CLEAR = 24;

const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w + CLEAR && b.x < a.x + a.w + CLEAR && a.y < b.y + b.h + CLEAR && b.y < a.y + a.h + CLEAR;

/**
 * 新的一组放哪：来源右边，和来源顶对齐，组里的卡上下排；碰到已有的卡就往下挪，直到放得下。
 * 旧的不动、不覆盖（新的旧的都留着）。没有来源时：给了 at（在空白处双击、右键新建的那个点）就从那里开始，
 * 否则放在所有卡的下面。
 */
export function placeGroup(canvas: ProjectCanvas, from: readonly string[], sizes: ReadonlyArray<{ w: number; h: number }>, at?: { x: number; y: number }): Rect[] {
  const all = Object.values(canvas.items);
  const sources = from.map((id) => canvas.items[id]).filter((i): i is CanvasItem => !!i);
  let x: number;
  let y: number;
  if (sources.length) {
    x = Math.max(...sources.map((s) => s.x + s.w)) + GROUP_GAP_X;
    y = Math.min(...sources.map((s) => s.y));
  } else if (at) {
    x = Math.round(at.x);
    y = Math.round(at.y);
  } else {
    x = all.length ? Math.min(...all.map((i) => i.x)) : 0;
    y = all.length ? Math.max(...all.map((i) => i.y + i.h)) + ITEM_GAP_Y * 2 : 0;
  }
  for (let tries = 0; tries < 1000; tries++) {
    const rects = stack(x, y, sizes);
    const hit = all.find((i) => rects.some((r) => overlaps(r, i)));
    if (!hit) return rects;
    y = hit.y + hit.h + GROUP_GAP_Y;
  }
  return stack(x, y, sizes);
}

function stack(x: number, y: number, sizes: ReadonlyArray<{ w: number; h: number }>): Rect[] {
  const out: Rect[] = [];
  let top = y;
  for (const s of sizes) {
    out.push({ x, y: top, w: s.w, h: s.h });
    top += s.h + ITEM_GAP_Y;
  }
  return out;
}
