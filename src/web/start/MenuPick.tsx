import { useEffect, useRef, useState } from "react";
import { useLayer } from "../ui/layers.ts";
import { I } from "../components/icons.tsx";

export interface MenuOption<T extends string> {
  id: T;
  label: string;
  note: string;
}

interface MenuPickProps<T extends string> {
  /** what the button is for, read before the value: 「尺寸」 */
  prefix?: string;
  value: T;
  options: ReadonlyArray<MenuOption<T>>;
  onPick: (id: T) => void;
  title: string;
  disabled?: boolean;
}

/** A small dropdown in the composer foot (方式、尺寸): the current value on the button, a note under each option. */
export function MenuPick<T extends string>({ prefix, value, options, onPick, title, disabled }: MenuPickProps<T>) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.id === value) ?? options[0]!;

  // Esc / a press outside close it; Esc stops here (src/web/ui/layers.ts), the clip selection stays
  useLayer(open, () => setOpen(false), box, { outside: true });

  return (
    <div className="hs-pick" ref={box}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} title={title} disabled={disabled} onClick={() => setOpen(!open)}>
        {prefix && <span>{prefix}</span>}<b>{current.label}</b><I.back size={11} />
      </button>
      {open && (
        <div className="hs-menu" role="menu" aria-label={title}>
          {options.map((o) => (
            <button key={o.id} type="button" role="menuitemradio" aria-checked={o.id === value} className={o.id === value ? "on" : ""}
              onClick={() => { onPick(o.id); setOpen(false); }}>
              <span><b>{o.label}</b><small>{o.note}</small></span>
              {o.id === value && <I.check size={14} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
