/**
 * How long background renders may run before they are stopped. Shared by the server and the offscreen pages so
 * both sides agree; every budget grows with the length of what is rendered.
 */

/**
 * Offline Tone.js render of `seconds` of AI music / sound. A dense program with reverb renders at about 1.3×
 * real time on a busy machine (300 s took 389 s at load 80); allow 3× plus page start-up.
 */
export function audioRenderBudgetMs(seconds: number): number {
  return 120_000 + Math.ceil(seconds * 3_000);
}

/**
 * A full export (caption frames + FFmpeg) of `durationUs` of timeline: dense graphics and captions render at
 * about 1.7× real time (23 min took 39 min), so allow 4× real time plus a fixed margin for short videos.
 */
export function exportBudgetMs(durationUs: number): number {
  return 30 * 60_000 + Math.ceil((durationUs / 1e6) * 4_000);
}
