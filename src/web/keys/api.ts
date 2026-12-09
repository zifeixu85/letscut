import type { CloudSource } from "../../core/keys/units.ts";
import { t } from "../../core/i18n/index.ts";

/** 「我的 Key」 and the first-run guide talk to src/server/keys/routes.ts (docs/keys.md). */

export type Cap = "image" | "video" | "music" | "speech" | "clone" | "talking";
export interface KeyVendor {
  id: string; name: string; caps: Cap[]; regions: Array<"cn" | "intl">; help: string; verified: boolean;
  /** a saved key (its last four characters), or one the Keychain did not give this time */
  saved?: { region?: "cn" | "intl"; hint: string } | { unreadable: true };
}
export interface KeysState { edition: "private" | "share"; source: CloudSource; vendors: KeyVendor[] }
export interface EditionState { edition: "private" | "share"; source: CloudSource; guide: boolean }
export type CheckResult = { ok: true; models: string[] } | { ok: false; message: string };

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  // the window's fetch carries the window secret (src/web/window-gate.ts): saving a key is a window-only action
  // x-aicut-client: the local API refuses writes from other web pages without it (src/server/app.ts)
  const res = await fetch(path, { method, headers: { "x-aicut-client": "1", ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok && !("ok" in (data as object))) throw new Error(data.error ?? data.message ?? t("common.requestFailed", { status: res.status }));
  return data;
}

export const keysApi = {
  edition: () => send<EditionState>("GET", "/api/edition"),
  list: () => send<KeysState>("GET", "/api/keys"),
  save: (id: string, key: string, region?: "cn" | "intl") => send<CheckResult>("PUT", `/api/keys/${id}`, { key, ...(region ? { region } : {}) }),
  check: (id: string) => send<CheckResult>("POST", `/api/keys/${id}/check`),
  remove: (id: string) => send<{ ok: boolean }>("DELETE", `/api/keys/${id}`),
  guideDone: () => send<{ ok: boolean }>("POST", "/api/onboarding/done"),
};

export const CAP_NAME: Record<Cap, string> = { image: t("keys.capImage"), video: t("keys.capVideo"), music: t("keys.capMusic"), speech: t("keys.capSpeech"), clone: t("keys.capClone"), talking: t("keys.capTalking") };

/** The saved key's hint, when the Keychain gave it. */
export const savedHint = (v: KeyVendor) => (v.saved && "hint" in v.saved ? v.saved : undefined);
