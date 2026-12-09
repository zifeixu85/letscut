import { NodeToolbar, Position, useStore } from "@xyflow/react";
import type { ReactNode } from "react";
import type { CanvasItem } from "../../core/canvas/model.ts";

/**
 * 生成框挂在占位卡旁边（照 TapNow 图四）：默认在卡下方，下面放不下就到上方。放在 React Flow 的工具条层里，
 * 跟着画布平移、缩放时贴着卡片，屏幕上的大小不变。只有这个小组件跟着视口重画，画布本身不重画。
 */

/** 生成框大约多高（屏幕像素），用来判断下面放不放得下 */
const BAR_H = 210;
/** 生成框多宽（屏幕像素，和 canvas.css 的 .cnv-gen 一样）：放不下居中时靠卡片的左边或右边对齐 */
const BAR_W = 600;
const GAP = 12;

export function DraftBar({ card, children }: { card: CanvasItem; children: ReactNode }) {
  const below = useStore((s) => {
    const [, ty, zoom] = s.transform;
    const bottom = (card.y + card.h) * zoom + ty;
    const top = card.y * zoom + ty;
    // below when it fits, or when there is even less room above
    return bottom + GAP + BAR_H <= s.height || top - GAP - BAR_H < 0;
  });
  const align = useStore((s) => {
    const [tx, , zoom] = s.transform;
    const mid = (card.x + card.w / 2) * zoom + tx;
    if (mid + BAR_W / 2 > s.width) return "end" as const;
    if (mid - BAR_W / 2 < 0) return "start" as const;
    return "center" as const;
  });
  return (
    <NodeToolbar nodeId={card.id} isVisible position={below ? Position.Bottom : Position.Top} align={align} offset={GAP} className="cnv-gen-anchor">
      {children}
    </NodeToolbar>
  );
}
