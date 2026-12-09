import { TEMPLATES, type TemplateInfo } from "../visuals/templates.ts";
import { THEMES } from "../visuals/themes.ts";
import { FIELDNOTES_TEMPLATES } from "./templates.ts";
import { COMPOSITION_TEMPLATE_INFO } from "../composition/template.ts";
import { FIELDNOTES_THEME } from "./theme.ts";

/**
 * Put the 「现场手记」 templates, the code composition and the theme into the shared registries (core/visuals/templates.ts, themes.ts), so
 * size versions and other code that rebuilds graphics from `{ template, params, style }` know them, and the
 * shared charts / cards can be drawn in this look. Idempotent; once the registries import these lists
 * themselves it adds nothing.
 */
export function registerFieldnotesTemplates(): void {
  for (const t of [...FIELDNOTES_TEMPLATES, COMPOSITION_TEMPLATE_INFO]) {
    // the registry types groups as chart | card; scenes and layers never show in its insert menu
    if (!TEMPLATES.some((x) => x.id === t.id)) TEMPLATES.push(t as unknown as TemplateInfo);
  }
  if (!THEMES.some((x) => x.id === FIELDNOTES_THEME.id)) THEMES.push(FIELDNOTES_THEME);
}
