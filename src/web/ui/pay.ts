import { useEffect, useState } from "react";
import { t } from "../../core/i18n/index.ts";

/**
 * 花钱的点击只在应用窗口里算数（src/server/window-gate.ts：只在窗口里确认）。
 * 窗口外（在 Codex 的浏览器里开的编辑页、开发用的浏览器）不放一个服务端会拒绝的按钮，改说一句去哪里点。
 * 开发服务器关了门禁（AICUT_WINDOW_GATE=off）时哪里都能点。
 *
 * 全应用就这一句提示、这一个判断；src/web/generate/window.ts 是它的前身。
 */

/** the one line shown wherever a paid button cannot be pressed on this page */
export const WINDOW_HINT = t("common.payInWindow");
/** the longer line, for an error that came back from the server */
export const WINDOW_HINT_WHY = t("common.payInWindowWhy");

/** is this page in the app window (its preload hands over the window secret)? */
export function inWindow(): boolean {
  return typeof window !== "undefined" && Boolean((window as unknown as { aicutDesktop?: { windowSecret?: unknown } }).aicutDesktop?.windowSecret);
}

let gateOff: Promise<boolean> | null = null;

/** does the server let pages outside the window pay? (only a dev server with the gate off) */
function askGate(): Promise<boolean> {
  gateOff ??= fetch("/api/voices/gate")
    .then((r) => (r.ok ? (r.json() as Promise<{ windowOnly?: boolean }>) : { windowOnly: true }))
    .then((g) => g.windowOnly === false)
    .catch(() => false);
  return gateOff;
}

/** Can a paid click on this page go through? Unknown until the server answers: only in the window. */
export function useCanPay(): boolean {
  const [off, setOff] = useState(false);
  useEffect(() => {
    if (inWindow()) return;
    let alive = true;
    void askGate().then((v) => { if (alive) setOff(v); });
    return () => { alive = false; };
  }, []);
  return inWindow() || off;
}

/** the same answer from data a route already gave (`windowOnly` on generation limits and canvas quotes) */
export const canPayWith = (info: { windowOnly?: boolean } | null | undefined): boolean => inWindow() || info?.windowOnly === false;
