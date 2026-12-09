import type { ReactNode } from "react";
import "./components.css";

/**
 * Designed empty / loading / error states. The default size sits in a panel; `size="page"` is for a state that is the
 * whole page (a new project's first screen, a page that could not open): the title and text as big as a page's own,
 * a wider column, a bigger icon. Give a page-size icon at 26.
 */
export function State({ icon, title, children, actions, tone, size, className }: { icon?: ReactNode; title: string; children?: ReactNode; actions?: ReactNode; tone?: "error" | "ai" | "drop"; size?: "page"; className?: string }) {
  return (
    <div className={`state ${tone ?? ""} ${size ?? ""} ${className ?? ""}`} role={tone === "error" ? "alert" : undefined}>
      {icon && <span className="state-icon" aria-hidden="true">{icon}</span>}
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {actions && <div className="state-actions">{actions}</div>}
    </div>
  );
}
