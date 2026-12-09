// 生成的文件，别手改：`pnpm modules`（scripts/workbench-modules.mjs）按 src/workbenches/*/manifest.ts 和 AICUT_WORKBENCHES 重新生成。
import type { Hono } from "hono";
import type { Services } from "./services.ts";

/** each installed module's server part: its routes, AI tools and recovery, registered at startup */
export const MODULE_SERVERS: ReadonlyArray<{ id: string; register: (app: Hono, services: Services) => void }> = [];
