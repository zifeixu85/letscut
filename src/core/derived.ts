import type { Asset, Word } from "./model.ts";

/** One processing step on an asset: `voice` cleanup, `background` removal / blur / colour, `smooth` slow motion. */
export interface Effect { id: string; params: Record<string, unknown> }

/** The original an asset was processed from (itself when it is not a copy). */
export const originalOf = (p: { assets: Asset[] }, a: Asset): Asset => (a.derivedFrom ? p.assets.find((x) => x.id === a.derivedFrom!.assetId) ?? a : a);

/** The effect chain with `next` added, replaced (same id) or removed (`off`). */
export function withEffect(chain: Effect[], next: Effect, off = false): Effect[] {
  const rest = chain.filter((e) => e.id !== next.id);
  return off ? rest : [...rest, next];
}

/** Words of the original that fall inside a copy starting at `offset` and lasting `duration`, in the copy's time. */
export function shiftWords(words: Word[] | undefined, offset: number, duration: number): Word[] | undefined {
  if (!words?.length) return undefined;
  const out = words.filter((w) => w.end > offset && w.start < offset + duration)
    .map((w) => ({ ...w, start: Math.max(0, w.start - offset), end: Math.min(duration, w.end - offset) }));
  return out.length ? out : undefined;
}
