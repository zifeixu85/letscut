import { clipEnd, type Clip, type Project } from "../../core/model.ts";
import { isTalking } from "../../core/visuals/talking.ts";
import type { MenuItem } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { openTalking } from "./talkTask.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * What a clip's menu offers for 让照片说话: a talking clip can be made again, with another photo or model; a picture can
 * start talking; anything else opens the task as it stands. All of it goes to the 「AI 生成」 dock, where the person
 * sees the price and agrees.
 */
export function talkMenu(project: Project, clip: Clip): MenuItem[] {
  const asset = project.assets.find((a) => a.id === clip.assetId);
  if (isTalking(asset)) {
    const again = { scope: { start: clip.start, end: clipEnd(clip) }, mode: clip.mask ? "corner" : "full" } as const;
    return [
      { label: t("editor.talk.menuRedo"), icon: <I.redo size={14} />, onSelect: () => void openTalking(project.id, again) },
      { label: t("editor.talk.changePhotoMenu"), icon: <I.image size={14} />, onSelect: () => void openTalking(project.id, again, "photo") },
      { label: t("editor.talk.changeModelMenu"), icon: <I.layout size={14} />, onSelect: () => void openTalking(project.id, again, "model") },
    ];
  }
  const photo = asset?.kind === "image" && asset.role !== "graphic" ? { assetId: asset.id } : undefined;
  return [{ label: photo ? t("editor.talk.thisPhotoSpeaks") : t("editor.talk.photoSpeaks"), icon: <I.sparkle size={14} />, onSelect: () => void openTalking(project.id, photo ? { photo } : {}) }];
}
