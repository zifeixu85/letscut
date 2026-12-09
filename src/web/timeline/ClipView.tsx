import { backdropDim, dimLabel } from "../../core/visuals/backdrop.ts";
import { memo, useEffect, useRef } from "react";
import type { Asset, Clip, Track } from "../../core/model.ts";
import type { Span } from "../../core/speech-spans.ts";
import type { VersionTag } from "../generate/api.ts";
import { I } from "../components/icons.tsx";
import { GenerationBadge } from "../generate/ClipGeneration.tsx";
import { mediaUrl } from "../lib/api.ts";
import { DuckEnvelope } from "./DuckEnvelope.tsx";
import { t as tr } from "../../core/i18n/index.ts";

const peaksCache = new Map<string, Promise<{ rate: number; values: number[] }>>();

function loadPeaks(projectId: string, assetId: string) {
  const key = `${projectId}/${assetId}`;
  let p = peaksCache.get(key);
  if (!p) {
    p = fetch(mediaUrl(projectId, assetId, "peaks.json")).then((r) => r.json() as Promise<{ rate: number; values: number[] }>);
    peaksCache.set(key, p);
  }
  return p;
}

/** Waveform for the visible source range of an audio-bearing clip. */
function Waveform({ projectId, asset, clip, width, height }: { projectId: string; asset: Asset; clip: Clip; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    loadPeaks(projectId, asset.id).then(({ rate, values }) => {
      const c = ref.current;
      if (!c || cancelled) return;
      const dpr = devicePixelRatio || 1;
      const w = Math.max(1, Math.min(8000, Math.round(width)));
      c.width = w * dpr;
      c.height = height * dpr;
      const ctx = c.getContext("2d")!;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, height);
      ctx.fillStyle = getComputedStyle(c).color;
      const from = (clip.in / 1e6) * rate;
      const span = ((clip.duration * clip.speed) / 1e6) * rate;
      const mid = height / 2;
      for (let x = 0; x < w; x += 2) {
        const i = Math.floor(from + (x / w) * span);
        const v = (values[i] ?? 0) / 255;
        const h = Math.max(1, v * (height - 4) * clip.volume ** 0.5);
        ctx.fillRect(x, mid - h / 2, 1.4, h);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [projectId, asset.id, clip.in, clip.duration, clip.speed, clip.volume, width, height]);
  return <canvas ref={ref} className="wave" style={{ width, height }} />;
}

interface ClipViewProps {
  clip: Clip;
  track: Track;
  asset?: Asset;
  projectId: string;
  zoom: number;
  height: number;
  selected: boolean;
  flash: "ai" | "user" | null;
  dragOffset?: number;
  onPointerDown: (e: React.PointerEvent, clip: Clip, mode: "move" | "trim-start" | "trim-end") => void;
  /** generated through the card: which version of which group (the 「AI v2/3」 badge) */
  gen?: VersionTag;
  onContextMenu?: (e: React.MouseEvent, clip: Clip) => void;
  /** music that ducks under speech: where someone speaks, and how low the music goes (draws the curve) */
  duck?: { spans: readonly Span[]; to: number };
}

export const ClipView = memo(function ClipView({ clip, track, asset, projectId, zoom, height, selected, flash, dragOffset = 0, onPointerDown, gen, onContextMenu, duck }: ClipViewProps) {
  const left = (clip.start / 1e6) * zoom;
  const width = Math.max(2, (clip.duration / 1e6) * zoom);
  const isVisual = asset && (asset.kind === "video" || asset.kind === "image") && (track.kind === "video" || track.kind === "overlay");
  const hasWave = asset && (asset.kind === "audio" || (asset.hasAudio && track.kind !== "overlay"));
  const label = clip.text ?? clip.label ?? asset?.name ?? tr("editor.timeline.clipFallback");
  const shape = clip.mask ? { circle: tr("editor.timeline.note.shapeCircle"), rounded: tr("editor.timeline.note.shapeRounded"), rect: tr("editor.timeline.note.shapeRect") }[clip.mask.shape] : null;
  const notes = [
    clip.disabled ? tr("editor.timeline.note.off") : "",
    asset?.visual ? tr("editor.timeline.note.template") : "",
    shape ?? "",
    clip.sync ? tr("editor.timeline.note.sync") : "",
    clip.group ? tr("editor.timeline.note.group") : "",
    clip.fit === "cover" ? tr("editor.timeline.note.cover") : "",
    clip.backdrop ? tr("editor.timeline.note.blurFill", { dim: clip.backdropDim !== undefined ? dimLabel(backdropDim(clip)) : null }) : "",
    track.kind === "music" ? (clip.duck === false ? tr("editor.timeline.note.duckOff") : duck && duck.to < 1 ? tr("editor.timeline.note.duckTo", { pct: Math.round(duck.to * 100) }) : "") : "",
  ].filter(Boolean);
  const tip = notes.length ? tr("editor.timeline.clipTip", { label, notes }) : label;
  const stripStyle: React.CSSProperties | undefined = isVisual && asset
    ? {
        backgroundImage: `url(${mediaUrl(projectId, asset.id, "strip.jpg")})`,
        backgroundSize: asset.kind === "image" ? "auto 100%" : `${(asset.duration / 1e6) * zoom / clip.speed}px 100%`,
        backgroundPositionX: asset.kind === "image" ? "0" : `${-(clip.in / 1e6) * zoom / clip.speed}px`,
      }
    : undefined;

  return (
    <div
      className={`clip k-${track.kind} ${selected ? "sel" : ""} ${flash ? `flash-${flash}` : ""} ${dragOffset ? "dragging" : ""} ${clip.disabled ? "off" : ""}`}
      style={{ transform: `translateX(${left + dragOffset}px)`, width, height }}
      onPointerDown={(e) => onPointerDown(e, clip, "move")}
      onContextMenu={onContextMenu ? (e) => onContextMenu(e, clip) : undefined}
      data-clip={clip.id}
      title={tip}
    >
      {stripStyle && <div className="clip-strip" style={stripStyle} />}
      {hasWave && asset && width > 12 && (
        <div className={`clip-wave ${isVisual ? "under" : ""}`}>
          <Waveform projectId={projectId} asset={asset} clip={clip} width={width} height={isVisual ? Math.round(height * 0.38) : height - 16} />
        </div>
      )}
      {width > 26 && (
        <span className="clip-label" data-user-content>
          {clip.disabled && <em className="clip-off">{tr("editor.timeline.off")}</em>}
          {clip.speed !== 1 && <em>{clip.speed}×</em>}
          <GenerationBadge tag={gen} />
          {(shape || clip.sync || clip.group) && (
            <span className="clip-badges" aria-hidden="true">
              {shape && <i className={`clip-badge shape-${clip.mask!.shape}`} />}
              {clip.sync && <i className="clip-badge sync">⟲</i>}
              {clip.group && <i className="clip-badge group">⧉</i>}
            </span>
          )}
          {label}
        </span>
      )}
      {duck && <DuckEnvelope clip={clip} spans={duck.spans} duckTo={duck.to} zoom={zoom} width={width} height={height} />}
      {(clip.fadeIn > 0 || clip.fadeOut > 0) && hasWave && (
        <svg className="clip-fades" width={width} height={height} aria-hidden="true">
          {clip.fadeIn > 0 && <path d={`M0 ${height} L${(clip.fadeIn / 1e6) * zoom} 0 L0 0Z`} />}
          {clip.fadeOut > 0 && <path d={`M${width} ${height} L${width - (clip.fadeOut / 1e6) * zoom} 0 L${width} 0Z`} />}
        </svg>
      )}
      {selected && clip.assetId && onContextMenu && width > 48 && (
        <button type="button" className="clip-more" aria-label={tr("editor.timeline.clipMore")} title={tr("editor.timeline.clipMoreTip")} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onContextMenu(e, clip); }}><I.more size={12} /></button>
      )}
      {!track.locked && (
        <>
          <span className="trim l" onPointerDown={(e) => { e.stopPropagation(); onPointerDown(e, clip, "trim-start"); }} />
          <span className="trim r" onPointerDown={(e) => { e.stopPropagation(); onPointerDown(e, clip, "trim-end"); }} />
        </>
      )}
    </div>
  );
});
