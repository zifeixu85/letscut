import { dirname } from "node:path";
import { keepForProject, mediaPath } from "./base/project-media.ts";
import { cacheReferences } from "./cache-refs.ts";
import { CACHE_DIR } from "./config.ts";
import type { ProjectStore } from "./store.ts";

/**
 * Move what projects use out of the cache (server-base.md 10.5): every file a project (or one of its
 * undo snapshots) points to in the cache folder is kept in the project's own folder (base/project-media.ts; a hard link
 * on the same disk), and the project and every snapshot are pointed at it (ProjectStore.replacePaths, no undo step).
 * Files that are already gone are left as they are and listed. Safe to run again: what was moved is not found again.
 * The server runs it in the background at every start (index.ts); scripts/cache-migrate-check.ts runs it on a copy.
 */

export interface MigrationReport {
  /** projects that pointed into the cache */
  projects: number;
  moved: Array<{ projectId: string; from: string; to: string }>;
  /**
   * pointed to, but not there. A main file that is gone is left as it is. An `altPath` (the ProRes copy for 剪映, made
   * only when exporting there) that was never made is pointed into the project folder (`to`): made later, it lands there
   */
  missing: Array<{ projectId: string; path: string; at: string; to?: string }>;
  failed: Array<{ projectId: string; path?: string; error: string }>;
  /** still pointing into the cache at a file that is there, after the move (should be 0) */
  remaining: number;
}

export async function migrateCacheRefs(store: ProjectStore, cacheDir = CACHE_DIR): Promise<MigrationReport> {
  const projectsDir = dirname(store.projectDir("prj_x"));
  const refs = await cacheReferences(projectsDir, cacheDir);
  const report: MigrationReport = { projects: new Set(refs.map((r) => r.projectId)).size, moved: [], missing: [], failed: [], remaining: 0 };
  const byProject = new Map<string, typeof refs>();
  for (const r of refs) byProject.set(r.projectId, [...(byProject.get(r.projectId) ?? []), r]);
  for (const [projectId, list] of byProject) {
    const moved = new Map<string, string>();
    for (const r of list) {
      if (!r.exists) {
        const to = r.at.endsWith(".altPath") ? mediaPath(r.path, store.projectDir(projectId), r.folder, cacheDir) : undefined;
        if (to) moved.set(r.path, to);
        report.missing.push({ projectId, path: r.path, at: r.at, ...(to ? { to } : {}) });
        continue;
      }
      try {
        const to = await keepForProject(r.path, store.projectDir(projectId), r.folder, cacheDir);
        moved.set(r.path, to);
      } catch (e) {
        report.failed.push({ projectId, path: r.path, error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (!moved.size) continue;
    try {
      await store.replacePaths(projectId, moved);
      // files that were there and are now in the project (a never-made copy only changed where it will be made)
      for (const [from, to] of moved) if (!report.missing.some((m) => m.path === from && m.projectId === projectId)) report.moved.push({ projectId, from, to });
    } catch (e) {
      // the copies stay in the project folder (harmless); the project still points into the cache, and is tried next time
      report.failed.push({ projectId, error: e instanceof Error ? e.message : String(e) });
    }
  }
  report.remaining = (await cacheReferences(projectsDir, cacheDir)).filter((r) => r.exists).length;
  return report;
}
