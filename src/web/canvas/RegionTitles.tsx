import { useStore, ViewportPortal } from "@xyflow/react";
import { useRef } from "react";
import type { RegionView } from "../../core/canvas/regions.ts";
import { I } from "../components/icons.tsx";
import { t } from "../../core/i18n/index.ts";

/**
 * 自动摆的那几区的标题（只有标题，不画框）。标题跟着画布平移缩放（画在画布坐标里），
 * 点箭头收起 / 展开，只露一行的区写「还有 N 个」可以展开，按住标题拖就是整区一起挪。
 */

export interface RegionActions {
  onToggle: (r: RegionView) => void;
  /** 只露一行的区：全部展开（true）/ 回到只露一行（false） */
  onOpen: (r: RegionView, open: boolean) => void;
  /** 拖着走（画布坐标的位移），松手时 done */
  onDrag: (r: RegionView, dx: number, dy: number, done: boolean) => void;
}

function Title({ r, act }: { r: RegionView; act: RegionActions }) {
  const zoom = useStore((s) => s.transform[2]);
  const start = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  return (
    // the outer box sits at the region's place; the inner row keeps a readable size when zoomed out (canvas.css)
    <div className="cnv-region nodrag nopan" style={{ transform: `translate(${r.x}px, ${r.y}px)`, width: r.w }} data-region={r.id}>
      <div className="cnv-region-in">
      <button type="button" className="cnv-region-fold" aria-expanded={!r.closed} aria-label={r.closed ? t("canvas.regionOpen", { title: r.title }) : t("canvas.regionClose", { title: r.title })} title={r.closed ? t("canvas.open") : t("canvas.close")} onClick={() => act.onToggle(r)}>
        <I.back size={12} className={r.closed ? "cnv-region-caret shut" : "cnv-region-caret"} />
      </button>
      <span
        className="cnv-region-title"
        title={t("canvas.regionDrag")}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { x: e.clientX, y: e.clientY, moved: false };
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (!s) return;
          const dx = (e.clientX - s.x) / zoom;
          const dy = (e.clientY - s.y) / zoom;
          if (!s.moved && Math.hypot(dx, dy) * zoom < 4) return;
          s.moved = true;
          act.onDrag(r, dx, dy, false);
        }}
        onPointerUp={(e) => {
          const s = start.current;
          start.current = null;
          if (s?.moved) act.onDrag(r, (e.clientX - s.x) / zoom, (e.clientY - s.y) / zoom, true);
        }}
        onPointerCancel={() => { if (start.current?.moved) act.onDrag(r, 0, 0, true); start.current = null; }}
      >
        {r.title}
      </span>
      {r.closed ? null : r.peek && r.more > 0 ? (
        <button type="button" className="cnv-region-more" onClick={() => act.onOpen(r, true)}>{t("canvas.regionMore", { n: r.more })}</button>
      ) : r.opened ? (
        <button type="button" className="cnv-region-more" onClick={() => act.onOpen(r, false)}>{t("canvas.regionOneRow")}</button>
      ) : null}
      </div>
    </div>
  );
}

export function RegionTitles({ regions, act }: { regions: readonly RegionView[]; act: RegionActions }) {
  if (!regions.length) return null;
  return (
    <ViewportPortal>
      {regions.map((r) => <Title key={r.id} r={r} act={act} />)}
      {/* 之前的分镜: a small title over each version's row */}
      {regions.flatMap((r) => r.rows.map((row) => (
        <div key={`${r.id}:${row.key}`} className="cnv-region-row" style={{ transform: `translate(${row.x}px, ${row.y}px)` }}>{row.label}</div>
      )))}
    </ViewportPortal>
  );
}
