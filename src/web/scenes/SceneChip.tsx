import { useEffect, useMemo, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { templateById } from "../../core/captions.ts";
import { SCENE_GROUPS, recommendScenes, sceneById, type Scene } from "../../core/scenes.ts";
import { I } from "../components/icons.tsx";
import { api } from "../lib/api.ts";
import { askAi, scenePrompt } from "../lib/ask.ts";
import { named } from "../lib/catalog.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { OPEN_SCENES_EVENT } from "../panels/ChatCards.tsx";
import { ScenePicker } from "./ScenePicker.tsx";

/** Top-bar chip with the project's scene style; opens the style library. */
export function SceneChip() {
  const project = useEditor((s) => s.project)!;
  const sceneId = useEditor((s) => s.meta.scene);
  const toast = useEditor((s) => s.toast);
  const [open, setOpen] = useState(false);
  const scene = sceneById(sceneId);
  const color = scene ? SCENE_GROUPS.find((g) => g.id === scene.group)?.color : undefined;
  const recommended = useMemo(() => (open ? recommendScenes(project) : []), [open, project]);
  useEffect(() => {
    const show = () => setOpen(true);
    addEventListener(OPEN_SCENES_EVENT, show);
    return () => removeEventListener(OPEN_SCENES_EVENT, show);
  }, []);

  const pick = async (s: Scene) => {
    try {
      await api.setScene(project.id, s.id, true);
      toast({ tone: "ok", text: t("editor.scenes.picked", { name: s.name, caption: named("tpl", templateById(s.caption)).name }) });
      setOpen(false);
    } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };
  const ask = async (s?: Scene) => {
    if (s) await api.setScene(project.id, s.id, false).catch(() => {});
    if (await askAi(project.id, scenePrompt(s?.name))) toast({ tone: "ai", text: t("editor.scenes.handedToAi") });
    setOpen(false);
  };

  return (
    <>
      <button className={`scene-chip ${scene ? "" : "empty"}`} onClick={() => setOpen(true)} style={color ? { ["--sc-group" as string]: color } : undefined}
        title={scene ? t("editor.scenes.chipTip", { name: scene.name, pitch: scene.pitch }) : t("editor.scenes.chipEmptyTip")}>
        {scene ? <i /> : <I.wand size={13} />}
        <span>{scene ? scene.name : t("editor.scenes.chipEmpty")}</span>
      </button>
      {open && <ScenePicker context="editor" current={sceneId} recommended={recommended} initial={sceneId} onPick={pick} onAskAi={(s) => void ask(s)} onClose={() => setOpen(false)} />}
    </>
  );
}
