import type { Hono } from "hono";
import { readCanvas } from "../../core/canvas/model.ts";
import { generationModels } from "../generate/client.ts";
import type { Services } from "../services.ts";
import { windowOnly } from "../window-gate.ts";
import { registerAssetRoutes } from "./assets.ts";
import { assetsOf, CanvasGenAsk, isPaid, refsOf } from "./ask.ts";
import { recoverCanvas, startCanvasGeneration, stopGroup, type CanvasGenDeps } from "./generate.ts";
import { defineCanvasTasks } from "./tasks.ts";
import { backfillCanvas, hookAutoCanvas } from "./auto.ts";
import { registerThumbRoutes } from "./thumb.ts";
import { CanvasGenRefused, paidItem } from "./paid.ts";
import { quoteAsk } from "./quote.ts";
import "./tools.ts";
import { registerPasteRoutes } from "./paste.ts";
import { registerUseRoutes } from "./use.ts";

/**
 * 画布的接口（src/server/index.ts 里登记）：
 * - GET  /api/canvas/models          图片、视频能选的模型和默认
 * - POST /api/canvas/:pid/quote      生成栏上的价钱（免费）；代码视频、文本只花 token
 * - POST /api/canvas/:pid/generate   点了发送：花积分的只在 应用窗口里能点，价钱要和按钮上一样
 * - POST /api/canvas/:pid/stop/:gid  停下一组
 * - GET  /api/canvas/:pid/thumb/:aid.jpg  透明动画卡片的缩略图（中间一帧，垫棋盘格）
 * - POST /api/canvas/:pid/auto       打开画布时把项目里的东西按区域摆一次（老项目补齐，不占撤销步）
 * - POST /api/canvas/:pid/recover    打开画布时的兜底：还在转圈却没有任务在做的卡（重启后被打断的由运行器标）
 * - POST /api/canvas/:pid/use/…      放到时间线、换成第 N 镜、取这一帧当图（./use.ts）
 */
export function registerCanvasRoutes(app: Hono, services: Services, deps: CanvasGenDeps = {}): void {
  // the canvas's task kinds, before the runner reads back what a restart cut off (src/server/index.ts)
  defineCanvasTasks(services, deps);
  // what the project makes goes on the canvas, in the same undo step (canvas.md 第七节)
  hookAutoCanvas(services.store);
  registerAssetRoutes(app, services);
  registerUseRoutes(app, services);
  registerPasteRoutes(app, services);
  registerThumbRoutes(app, services);
  app.get("/api/canvas/models", async (c) => {
    try {
      const m = await generationModels();
      // the whole model (its options and prices), so the dropdown prices each model at the bar's options, as the dock does
      const shelf = (s: typeof m.image) => ({ enabled: s.enabled, default: s.default, models: s.models });
      return c.json({ canChoose: m.canChoose, image: shelf(m.image), video: shelf(m.video) });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 502);
    }
  });

  app.post("/api/canvas/:pid/quote", async (c) => {
    const q = await quoteAsk(services, c.req.param("pid"), CanvasGenAsk.parse(await c.req.json()));
    return "total" in q ? c.json(q) : c.json(q, 409);
  });

  app.post("/api/canvas/:pid/generate", async (c) => {
    const ask = CanvasGenAsk.parse(await c.req.json());
    if (isPaid(ask.kind)) {
      const refused = windowOnly(c);
      if (refused) return refused;
    }
    try {
      const r = await startCanvasGeneration(services, c.req.param("pid"), ask, deps);
      return c.json({ group: r.group, items: r.items });
    } catch (e) {
      if (e instanceof CanvasGenRefused) return c.json({ error: e.message, code: e.code, ...(e.total !== undefined ? { total: e.total } : {}) }, 409);
      throw e;
    }
  });

  // 打开画布时：按现在的规则摆一次（不占撤销步）；已经摆过就什么都不做
  app.post("/api/canvas/:pid/auto", async (c) => c.json({ laid: await backfillCanvas(services.store, c.req.param("pid")) }));
  app.post("/api/canvas/:pid/recover", async (c) => c.json({ groups: await recoverCanvas(services, c.req.param("pid")) }));
  app.post("/api/canvas/:pid/stop/:gid", (c) => c.json({ stopped: stopGroup(services, c.req.param("pid"), c.req.param("gid")) }));
}
