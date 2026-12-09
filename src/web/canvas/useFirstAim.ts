import { useReactFlow, useStore } from "@xyflow/react";
import { useEffect, useRef } from "react";
import type { RegionView } from "../../core/canvas/regions.ts";
import type { CardNodeType } from "./CardNode.tsx";

/** 第一次打开时最小缩到多少：卡片下面的名字要读得出（不小于 60% 左右）；分镜比窗口宽时宁可往右露一截 */
const MIN_ZOOM = 0.6;
const MARGIN = 48;

/**
 * 第一次打开一个项目的画布（还没存过视角）：对准「分镜」区（canvas.md 第七节第 6 条，AUTO_DEFAULTS.openOn）——
 * 放得下就整区放进来，放不下就按看得清的大小（不小于 60%）贴着它的左上角，往右拖着看。
 * 没有分镜就整体适配（用户自己的卡可能才是主体）。每个项目只对一次；之后照存下的视角。
 */
export function useFirstAim(projectId: string, ready: boolean, nodes: readonly CardNodeType[], regions: readonly RegionView[]): void {
  const flow = useReactFlow<CardNodeType>();
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  const aimed = useRef<string | null>(null);
  useEffect(() => {
    if (aimed.current === projectId || !ready || !nodes.length || !width || !height) return;
    aimed.current = projectId;
    // no storyboard: fit everything (the user's own cards may be the main thing, a small material region beside them is not)
    const region = regions.find((r) => r.id === "storyboard" && !r.closed);
    const shown = new Map(nodes.map((n) => [n.id, n]));
    const cards = region ? region.cards.flatMap((id) => shown.get(id) ?? []) : [];
    if (!region || !cards.length) { void flow.fitView({ padding: 0.12, maxZoom: 1 }); return; }
    const x0 = region.x;
    const y0 = region.y;
    const x1 = Math.max(...cards.map((n) => n.position.x + (n.width ?? 0)));
    const y1 = Math.max(...cards.map((n) => n.position.y + (n.height ?? 0)));
    const fit = Math.min((width - MARGIN * 2) / (x1 - x0), (height - MARGIN * 2) / (y1 - y0), 1);
    const zoom = Math.max(fit, MIN_ZOOM);
    void flow.setViewport({ x: MARGIN - x0 * zoom, y: MARGIN - y0 * zoom, zoom });
  }, [projectId, ready, nodes, regions, flow, width, height]);
}
