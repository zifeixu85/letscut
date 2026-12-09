import { basename, dirname } from "node:path";
import type { Asset, AssetVisual, Project } from "../../core/model.ts";
import type { Size } from "../../core/visuals/layout.ts";
import { buildVisualHtml, parseVisualParams, templateInfo, visualLabel } from "../../core/visuals/templates.ts";
import { renderGraphicCached } from "../graphics.ts";

/**
 * Render a parameterised graphic for a canvas and wrap it as a project asset (it keeps its spec). The id comes
 * from the content (the render cache key), so the same graphic is the same asset however often it is added.
 */
export async function visualAsset(v: AssetVisual, size: Size, fps: number, seconds: number): Promise<Asset> {
  const params = parseVisualParams(v.template, v.params);
  const spec: AssetVisual = { template: v.template, params, style: v.style };
  const html = buildVisualHtml(spec, size, seconds);
  const rate = Math.min(30, fps);
  // the spec is part of the key: two specs that look alike in this size may differ in another (a speaker window)
  const out = await renderGraphicCached(html, size.width, size.height, rate, seconds, JSON.stringify(spec));
  const name = visualLabel(spec).slice(0, 40);
  return {
    id: `ast_vis_${basename(dirname(out.webm)).replace(/^h_/, "")}`, kind: "video", name: `${name}.webm`, path: out.webm, altPath: out.mov, html, visual: spec,
    duration: Math.round(seconds * 1e6), width: size.width, height: size.height, fps: rate, hasAudio: false, role: "graphic",
    tags: ["AI 动态图形", templateInfo(v.template)?.name ?? v.template],
  };
}

/**
 * Before exporting a size version: parameterised graphics were rebuilt for its size (new HTML, see
 * projectForFormat); render those (cached by content) and point the assets at the files.
 */
export async function renderVariantGraphics(p: Project, onProgress?: (done: number, total: number) => void): Promise<Project> {
  const used = new Set(p.tracks.filter((t) => !t.hidden).flatMap((t) => t.clips.map((c) => c.assetId)));
  const { width, height } = p.settings;
  const todo = p.assets.filter((a) => a.visual && a.html && used.has(a.id));
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  let done = 0;
  for (const a of todo) {
    const out = await renderGraphicCached(a.html!, width, height, Math.min(30, a.fps ?? p.settings.fps), a.duration / 1e6);
    assets.set(a.id, { ...a, path: out.webm, altPath: out.mov, width, height });
    onProgress?.(++done, todo.length);
  }
  return todo.length ? { ...p, assets: p.assets.map((a) => assets.get(a.id)!) } : p;
}
