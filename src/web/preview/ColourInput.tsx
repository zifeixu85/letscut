import { useEffect, useRef, useState } from "react";

/**
 * A colour picker that saves one edit when the hand stops (or the picker closes), not one per step of the drag:
 * each saved edit is an undo step.
 */
export function ColourInput({ value, label, onCommit, className }: { value: string; label: string; onCommit: (hex: string) => void; className?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  const flush = (v: string | null) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (v && v.toUpperCase() !== value.toUpperCase()) commit.current(v.toUpperCase());
    setDraft(null);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    <input type="color" className={className} aria-label={label} title={label} value={(draft ?? value).toLowerCase()}
      onChange={(e) => { const v = e.target.value; setDraft(v); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => flush(v), 450); }}
      onBlur={() => flush(draft)} />
  );
}
