import { useCallback, useState } from "react";

function load(key: string, fallback: number): number {
  try { const v = Number(localStorage.getItem(`aicut-size-${key}`)); return v > 0 ? v : fallback; } catch { return fallback; }
}

/** A persisted pane size with a pointer/keyboard resize handle. */
export function useResizable(key: string, initial: number, min: number, max: number, axis: "x" | "y" = "x", invert = false) {
  const [size, setSize] = useState(() => load(key, initial));
  const commit = useCallback((v: number) => {
    const c = Math.max(min, Math.min(max, v));
    setSize(c);
    try { localStorage.setItem(`aicut-size-${key}`, String(c)); } catch { /* ignore */ }
  }, [key, min, max]);

  const handleProps = {
    role: "separator" as const,
    tabIndex: 0,
    "aria-orientation": axis === "x" ? ("vertical" as const) : ("horizontal" as const),
    "aria-valuenow": Math.round(size),
    "aria-valuemin": min,
    "aria-valuemax": max,
    onPointerDown: (e: React.PointerEvent) => {
      const el = e.currentTarget as HTMLElement;
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic events have no active pointer */ }
      const start = axis === "x" ? e.clientX : e.clientY;
      const base = size;
      document.body.classList.add(axis === "x" ? "resizing-x" : "resizing-y");
      const move = (ev: PointerEvent) => {
        const d = (axis === "x" ? ev.clientX : ev.clientY) - start;
        commit(base + (invert ? -d : d));
      };
      const up = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        document.body.classList.remove("resizing-x", "resizing-y");
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      const step = e.shiftKey ? 40 : 12;
      const dec = axis === "x" ? "ArrowLeft" : "ArrowUp";
      const inc = axis === "x" ? "ArrowRight" : "ArrowDown";
      if (e.key === dec) commit(size + (invert ? step : -step));
      if (e.key === inc) commit(size + (invert ? -step : step));
    },
  };
  return [size, handleProps] as const;
}
