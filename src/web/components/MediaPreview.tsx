import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../../core/i18n/index.ts";
import { useLayer } from "../ui/layers.ts";
import { create } from "zustand";
import { dur } from "../lib/format.ts";
import { I } from "./icons.tsx";
import "./components.css";

/**
 * Media previews shared by every panel: video thumbnails that scrub on hover and play in a pop-up player,
 * and audio rows with a waveform and play/stop (only one sound plays at a time, everywhere in the app).
 */

// ───────── one audio player for the whole page ─────────

interface AudioState { id: string | null; progress: number; loading: boolean }
const useAudio = create<AudioState>(() => ({ id: null, progress: 0, loading: false }));
let audioEl: HTMLAudioElement | null = null;
let raf = 0;

function tick() {
  if (!audioEl) return;
  const d = audioEl.duration;
  useAudio.setState({ progress: d && Number.isFinite(d) ? audioEl.currentTime / d : 0 });
  raf = requestAnimationFrame(tick);
}

export function stopAudio(): void {
  cancelAnimationFrame(raf);
  audioEl?.pause();
  audioEl = null;
  useAudio.setState({ id: null, progress: 0, loading: false });
}

/** Play `url` as the preview `id` (from `at` 0..1); playing the same id again stops it. */
export function toggleAudio(id: string, url: string, at = 0): void {
  if (useAudio.getState().id === id && at === 0) { stopAudio(); return; }
  stopAudio();
  const el = new Audio(url);
  el.volume = 0.85;
  audioEl = el;
  useAudio.setState({ id, progress: at, loading: true });
  el.onended = () => { if (audioEl === el) stopAudio(); };
  el.onerror = () => { if (audioEl === el) stopAudio(); };
  const start = () => {
    if (audioEl !== el) return;
    if (at > 0 && Number.isFinite(el.duration)) el.currentTime = el.duration * at;
    void el.play().then(() => { useAudio.setState({ loading: false }); raf = requestAnimationFrame(tick); }).catch(() => stopAudio());
  };
  if (at > 0) el.addEventListener("loadedmetadata", start, { once: true }); else start();
}

export function useAudioPreview(id: string): { playing: boolean; loading: boolean; progress: number } {
  const playing = useAudio((s) => s.id === id);
  const loading = useAudio((s) => s.id === id && s.loading);
  const progress = useAudio((s) => (s.id === id ? s.progress : 0));
  return { playing, loading, progress };
}

// ───────── waveform peaks ─────────

export type PeakSource = { kind: "asset"; projectId: string; assetId: string } | { kind: "url"; url: string };

const peakCache = new Map<string, Promise<number[]>>();
let decoding = 0;
const decodeQueue: Array<() => void> = [];
const MAX_DECODE = 2;

function bucket(values: ArrayLike<number>, bars: number, scale = 1): number[] {
  const out: number[] = [];
  const per = values.length / bars;
  for (let b = 0; b < bars; b++) {
    let m = 0;
    for (let i = Math.floor(b * per); i < Math.min(values.length, Math.floor((b + 1) * per)); i++) m = Math.max(m, Math.abs(values[i]!));
    out.push(m * scale);
  }
  const top = Math.max(0.05, ...out);
  return out.map((v) => Math.min(1, v / top));
}

async function decodePeaks(url: string, bars: number): Promise<number[]> {
  await new Promise<void>((resolve) => { if (decoding < MAX_DECODE) resolve(); else decodeQueue.push(resolve); });
  decoding++;
  try {
    const buf = await (await fetch(url)).arrayBuffer();
    if (buf.byteLength > 40 * 1024 * 1024) return [];
    const ctx = new OfflineAudioContext(1, 1, 8000);
    const audio = await ctx.decodeAudioData(buf);
    const data = audio.getChannelData(0);
    // envelope over ~2000 points first, then bars
    const step = Math.max(1, Math.floor(data.length / 2000));
    const env: number[] = [];
    for (let i = 0; i < data.length; i += step) {
      let m = 0;
      for (let j = i; j < Math.min(i + step, data.length); j++) m = Math.max(m, Math.abs(data[j]!));
      env.push(Math.sqrt(m));
    }
    return bucket(env, bars);
  } finally {
    decoding--;
    decodeQueue.shift()?.();
  }
}

function loadPeaks(src: PeakSource, bars: number): Promise<number[]> {
  const key = src.kind === "asset" ? `${src.projectId}/${src.assetId}:${bars}` : `${src.url}:${bars}`;
  let p = peakCache.get(key);
  if (!p) {
    p = src.kind === "asset"
      ? fetch(`/media/${src.projectId}/${src.assetId}/peaks.json`).then((r) => r.json() as Promise<{ values: number[] }>).then((d) => bucket(d.values, bars))
      : decodePeaks(src.url, bars);
    p = p.catch(() => { peakCache.delete(key); return []; });
    peakCache.set(key, p);
  }
  return p;
}

/** Peaks for a waveform, loaded once the element scrolls into view. */
export function usePeaks(src: PeakSource | null, bars: number): { ref: (el: HTMLElement | null) => void; peaks: number[] | null } {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const key = src ? (src.kind === "asset" ? `${src.projectId}/${src.assetId}` : src.url) : "";
  useEffect(() => {
    setPeaks(null);
    if (!src || !el) return;
    let alive = true;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      void loadPeaks(src, bars).then((p) => { if (alive) setPeaks(p); });
    }, { rootMargin: "120px" });
    io.observe(el);
    return () => { alive = false; io.disconnect(); };
  }, [key, bars, el]); // the source is identified by `key`
  return { ref: setEl, peaks };
}

export function Waveform({ peaks, progress = 0, onSeek, className }: { peaks: number[] | null; progress?: number; onSeek?: (at: number) => void; className?: string }) {
  const bars = peaks?.length ? peaks : null;
  return (
    <span className={`wf ${bars ? "" : "wf-empty"} ${onSeek ? "seekable" : ""} ${className ?? ""}`} aria-hidden="true"
      onClick={onSeek && ((e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); onSeek(Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width))); })}>
      {bars ? bars.map((v, i) => <i key={i} className={i / bars.length < progress ? "on" : ""} style={{ height: `${Math.max(8, v * 100)}%` }} />) : <em />}
    </span>
  );
}

export interface AudioRowProps {
  id: string;
  url: string;
  name: string;
  meta?: ReactNode;
  duration?: number;
  peaks: PeakSource | null;
  /** buttons on the right */
  actions?: ReactNode;
  badge?: ReactNode;
  className?: string;
}

/** A sound with its waveform: play/stop, click the waveform to listen from there. */
export function AudioRow({ id, url, name, meta, duration, peaks: source, actions, badge, className }: AudioRowProps) {
  const { playing, loading, progress } = useAudioPreview(id);
  const { ref, peaks } = usePeaks(source, 48);
  return (
    <div className={`audio-row ${playing ? "playing" : ""} ${className ?? ""}`} ref={ref}>
      <button className="audio-play" aria-label={playing ? t("editor.shell.media.stopListen", { name }) : t("editor.shell.media.listen", { name })} title={playing ? t("editor.shell.media.stopListenTip") : t("editor.shell.media.listenTip", { name })} onClick={() => toggleAudio(id, url)}>
        {loading ? <i className="spin" /> : playing ? <I.stop size={11} /> : <I.play size={12} />}
      </button>
      <span className="audio-main">
        <span className="audio-name"><span data-user-content>{name}</span>{badge}</span>
        <Waveform peaks={peaks} progress={progress} onSeek={(at) => toggleAudio(id, url, at)} />
        {meta && <span className="audio-meta">{meta}</span>}
      </span>
      {duration !== undefined && <span className="audio-dur">{dur(duration)}</span>}
      {actions && <span className="audio-actions">{actions}</span>}
    </div>
  );
}

// ───────── video ─────────

const STRIP_FRAMES = 24;

export interface VideoThumbProps {
  poster: string;
  strip?: string;
  duration: number;
  /** width / height of the footage */
  aspect: number;
  title: string;
  /** transparent clips (AI motion graphics): play this file looping on hover over a checkerboard */
  live?: string;
  onPlay?: () => void;
  children?: ReactNode;
}

/** Poster that scrubs through the footage on hover (filmstrip sprite) and plays on click. */
export function VideoThumb({ poster, strip, duration, aspect, title, live, onPlay, children }: VideoThumbProps) {
  const [at, setAt] = useState<number | null>(null);
  const [stripReady, setStripReady] = useState(false);
  useEffect(() => {
    if (!strip || live || at === null || stripReady) return;
    const img = new Image();
    img.onload = () => setStripReady(true);
    img.src = strip;
  }, [strip, at, stripReady]);
  const frame = at === null ? 0 : Math.min(STRIP_FRAMES - 1, Math.floor(at * STRIP_FRAMES));
  return (
    <span className={`vthumb ${at !== null ? "scrub" : ""} ${live ? "alpha" : ""}`} onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width))); }}
      onPointerLeave={() => setAt(null)} onClick={onPlay} role={onPlay ? "button" : undefined} tabIndex={onPlay ? 0 : undefined}
      onKeyDown={onPlay && ((e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPlay(); } })}
      title={onPlay ? t("editor.shell.media.scrubTip", { title }) : undefined}>
      {live ? (at !== null ? <video src={live} muted autoPlay loop playsInline /> : <span className="vthumb-alpha-tag">{t("editor.shell.media.motionTag")}</span>) : <img src={poster} alt="" loading="lazy" draggable={false} />}
      {!live && at !== null && stripReady && strip && (
        <span className="vthumb-frame" style={{ backgroundImage: `url(${strip})`, backgroundSize: `${STRIP_FRAMES * 100}% 100%`, backgroundPosition: `${(frame / (STRIP_FRAMES - 1)) * 100}% 0`, aspectRatio: String(aspect) }} />
      )}
      {/* no filmstrip (a still picture): no scrub bar pretending the picture follows the pointer */}
      {!live && strip && at !== null && <span className="vthumb-bar"><i style={{ width: `${at * 100}%` }} /></span>}
      {!live && strip && at !== null && <span className="vthumb-time">{stripReady ? dur(at * duration) : t("editor.shell.media.preparing")}</span>}
      {onPlay && <span className="vthumb-play" aria-hidden="true"><I.play size={14} /></span>}
      {children}
    </span>
  );
}

export interface VideoPopoverProps {
  src: string;
  /** show a still image instead of a player */
  image?: boolean;
  poster?: string;
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
  /** start time in seconds */
  start?: number;
  onClose: () => void;
}

/** A floating player over the page; Esc or a click outside closes it. */
export function VideoPopover({ src, image, poster, title, meta, actions, start = 0, onClose }: VideoPopoverProps) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { stopAudio(); }, []);
  // one layer on the overlay stack (src/web/ui/layers.ts): Esc closes the player first, even over a dialog
  const box = useRef<HTMLDivElement>(null);
  useLayer(true, onClose, box, { modal: true });
  useEffect(() => {
    const el = ref.current;
    if (el && start) el.currentTime = start;
  }, [start]);
  return (
    <div className="vpop-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} role="dialog" aria-modal="true" aria-label={t("editor.shell.media.playing", { title })}>
      <div ref={box} className="vpop">
        {image ? <img className="vpop-img" src={src} alt={title} /> : <video ref={ref} src={src} poster={poster} controls autoPlay playsInline />}
        <div className="vpop-foot">
          <span className="vpop-title"><b>{title}</b>{meta && <span>{meta}</span>}</span>
          {actions}
          <button className="icon-btn ghost" aria-label={t("editor.shell.media.closePlayer")} title={t("common.closeEsc")} onClick={onClose}><I.close size={15} /></button>
        </div>
      </div>
    </div>
  );
}
