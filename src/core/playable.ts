import type { Project } from "./model.ts";

/**
 * The project as it plays (剪映's 停用片段): clips switched off (Clip.disabled) are not there for anything
 * made from the timeline: the preview's picture and sound, exports, caption files, the checks, music ducking. They keep
 * their place on the timeline and the video keeps its length; what was under them shows (black when nothing is).
 * A hidden track and a switched-off clip are separate: a hidden track hides all its clips whatever their own state.
 */
export function playable(p: Project): Project {
  // a switched-off transition (Transition.disabled) is not there either: the cut is plain (the transitions' own readers
  // skip it too; this is the same thing for everything else made from the timeline)
  const off = (t: Project["tracks"][number]) => t.clips.some((c) => c.disabled || c.transition?.disabled);
  if (!p.tracks.some(off)) return p;
  return {
    ...p,
    tracks: p.tracks.map((t) => (off(t)
      ? { ...t, clips: t.clips.filter((c) => !c.disabled).map((c) => (c.transition?.disabled ? (({ transition: _t, ...rest }) => rest)(c) : c)) }
      : t)),
  };
}
