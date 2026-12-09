import type { ReactNode } from "react";

/** A dictionary sentence with **bold** parts (the stars are part of the entry): the bold parts become <b>. */
export function boldParts(s: string): ReactNode {
  return s.split("**").map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part));
}
