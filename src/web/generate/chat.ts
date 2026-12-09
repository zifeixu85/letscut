import { t } from "../../core/i18n/index.ts";
import { useEditor } from "../lib/store.ts";

/**
 * Words for the built-in chat from the generation UI: `send` goes to the AI as a message of its own (the chat box and
 * its files stay as they are), `draft` lands in the box after what is already there. The chat marks the event as
 * handled; when nothing does, the chat is folded away, so it is unfolded and handed the words once it listens.
 * Opened from Codex there is no chat, and nothing is said.
 */
export function toChat(type: "send" | "draft", text: string): void {
  if (useEditor.getState().surface !== "app") return;
  const hand = () => !dispatchEvent(new CustomEvent(`aicut:chat-${type}`, { detail: text, cancelable: true }));
  if (hand()) return;
  dispatchEvent(new CustomEvent("aicut:chat-show"));
  let tries = 0;
  const again = () => {
    if (hand()) return;
    if (++tries < 20) { setTimeout(again, 50); return; }
    useEditor.getState().toast({ tone: "info", text: type === "send" ? t("generate.chat.notOpenSend", { text }) : t("generate.chat.notOpenDraft") });
  };
  setTimeout(again, 50);
}
