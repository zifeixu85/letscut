import type { Hono } from "hono";
import type { Services } from "../services.ts";
import { registerVisualRoutes } from "./routes.ts";
import "./tools.ts";

/**
 * Visual capabilities shared by the editor and the workbenches: size versions, shaped pictures and speaker
 * windows, template charts and cards, B-roll. Importing this module registers the agent tools.
 */
export function registerVisuals(app: Hono, services: Services): void {
  registerVisualRoutes(app, services);
}
