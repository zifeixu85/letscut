/** Small icons for the transition types (16 px grid, stroke follows the text colour). */

const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const PATHS: Record<string, React.ReactNode> = {
  fade: <><circle cx="6" cy="8" r="4.2" {...S} /><circle cx="10" cy="8" r="4.2" {...S} /></>,
  "dip-black": <><circle cx="8" cy="8" r="5.5" {...S} /><path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" /></>,
  "dip-white": <><circle cx="8" cy="8" r="2.6" {...S} /><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" {...S} /></>,
  "push-in": <><rect x="2" y="3" width="12" height="10" rx="2" {...S} /><rect x="5.5" y="6" width="5" height="4" rx="1" {...S} /></>,
  "pull-out": <><rect x="5" y="5.5" width="6" height="5" rx="1" {...S} /><path d="M2 5V3h2.5M14 5V3h-2.5M2 11v2h2.5M14 11v2h-2.5" {...S} /></>,
  slide: <><rect x="1.5" y="4" width="6" height="8" rx="1.2" {...S} /><rect x="8.5" y="4" width="6" height="8" rx="1.2" {...S} /></>,
  blur: <><circle cx="8" cy="8" r="2.2" fill="currentColor" /><circle cx="8" cy="8" r="4.2" fill="currentColor" opacity=".35" /><circle cx="8" cy="8" r="6.2" fill="currentColor" opacity=".15" /></>,
  wipe: <><rect x="2" y="3" width="12" height="10" rx="2" {...S} /><path d="M9 3h3a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9z" fill="currentColor" opacity=".45" /></>,
};

export function TransitionIcon({ type, size = 14 }: { type: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">{PATHS[type] ?? PATHS.fade}</svg>;
}
