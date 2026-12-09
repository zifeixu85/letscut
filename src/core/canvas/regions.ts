import { t } from "../i18n/index.ts";
import { AUTO_DEFAULTS, COL_HEAD, isClosed, isPeek, REGIONS, type AutoOptions, type RegionId } from "./auto.ts";
import type { CanvasItem, ProjectCanvas } from "./model.ts";

/**
 * 画布上自动摆的那几区怎么显示（只有标题，不画框）：
 * 每一区左上角一行标题（「分镜 · 12 镜」）、收起的区不画卡、只露一行的区多的写「还有 N 个」、
 * 收成一叠的旧版只露一张，角上写有几张，点开才铺开。用户挪出来的卡（held）照常显示，不算进标题的位置。
 * 纯函数：页面每次画布变了就算一遍。
 */

/** 标题那一行占多高（auto.ts 的 HEAD）、离卡片左边多远（PAD） */
const HEAD = 40;
const PAD = 24;
/** 一叠铺开时，每张往右错开多少 */
const FAN_GAP = 16;
/** 「之前的分镜」每一行的小标题离卡多高 */
const ROW_LABEL = 22;

export interface RegionView {
  id: RegionId;
  /** 「分镜 · 12 镜」 */
  title: string;
  /** 标题放在哪（画布坐标） */
  x: number;
  y: number;
  /** 这一区卡片的宽度（标题那一行可以这么宽，拖它就是拖整区） */
  w: number;
  closed: boolean;
  peek: boolean;
  /** 只露一行的区点过「展开」（可以回到只露一行） */
  opened: boolean;
  /** 只露一行时，下面还有几张 */
  more: number;
  /** 这一区自动摆的卡（拖标题时一起动） */
  cards: string[];
  /** 「之前的分镜」一版一行：每一行的小标题和位置（「换方向 · 11-12 10:20」） */
  rows: Array<{ key: string; label: string; x: number; y: number }>;
}

export interface StackView {
  key: string;
  /** 露出来的那一张 */
  face: string;
  /** 收在下面的几张（不含露出来的） */
  members: string[];
  /** 同一镜的旧版（「旧版 N」）；否则是同一个东西重做的几版（「N 版」） */
  old: boolean;
  open: boolean;
}

export interface AutoView {
  regions: RegionView[];
  /** 不画的卡：收起的区、只露一行的区的下面几行、叠里没铺开的 */
  hidden: Set<string>;
  stacks: StackView[];
  /** 铺开的叠：每张卡临时画在哪（不存，收起来就回去） */
  fanned: Map<string, { x: number; y: number }>;
}


/**
 * versions：分镜的版本记录（project.storyboard.versions）里每一版的说法，按版本 id；「之前的分镜」每一行用它当小标题。
 */
export function autoView(canvas: ProjectCanvas, openStacks: ReadonlySet<string> = new Set(), opts: AutoOptions = AUTO_DEFAULTS, versions: ReadonlyMap<string, string> = new Map()): AutoView {
  const regions = canvas.regions ?? {};
  const hidden = new Set<string>();
  const out: RegionView[] = [];
  const stacks: StackView[] = [];
  const fanned = new Map<string, { x: number; y: number }>();
  const auto = Object.values(canvas.items).filter((i) => i.auto);

  // stacks first: who is the face of each pile, who is under it
  const byKey = new Map<string, CanvasItem[]>();
  for (const c of auto) if (c.stack && !c.held) byKey.set(c.stack, [...(byKey.get(c.stack) ?? []), c]);
  const faceOf = new Map<string, string>();
  for (const [key, members] of byKey) {
    const first = members[0]!;
    // a repeat (same:…) sits under the newest version, a card of its own at the same place; old versions of a shot are a pile of their own
    const head = auto.find((c) => !c.stack && !c.held && c.auto?.region === first.auto?.region && c.x === first.x && c.y === first.y);
    const face = head ?? members[members.length - 1]!;
    const under = members.filter((m) => m.id !== face.id);
    const open = openStacks.has(key);
    stacks.push({ key, face: face.id, members: under.map((m) => m.id), old: key.startsWith("old:"), open });
    faceOf.set(key, face.id);
    under.forEach((m, k) => {
      if (open) fanned.set(m.id, { x: face.x + (k + 1) * (face.w + FAN_GAP), y: face.y });
      else hidden.add(m.id);
    });
  }

  for (const r of REGIONS) {
    const cards = auto.filter((c) => c.auto!.region === r);
    const placed = cards.filter((c) => !c.held);
    if (!placed.length) continue;
    const minX = Math.min(...placed.map((c) => c.x));
    const minY = Math.min(...placed.map((c) => c.y));
    const maxX = Math.max(...placed.map((c) => c.x + c.w));
    const closed = isClosed(r, regions, opts);
    const peek = isPeek(r, regions, opts);
    // what one would count: a pile counts as its cards, a storyboard as its shots (columns)
    const count = r === "storyboard" ? new Set(placed.map((c) => c.x)).size : cards.length;
    let more = 0;
    if (closed) for (const c of placed) hidden.add(c.id);
    else if (peek) {
      for (const c of placed) {
        if (c.y <= minY) continue;
        if (!hidden.has(c.id)) more++;
        hidden.add(c.id);
        fanned.delete(c.id);
      }
    }
    // 分镜: a head over each column, 「第 3 镜」 (the columns in shot order, left to right)
    const rows: RegionView["rows"] = [];
    if (r === "storyboard" && !closed) {
      [...new Set(placed.map((c) => c.x))].sort((a, b) => a - b).forEach((x, k) => rows.push({ key: `shot${k}`, label: t("canvas.shotNo", { n: k + 1 }), x, y: minY - COL_HEAD }));
    }
    // 之前的分镜: one row per version, each with a small title above it (cards the versions do not know of come last, untitled)
    if (r === "previous" && !closed) {
      const byGroup = new Map<string, CanvasItem[]>();
      for (const c of placed) if (c.auto?.group) byGroup.set(c.auto.group, [...(byGroup.get(c.auto.group) ?? []), c]);
      for (const [key, list] of byGroup) rows.push({ key, label: versions.get(key) ?? t("canvas.earlierVersion"), x: Math.min(...list.map((c) => c.x)), y: Math.min(...list.map((c) => c.y)) - ROW_LABEL });
    }
    out.push({ id: r, rows, title: t(`canvas.regionTitle.${r}`, { n: count }), x: minX - PAD, y: minY - HEAD - (r === "storyboard" ? COL_HEAD : 0), w: maxX - minX + PAD * 2, closed, peek, opened: !closed && !!regions[r]?.open, more, cards: placed.map((c) => c.id) });
  }
  // a pile whose face is hidden (its region closed, or below the first row) shows nothing of itself
  for (const s of stacks) if (hidden.has(s.face)) for (const m of s.members) { hidden.add(m); fanned.delete(m); }
  return { regions: out, hidden, stacks, fanned };
}
