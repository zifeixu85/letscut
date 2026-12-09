import { clipsShowing } from "../../core/generate/plan.ts";
import { clipEnd, type Project } from "../../core/model.ts";
import { t } from "../../core/i18n/index.ts";
import { useEditor } from "../lib/store.ts";

/**
 * Finding what was made (docs/research/2026-10-30-dock-tasks.md ②–④): its clips on the timeline, its file among the
 * project's media. A copy fitted to the edit (music) counts as the version it was made from.
 */

/** Every clip showing one of these assets (or a copy of one), and where the first of them starts. */
export function onTimeline(project: Project, assetIds: readonly string[]): { clipIds: string[]; start: number } | null {
  const clips = clipsShowing(project, new Set(assetIds)).map(({ clip }) => clip).sort((a, b) => a.start - b.start);
  return clips.length ? { clipIds: clips.map((c) => c.id), start: clips[0]!.start } : null;
}

/** Where those clips lie, from the first start to the last end, in seconds (「配音轨 0:00–0:38」). */
export function spanOnTimeline(project: Project, assetIds: readonly string[]): { start: number; end: number } | null {
  const clips = clipsShowing(project, new Set(assetIds)).map(({ clip }) => clip);
  return clips.length ? { start: Math.min(...clips.map((c) => c.start)) / 1e6, end: Math.max(...clips.map((c) => clipEnd(c))) / 1e6 } : null;
}

/** 在时间线上看: those clips selected and the playhead at the first (the timeline brings the playhead into view). */
export function showOnTimeline(assetIds: readonly string[]): void {
  const st = useEditor.getState();
  const hit = st.project ? onTimeline(st.project, assetIds) : null;
  if (!hit) {
    st.toast({ tone: "info", text: t("generate.locate.gone") });
    return;
  }
  st.select(hit.clipIds);
  st.seek(hit.start);
  // sideways the timeline follows the playhead; a clip on a lower track may need the rows scrolled too
  requestAnimationFrame(() => document.querySelector(`.clip[data-clip="${CSS.escape(hit.clipIds[0]!)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
}

/**
 * 在素材里看: the media panel at these assets, lit up for a moment. The editor opens the edit panel when it is folded
 * away; the media panel, once it shows, marks the event as handled (docs/requests/generate-d2-mounts.diff), so it is
 * asked again until then.
 */
export function showInMedia(assetIds: readonly string[]): void {
  useEditor.getState().setLeftTab("media");
  let tries = 0;
  const ask = () => {
    const handled = !dispatchEvent(new CustomEvent("aicut:reveal-asset", { detail: { assetIds }, cancelable: true }));
    if (!handled && ++tries < 20) setTimeout(ask, 50);
  };
  ask();
}
