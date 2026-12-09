import { t } from "../../core/i18n/index.ts";
import type { SkillEntry, SkillMode, SkillReview, SkillSource } from "../../core/skills/manifest.ts";

/** The settings page's and the chat cards' calls to /api/skills (src/server/skills/index.ts). */

export interface Candidate { dir: string; name: string; description: string; review: SkillReview }
export interface Staged { stagingId: string; source: SkillSource; candidates: Candidate[] }
export interface BlenderStatus { installed: boolean; path?: string; version?: string; download: string }

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { "x-aicut-client": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok || (data && typeof data === "object" && "error" in data && data.error)) throw new Error(data.error ?? t("common.requestFailed", { status: r.status }));
  return data;
}

export const skillsApi = {
  list: () => req<{ skills: SkillEntry[]; blender: BlenderStatus }>("GET", "/api/skills"),
  inspect: (source: string) => req<Staged>("POST", "/api/skills/inspect", { source }),
  install: (stagingId: string, dirs: string[], enable: boolean) => req<{ installed: SkillEntry[] }>("POST", "/api/skills/install", { stagingId, dirs, enable }),
  discard: (stagingId: string) => req<{ ok: true }>("POST", "/api/skills/discard", { stagingId }),
  staged: (stagingId: string) => req<Staged>("GET", `/api/skills/staged/${encodeURIComponent(stagingId)}`),
  update: (id: string, patch: { enabled?: boolean; scripts?: boolean; mode?: SkillMode }) => req<SkillEntry>("PATCH", `/api/skills/${encodeURIComponent(id)}`, patch),
  remove: (id: string) => req<{ ok: true }>("DELETE", `/api/skills/${encodeURIComponent(id)}`),
  text: (id: string) => req<{ text: string }>("GET", `/api/skills/${encodeURIComponent(id)}/text`),
  pickFolder: () => req<{ paths: string[] }>("POST", "/api/pick", { kind: "folder", prompt: t("skills.pickFolderPrompt") }),
};
