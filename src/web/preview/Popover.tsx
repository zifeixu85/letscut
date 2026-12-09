import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** A button with a panel that opens above it (the preview's transport bar sits at the bottom). */
export function Popover({ button, title, children, className, align = "left", open: controlled, onOpenChange }: {
  button: (p: { open: boolean; toggle: () => void }) => ReactNode;
  title?: string;
  children: ReactNode | ((close: () => void) => ReactNode);
  className?: string;
  align?: "left" | "right";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = (v: boolean) => { setOwn(v); onOpenChange?.(v); };
  const ref = useRef<HTMLDivElement>(null);
  const [maxH, setMaxH] = useState<number | undefined>();
  // the panel opens upwards: never taller than the room above the button
  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    const fit = () => setMaxH(Math.max(220, (ref.current?.getBoundingClientRect().top ?? 600) - 16));
    fit();
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    // capture phase: the editor's own shortcuts must not swallow Escape while a panel is open
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key, true);
    return () => { removeEventListener("pointerdown", down, true); removeEventListener("keydown", key, true); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const close = () => setOpen(false);
  return (
    <div className="vz-pop-anchor" ref={ref}>
      {button({ open, toggle: () => setOpen(!open) })}
      {open && (
        <div className={`vz-pop ${align} ${className ?? ""}`} role="dialog" aria-label={title} style={{ maxHeight: maxH }} onClick={(e) => e.stopPropagation()}>
          {title && <header className="vz-pop-head"><strong>{title}</strong><button className="vz-x" onClick={close} aria-label="关闭">×</button></header>}
          {typeof children === "function" ? children(close) : children}
        </div>
      )}
    </div>
  );
}
