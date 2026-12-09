import { useRef, useState } from "react";
import type { Clip, Project } from "../../core/model.ts";
import { applyOps } from "../../core/ops.ts";
import { BACKDROP_DIM_STEPS, backdropDim, backdropDimOps, blurFillSizes, dimLabel } from "../../core/visuals/backdrop.ts";
import { masterFormatId } from "../../core/visuals/formats.ts";
import { useEditor } from "../lib/store.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * 背景压暗 (core/visuals/backdrop.ts): one slider, in the picture toolbar and in the inspector. Dragging shows the
 * fill darkening in the preview at once; letting go is one edit (one undo step). The named steps are tick marks.
 */
function useDim(clipId: string, now: number) {
  const edit = useEditor((s) => s.edit);
  const before = useRef<Project | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const show = (dim: number) => {
    setDraft(dim);
    before.current ??= useEditor.getState().project;
    if (before.current) useEditor.setState({ project: applyOps(before.current, backdropDimOps(before.current, dim, [clipId])) });
  };
  const save = () => {
    const base = before.current;
    const dim = draft;
    before.current = null;
    setDraft(null);
    if (!base || dim === null) return;
    // the change from before the drag, as one edit; the preview keeps showing it until the server's copy arrives
    const ops = backdropDimOps(base, dim, [clipId]);
    if (!ops.length) { useEditor.setState({ project: base }); return; }
    void edit(ops, t("editor.preview.dimUndo", { value: dimLabel(dim) })).then((ok) => { if (!ok && useEditor.getState().project?.version === base.version) useEditor.setState({ project: base }); });
  };
  return { value: draft ?? now, show, save };
}

const TICKS = "backdrop-dim-steps";
const STEP_KEYS = ["editor.preview.dimStep.none", "editor.preview.dimStep.default", "editor.preview.dimStep.dark", "editor.preview.dimStep.black"] as const;
/** the step's name in the interface language (the data's own name for a step this table does not know) */
const stepName = (i: number, fallback: string) => { const key = STEP_KEYS[i]; return key ? t(key) : fallback; };
const Steps = () => <datalist id={TICKS}>{BACKDROP_DIM_STEPS.map((s, i) => <option key={s.dim} value={s.dim} label={stepName(i, s.name)} />)}</datalist>;
const TIP = t("editor.preview.dimTip", { steps: BACKDROP_DIM_STEPS.map((s, i) => `${stepName(i, s.name)} ${dimLabel(s.dim)}`) });

/** In the picture toolbar, next to the blur-fill button (shown when that button is on). */
export function BackdropDimSlider({ clip }: { clip: Clip }) {
  const d = useDim(clip.id, backdropDim(clip));
  return (
    <label className="pv-tb-zoom" title={TIP}>
      <input type="range" min={0} max={1} step={0.01} list={TICKS} value={d.value} aria-label={t("editor.preview.dim")} onChange={(e) => d.show(Number(e.target.value))} onPointerUp={d.save} onKeyUp={d.save} />
      <b>{dimLabel(d.value)}</b>
      <Steps />
    </label>
  );
}

/**
 * In the inspector, for a picture with a blurred fill in any size: the same look as the inspector's other sliders.
 * Nothing when it has none. The value is the clip's, so it is the same in every size.
 */
export function BackdropDimRow({ project, clip }: { project: Project; clip: Clip }) {
  const d = useDim(clip.id, backdropDim(clip));
  const sizes = blurFillSizes(project, clip.id);
  if (!sizes.length) return null;
  const only = sizes.length === 1 && sizes[0] !== masterFormatId(project.settings) ? sizes[0]! : null;
  return (
    <label className="slider" title={TIP}>
      <span>{only ? t("editor.preview.dimWithSize", { size: only }) : t("editor.preview.dim")} <b>{dimLabel(d.value)}</b></span>
      <input type="range" min={0} max={1} step={0.01} list={TICKS} value={d.value} onChange={(e) => d.show(Number(e.target.value))} onPointerUp={d.save} onKeyUp={d.save} />
      <Steps />
    </label>
  );
}
