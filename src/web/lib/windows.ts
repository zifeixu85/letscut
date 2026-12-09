/**
 * Several windows (desktop app) or tabs (browser), each its own editor on the same local server.
 * ⌘/Ctrl-click or middle-click opens the target in a new window instead of navigating this one.
 */

export const isDesktopShell = () => document.documentElement.classList.contains("shell-desktop");

/** Open the app in a new window at ?project=… / ?wb=… (nothing = home). */
export function openWindow(params: { project?: string; wb?: string } = {}) {
  const q = new URLSearchParams();
  if (params.project) q.set("project", params.project);
  if (params.wb) q.set("wb", params.wb);
  if (isDesktopShell()) q.set("shell", "desktop");
  window.open(`${location.origin}/?${q}`, "_blank", "noopener");
}

/** True when a click asks for a new window (⌘/Ctrl or middle button). */
export const wantsNewWindow = (e: { metaKey: boolean; ctrlKey: boolean; button?: number }) => e.metaKey || e.ctrlKey || e.button === 1;
