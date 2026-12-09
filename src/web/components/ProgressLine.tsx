/** How far a piece of work is: 0–1, or null while nothing is known yet. */
interface Props {
  value: number | null;
  /** the work is the AI's: violet instead of the accent */
  ai?: boolean;
  /** finished: drawn full, in the ok colour */
  done?: boolean;
  /** names the line for screen readers when no text beside it says how far the work is */
  label?: string;
  className?: string;
}

/** Below this the work has not really started: a glint glides across instead of a line stuck at the start. */
const STARTED = 0.005;

/**
 * A thin progress line: only the part done is drawn, with no track behind it, fading in from its start to a bright
 * head. Before any progress a short glint glides across. The text beside it usually says the percentage, so the line
 * is hidden from screen readers unless it is given a label.
 */
export function ProgressLine({ value, ai, done, label, className = "" }: Props) {
  const waiting = !done && !(value !== null && value > STARTED);
  const at = done ? 1 : Math.max(0, Math.min(1, value ?? 0));
  const a11y = label
    ? { role: "progressbar", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": 100, ...(waiting ? {} : { "aria-valuenow": Math.round(at * 100) }) }
    : { "aria-hidden": true };
  return (
    <span className={`pline ${ai ? "ai" : ""} ${done ? "done" : ""} ${waiting ? "waiting" : ""} ${className}`} {...a11y}>
      <i style={waiting ? undefined : { transform: `scaleX(${at})` }} />
    </span>
  );
}
