import type { SVGProps } from "react";

/** Icons for the visual tools (same drawing style as components/icons.tsx). */
type P = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 16, children, ...rest }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>
      {children}
    </svg>
  );
}

export const V = {
  none: (p: P) => <Svg {...p}><rect x="4" y="6" width="16" height="12" rx="1.5" strokeDasharray="2.5 2.5" /></Svg>,
  circle: (p: P) => <Svg {...p}><circle cx="12" cy="12" r="7.5" /></Svg>,
  rounded: (p: P) => <Svg {...p}><rect x="4" y="5.5" width="16" height="13" rx="4.5" /></Svg>,
  rect: (p: P) => <Svg {...p}><rect x="4" y="5.5" width="16" height="13" rx="0.5" /></Svg>,
  border: (p: P) => <Svg {...p}><circle cx="12" cy="12" r="8" strokeWidth={3} /><circle cx="12" cy="12" r="4" strokeWidth={1.2} /></Svg>,
  shadow: (p: P) => <Svg {...p}><rect x="4" y="4" width="12" height="12" rx="2.5" /><path d="M19 8v9a2 2 0 0 1-2 2H8" strokeWidth={2.6} opacity={0.55} /></Svg>,
  blur: (p: P) => <Svg {...p}><rect x="7" y="4" width="10" height="16" rx="1.5" /><path d="M3 7v10M21 7v10" strokeDasharray="1.5 2.5" /></Svg>,
  // half dark: 背景压暗
  dim: (p: P) => <Svg {...p}><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor" stroke="none" /></Svg>,
  // a person with the background dashed away: cut out
  person: (p: P) => <Svg {...p}><rect x="3.5" y="3.5" width="17" height="17" rx="2" strokeDasharray="2.2 2.4" opacity={0.6} /><circle cx="12" cy="9.5" r="3" /><path d="M6.5 20c.7-3.6 2.9-5.6 5.5-5.6s4.8 2 5.5 5.6" /></Svg>,
  cover: (p: P) => <Svg {...p}><path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4" /><rect x="8" y="8" width="8" height="8" rx="1" /></Svg>,
  framing: (p: P) => <Svg {...p}><circle cx="12" cy="12" r="7.5" /><path d="M12 8v8M8 12h8" /></Svg>,
  chart: (p: P) => <Svg {...p}><path d="M5 19V11M10 19V6M15 19v-5M20 19V9" strokeWidth={2.2} /></Svg>,
  card: (p: P) => <Svg {...p}><rect x="3.5" y="6" width="17" height="12" rx="2" /><path d="M7 10.5h7M7 13.5h4.5" /></Svg>,
  broll: (p: P) => <Svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 15 5-4 4 3 3-2 6 4" /></Svg>,
  pip: (p: P) => <Svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="16.5" cy="9.5" r="2.7" fill="currentColor" stroke="none" /></Svg>,
  formats: (p: P) => <Svg {...p}><rect x="3" y="7" width="11" height="7" rx="1.2" /><rect x="15" y="4" width="6" height="11" rx="1.2" /><rect x="8" y="16" width="5" height="5" rx="1" /></Svg>,
  sparkle: (p: P) => <Svg {...p}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" /></Svg>,
  corner: (p: P & { corner: "tl" | "tr" | "bl" | "br" }) => {
    const { corner, ...rest } = p;
    const cx = corner.endsWith("l") ? 7.5 : 16.5;
    const cy = corner.startsWith("t") ? 8.5 : 15.5;
    return <Svg {...rest}><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx={cx} cy={cy} r="2.6" fill="currentColor" stroke="none" /></Svg>;
  },
  group: (p: P) => <Svg {...p}><rect x="3" y="4" width="11" height="9" rx="1.5" /><rect x="10" y="11" width="11" height="9" rx="1.5" /></Svg>,
};
