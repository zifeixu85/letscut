/**
 * 主题色：工作台可以各用各的颜色，但要统一可配置，设置里给每个工作台选，或者全部统一。
 *
 * 颜色只从这里来：五个预设，每个工作台一个默认（注册表 src/workbenches/registry.ts 的 `color`），设置里可以
 * 「各用各的」（每个还能单独换）或「全部统一」。页面上用 `data-accent="<预设>"` 标在根节点或工作台外框上，
 * 具体的颜色值在 tokens.css 里（实心色压到白字过 4.5:1，暗色下当字和细线用的亮一档）。
 * 预设避开了 AI 紫和成功、警告、危险的色相。
 */

export const ACCENT_IDS = ["tangerine", "cobalt", "teal", "olive", "rose"] as const;
export type AccentId = (typeof ACCENT_IDS)[number];

/** the presets in order; their names are in the 「look」 table (look.color.<id>) */
export const ACCENTS: ReadonlyArray<{ id: AccentId }> = [
  { id: "tangerine" },
  { id: "cobalt" },
  { id: "teal" },
  { id: "olive" },
  { id: "rose" },
];

export const isAccentId = (v: unknown): v is AccentId => typeof v === "string" && (ACCENT_IDS as readonly string[]).includes(v);

/** what the user picked in 设置 › 外观 (stored as `settings.accent`) */
export interface AccentPref {
  /** each = every workbench its own colour; one = all the same */
  mode: "each" | "one";
  /** the colour when mode is one */
  color: AccentId;
  /** a workbench's own pick when mode is each (unset = its default) */
  per: Partial<Record<string, AccentId>>;
}

export const DEFAULT_PREF: AccentPref = { mode: "each", color: "tangerine", per: {} };

/** read the setting as stored; anything unknown falls back to the defaults (older files have none) */
export function readAccentPref(raw: unknown): AccentPref {
  const r = (raw && typeof raw === "object" ? raw : {}) as { mode?: unknown; color?: unknown; per?: unknown };
  const per: Partial<Record<string, AccentId>> = {};
  if (r.per && typeof r.per === "object") {
    for (const [k, v] of Object.entries(r.per as Record<string, unknown>)) if (isAccentId(v)) per[k] = v;
  }
  return { mode: r.mode === "one" ? "one" : "each", color: isAccentId(r.color) ? r.color : DEFAULT_PREF.color, per };
}

/** the colour a workbench shows with this setting; `fallback` is its default from the registry */
export function accentFor(workbench: string, fallback: AccentId, pref: AccentPref): AccentId {
  if (pref.mode === "one") return pref.color;
  return pref.per[workbench] ?? fallback;
}

/** the editor and home page wear the editor's colour */
export const APP_WORKBENCH = "editor";

let current: AccentPref = DEFAULT_PREF;
const listeners = new Set<(p: AccentPref) => void>();

export const accentPref = (): AccentPref => current;

/** apply a setting: the page root takes the editor's colour; workbench frames read it through useAccentPref */
export function applyAccent(pref: AccentPref, editorDefault: AccentId = "tangerine"): void {
  current = pref;
  if (typeof document !== "undefined") document.documentElement.dataset.accent = accentFor(APP_WORKBENCH, editorDefault, pref);
  for (const l of listeners) l(pref);
}

export function onAccentChange(fn: (p: AccentPref) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
