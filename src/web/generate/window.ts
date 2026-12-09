import type { Limits } from "./api.ts";

/**
 * Paid clicks — confirming a card, retrying, rerolling — only count from the app's own window (src/server/window-gate.ts:
 * an AI cannot confirm its own spending). A page outside it (the editor opened in Codex's browser) says where to confirm
 * instead of offering a button the server would refuse; a dev server with the gate off lets every page.
 */
export { WINDOW_HINT } from "../ui/pay.ts";

/** whether this page is an editor in the app window (its preload hands over the window secret) */
const inWindow = typeof window !== "undefined" && Boolean((window as unknown as { aicutDesktop?: { windowSecret?: unknown } }).aicutDesktop?.windowSecret);

/** Can a paid click on this page go through? (limits as the generation routes report them; unknown: only in the window) */
export const canPay = (limits: Pick<Limits, "windowOnly"> | null | undefined): boolean => inWindow || limits?.windowOnly === false;
