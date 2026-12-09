import { useEffect, useState } from "react";
import type { Asset, Clip, Project } from "../../core/model.ts";
import { api } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * 抠出人像 for the selected video or photo (人物的透明图层也要能够支持): processed on this Mac, the clip
 * switches to the cut-out copy when it is done, and switching it off brings the original back (both undoable). Videos
 * also have it under 增强 › 背景 › 去掉; photos only here and in the picture toolbar.
 */
let canCut: Promise<boolean> | null = null;
const loadCanCut = () => (canCut ??= api.capabilities().then((c) => c.local.some((x) => x.id === "background" && x.status === "ready")).catch(() => { canCut = null; return false; }));

export function useCutout(project: Project, clip: Clip, asset: Asset | undefined) {
  const toast = useEditor((s) => s.toast);
  // a cut-out (背景处理) running in this project; voice cleanup and the rest do not hold it up
  const job = useEditor((s) => Object.values(s.jobs).find((j) => j.kind === "enhance" && j.status === "running" && j.projectId === project.id && j.label.includes("背景处理")));
  const [able, setAble] = useState<boolean | null>(null);
  useEffect(() => { void loadCanCut().then(setAble); }, []);
  const on = Boolean(asset?.derivedFrom?.effects.some((e) => e.id === "background" && e.params.mode === "remove"));
  const fits = Boolean(asset && (asset.kind === "video" || asset.kind === "image") && asset.role !== "graphic");
  const toggle = () => {
    void api.enhance(project.id, clip.id, "background", on ? undefined : { mode: "remove" }, on)
      .then(() => { if (!on) toast({ tone: "info", text: t("editor.preview.cutoutStarted") }); })
      .catch((e) => toast({ tone: "error", text: errText(e) }));
  };
  return { shown: fits && able === true, on, busy: job ? Math.round((job.progress ?? 0) * 100) : null, toggle };
}
