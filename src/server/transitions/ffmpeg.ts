import { clipEnd, type Asset, type Clip, type Project, type Track } from "../../core/model.ts";
import { BLUR_SIGMA } from "../../core/transitions/looks.ts";
import { clipReach, projectTransitions, roomAfter, roomBefore, type TransitionPair } from "../../core/transitions/timing.ts";
import { clipGeometry, visiblePart } from "../../core/visuals/layout.ts";

/**
 * Transitions in the export's FFmpeg graph (server/render.ts compose()). Each clip of a pair is decoded a little
 * past its own ends (the frames the edit cut away, or its edge frame held), its finished layer is split, and the
 * part inside the window is placed on a transparent canvas. The two canvases are mixed with xfade (or our recipe
 * for 拉远 / 模糊, the curves of core/transitions/looks.ts) and laid over the picture in the window only; outside
 * it each clip is drawn as before. The timeline length and the sound do not change.
 */

const s = (us: number) => (us / 1e6).toFixed(6);

/** How far a clip is shown past its own start and end (µs), and how much of that the file has. */
export interface ClipExtent {
  lead: number;
  trail: number;
  /** from the file before the in-point / after the out-point; the rest holds the edge frame */
  head: number;
  tail: number;
}

const NONE: ClipExtent = { lead: 0, trail: 0, head: 0, tail: 0 };

interface Feed {
  index: number;
  pair: TransitionPair;
  side: "a" | "b";
}

export class TransitionGraph {
  /** the transitions that can be drawn: both clips are pictures inside the frame, on a shown track */
  readonly pairs: TransitionPair[];
  private readonly placed = new Set<string>();

  constructor(p: Project, private readonly out: { W: number; H: number; fps: number }) {
    const assets = new Map<string, Asset>(p.assets.map((a) => [a.id, a]));
    const canvas = { width: p.settings.width, height: p.settings.height };
    const shows = (t: Track, c: Clip) => {
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      return Boolean(a && a.kind !== "audio" && visiblePart(clipGeometry(canvas, t.kind, c, a), canvas));
    };
    // windows on whole output frames, so the transition and the clips around it meet frame for frame
    const frame = 1e6 / out.fps;
    this.pairs = projectTransitions(p)
      .filter((x) => !x.track.hidden && shows(x.track, x.a) && shows(x.track, x.b))
      .map((x) => {
        const from = Math.round(Math.round(x.from / frame) * frame);
        return { ...x, from, to: Math.round(from + Math.max(1, Math.round((x.to - x.from) / frame)) * frame) };
      });
  }

  extent(c: Clip, a: Asset): ClipExtent {
    const { lead, trail } = clipReach(this.pairs, c.id);
    if (!lead && !trail) return NONE;
    return { lead, trail, head: Math.min(lead, roomBefore(c, a)), tail: Math.min(trail, roomAfter(c, a)) };
  }

  /**
   * The clip's own part of the timeline, outside its transition windows (µs, end exclusive). Where it meets a
   * window the edge sits half a frame before the window's frame, so no frame falls between the two.
   */
  ownSpan(c: Clip): [number, number] {
    const into = this.pairs.find((x) => x.b.id === c.id);
    const out = this.pairs.find((x) => x.a.id === c.id);
    return [into ? into.to - this.half : c.start, out ? out.from - this.half : clipEnd(c)];
  }

  private get half(): number {
    return Math.round(5e5 / this.out.fps);
  }

  /** Filters after `fps=` that hold the first / last frame where the file has no more. */
  holds(e: ClipExtent): string {
    const lead = e.lead - e.head;
    const trail = e.trail - e.tail;
    if (lead <= 0 && trail <= 0) return "";
    const parts = [lead > 0 ? `start_mode=clone:start_duration=${s(lead)}` : "", trail > 0 ? `stop_mode=clone:stop_duration=${s(trail)}` : ""].filter(Boolean);
    return `,tpad=${parts.join(":")}`;
  }

  private feeds(clipId: string): Feed[] {
    return this.pairs.flatMap((pair, index): Feed[] => (pair.a.id === clipId ? [{ index, pair, side: "a" }] : pair.b.id === clipId ? [{ index, pair, side: "b" }] : []));
  }

  /**
   * Split a finished clip layer (`label`, timestamps on the timeline) when it feeds transitions: pushes the
   * filters that put its window parts on canvases and returns the label to overlay as usual.
   * `x` / `y` are the same placement expressions as that overlay.
   */
  split(clipId: string, label: string, x: string, y: string, filters: string[]): string {
    const feeds = this.feeds(clipId);
    if (!feeds.length) return label;
    const { W, H, fps } = this.out;
    const own = `${label}_own`;
    filters.push(`[${label}]split=${feeds.length + 1}[${own}]${feeds.map((f) => `[${label}_t${f.index}]`).join("")}`);
    for (const f of feeds) {
      const d = s(f.pair.to - f.pair.from);
      const tag = `tx${f.index}${f.side}`;
      filters.push(`color=c=black@0:s=${W}x${H}:r=${fps}:d=${d},format=rgba[${tag}c]`);
      // cut half a frame early on both ends: clip timestamps are placed to the millisecond, the window on frames
      // and hold its last frame once: an overlay drops the last frame of a stream that ends on it
      filters.push(`[${label}_t${f.index}]trim=start=${s(f.pair.from - this.half)}:end=${s(f.pair.to - this.half)},setpts=PTS-STARTPTS,tpad=stop=1:stop_mode=clone[${tag}l]`);
      filters.push(`[${tag}c][${tag}l]overlay=x=${x}:y=${y}:eof_action=pass:format=auto,format=rgba[${tag}]`);
      this.placed.add(tag);
    }
    return own;
  }

  /**
   * After a clip is drawn: lay the transitions it completes over the picture (`base`) in their windows.
   * Returns the new base label.
   */
  mix(clipId: string, base: string, filters: string[]): string {
    for (const f of this.feeds(clipId)) {
      const a = `tx${f.index}a`;
      const b = `tx${f.index}b`;
      if (!this.placed.has(a) || !this.placed.has(b) || this.placed.has(`tx${f.index}m`)) continue;
      this.placed.add(`tx${f.index}m`);
      const m = `tx${f.index}m`;
      filters.push(...this.blend(f.pair, `[${a}]`, `[${b}]`, m));
      // one frame held past the end, so the mix never runs out before its window does
      filters.push(`[${m}]tpad=stop=1:stop_mode=clone[${m}h]`);
      filters.push(`${base}[${m}h]overlay=0:0:eof_action=pass:enable='between(t,${s(f.pair.from - this.half)},${s(f.pair.to - this.half)})'[${m}o]`);
      base = `[${m}o]`;
    }
    return base;
  }

  /** The two window canvases mixed into one stream on the timeline, labelled `out`. */
  private blend(pair: TransitionPair, a: string, b: string, out: string): string[] {
    const { W, H, fps } = this.out;
    const d = (pair.to - pair.from) / 1e6;
    // round: setpts truncates, and 8.033333 s at 1/30 would land a frame early
    const place = `setpts=PTS+round(${s(pair.from)}/TB)`;
    const ffmpeg = pair.type.ffmpeg;
    if ("xfade" in ffmpeg) {
      const name = typeof ffmpeg.xfade === "string" ? ffmpeg.xfade : ffmpeg.xfade[pair.direction ?? "left"];
      return [`${a}${b}xfade=transition=${name}:duration=${d.toFixed(6)}:offset=0,${place}[${out}]`];
    }
    if (ffmpeg.recipe === "pull-out") {
      // A grows a little as it fades; B comes in 1.35× and eases back to full size (looks.ts "pull-out")
      const zoom = (z: string) => `scale=w='trunc(${W}*(${z})/2)*2':h='trunc(${H}*(${z})/2)*2':eval=frame,crop=${W}:${H}`;
      const q = `clip(t/${d.toFixed(6)},0,1)`;
      return [
        `${a}${zoom(`1+0.12*${q}`)}[${out}a]`,
        `${b}${zoom(`1+0.35*pow(1-${q},3)`)}[${out}b]`,
        `[${out}a][${out}b]xfade=transition=fade:duration=${d.toFixed(6)}:offset=0,${place}[${out}]`,
      ];
    }
    // blur: A blurs out while B sharpens, crossfading (looks.ts "blur"); gblur takes its sigma frame by frame
    const n = Math.max(1, Math.round(d * fps));
    const sigma = (q: number) => (BLUR_SIGMA * H * q ** 0.8).toFixed(3);
    const cmds = (target: string, f: (q: number) => string) =>
      Array.from({ length: n + 1 }, (_, i) => `${(i / fps).toFixed(4)} ${target} sigma ${f(i / n)},${target} sigmaV ${f(i / n)}`).join(";");
    // filter instance names are per graph: one pair of blurs per transition
    const ga = `gblur@${out}a`;
    const gb = `gblur@${out}b`;
    return [
      `${a}sendcmd=c='${cmds(ga, (q) => sigma(q))}',${ga}=sigma=0:sigmaV=0:steps=2[${out}a]`,
      `${b}sendcmd=c='${cmds(gb, (q) => sigma(1 - q))}',${gb}=sigma=${sigma(1)}:sigmaV=${sigma(1)}:steps=2[${out}b]`,
      `[${out}a][${out}b]xfade=transition=fade:duration=${d.toFixed(6)}:offset=0,${place}[${out}]`,
    ];
  }
}
