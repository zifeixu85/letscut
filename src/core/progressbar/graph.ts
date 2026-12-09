import type { BarScene } from "./scene.ts";

/**
 * FFmpeg's half of the layers in scene.ts: the same moves as the page in barPreviewPage, written as a filter graph. The
 * mask slides in from the left over black; the progress layer's own alpha is multiplied by it, so gaps stay transparent.
 * The result is a strip as wide as the canvas and as tall as the bar, so it needs no scaling on the way into the picture.
 */

export interface StripFiles {
  under: string;
  wipe: string;
  head?: string;
  /** the timed layers, in order */
  timed: string[];
  /** white to the left, soft edge, black to the right; as wide as the bar plus the soft edge */
  mask: string;
}

export interface StripOptions {
  fps: number;
  canvasWidth: number;
  /** left edge of the bar on the canvas */
  x: number;
}

const f3 = (v: number) => v.toFixed(3);

export function stripGraph(s: BarScene, files: StripFiles, o: StripOptions): { inputs: string[]; filter: string; out: string } {
  const D = f3(s.duration);
  // the same as progressAt: the bar may show partly filled, or stay full for a while
  const p = `min(1,max(0,(t+${f3(s.lead)})/${f3(s.axis)}))`;
  const inputs: string[] = [];
  let n = 0;
  const still = (file: string) => {
    inputs.push("-loop", "1", "-framerate", String(o.fps), "-t", D, "-i", file);
    return n++;
  };
  const under = still(files.under);
  const wipe = still(files.wipe);
  const mask = still(files.mask);
  const head = files.head ? still(files.head) : null;
  const timed = files.timed.map(still);
  inputs.push("-f", "lavfi", "-t", D, "-r", String(o.fps), "-i", `color=c=black:s=${s.width}x${s.height}`);
  const black = n++;

  const span = s.width + s.soft;
  const filters = [
    // gbrp keeps full white: through YUV the mask would stop short of 255 and the progress would never be solid
    `[${black}:v]format=gbrp[blk]`,
    `[${mask}:v]format=gbrp[msk]`,
    `[blk][msk]overlay=format=gbrp:x='-${span}+${p}*${span}':y=0,extractplanes=g[slide]`,
    `[${wipe}:v]format=rgba,split[wc][wa]`,
    `[wa]alphaextract[own]`,
    `[own][slide]blend=all_mode=multiply[alpha]`,
    `[wc][alpha]alphamerge[shown]`,
    `[${under}:v]format=rgba[base]`,
    `[base][shown]overlay=format=rgb[l0]`,
  ];
  let base = "l0";
  let step = 0;
  const on = (layer: string, args: string) => {
    const next = `l${++step}`;
    filters.push(`[${base}][${layer}]overlay=format=rgb:${args}[${next}]`);
    base = next;
  };
  if (head !== null) on(`${head}:v`, `x='${p}*${s.width}-${s.width / 2}':y=0`);
  s.timed.forEach((l, i) => {
    if (timed[i] === undefined) return;
    const fades = [
      l.fadeIn ? `fade=t=in:st=${f3(l.from)}:d=${f3(l.fadeIn)}:alpha=1` : "",
      l.fadeOut ? `fade=t=out:st=${f3(l.to - l.fadeOut)}:d=${f3(l.fadeOut)}:alpha=1` : "",
    ].filter(Boolean);
    filters.push(`[${timed[i]}:v]${["format=rgba", ...fades].join(",")}[tl${i}]`);
    const lo = l.half - s.width / 2;
    const hi = s.width / 2 - l.half;
    const x = l.follow ? `max(${f3(lo)},min(${f3(hi)},${p}*${s.width}-${s.width / 2}))` : "0";
    const y = l.rise && l.fadeIn ? `${f3(l.rise)}*(1-min(1,(t-${f3(l.from)})/${f3(l.fadeIn)}))` : "0";
    on(`tl${i}`, `x='${x}':y='${y}':enable='between(t,${f3(l.from)},${f3(l.to)})'`);
  });
  filters.push(`[${base}]pad=${o.canvasWidth}:${s.height}:${o.x}:0:color=black@0,format=yuva420p[strip]`);
  return { inputs, filter: filters.join(";"), out: "[strip]" };
}
