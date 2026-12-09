/**
 * Media elements play at most at volume 1; a clip or track turned above 100% is routed through a Web Audio gain
 * (only then: an element routed through the graph stays routed). One shared context for the whole preview.
 */
let ctx: AudioContext | null = null;

/** A gain node the element now plays through, or null when Web Audio is not available (the level stays at 100%). */
export function boost(el: HTMLMediaElement): GainNode | null {
  try {
    ctx ??= new AudioContext();
    const gain = ctx.createGain();
    ctx.createMediaElementSource(el).connect(gain).connect(ctx.destination);
    return gain;
  } catch {
    return null;
  }
}

/** A suspended context would keep routed elements silent: resume it when playback starts. */
export function wake(): void {
  if (ctx?.state === "suspended") void ctx.resume().catch(() => {});
}
