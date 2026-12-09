import type { SVGProps } from "react";
import { useEditor } from "../lib/store.ts";

/** Small pieces of the voice hub's pages: icons, a spinner, a progress bar, hover tips and toasts. */

type P = SVGProps<SVGSVGElement> & { size?: number };
const Svg = ({ size = 16, children, ...rest }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>{children}</svg>
);

export const Vi = {
  mic: (p: P) => <Svg {...p}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></Svg>,
  upload: (p: P) => <Svg {...p}><path d="M12 16V4" /><path d="m7 9 5-5 5 5" /><path d="M5 20h14" /></Svg>,
  shield: (p: P) => <Svg {...p}><path d="M12 3 4 6v6c0 4.5 3.4 8 8 9 4.6-1 8-4.5 8-9V6z" /><path d="m9 12 2 2 4-4" /></Svg>,
  alert: (p: P) => <Svg {...p}><path d="M12 4 2.5 20h19z" /><path d="M12 10v4M12 17.5v.01" /></Svg>,
  ok: (p: P) => <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></Svg>,
  refresh: (p: P) => <Svg {...p}><path d="M20 11a8 8 0 0 0-14.6-4.5L4 8" /><path d="M4 4v4h4" /><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16" /><path d="M20 20v-4h-4" /></Svg>,
  key: (p: P) => <Svg {...p}><circle cx="8" cy="15" r="4" /><path d="m11 12 9-9M17 6l3 3M15 8l2 2" /></Svg>,
  play: (p: P) => <Svg {...p}><path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none" /></Svg>,
  pause: (p: P) => <Svg {...p}><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" /><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" /></Svg>,
  trash: (p: P) => <Svg {...p}><path d="M4 7h16" /><path d="M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13" /><path d="M9 7V4h6v3" /></Svg>,
  star: (p: P) => <Svg {...p}><path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" /></Svg>,
  globe: (p: P) => <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></Svg>,
  search: (p: P) => <Svg {...p}><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></Svg>,
  plus: (p: P) => <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>,
  film: (p: P) => <Svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 5v14M17 5v14M3 9.5h4M3 14.5h4M17 9.5h4M17 14.5h4" /></Svg>,
};

export function Spinner({ size = 13 }: { size?: number }) {
  return <i className="vh-spin" style={{ width: size, height: size }} aria-hidden="true" />;
}

export function Bar({ value, label }: { value: number; label?: string }) {
  return (
    <div className={`vh-bar ${value >= 1 ? "busy" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-label={label}>
      <i style={{ transform: `scaleX(${Math.max(0, Math.min(1, value))})` }} />
    </div>
  );
}

/** Hover tip: a name and one line saying what happens. Both the app's tooltips and 多语言台's read these. */
export const tip = (name: string, desc?: string) => ({ "data-tip": name, ...(desc ? { "data-tip-sub": desc, "data-tip-desc": desc } : {}) });

export const notify = (tone: "info" | "ok" | "error", text: string) => useEditor.getState().toast({ tone, text });
export const fail = (e: unknown) => notify("error", e instanceof Error ? e.message : String(e));

export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
