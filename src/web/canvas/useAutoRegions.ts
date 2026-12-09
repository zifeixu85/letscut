import { useCallback, useMemo, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { AUTO_DEFAULTS, type RegionId } from "../../core/canvas/auto.ts";
import { t } from "../../core/i18n/index.ts";

const regionName = (r: RegionId): string => t(`canvas.region.${r}`);
import type { CanvasEdit, ProjectCanvas } from "../../core/canvas/model.ts";
import { autoView, type AutoView, type RegionView, type StackView } from "../../core/canvas/regions.ts";
import type { CardNodeType } from "./CardNode.tsx";
import type { RegionActions } from "./RegionTitles.tsx";

/**
 * 画布上自动摆的那几区（canvas.md 第七节 C 步）：哪些卡不画、哪叠铺开着、标题的收起 / 展开 / 拖动。
 * 区域挪到哪、收没收起记在画布上（用户的一步撤销）；一叠铺没铺开只在这一页（不存）。
 */
export function useAutoRegions(
  canvas: ProjectCanvas,
  canvasRef: MutableRefObject<ProjectCanvas>,
  write: (edit: CanvasEdit, label: string) => Promise<boolean>,
  setNodes: Dispatch<SetStateAction<CardNodeType[]>>,
  storyboard?: unknown,
): { view: AutoView; stackOfFace: ReadonlyMap<string, StackView>; toggleStack: (key: string) => void; titles: RegionView[]; acts: RegionActions } {
  const [openStacks, setOpenStacks] = useState<ReadonlySet<string>>(() => new Set());
  const versions = useMemo(() => versionLabels(storyboard), [storyboard]);
  const view = useMemo(() => autoView(canvas, openStacks, AUTO_DEFAULTS, versions), [canvas, openStacks, versions]);
  const stackOfFace = useMemo(() => new Map(view.stacks.map((s) => [s.face, s])), [view]);
  const toggleStack = useCallback((key: string) => setOpenStacks((was) => {
    const next = new Set(was);
    if (!next.delete(key)) next.add(key);
    return next;
  }), []);

  // dragging a title: the region's cards follow while dragging; on release the region's place is saved and the server lays it out
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const acts = useMemo<RegionActions>(() => ({
    onToggle: (r) => void write({ regions: { [r.id]: { closed: !r.closed } } }, t(r.closed ? "canvas.step.opened" : "canvas.step.closed", { region: regionName(r.id) })),
    onOpen: (r, open) => void write({ regions: { [r.id]: { open } } }, t(open ? "canvas.step.opened" : "canvas.step.oneRow", { region: regionName(r.id) })),
    onDrag: (r, dx, dy, done) => {
      const ids = new Set(r.cards);
      setNodes((ns) => ns.map((n) => {
        const it = canvasRef.current.items[n.id];
        return ids.has(n.id) && it ? { ...n, position: { x: it.x + dx, y: it.y + dy } } : n;
      }));
      if (!done) { setDrag({ id: r.id, dx, dy }); return; }
      if (!dx && !dy) { setDrag(null); return; }
      void write({ regions: { [r.id]: { x: Math.round(r.x + dx), y: Math.round(r.y + dy) } } }, t("canvas.step.movedRegion", { region: regionName(r.id) })).finally(() => setDrag(null));
    },
  }), [write, setNodes, canvasRef]);
  const titles = useMemo(() => (drag ? view.regions.map((r) => (r.id === drag.id ? { ...r, x: r.x + drag.dx, y: r.y + drag.dy } : r)) : view.regions), [view, drag]);
  return { view, stackOfFace, toggleStack, titles, acts };
}

/** 分镜的版本记录 → 每一版的小标题：「换方向 · 11-12 10:20」（时间按本机时区） */
function versionLabels(storyboard: unknown): ReadonlyMap<string, string> {
  const list = (storyboard as { versions?: Array<{ id?: unknown; why?: unknown; at?: unknown }> } | null | undefined)?.versions;
  const out = new Map<string, string>();
  if (!Array.isArray(list)) return out;
  for (const v of list) {
    if (typeof v?.id !== "string") continue;
    const at = typeof v.at === "string" ? new Date(v.at) : null;
    const when = at && !Number.isNaN(at.getTime()) ? `${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")} ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "";
    out.set(v.id, [typeof v.why === "string" && v.why ? t("canvas.versionBefore", { why: v.why }) : t("canvas.earlierVersion"), when].filter(Boolean).join(" · "));
  }
  return out;
}
