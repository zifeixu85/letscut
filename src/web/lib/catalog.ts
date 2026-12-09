import { tOr } from "../../core/i18n/index.ts";
import { zh } from "../../core/i18n/zh/index.ts";

/** the kinds of built-in data the 「catalog」 table names by id (src/core/i18n/zh/catalog.ts) */
export type CatalogKind = "tpl" | "visual" | "clipsPlatform" | "remixPlatform" | "opening" | "cover" | "bundle" | "profile";

/** a built-in item's name and hint in the interface language; data the table does not know keeps its own words */
export function named<T extends { id: string; name: string; hint?: string }>(kind: CatalogKind, item: T): T {
  return { ...item, name: tOr(`catalog.${kind}.${item.id}.name`, item.name), ...(item.hint !== undefined ? { hint: tOr(`catalog.${kind}.${item.id}.hint`, item.hint) } : {}) };
}

/** a caption template group's name (the data names its groups in Chinese; the Chinese table says which key holds that name) */
export function templateGroup(category: string): string {
  const key = Object.entries(zh.catalog).find(([k, v]) => k.startsWith("tplCat.") && v === category)?.[0];
  return key ? tOr(`catalog.${key}`, category) : category;
}

/** a voiceover service's card in the interface language (the server sends it in Chinese) */
export function providerText<T extends { id: string; name: string; vendor?: string | null; blurb?: string | null; cloning?: string | null }>(p: T): T {
  const k = (f: string) => `voices.provider.${p.id}.${f}`;
  return {
    ...p,
    name: tOr(k("name"), p.name),
    ...(typeof p.vendor === "string" ? { vendor: tOr(k("vendor"), p.vendor) } : {}),
    ...(typeof p.blurb === "string" ? { blurb: tOr(k("blurb"), p.blurb) } : {}),
    ...(typeof p.cloning === "string" ? { cloning: tOr(k("cloning"), p.cloning) } : {}),
  };
}

/** a size preset (core/project.ts CANVAS_PRESETS) or an extra output size (core/visuals/formats.ts FORMATS) in the interface language */
export const presetText = <T extends { id: string; name: string; hint: string }>(p: T): T =>
  ({ ...p, name: tOr(`catalog.canvas.${p.id}.name`, p.name), hint: tOr(`catalog.canvas.${p.id}.hint`, p.hint) });
export const formatText = <T extends { id: string; name: string; platforms: string; hint: string }>(f: T): T =>
  ({ ...f, name: tOr(`catalog.format.${f.id}.name`, f.name), platforms: tOr(`catalog.format.${f.id}.platforms`, f.platforms), hint: tOr(`catalog.format.${f.id}.hint`, f.hint) });
