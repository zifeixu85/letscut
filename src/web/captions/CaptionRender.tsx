import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { captionPx, templateById } from "../../core/captions.ts";
import { projectDuration, TextStyle, type Project } from "../../core/model.ts";
import { api } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { CaptionLayer, TextLayer, captionSignature, type OverlayKind } from "./CaptionView.tsx";

interface Rect { x: number; y: number; width: number; height: number }

interface CaptionHook {
  duration: number;
  /** signatures of `count` frames from frame `from` (equal signatures draw identical frames) */
  sigs: (kind: OverlayKind, from: number, count: number, fps: number) => string[];
  /** the area (canvas px) every caption stays inside, animations included */
  band: () => Promise<Rect | null>;
  /** show only this area of the canvas at the page's top-left (the capture window is sized to it) */
  view: (rect: Rect) => boolean;
  /** draw time `us` of one kind of layer and resolve once fonts and paint have settled */
  seek: (kind: OverlayKind, us: number) => Promise<boolean>;
  error?: string;
}

declare global {
  interface Window { __aicutCaptions?: CaptionHook }
}

const nextPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

/** Bundled web fonts (each split into unicode-range subsets that load on first use). */
const WEB_FONTS = ['"Noto Sans SC Variable"', '"Noto Serif SC Variable"', '500 1em "Noto Sans Arabic"', '700 1em "Noto Sans Arabic"'];

/**
 * Load the font subsets the drawn text needs before it is captured. Subset loads start during layout and
 * `document.fonts.ready` can resolve before they register, so the first frame with new characters came out
 * blank (text stays invisible while its font loads); asking for exactly this text closes that gap.
 */
async function fontsFor(el: HTMLElement | null): Promise<void> {
  const text = el?.textContent ?? "";
  // and the font each line asked for first (a Western line's pick), without loading every bundled font
  const lines = [...(el?.querySelectorAll<HTMLElement>(".cv-line") ?? [])].map((l) => l.style.fontFamily.split(",")[0]!.trim()).filter(Boolean);
  const fonts = [...new Set([...WEB_FONTS, ...lines])];
  if (text.trim()) await Promise.all(fonts.map((f) => document.fonts.load(f.includes("1em") ? f : `1em ${f}`, text).catch(() => [])));
  await document.fonts.ready;
}

/** Room an entrance or emphasis animation can take beyond the settled caption. */
function animationReach(p: Project, widest: number, tallest: number): { up: number; down: number; side: number } {
  const tpl = templateById(p.settings.captionTemplate);
  const px = captionPx(TextStyle.parse(p.settings.captionStyle).size, p.settings);
  const tilt = Math.abs(tpl.look.rotate ?? 0) + Math.abs(tpl.look.box?.rotate ?? 0) + (tpl.enter === "drop" ? 10 : 0);
  const swing = (widest / 2) * Math.sin((tilt * Math.PI) / 180);
  // scale-ups grow from the bottom centre; glow, shadows and keyword pops spill around the text
  const grow = ["burst", "slam"].includes(tpl.enter) ? 0.6 : 0.2;
  const pad = px * (tpl.look.glow ? 1.4 : 0.9);
  return { up: tallest * grow + pad + swing + (tpl.enter === "drop" ? px : 0), down: pad + swing, side: widest * grow * 0.5 + pad };
}

/**
 * `?surface=captions&project=…`: a transparent page at the project's canvas size showing only captions or
 * only text clips. The export renderer (offscreen Electron) drives it through `window.__aicutCaptions`.
 */
export function CaptionRender({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<Project | null>(null);
  const [view, setView] = useState<{ kind: OverlayKind; t: number }>({ kind: "caption", t: 0 });
  const [crop, setCrop] = useState<Rect | null>(null);
  const canvas = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.documentElement.classList.add("caption-render");
    api.project(projectId).then(setProject).catch((e: unknown) => {
      window.__aicutCaptions = { duration: 0, sigs: () => [], band: async () => null, view: () => false, seek: async () => false, error: errText(e) };
    });
  }, [projectId]);

  useEffect(() => {
    if (!project) return;
    const draw = (kind: OverlayKind, t: number) => {
      flushSync(() => setView({ kind, t }));
      void document.body.offsetHeight; // lay out now so any font subsets it needs start loading
    };
    window.__aicutCaptions = {
      duration: projectDuration(project),
      sigs: (kind, from, count, fps) => Array.from({ length: count }, (_, i) => captionSignature(project, Math.round(((from + i) / fps) * 1e6), kind)),
      view: (rect) => { flushSync(() => setCrop(rect)); return true; },
      band: async () => {
        const caps = project.tracks.filter((t) => t.kind === "caption" && !t.hidden).flatMap((t) => t.clips).filter((c) => c.text);
        if (!caps.length || !canvas.current) return null;
        const settled = (c: (typeof caps)[number]) => c.start + Math.min(c.duration / 2, 900_000);
        // first pass loads the fonts the captions use, second pass measures with them
        for (const c of caps) { draw("caption", settled(c)); await fontsFor(canvas.current); }
        const origin = canvas.current.getBoundingClientRect();
        let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity, widest = 0, tallest = 0;
        for (const c of caps) {
          draw("caption", settled(c));
          for (const el of canvas.current.querySelectorAll(".pv-caption .cv")) {
            const r = el.getBoundingClientRect();
            top = Math.min(top, r.top - origin.top);
            bottom = Math.max(bottom, r.bottom - origin.top);
            left = Math.min(left, r.left - origin.left);
            right = Math.max(right, r.right - origin.left);
            widest = Math.max(widest, r.width);
            tallest = Math.max(tallest, r.height);
          }
        }
        if (!Number.isFinite(top)) return null;
        const reach = animationReach(project, widest, tallest);
        const { width: W, height: H } = project.settings;
        const even = (v: number, up: boolean) => (up ? Math.ceil(v / 2) : Math.floor(v / 2)) * 2;
        const y = Math.max(0, even(top - reach.up, false));
        const x = Math.max(0, even(left - reach.side, false));
        return { x, y, width: Math.min(W, even(right + reach.side, true)) - x, height: Math.min(H, even(bottom + reach.down, true)) - y };
      },
      seek: async (kind, us) => {
        draw(kind, us);
        await fontsFor(canvas.current);
        await nextPaint();
        return true;
      },
    };
  }, [project]);

  if (!project) return null;
  const { width, height } = project.settings;
  const { kind, t } = view;
  const tracks = project.tracks;
  return (
    <div className="caption-canvas" ref={canvas} style={{ width, height, transform: crop ? `translate(${-crop.x}px, ${-crop.y}px)` : undefined }}>
      {tracks.map((tr, i) => {
        if (tr.hidden || tr.kind !== kind) return null;
        const z = 100 + (tracks.length - i);
        return tr.clips.filter((c) => c.text && t >= c.start && t < c.start + c.duration).map((c) => (tr.kind === "caption"
          ? <CaptionLayer key={c.id} clip={c} project={project} t={t - c.start} scale={1} zIndex={z} />
          : <TextLayer key={c.id} clip={c} track={tr} project={project} t={t - c.start} scale={1} zIndex={z} />));
      })}
    </div>
  );
}
