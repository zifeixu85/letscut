import type { ClonedVoice as ServerCloned, VoiceChoice } from "../../server/voices/hub.ts";
import type { Recording, RecordingCheck } from "../../server/voices/recordings.ts";
import { refOf } from "../../server/voices/types.ts";
import type { CloneVendor, VoiceInfo, VoiceProviderId } from "../../server/voices/types.ts";
import type { VoiceSetup } from "../../server/voice.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * The app's voice hub (配音中心) at /api/voices/…: services, every voice, previews,
 * 我的录音, cloning. 多语言台 mounts the same hub under its own path, so both see the same voices and recordings.
 */

export { refOf };
export type { CloneVendor, Recording, RecordingCheck, VoiceInfo, VoiceProviderId, VoiceSetup };
export type VoiceRef = VoiceChoice;
export type ClonedVoice = Omit<ServerCloned, "statement" | "sample">;
export interface ProviderCard { id: VoiceProviderId; name: string; vendor: string; local: boolean; blurb: string; cloning: string | null; configured: boolean; detail: string | null }
export interface CloneRequest { provider: VoiceProviderId; vendor: string; name: string; samplePath?: string; recordingId?: string; lang: string; consent: { owner: string; relation: "self" | "authorized"; agreed: boolean } }

/** what a page outside the app window says about a paid click */
export const WINDOW_HINT = t("common.payInWindow");

export class VoicesError extends Error {}

const P = "/api/voices";

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path.startsWith("/") ? path : `${P}/${path}`, {
    method,
    headers: { "x-aicut-client": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await r.json().catch(() => ({}))) as { error?: string; code?: string };
  if (data.code === "window_only") throw new VoicesError(t("common.payInWindowWhy"));
  if (!r.ok || data.error) throw new VoicesError(data.error ?? t("voices.requestFailed", { n: r.status }));
  return data as T;
}

const q = (o: Record<string, string | undefined>) => new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => Boolean(e[1]))).toString();

export const vapi = {
  providers: () => req<ProviderCard[]>("GET", "providers"),
  gate: () => req<{ windowOnly: boolean }>("GET", "gate"),
  list: (provider: VoiceProviderId, lang?: string, fresh = false) => req<VoiceInfo[]>("GET", `list?${q({ provider, lang, fresh: fresh ? "1" : undefined })}`),
  defaultVoice: (lang: string) => req<VoiceRef | null>("GET", `default?${q({ lang })}`),
  preview: (ref: VoiceRef, lang: string, text: string) => req<{ url: string }>("POST", "preview", { ...ref, lang, text }),
  cloned: () => req<ClonedVoice[]>("GET", "cloned"),
  cloneVendors: (provider: VoiceProviderId) => req<CloneVendor[]>("GET", `clone-vendors?${q({ provider })}`),
  clone: (input: CloneRequest) => req<ClonedVoice>("POST", "clone", input),
  removeCloned: (provider: VoiceProviderId, voiceId: string) => req("DELETE", `cloned/${provider}/${encodeURIComponent(voiceId)}`),
  recordings: () => req<Recording[]>("GET", "recordings"),
  updateRecording: (id: string, patch: Partial<Pick<Recording, "name" | "owner" | "lang">>) => req<Recording>("PUT", `recordings/${id}`, patch),
  removeRecording: (id: string) => req("DELETE", `recordings/${id}`),
  recordingUrl: (r: Pick<Recording, "id" | "name">) => `${P}/recordings/${r.id}/audio?n=${encodeURIComponent(r.name)}`,
  /** 我的声音 (the local voice toolkit) and the Mac voices as 剪辑台 has always listed them, with the default */
  setup: () => req<VoiceSetup>("GET", "/api/voiceover"),
  pick: (prompt: string) => req<{ paths: string[] }>("POST", "/api/pick", { kind: "files", prompt }),
  /** keep a take on this Mac (recorded here, or a file someone sent); it comes back checked */
  saveRecording: (data: Blob, meta: { filename: string; name?: string; owner: string; lang: string; source: "mic" | "file" }, onProgress?: (f: number) => void): Promise<Recording> =>
    new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("POST", `${P}/recordings?${q({ filename: meta.filename, owner: meta.owner, lang: meta.lang, source: meta.source, name: meta.name })}`);
      x.setRequestHeader("x-aicut-client", "1");
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
      x.onload = () => {
        try {
          const r = JSON.parse(x.responseText) as Recording & { error?: string };
          if (x.status >= 400 || r.error) reject(new VoicesError(r.error ?? t("voices.saveFailedCode", { n: x.status }))); else resolve(r);
        } catch { reject(new VoicesError(t("voices.saveFailed"))); }
      };
      x.onerror = () => reject(new VoicesError(t("voices.saveFailedOffline")));
      x.send(data);
    }),
};

/**
 * The id `speak()` and 设置's default voice use (src/server/voice.ts): a Mac voice by name, 我的声音 as
 * `clone:<profile>`, a platform voice as `platform:<model>::<voice>`.
 */
export function speakId(provider: string, voiceId: string): string {
  return provider === "platform" ? `platform:${voiceId}` : voiceId;
}

/** Does reading with this voice cost money? Only the Mac's own voices are free. */
export const paid = (ref: Pick<VoiceRef, "provider">): boolean => ref.provider !== "macos";
