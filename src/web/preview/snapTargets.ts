import type { Project } from "../../core/model.ts";
import { geometryOf } from "./MediaLayer.tsx";
import { snapLines, type Box, type Lines } from "./snap.ts";
import { visualsAt } from "./VisualControls.tsx";
import { useVisual } from "./visualState.ts";

/**
 * What a layer dragged in the preview can line up with: the canvas, the pictures on screen (from their geometry) and
 * the texts on screen (as the preview draws them). `except` is the layer being dragged.
 */
export function layerLines(view: Project, us: number, frame: HTMLElement | null, k: number, except: string): Lines {
  const canvas = { width: view.settings.width, height: view.settings.height };
  const boxes: Box[] = visualsAt(view, us)
    .filter((h) => h.clip.id !== except)
    .map((h) => geometryOf(canvas, h.track, h.clip, h.asset).box)
    // a picture that fills the frame lines up with the canvas edges anyway
    .filter((b) => b.w < canvas.width * 0.98 || b.h < canvas.height * 0.98);
  if (frame && k) {
    const f = frame.getBoundingClientRect();
    for (const el of frame.querySelectorAll<HTMLElement>(".pv-text[data-clip]")) {
      if (el.dataset.clip === except) continue;
      const r = el.getBoundingClientRect();
      boxes.push({ x: (r.left - f.left) / k, y: (r.top - f.top) / k, w: r.width / k, h: r.height / k });
    }
  }
  return snapLines(canvas, boxes);
}

export const showGuides = (guides: Lines | null) => useVisual.setState({ guides: guides && (guides.x.length || guides.y.length) ? guides : null });
