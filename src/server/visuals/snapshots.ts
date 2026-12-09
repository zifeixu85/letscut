import { nanoid } from "nanoid";
import type { Hono } from "hono";
import type { Project } from "../../core/model.ts";
import { refuse } from "../base/http-errors.ts";

/**
 * In-memory project snapshots for export renderers. A size version or a sample is a derived project that is
 * never stored; the offscreen caption page asks for `/api/projects/<id>` and the renderer redirects that one
 * request to the snapshot, so captions are drawn for exactly the project being exported.
 */

const TTL = 2 * 60 * 60_000;
const snapshots = new Map<string, { project: Project; at: number }>();
let routeReady = false;

export function putSnapshot(project: Project): string {
  const now = Date.now();
  for (const [k, v] of snapshots) if (now - v.at > TTL) snapshots.delete(k);
  const token = nanoid(12);
  snapshots.set(token, { project, at: now });
  return token;
}

export function dropSnapshot(token: string): void {
  snapshots.delete(token);
}

/** True once the snapshot route is served (the main server); the renderer only redirects then. */
export const snapshotsServed = () => routeReady;

export function registerSnapshotRoute(app: Hono): void {
  app.get("/api/visuals/snapshot/:token", (c) => {
    const hit = snapshots.get(c.req.param("token"));
    return hit ? c.json(hit.project) : refuse(c, "errors.visualsSnapshotGone", 404);
  });
  routeReady = true;
}
