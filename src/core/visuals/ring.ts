/**
 * "Speaking" ripple behind a photo avatar: soft rings that grow out from the circle and fade, as a seamless
 * loop (every ring repeats with the same period), so back-to-back clips of it look continuous.
 */

export const RING_LOOP_SECONDS = 3.6;

export function voiceRingHtml(size: number, color = "#FFFFFF", loop = RING_LOOP_SECONDS): string {
  // the photo circle is 1 / RING_SCALE of the box; rings start at its edge and grow to the box edge
  const inner = 100 / 1.5;
  const period = loop / 3;
  const ring = (i: number) => `<i class="ring" style="animation-delay:${(-i * period).toFixed(3)}s"></i>`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
html, body { margin: 0; width: ${size}px; height: ${size}px; overflow: hidden; background: transparent; }
.ring { position: absolute; left: 50%; top: 50%; width: ${inner.toFixed(2)}%; height: ${inner.toFixed(2)}%; border-radius: 50%; translate: -50% -50%;
  border: ${Math.max(2, size * 0.012).toFixed(1)}px solid ${color}; box-shadow: 0 0 ${(size * 0.03).toFixed(1)}px ${color};
  animation: ripple ${loop.toFixed(3)}s linear infinite; opacity: 0; }
@keyframes ripple { 0% { scale: 1; opacity: 0.75; } 70% { opacity: 0.12; } 100% { scale: 1.48; opacity: 0; } }
</style></head><body>${[0, 1, 2].map(ring).join("")}</body></html>`;
}
