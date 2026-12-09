/** What playSpan needs of the editor store (src/web/lib/store.ts). */
interface Player { playhead: number; playing: boolean; seek: (us: number) => void; setPlaying: (playing: boolean) => void }
interface PlayerStore<S extends Player> { getState: () => S; subscribe: (listener: (state: S) => void) => () => void }

/** A playhead this far past the end is a jump the user made, not the preview's next frame. */
const JUMP_US = 500_000;

/** the listen still running, if any: a new one replaces it */
let current: (() => void) | null = null;

/**
 * Plays the timeline from `from` and pauses at `to`, for listening to one place. Pausing, or moving the playhead out
 * of the span, hands playback back to the user: nothing pauses it later. Returns a function that stops watching.
 */
export function playSpan<S extends Player>(store: PlayerStore<S>, from: number, to: number): () => void {
  current?.();
  const s = store.getState();
  s.seek(from);
  s.setPlaying(true);
  const start = store.getState().playhead;
  let off: () => void = () => {};
  const stop = () => { off(); if (current === stop) current = null; };
  off = store.subscribe((now) => {
    if (!now.playing || now.playhead < start || now.playhead > to + JUMP_US) return stop();
    if (now.playhead >= to) { stop(); now.setPlaying(false); }
  });
  current = stop;
  return stop;
}
