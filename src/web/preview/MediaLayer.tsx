import { useEffect, useMemo, useRef, type CSSProperties, type RefObject } from "react";
import { clipEnd, type Asset, type Clip, type Track } from "../../core/model.ts";
import { audioFades, fadeGain } from "../../core/seams.ts";
import { ducks, trackVolume } from "../../core/speech-spans.ts";
import { backdropCssGrade } from "../../core/visuals/backdrop.ts";
import { clipGeometry, pastSource, type ClipGeometry, type Size } from "../../core/visuals/layout.ts";
import { mediaUrl } from "../lib/api.ts";
import { useEditor } from "../lib/store.ts";
import { boost, wake } from "./boost.ts";
import { LiveGraphic } from "./LiveGraphic.tsx";
import { useLayerTransition } from "../transitions/preview.tsx";

/**
 * One media element bound to one clip, placed with the same geometry as the export (core/visuals/layout):
 * shapes with border and shadow, crop windows, cover crops, blur fill behind the picture, and graphics
 * drawn live from their HTML. The shared clock (store.playhead) is the master.
 */

export interface LayerProps {
  clip: Clip;
  asset: Asset;
  track: Track;
  projectId: string;
  zIndex: number;
  /** music level right now (1, or lower while someone speaks): see core/speech-spans */
  duck: number;
  canvas: Size;
  /** CSS px per canvas px */
  k: number;
}

const pct = (v: number) => `${(v * 100).toFixed(4)}%`;

/** Parameterised graphics are rebuilt for the canvas they are shown on. */
export const sizedAsset = (a: Asset, canvas: Size): Asset => (a.visual ? { ...a, width: canvas.width, height: canvas.height } : a);

export function geometryOf(canvas: Size, track: Track, clip: Clip, asset: Asset): ClipGeometry {
  return clipGeometry(canvas, track.kind, clip, sizedAsset(asset, canvas));
}

/** Wrapper (the visible box) and inner media (the whole source, offset so the crop window fills the box). */
export function layerStyles(g: ClipGeometry, canvas: Size, k: number, zIndex: number): { wrap: CSSProperties; inner: CSSProperties } {
  const m = g.mask;
  const short = Math.min(g.box.w, g.box.h);
  const shadows = [
    m && m.border >= 0.5 ? `0 0 0 ${(m.border * k).toFixed(2)}px ${m.borderColor}` : "",
    m && m.shadow > 0.01 ? `0 ${(short * 0.025 * k).toFixed(1)}px ${(short * 0.07 * k).toFixed(1)}px ${((m.border ?? 0) * k).toFixed(1)}px rgb(0 0 0 / ${(0.6 * m.shadow).toFixed(2)})` : "",
  ].filter(Boolean);
  const wrap: CSSProperties = {
    position: "absolute",
    left: pct(g.box.x / canvas.width),
    top: pct(g.box.y / canvas.height),
    width: pct(g.box.w / canvas.width),
    height: pct(g.box.h / canvas.height),
    zIndex,
    opacity: g.opacity,
    transform: g.rotation ? `rotate(${g.rotation}deg)` : undefined,
    borderRadius: m ? `${(m.radius * k).toFixed(2)}px` : undefined,
    boxShadow: shadows.length ? shadows.join(", ") : undefined,
    overflow: "hidden",
    pointerEvents: "none",
  };
  const crop = g.crop ?? { x: 0, y: 0, w: g.source.width, h: g.source.height };
  // a picture smaller than its shape has black around it, as in the export
  if (pastSource(crop, g.source)) wrap.background = "#000";
  const inner: CSSProperties = {
    position: "absolute",
    width: pct(g.source.width / crop.w),
    height: pct(g.source.height / crop.h),
    left: pct(-crop.x / crop.w),
    top: pct(-crop.y / crop.h),
    objectFit: "fill",
    maxWidth: "none",
  };
  return { wrap, inner };
}

/**
 * A blurred, frame-filling copy of a playing video, drawn from the same element (always in sync). `grade` is the
 * clip's colour treatment (backdropCssGrade: its 背景压暗), the same numbers the export grades the fill with.
 */
function BlurFill({ video, zIndex, show, grade }: { video: RefObject<HTMLVideoElement | null>; zIndex: number; show: boolean; grade: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!show) return;
    let raf = 0;
    const draw = () => {
      const c = ref.current;
      const v = video.current;
      if (c && v && v.readyState >= 2 && v.videoWidth) {
        const ctx = c.getContext("2d");
        const ar = c.width / c.height;
        const vr = v.videoWidth / v.videoHeight;
        const sw = vr > ar ? v.videoHeight * ar : v.videoWidth;
        const sh = vr > ar ? v.videoHeight : v.videoWidth / ar;
        ctx?.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, c.width, c.height);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [show, video]);
  return <canvas ref={ref} className="pv-blurfill" width={96} height={54} style={{ zIndex, visibility: show ? "visible" : "hidden", filter: `blur(14px) ${grade}` }} aria-hidden="true" />;
}

export function MediaLayer({ clip, asset, track, projectId, zIndex, duck, canvas, k }: LayerProps) {
  const ref = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const gainNode = useRef<GainNode | null>(null);
  const playhead = useEditor((s) => s.playhead);
  const playing = useEditor((s) => s.playing);
  // the user's fades, and short ones at hard seams in speech (the same as the export and the 剪映 draft); the
  // preview changes the volume once per frame, so a 20 ms seam fade is only approximated here
  const project = useEditor((s) => s.project);
  const fades = useMemo(() => (project ? audioFades(project, track, clip) : { fadeIn: clip.fadeIn, fadeOut: clip.fadeOut }), [project, track, clip]);
  // in a transition the clip is shown past its own ends (src/web/transitions/preview.tsx)
  const tx = useLayerTransition(track, clip, asset);
  const from = tx ? tx.from : clip.start;
  const active = playhead >= from && playhead < (tx ? tx.to : clipEnd(clip));
  const visual = track.kind === "video" || track.kind === "overlay";
  const live = visual && asset.role === "graphic" && Boolean(asset.html);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const target = tx ? tx.sourceAt(Math.max(playhead, from)) : (clip.in + (Math.max(playhead, clip.start) - clip.start) * clip.speed) / 1e6;
    el.playbackRate = clip.speed;
    const musicGain = ducks(track, clip) ? duck : 1;
    const level = clip.volume * trackVolume(track);
    const gain = Math.max(0, level * musicGain * fadeGain(fades, clip, playhead));
    // above 100% (track or clip turned up) only a Web Audio gain can play it as loud as the export
    if (gain > 1 && !gainNode.current) gainNode.current = boost(el);
    if (gainNode.current) { el.volume = 1; gainNode.current.gain.value = gain; if (playing) wake(); }
    else el.volume = Math.min(1, gain);
    el.muted = track.muted || level === 0 || (tx ? !tx.sounds(playhead) : false);
    if (active) {
      // a held first / last frame does not play
      if (playing && !tx?.held(playhead)) {
        if (el.paused) {
          el.currentTime = target;
          void el.play().catch(() => {});
        } else if (Math.abs(el.currentTime - target) > 0.2) el.currentTime = target;
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - target) > 0.03) el.currentTime = target;
      }
    } else {
      if (!el.paused) el.pause();
      if (playhead < from && Math.abs(el.currentTime - target) > 0.05) el.currentTime = target;
    }
  }, [playhead, playing, active, clip, track, duck, tx, from, fades]);

  if (asset.kind === "audio" || !visual) return <audio ref={ref} src={mediaUrl(projectId, asset.id)} preload="auto" />;
  const shown = active && !track.hidden;
  const g = geometryOf(canvas, track, clip, asset);
  const { wrap, inner } = layerStyles(g, canvas, k, zIndex);
  const style = { ...wrap, ...(tx && shown ? tx.style(playhead, g, canvas, k) : null), visibility: shown ? "visible" : "hidden" } as CSSProperties;
  const label = `${track.name}：${clip.label ?? asset.name}`;
  if (live) {
    const sized = sizedAsset(asset, canvas);
    const w = sized.width ?? canvas.width;
    const h = sized.height ?? canvas.height;
    const t = tx ? tx.sourceAt(Math.max(playhead, from)) : (clip.in + (Math.max(playhead, clip.start) - clip.start) * clip.speed) / 1e6;
    return (
      <div className={`pv-layer-box graphic ${track.kind}`} style={{ ...style, overflow: "visible" }} data-clip={clip.id}>
        <LiveGraphic html={asset.html!} width={w} height={h} t={t} scale={(g.box.w * k) / w} title={label} style={{ position: "absolute", left: 0, top: 0 }} />
      </div>
    );
  }
  if (asset.kind === "image") {
    return shown ? <div className={`pv-layer-box ${track.kind}`} style={style} data-clip={clip.id}><img style={inner} src={mediaUrl(projectId, asset.id)} alt="" draggable={false} /></div> : null;
  }
  return (
    <>
      {g.backdrop === "blur" && <BlurFill video={ref} zIndex={zIndex - 1} show={shown} grade={backdropCssGrade(clip)} />}
      <div className={`pv-layer-box ${track.kind}`} style={style} data-clip={clip.id}>
        <video ref={ref} style={inner} src={mediaUrl(projectId, asset.id)} preload="auto" playsInline />
      </div>
    </>
  );
}
