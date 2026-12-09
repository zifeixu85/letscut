import { PRODUCT } from "../core/product.ts";
import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import type { AppSettings } from "./services.ts";

/**
 * Only a person at the app window may spend money or widen what the AI can do (「只在窗口里确认」).
 * The local API's client header stops other web pages, not local programs: in 开放 the AI's own shell can reach
 * 127.0.0.1 and could approve its own generation card. So the desktop app makes a secret at launch, hands it to
 * the server it starts over stdin (never the environment, never HTTP) and to its own editor pages over Electron
 * IPC; those pages send it as `x-aicut-window`. A server started any other way (the Codex plugin, a dev run) has
 * no secret and refuses these actions — the editor says to confirm in the app window instead.
 * Dev servers may opt out with AICUT_WINDOW_GATE=off (an agent cannot restart the app's server that way: its
 * sandbox keeps it from writing the app's data or reading the platform key).
 */

let secret: Buffer | null = null;

export const WINDOW_HEADER = "x-aicut-window";
export const WINDOW_ONLY = `请在 ${PRODUCT.name} 窗口里确认（为了防止 AI 自己确认，这一步只能在应用窗口里点）`;

export function setWindowSecret(value: string): void {
  const v = value.trim();
  secret = v.length >= 32 ? Buffer.from(v) : null;
}

export const hasWindowSecret = (): boolean => secret !== null;

const gateOff = (): boolean => process.env.AICUT_WINDOW_GATE === "off";

/** Does this request carry this launch's window secret? Whatever AICUT_WINDOW_GATE says. */
export function carriesWindowSecret(header: string | undefined): boolean {
  if (!secret || !header) return false;
  const got = Buffer.from(header);
  return got.length === secret.length && timingSafeEqual(got, secret);
}

/** Does this request come from an editor page in the app window? */
export function fromWindow(header: string | undefined): boolean {
  return gateOff() || carriesWindowSecret(header);
}

/** For a route only the window may use: null when allowed, otherwise the 403 to return. */
export function windowOnly(c: Context): Response | null {
  return fromWindow(c.req.header(WINDOW_HEADER)) ? null : c.json({ error: WINDOW_ONLY, code: "window_only" }, 403);
}

/**
 * Settings that let the AI spend more, reach further or run another program: changing them needs the window.
 * (codexPath / claudePath name the program the server starts outside any sandbox.)
 */
export const GUARDED_SETTINGS = ["aiAccess", "webAccess", "codexPath", "claudePath", "platformUrl", "exportDir", "generationMaxPerCall", "generationMaxPerDay"] as const;

/** The guarded settings a patch would actually change (a field sent with its current value changes nothing). */
export function guardedChanges(current: AppSettings, patch: Record<string, unknown>): string[] {
  return GUARDED_SETTINGS.filter((k) => k in patch && JSON.stringify(patch[k] ?? null) !== JSON.stringify(current[k] ?? null));
}

/** The desktop app writes the secret as the first line of the server's stdin (AICUT_WINDOW_SECRET_STDIN=1). */
export async function readWindowSecretFromStdin(timeoutMs = 3000): Promise<void> {
  if (process.env.AICUT_WINDOW_SECRET_STDIN !== "1") return;
  const line = await new Promise<string>((done) => {
    let got = "";
    const finish = () => { process.stdin.off("data", onData); process.stdin.pause(); clearTimeout(timer); done(got.split("\n")[0] ?? ""); };
    const onData = (chunk: Buffer) => { got += chunk.toString("utf8"); if (got.includes("\n")) finish(); };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.on("data", onData);
    process.stdin.once("end", finish);
    process.stdin.resume();
  });
  setWindowSecret(line);
}
