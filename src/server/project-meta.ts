import { join } from "node:path";
import { z } from "zod";
import { jsonFile } from "./base/json-file.ts";
import type { ProjectStore } from "./store.ts";

/**
 * Per-project choices that are not part of the edit itself (kept beside project.json, not in the undo history):
 * the scene style, whether the canvas follows the first footage, and whether captions get default emphasis.
 */
export const ProjectMeta = z.object({
  scene: z.string().optional(),
  /** "footage" = the canvas takes the shape of the first footage; "manual" = the user picked it */
  canvas: z.enum(["footage", "manual"]).optional(),
  emphasis: z.enum(["auto", "off"]).default("auto"),
  /** the local AI already refined the default emphasis once */
  aiEmphasis: z.boolean().optional(),
});
export type ProjectMeta = z.infer<typeof ProjectMeta>;

/** a project's meta.json (beside project.json) */
const projectMetaFile = (store: ProjectStore, projectId: string) =>
  jsonFile<ProjectMeta>({ path: join(store.projectDir(projectId), "meta.json"), schema: ProjectMeta, fallback: () => ProjectMeta.parse({}), indent: 1 });

export async function readProjectMeta(store: ProjectStore, projectId: string): Promise<ProjectMeta> {
  return projectMetaFile(store, projectId).read();
}

/** change some fields, read and written under the file's lock: two changes at once both land */
export function updateProjectMeta(store: ProjectStore, projectId: string, patch: Partial<ProjectMeta>): Promise<ProjectMeta> {
  return projectMetaFile(store, projectId).update((meta) => ProjectMeta.parse({ ...meta, ...patch }));
}
