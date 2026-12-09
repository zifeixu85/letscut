import { useEffect, useState } from "react";
import { vapi } from "./api.ts";

/**
 * What costs money — a paid preview, cloning, deleting a cloned voice — only goes through from the app window
 * (src/server/window-gate.ts: 只在窗口里确认). A page outside it says where to confirm instead of
 * offering a button the server would refuse; a dev server with the gate off lets every page.
 */

/** whether this page is in the app window (its preload hands over the window secret) */
const inWindow = typeof window !== "undefined" && Boolean((window as unknown as { aicutDesktop?: { windowSecret?: unknown } }).aicutDesktop?.windowSecret);

let gateOff: Promise<boolean> | null = null;

/** Can a paid click on this page go through? (unknown until the server answers: only in the window) */
export function useCanPay(): boolean {
  const [off, setOff] = useState(false);
  useEffect(() => {
    if (inWindow) return;
    gateOff ??= vapi.gate().then((g) => !g.windowOnly).catch(() => false);
    let alive = true;
    void gateOff.then((v) => { if (alive) setOff(v); });
    return () => { alive = false; };
  }, []);
  return inWindow || off;
}
