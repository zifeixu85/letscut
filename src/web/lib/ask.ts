import { t } from "../../core/i18n/index.ts";
import { api } from "./api.ts";
import { errText } from "./format.ts";
import { useEditor } from "./store.ts";

/**
 * Hand a request to the AI: in the app it is sent in the editor's chat (progress shows there); inside a host app
 * such as Codex the chat lives in the host, so the sentence is copied for the user to send there.
 */
export async function askAi(projectId: string, text: string): Promise<boolean> {
  const { surface, toast } = useEditor.getState();
  if (surface !== "app") {
    try { await navigator.clipboard.writeText(text); } catch { /* clipboard may be unavailable */ }
    toast({ tone: "info", text: t("editor.chat.ask.copied") });
    return false;
  }
  try {
    // while the AI is busy the request waits in the chat queue
    const r = await api.send(projectId, text);
    if ("queued" in r) toast({ tone: "info", text: t("editor.chat.ask.queued") });
    return true;
  } catch (e) {
    toast({ tone: "error", text: errText(e) });
    return false;
  }
}

/** What to tell the AI when the user asks it to plan a video in a scene style (or to pick one). */
export const scenePrompt = (sceneName?: string) => sceneName
  ? t("editor.chat.ask.scene", { name: sceneName })
  : t("editor.chat.ask.pickScene");
