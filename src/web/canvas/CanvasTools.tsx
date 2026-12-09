import { useState } from "react";
import { ContextMenu } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { t } from "../../core/i18n/index.ts";

/** 底部四个工具（选择、抓手、文字、上传）和右下角的缩放菜单。和 Figma、Miro 一样，用过的人不用学。 */

export type Tool = "select" | "hand" | "text";

interface Props {
  tool: Tool;
  onTool: (t: Tool) => void;
  onUpload: () => void;
  zoom: number;
  onZoom: (z: number) => void;
  onFitAll: () => void;
  onFitSelected: () => void;
  hasSelection: boolean;
}

const Pointer = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.5 2.2l9 5.3-3.9 1.1 2.3 4-1.6.9-2.3-4-3 2.7z" /></svg>
);
const Hand = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5.5 8.5V3.8a1 1 0 0 1 2 0V7.5M7.5 3a1 1 0 0 1 2 0v4.5M9.5 4a1 1 0 0 1 2 0v5c0 2.6-1.9 4.5-4.3 4.5h-.6c-1.3 0-2.4-.6-3.1-1.7L2.2 9.4a1 1 0 0 1 1.6-1.1l1.7 1.9" />
  </svg>
);
export const Upload = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 10.5V3M4.8 6.2L8 3l3.2 3.2M3 13h10" /></svg>
);

export function CanvasTools({ tool, onTool, onUpload, zoom, onZoom, onFitAll, onFitSelected, hasSelection }: Props) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const btn = (t: Tool, label: string, icon: React.ReactNode) => (
    <button type="button" aria-label={label} title={label} aria-pressed={tool === t} className={tool === t ? "on" : ""} onClick={() => onTool(t)} data-testid={`tool-${t}`}>{icon}</button>
  );
  return (
    <>
      <div className="cnv-tools" role="toolbar" aria-label={t("canvas.tools")}>
        {btn("select", t("canvas.toolSelect"), <Pointer />)}
        {btn("hand", t("canvas.toolHand"), <Hand />)}
        {btn("text", t("canvas.toolText"), <I.text size={16} />)}
        <button type="button" aria-label={t("canvas.upload")} title={t("canvas.upload")} onClick={onUpload}><Upload /></button>
      </div>
      <button
        type="button"
        className="cnv-zoom"
        aria-label={t("canvas.zoomMenu", { pct: Math.round(zoom * 100) })}
        onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setMenu({ x: r.right - 180, y: r.top - 8 - 4 * 34 }); }}
      >
        {Math.round(zoom * 100)}% <I.zoomIn size={13} />
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: t("canvas.fitAll"), hint: "⇧1", onSelect: onFitAll },
            { label: t("canvas.fitSelected"), hint: "⇧2", onSelect: onFitSelected, disabled: !hasSelection },
            "divider",
            { label: "100%", onSelect: () => onZoom(1) },
            { label: "50%", onSelect: () => onZoom(0.5) },
          ]}
        />
      )}
    </>
  );
}
