import type { ReactNode } from "react";

/**
 * One group of the inspector (画面 → 声音 → 速度 → 本机增强, the order 剪映 uses):
 * a small title and a hairline above, flat rows inside, no frame (docs/design-system.md).
 */
export function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="insp-group" aria-label={title}>
      <h4 className="insp-group-title">{title}{note && <span className="muted">{note}</span>}</h4>
      {children}
    </section>
  );
}
