import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLayer } from "../ui/layers.ts";

export interface MenuItem { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean; hint?: string }
export type MenuEntry = MenuItem | "divider";

interface Props { x: number; y: number; items: MenuEntry[]; onClose: () => void }

/** Where a w×h menu opened at (x, y) goes: like a macOS menu it opens up / left when there is no room, then stays inside. */
export function menuPlace(x: number, y: number, w: number, h: number, vw: number, vh: number): { x: number; y: number } {
  const left = x + w + 8 > vw ? x - w : x;
  const top = y + h + 8 > vh ? y - h : y;
  return { x: Math.max(8, Math.min(left, vw - w - 8)), y: Math.max(8, Math.min(top, vh - h - 8)) };
}

/**
 * Floating menu at a point (right-click or "⋯" button); keeps itself inside the window — also when its items arrive
 * later and it grows (a clip's versions load after 「读取中…」: placed for one line, it hung off the bottom).
 */
export function ContextMenu({ x, y, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      setPos(menuPlace(x, y, el.offsetWidth, el.offsetHeight, innerWidth, innerHeight));
      if (!el.contains(document.activeElement)) el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    };
    place();
    const grow = new ResizeObserver(place);
    grow.observe(el);
    return () => grow.disconnect();
  }, [x, y]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const btns = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
        const i = btns.indexOf(document.activeElement as HTMLButtonElement);
        btns[(i + (e.key === "ArrowDown" ? 1 : btns.length - 1)) % btns.length]?.focus();
      }
    };
    addEventListener("keydown", key);
    addEventListener("blur", onClose);
    return () => { removeEventListener("keydown", key); removeEventListener("blur", onClose); };
  }, [onClose]);
  // Esc / a press outside close it; Esc stops here (src/web/ui/layers.ts), the clip selection stays
  useLayer(true, onClose, ref, { outside: true });

  return (
    <div className="ctx-menu" ref={ref} role="menu" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) =>
        it === "divider" ? <div key={i} className="ctx-sep" role="separator" /> : (
          <button key={i} role="menuitem" className={it.danger ? "danger" : ""} disabled={it.disabled} title={it.hint} onClick={() => { onClose(); it.onSelect(); }}>
            {it.icon}<span>{it.label}{it.hint && <small>{it.hint}</small>}</span>
          </button>
        ),
      )}
    </div>
  );
}
