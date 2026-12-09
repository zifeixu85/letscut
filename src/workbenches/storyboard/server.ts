import type { Hono } from "hono";
import type { Services } from "../../server/services.ts";
import { defineStoryboardTasks } from "./flow.ts";
import { registerRoutes } from "./routes.ts";
import { boards } from "../../server/storyboard/store.ts";
import "./tools.ts";

/**
 * 分镜台：从一个想法到完整视频（脚本 → 分镜说明 → 分镜图 / 样张 → 每镜成片 → 合成）。
 * 归分镜台会话；路由按项目走 /api/projects/:pid/storyboard/…，分镜存在项目里（project.storyboard）。
 * AI 工具（storyboard_*）在 tools.ts，导入时注册。后台任务（写稿、示意图、成片、单镜动画）在共享的运行器上，这里定义，
 * 启动时运行器按各自的说法处理上次没做完的（tasks.ts）。
 */
export function register(app: Hono, services: Services): void {
  boards().bind(services.store);
  defineStoryboardTasks(services);
  registerRoutes(app, services);
}
