import { PRODUCT } from "../core/product.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { WORKBENCHES, type WorkbenchId } from "../workbenches/registry.ts";
// 分镜 is part of the editor
import { register as storyboard } from "../workbenches/storyboard/server.ts";
import { BASE_URL, DATA_ROOT } from "./config.ts";
import type { Services } from "./services.ts";
import { editorUrl, registerTool } from "./tools.ts";
import { MODULE_SERVERS } from "./workbench-modules.ts";

/** Each workbench keeps its own records here; projects it creates go in the shared project store. */
export function workbenchDir(id: string): string {
  const dir = join(DATA_ROOT, "workbenches", id);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Every installed module's server part, in the order the workbenches are listed, then the editor's 分镜. */
export function registerWorkbenches(app: Hono, services: Services): void {
  const order = (id: string) => WORKBENCHES.findIndex((w) => w.id === id);
  for (const m of [...MODULE_SERVERS].sort((a, b) => order(a.id) - order(b.id))) m.register(app, services);
  storyboard(app, services);
}

/** Absolute address of a workbench page for a host conversation's browser panel (no built-in chat there). */
export function workbenchUrl(id: WorkbenchId, params: Record<string, string | undefined> = {}): string {
  const q = new URLSearchParams({ wb: id });
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  q.set("surface", "host");
  return `${BASE_URL}/?${q}`;
}

/** What hosts (Codex) need to open a page in their in-app browser. */
export const browserHandoff = (url: string) => ({ required: true, url, preferredMode: "codex-internal-browser" as const });

const OPENABLE = WORKBENCHES.map((w) => w.id) as [string, ...string[]];

registerTool({
  name: "open_workbench",
  title: "打开工作台",
  description: `Get the address of one of ${PRODUCT.name}'s workbenches to show beside the conversation (in Codex: open browserHandoff.url in the in-app browser panel). ${WORKBENCHES.map((w) => `${w.id} = ${w.name}（${w.tagline}：${w.description}）${w.ai ? `, ${w.ai}` : ""}`).join("; ")}.`,
  input: z.object({ workbench: z.enum(OPENABLE), projectId: z.string().optional(), sessionId: z.string().optional() }),
  handler: async (ctx, i) => {
    const w = WORKBENCHES.find((x) => x.id === i.workbench)!;
    if (w.id !== "editor" && w.open === "project" && !i.projectId) throw new Error(`${w.name}要指定项目：传 projectId（list_projects 可以查）`);
    const url = w.id === "editor" ? editorUrl(i.projectId, ctx.surface ?? "host")
      : w.open === "project" ? workbenchUrl(w.id, { pid: i.projectId, step: "1" })
      : workbenchUrl(w.id, { s: i.sessionId });
    return { workbench: w.name, url, browserHandoff: browserHandoff(url), hint: "Open browserHandoff.url in the in-app browser panel; the page updates live while you work with the tools." };
  },
});
