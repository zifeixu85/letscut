import { useMemo, type CSSProperties } from "react";
import { clipEnd, type Asset, type Clip, type Project, type Track } from "../../core/model.ts";
import { layerOpacities, transitionLook } from "../../core/transitions/looks.ts";
import { progressAt, sourceAt, trackTransitions, visualTrack, type TransitionPair } from "../../core/transitions/timing.ts";
import type { ClipGeometry } from "../../core/visuals/layout.ts";
import { useEditor } from "../lib/store.ts";
import { lookStyle, type Size } from "./css.ts";

/**
 * Transitions in the preview (src/web/preview MediaLayer and Preview): a clip in a transition is shown past its
 * own ends, its media held at the first / last frame where the file has none, its sound only in its own part,
 * and drawn with the look of that moment (core/transitions/looks.ts → css.ts), the same curves as the export.
 */
export interface LayerTransition {
  /** timeline span the clip is shown in (µs), transitions included */
  from: number;
  to: number;
  /** source seconds to show at timeline time `t` */
  sourceAt(t: number): number;
  /** the file has no frame there: the edge frame is held (pause, don't play) */
  held(t: number): boolean;
  /** the clip's own sound plays only in its own part */
  sounds(t: number): boolean;
  /** CSS for the layer at `t`, or null outside its transitions */
  style(t: number, g: ClipGeometry, canvas: Size, k: number): CSSProperties | null;
}

function windowAt(pairs: readonly TransitionPair[], t: number): TransitionPair | undefined {
  return pairs.find((x) => t >= x.from && t < x.to);
}

export function useLayerTransition(track: Track, clip: Clip, asset: Asset): LayerTransition | null {
  const fps = useEditor((s) => s.project?.settings.fps ?? 30);
  const pairs = useMemo(() => (visualTrack(track) ? trackTransitions(track, fps) : []), [track, fps]);
  return useMemo(() => {
    const mine = pairs.filter((x) => x.a.id === clip.id || x.b.id === clip.id);
    if (!mine.length) return null;
    const into = mine.find((x) => x.b.id === clip.id);
    const out = mine.find((x) => x.a.id === clip.id);
    const raw = (t: number) => clip.in + Math.round((t - clip.start) * clip.speed);
    return {
      from: into ? into.from : clip.start,
      to: out ? out.to : clipEnd(clip),
      sourceAt: (t) => sourceAt(clip, asset, t, fps) / 1e6,
      held: (t) => asset.kind !== "image" && sourceAt(clip, asset, t, fps) !== raw(t),
      sounds: (t) => t >= clip.start && t < clipEnd(clip),
      style: (t, g, canvas, k) => {
        const pair = windowAt(mine, t);
        if (!pair) return null;
        const look = transitionLook(pair.type.id, pair.direction, progressAt(pair, t));
        const side = pair.a.id === clip.id ? "a" : "b";
        const o = layerOpacities(look)[side];
        return lookStyle(look[side], g.opacity * o, g.box, canvas, k, g.rotation);
      },
    };
  }, [pairs, clip, asset, fps]);
}

/**
 * The colour of 闪黑 / 闪白 under the two clips, one per transition playing now. `z` is the z-index the preview
 * gives the track's clips (the colour goes just under them).
 */
export function TransitionFlashes({ project, playhead, z }: { project: Project; playhead: number; z: (track: Track) => number }) {
  const fps = project.settings.fps;
  const now = project.tracks.flatMap((t) => (t.hidden || !visualTrack(t) ? [] : trackTransitions(t, fps).filter((x) => x.type.id.startsWith("dip-") && playhead >= x.from && playhead < x.to)));
  return (
    <>
      {now.map((x) => {
        const look = transitionLook(x.type.id, x.direction, progressAt(x, playhead));
        const o = layerOpacities(look);
        return <div key={x.a.id} className="tx-flash" style={{ background: look.flash, opacity: o.flash, zIndex: z(x.track) - 1 }} aria-hidden="true" />;
      })}
    </>
  );
}
