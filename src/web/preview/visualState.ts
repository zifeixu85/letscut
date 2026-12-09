import { create } from "zustand";
import type { Lines } from "./snap.ts";

/** Preview-side visual state: which output size the preview shows, and tools opened from the preview. */
interface VisualState {
  /** format id being previewed; null = the main version */
  format: string | null;
  /** project the format belongs to (a different project resets it) */
  projectId: string | null;
  /** moving and scaling the picture inside the selected clip's shape, the shape staying where it is */
  framing: boolean;
  /** the selected picture's toolbar is out: it only comes when asked for */
  tools: boolean;
  /** the click that closed the toolbar on the preview: it does not also play the video */
  eatClick: boolean;
  /** the lines a dragged layer snapped to (canvas pixels), shown while dragging */
  guides: Lines | null;
  setFormat: (projectId: string, format: string | null) => void;
  setFraming: (on: boolean) => void;
  setTools: (on: boolean) => void;
}

export const useVisual = create<VisualState>((set) => ({
  format: null,
  projectId: null,
  framing: false,
  tools: false,
  eatClick: false,
  guides: null,
  setFormat: (projectId, format) => set({ projectId, format, framing: false }),
  setFraming: (framing) => set({ framing }),
  // closed, it stops framing too
  setTools: (tools) => set(tools ? { tools } : { tools, framing: false }),
}));

/** The previewed format for a project (null when another project set it). */
export const previewFormat = (s: VisualState, projectId: string) => (s.projectId === projectId ? s.format : null);
