import { useEffect, useRef } from "react";

/**
 * The generate bar closes on a click anywhere else (only Esc closed it): the canvas, a card, the chat, the top bar.
 * Not a click that works with it: inside the bar (its dropdowns), its own placeholder card, the asset library (drag an
 * asset in), a menu or dialog, or Shift / ⌘ on a card (adds or drops it as a reference). The placeholder keeps everything.
 */
export function useCloseOnOutside(openDraft: string | null, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!openDraft) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest) return;
      if (t.closest('.cnv-gen, .cnv-lib, .ctx-menu, [role="dialog"], .modal-scrim, [data-testid="assets-button"]')) return;
      const node = t.closest<HTMLElement>(".react-flow__node");
      if (node && (node.dataset.id === openDraft || e.shiftKey || e.metaKey || e.ctrlKey)) return;
      latest.current();
    };
    addEventListener("pointerdown", onDown, true);
    return () => removeEventListener("pointerdown", onDown, true);
  }, [openDraft]);
}
