import { PRODUCT } from "../../core/product.ts";
import { randomBytes } from "node:crypto";
import { run } from "../process.ts";

/**
 * A native confirmation for actions that give the AI something new to follow (switching a Skill on, letting it
 * run a Skill's scripts) when the request did not come from the app's window. The page's buttons are not enough on
 * their own: in 开放 the AI's shell can reach the local server like the page does, but it cannot answer a dialog on
 * the user's screen.
 * - macOS: the server shows the dialog itself (osascript).
 * - Windows, Linux: the desktop app's main process shows it (src/desktop/main.cjs). It long-polls nextDesktopConfirm
 *   and answers through routes only the window secret opens (window-gate.ts), which the AI's shell does not have.
 *   With no desktop app polling (a server started any other way) the answer is no. Until 11-23 this was a yes:
 *   any request off macOS counted as confirmed (found by the open-source review).
 * AICUT_NATIVE_CONFIRM=0 turns it off for development servers (the AI cannot change the server's environment).
 */

const off = () => process.env.AICUT_NATIVE_CONFIRM === "0";

/** AppleScript string literal */
const as = (s: string) => `"${s.replace(/[\\"]/g, (c) => `\\${c}`).replace(/[\r\n]+/g, " ")}"`;

export async function confirmNative(message: string, button: string): Promise<boolean> {
  if (off()) return true;
  if (process.platform !== "darwin") return askDesktop(message, button);
  const script = `display dialog ${as(message)} with title ${as(PRODUCT.name)} buttons {"取消", ${as(button)}} default button ${as(button)} cancel button "取消" with icon caution giving up after 120`;
  const r = await run("/usr/bin/osascript", ["-e", script], { check: false });
  return r.code === 0 && r.stdout.includes(`button returned:${button}`) && !r.stdout.includes("gave up:true");
}

/** One confirmation waiting for the desktop app: what its dialog says and the button that means yes. */
export interface DesktopConfirm { id: string; message: string; button: string }

/** how long a question waits for the user, like the macOS dialog's 「giving up after 120」 */
const ANSWER_MS = 120_000;
/** one long poll of the desktop app; it asks again right away */
const POLL_MS = 25_000;
/** the desktop app counts as there for this long after its last poll (it does not poll while its dialog is open) */
const ATTACHED_MS = ANSWER_MS + POLL_MS;

let seenAt = 0;
/** handed out or not yet, until answered or timed out */
const pending = new Map<string, { request: DesktopConfirm; settle: (yes: boolean) => void; out: boolean }>();
/** polls waiting for a question */
const polls: Array<(request: DesktopConfirm) => void> = [];

const attached = (): boolean => polls.length > 0 || Date.now() - seenAt < ATTACHED_MS;

/** Ask the desktop app's main process; no when there is none, or when nobody answers within `timeoutMs`. */
export function askDesktop(message: string, button: string, timeoutMs = ANSWER_MS): Promise<boolean> {
  if (!attached()) return Promise.resolve(false);
  const request: DesktopConfirm = { id: `dc_${randomBytes(12).toString("hex")}`, message, button };
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => settle(false), timeoutMs);
    timer.unref();
    const settle = (yes: boolean) => {
      clearTimeout(timer);
      pending.delete(request.id);
      resolve(yes);
    };
    const entry = { request, settle, out: false };
    pending.set(request.id, entry);
    const poll = polls.shift();
    if (poll) { entry.out = true; poll(request); }
  });
}

/** The desktop app's long poll: the next question, or null after `waitMs` with none. */
export function nextDesktopConfirm(waitMs = POLL_MS): Promise<DesktopConfirm | null> {
  seenAt = Date.now();
  const waiting = [...pending.values()].find((p) => !p.out);
  if (waiting) {
    waiting.out = true;
    return Promise.resolve(waiting.request);
  }
  return new Promise((resolve) => {
    const take = (request: DesktopConfirm) => { clearTimeout(timer); seenAt = Date.now(); resolve(request); };
    const timer = setTimeout(() => {
      const i = polls.indexOf(take);
      if (i >= 0) polls.splice(i, 1);
      seenAt = Date.now();
      resolve(null);
    }, waitMs);
    timer.unref();
    polls.push(take);
  });
}

/** The user's answer from the desktop app's dialog; false when the question is unknown or already settled. */
export function answerDesktopConfirm(id: string, yes: boolean): boolean {
  const p = pending.get(id);
  if (!p) return false;
  p.settle(yes);
  return true;
}
