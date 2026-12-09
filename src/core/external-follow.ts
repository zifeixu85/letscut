export const EXTERNAL_FOLLOW_TOPIC = "app:external-follow";

export interface ExternalFollowRequest {
  type: "external-follow";
  rev: number;
  projectId: string;
  name: string;
}

export interface ExternalFollowSetting {
  type: "external-follow-setting";
  enabled: boolean;
}

export function readExternalFollow(message: Record<string, unknown>): ExternalFollowRequest | ExternalFollowSetting | null {
  const { type, rev, projectId, name, enabled } = message;
  if (type === "external-follow-setting" && typeof enabled === "boolean") return { type, enabled };
  if (type === "external-follow" && typeof rev === "number" && Number.isSafeInteger(rev) && rev > 0
    && typeof projectId === "string" && /^prj_[A-Za-z0-9_-]+$/.test(projectId) && typeof name === "string") {
    return { type, rev, projectId, name };
  }
  return null;
}
