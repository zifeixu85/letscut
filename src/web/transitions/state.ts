import { create } from "zustand";
import { findClip, type Project } from "../../core/model.ts";
import { trackTransitions, type Cut, type TransitionPair } from "../../core/transitions/timing.ts";
import { useEditor } from "../lib/store.ts";

/**
 * What the transition UI shares: the selected transition (by the id of its first clip; it and a clip selection
 * exclude each other) and the library card being dragged to the timeline.
 */
interface TransitionUi {
  selected: string | null;
  dragging: string | null;
  select: (clipId: string | null) => void;
  setDragging: (type: string | null) => void;
}

export const useTransitionUi = create<TransitionUi>((set) => ({
  selected: null,
  dragging: null,
  select: (selected) => {
    if (selected && useEditor.getState().selection.length) useEditor.getState().select([]);
    set({ selected });
  },
  setDragging: (dragging) => set({ dragging }),
}));

// selecting a clip, or opening another project, drops the transition selection
useEditor.subscribe((s, prev) => {
  if ((s.selection !== prev.selection && s.selection.length) || s.projectId !== prev.projectId) {
    if (useTransitionUi.getState().selected) useTransitionUi.setState({ selected: null });
  }
});

export const TRANSITION_MIME = "application/x-aicut-transition";

/** The transition after `clipId`, switched off or not. */
export function pairOf(p: Project, clipId: string | null): TransitionPair | null {
  if (!clipId) return null;
  const hit = findClip(p, clipId);
  if (!hit) return null;
  return trackTransitions(hit.track, p.settings.fps, { withDisabled: true }).find((x) => x.a.id === clipId) ?? null;
}

/** The selected transition, while it is still on its cut. */
export function useSelectedTransition(): TransitionPair | null {
  const project = useEditor((s) => s.project);
  const selected = useTransitionUi((s) => s.selected);
  return project ? pairOf(project, selected) : null;
}

/** How a clip is named in the UI: its label, else its file name without the extension. */
export function clipName(p: Project, clipId: string): string {
  const hit = findClip(p, clipId);
  if (!hit) return "片段";
  const asset = hit.clip.assetId ? p.assets.find((a) => a.id === hit.clip.assetId) : undefined;
  return (hit.clip.label ?? asset?.name ?? hit.clip.text ?? "片段").replace(/\.[a-z0-9]{2,5}$/i, "");
}

/** 「03 界面演示 → 04 文稿式剪辑」, shortened to the first `n` characters of each name. */
export const cutName = (p: Project, cut: Cut, n = 10): string => {
  const short = (s: string) => ([...s].length > n ? `${[...s].slice(0, n).join("")}…` : s);
  return `${short(clipName(p, cut.a.id))} → ${short(clipName(p, cut.b.id))}`;
};

/** Play a second and a half either side of a cut, then stop (the 剪映 way of showing a transition just applied). */
export function playAround(at: number): void {
  const ed = useEditor.getState();
  const from = Math.max(0, at - 1_500_000);
  const until = at + 1_500_000;
  ed.seek(from);
  ed.setPlaying(true);
  const stop = useEditor.subscribe((s) => {
    if (!s.playing) stop();
    else if (s.playhead >= until) {
      stop();
      s.setPlaying(false);
    }
  });
}

/** Show the 「转场」 tab of the left panel (its id joins LeftTab with the editor patch). */
export const openLibrary = (): void => useEditor.getState().setLeftTab("transitions" as never);
