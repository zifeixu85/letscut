import { EXTERNAL_FOLLOW_TOPIC, type ExternalFollowRequest } from "../core/external-follow.ts";
import { live } from "./base/live.ts";
import { nextRev } from "./base/rev.ts";
import { readSettings } from "./settings.ts";
import type { ProjectStore } from "./store.ts";

export async function requestExternalFollow(store: ProjectStore, projectId: string): Promise<void> {
  const project = (await store.list()).find((entry) => entry.id === projectId);
  if (!project || !(await readSettings()).followExternalAgent) return;
  live.publish(EXTERNAL_FOLLOW_TOPIC, {
    type: "external-follow", rev: nextRev(), projectId, name: project.name,
  } satisfies ExternalFollowRequest);
}
