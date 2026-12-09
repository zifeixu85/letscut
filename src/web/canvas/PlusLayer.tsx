import { useStore } from "@xyflow/react";
import { useMemo } from "react";
import type { CanvasItem } from "../../core/canvas/model.ts";
import { I } from "../components/icons.tsx";
import { t } from "../../core/i18n/index.ts";

/**
 * 加号（照 TapNow 图二、图三）：选中好几张时只有一个加号，在这一组的包围框右边中间；单选或悬停时在那张卡右边。
 * 每张卡到加号各有一条线。加号和线都放在画布外面那一层（不随缩放），按视口换算位置，所以缩到 25%、放到 200% 看着一样大、一样粗，
 * 跟着卡片走。
 */

/** 加号离包围框右边多远、多大（屏幕像素） */
export const PLUS_GAP = 14;
export const PLUS_SIZE = 32;

/** 选中这么多张以上就只出加号、不画线（几百条线看不清，还拖慢平移） */
export const MAX_WIRES = 60;

/** 一组卡的包围框（画布坐标） */
function bounds(cards: readonly CanvasItem[]): { right: number; mid: number } {
  const right = Math.max(...cards.map((c) => c.x + c.w));
  const top = Math.min(...cards.map((c) => c.y));
  const bottom = Math.max(...cards.map((c) => c.y + c.h));
  return { right, mid: (top + bottom) / 2 };
}

/**
 * 加号放在包围框右边中间、离它 14 屏幕像素。位置自己按视口算（包围框只在选中的卡变了时算一次），
 * 不交给 React Flow 的工具条按几百张卡每帧重新量。
 */
export function PlusButton({ cards, visible, onOpen, onHold }: { cards: readonly CanvasItem[]; visible: boolean; onOpen: (ids: string[], at: { x: number; y: number }) => void; onHold: (hold: boolean) => void }) {
  const box = useMemo(() => (cards.length ? bounds(cards) : null), [cards]);
  const [tx, ty, zoom] = useStore((s) => s.transform);
  if (!visible || !box) return null;
  const count = cards.length;
  const left = box.right * zoom + tx + PLUS_GAP;
  const top = box.mid * zoom + ty - PLUS_SIZE / 2;
  return (
    <div className="cnv-plus-bar" style={{ transform: `translate(${left}px, ${top}px)` }}>
      <button
        type="button"
        className="cnv-plus"
        aria-label={count > 1 ? t("canvas.fromSelected", { n: count }) : t("canvas.fromThis")}
        title={count > 1 ? t("canvas.fromSelected", { n: count }) : t("canvas.fromThis")}
        onMouseEnter={() => onHold(true)}
        onMouseLeave={() => onHold(false)}
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          // the menu opens right of the plus; without room there, left of it
          const W = 230;
          onOpen(cards.map((c) => c.id), r.right + 8 + W < innerWidth ? { x: r.right + 8, y: r.top } : { x: r.left - 8 - W, y: r.top });
        }}
      >
        <I.plus size={16} />
      </button>
    </div>
  );
}

/**
 * 每张卡右边中间到加号的线（一样粗；卡很小时线还看得见）。
 * 路径用画布坐标画在一个 <g> 里，平移时只改这个 <g> 的 transform，几百条线不用每一帧重算（300 张全选时也不卡）；
 * 只有缩放变了才重算（加号离包围框 14 屏幕像素，换算成画布坐标要除以缩放），线宽用 non-scaling-stroke 保持 1.5 像素。
 */
export function PlusWires({ cards, visible }: { cards: readonly CanvasItem[]; visible: boolean }) {
  const [tx, ty, zoom] = useStore((s) => s.transform);
  const paths = useMemo(() => {
    if (!visible || !cards.length || cards.length > MAX_WIRES) return null;
    const box = bounds(cards);
    const end = { x: box.right + PLUS_GAP / zoom, y: box.mid };
    return cards.map((c) => {
      const sx = c.x + c.w;
      const sy = c.y + c.h / 2;
      const bend = Math.max(12 / zoom, (end.x - sx) / 2);
      return <path key={c.id} d={`M ${sx} ${sy} C ${sx + bend} ${sy}, ${end.x - bend} ${end.y}, ${end.x} ${end.y}`} />;
    });
  }, [cards, visible, zoom]);
  if (!paths) return null;
  return (
    <svg className="cnv-wires" aria-hidden="true">
      <g transform={`translate(${tx} ${ty}) scale(${zoom})`}>{paths}</g>
    </svg>
  );
}
