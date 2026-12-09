import { useEffect, useRef } from "react";
import { t } from "../../core/i18n/index.ts";

/** App commands reachable from the keyboard and, in the desktop app, from the menu bar. */
export type AppCommand = "settings" | "shortcuts" | "focus-chat" | "stop-ai";

/** The desktop menu bar dispatches this event with the command name. */
const EVENT = "aicut:command";

/** ⌘ / Ctrl shortcuts for app commands; they work while typing too. */
export function commandForKey(e: KeyboardEvent): AppCommand | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return null;
  // by key, falling back to the physical key for layouts where ⌘ changes what e.key reports
  switch (e.key) {
    case ",": return "settings";
    case "/": return "shortcuts";
    case "l": case "L": return "focus-chat";
    case ".": return "stop-ai";
  }
  switch (e.code) {
    case "Comma": return "settings";
    case "Slash": return "shortcuts";
    case "KeyL": return "focus-chat";
    case "Period": return "stop-ai";
    default: return null;
  }
}

/** Handle app commands from the keyboard and the menu bar while the component is mounted. */
export function useAppCommands(handlers: Partial<Record<AppCommand, () => void>>) {
  const live = useRef(handlers);
  live.current = handlers;
  useEffect(() => {
    const onCommand = (e: Event) => live.current[(e as CustomEvent<AppCommand>).detail]?.();
    const onKey = (e: KeyboardEvent) => {
      const command = commandForKey(e);
      const run = command && live.current[command];
      if (!run) return;
      e.preventDefault();
      run();
    };
    addEventListener(EVENT, onCommand);
    addEventListener("keydown", onKey);
    return () => { removeEventListener(EVENT, onCommand); removeEventListener("keydown", onKey); };
  }, []);
}

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Shown in 设置 › 快捷键. Keys use the Mac symbols; ⌘ reads as Ctrl elsewhere. */
export const SHORTCUTS: Array<{ group: string; items: Array<{ keys: string[]; label: string }> }> = [
  { group: t("shortcuts.group.general"), items: [
    { keys: ["⌘", ","], label: t("shortcuts.settings") },
    { keys: ["⌘", "/"], label: t("shortcuts.shortcuts") },
    { keys: ["⌘", "K"], label: t("shortcuts.command") },
    { keys: ["⌘", "N"], label: t("shortcuts.newWindow") },
    { keys: ["⌘", "Z"], label: t("shortcuts.undo") },
    { keys: ["⇧", "⌘", "Z"], label: t("shortcuts.redo") },
    { keys: ["Esc"], label: t("shortcuts.esc") },
  ] },
  { group: t("shortcuts.group.chat"), items: [
    { keys: ["⌘", "L"], label: t("shortcuts.focusChat") },
    { keys: ["↩"], label: t("shortcuts.send") },
    { keys: ["⇧", "↩"], label: t("shortcuts.newline") },
    { keys: ["⌘", "↩"], label: t("shortcuts.interrupt") },
    { keys: ["⌘", "."], label: t("shortcuts.stopAi") },
  ] },
  { group: t("shortcuts.group.edit"), items: [
    { keys: [t("shortcuts.space")], label: t("shortcuts.playPause") },
    { keys: ["F"], label: t("shortcuts.fullscreen") },
    { keys: ["J"], label: t("shortcuts.back5") },
    { keys: ["K"], label: t("shortcuts.pause") },
    { keys: ["L"], label: t("shortcuts.play") },
    { keys: ["←", "→"], label: t("shortcuts.step") },
    { keys: ["Home"], label: t("shortcuts.toStart") },
    { keys: ["End"], label: t("shortcuts.toEnd") },
    { keys: ["↑", "↓"], label: t("shortcuts.edgeJump") },
    { keys: ["S"], label: t("shortcuts.split") },
    { keys: ["⌘", "B"], label: t("shortcuts.split") },
    { keys: ["⇧", "⌘", "B"], label: t("shortcuts.splitAll") },
    { keys: ["Q"], label: t("shortcuts.trimLeft") },
    { keys: ["W"], label: t("shortcuts.trimRight") },
    { keys: ["Delete"], label: t("shortcuts.delete") },
    { keys: ["⇧", "Delete"], label: t("shortcuts.deleteOpposite") },
    { keys: ["+", "-"], label: t("shortcuts.zoom") },
  ] },
];

/** A key as shown to the user on this computer. */
export const keyLabel = (k: string) => (isMac ? k : k === "⌘" ? "Ctrl" : k === "⇧" ? "Shift" : k === "↩" ? "Enter" : k);
