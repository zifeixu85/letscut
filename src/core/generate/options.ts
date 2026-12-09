import { t } from "../i18n/index.ts";
import type { ModelInfo } from "./models.ts";
import type { GenKind, GenParams } from "./plan.ts";

/**
 * The standard choices for one item: clarity, seconds, ratio,
 * sound — the usual values every time, the ones the chosen model does not have struck out, its own extras added, so
 * switching models changes only what really differs. Rows whose choices changed with the last switch are marked.
 */

export type OptionKey = "resolution" | "duration" | "aspect_ratio" | "audio" | "quality" | "size";
export type OptionValue = string | number | boolean;
export interface OptionChoice { value: OptionValue; label: string; off?: boolean; extra?: string }
export interface OptionRow {
  key: OptionKey;
  label: string;
  choices: OptionChoice[];
  current?: OptionValue;
  /** its choices are not those of the model before the switch */
  changed?: boolean;
  /** nothing to choose: 「这个模型不能带声音」 */
  text?: string;
}

const STD_RESOLUTION = ["480p", "720p", "1080p"];
const STD_SECONDS = [3, 5, 8, 10, 15];
const STD_RATIOS = ["9:16", "16:9", "1:1"];
const STD_SIZES = ["9:16", "16:9", "1:1", "3:4", "4:3"];
/** a quality's name in the interface's words (looked up when the rows are made: this module also runs on the server) */
const QUALITY = ["low", "medium", "high", "xhigh", "max"] as const;
const qualityName = (v: string): string => ((QUALITY as readonly string[]).includes(v) ? t(`generate.quality.${v as (typeof QUALITY)[number]}`) : v);

const values = (m: ModelInfo | undefined, name: string) => m?.params?.find((p) => p.name === name)?.values ?? [];
const has = (m: ModelInfo | undefined, name: string) => Boolean(m?.params?.some((p) => p.name === name));
/** 480p < 768p < 1080p < 1K < 1.5K < 2K */
const pixels = (r: string) => (/k$/i.test(r) ? parseFloat(r) * 1000 : parseFloat(r)) || 0;
const union = <T>(a: readonly T[], b: readonly T[]) => [...new Set([...a, ...b])];

function rowsFor(kind: GenKind, m: ModelInfo | undefined, p: GenParams): OptionRow[] {
  if (kind === "music") return [];
  if (kind === "image") {
    const res = values(m, "resolution").filter((v): v is string => typeof v === "string").sort((a, b) => pixels(a) - pixels(b));
    const qualities = values(m, "quality").filter((v): v is string => typeof v === "string");
    const sizes = union(STD_SIZES, p.size ? [p.size] : []);
    return [
      ...(res.length ? [{ key: "resolution" as const, label: t("generate.option.resolution"), choices: res.map((v) => ({ value: v, label: v })), current: p.resolution }] : []),
      ...(qualities.length ? [{ key: "quality" as const, label: t("generate.option.quality"), choices: qualities.map((v) => ({ value: v, label: qualityName(v) })), current: p.quality }] : []),
      { key: "size", label: t("generate.option.ratio"), choices: sizes.map((v) => ({ value: v, label: v })), current: p.size },
    ];
  }
  const rows: OptionRow[] = [];
  const res = values(m, "resolution").filter((v): v is string => typeof v === "string");
  if (res.length || !m?.params) {
    const shown = union(STD_RESOLUTION, res).sort((a, b) => pixels(a) - pixels(b));
    rows.push({ key: "resolution", label: t("generate.option.resolution"), choices: shown.map((v) => ({ value: v, label: v, ...(res.length && !res.includes(v) ? { off: true } : {}) })), current: p.resolution });
  }
  // a model with a few lengths shows exactly those; one with a range shows the usual lengths it can make
  const allowed = values(m, "duration").filter((v): v is number => typeof v === "number").sort((a, b) => a - b);
  const seconds = allowed.length && allowed.length <= 6 ? allowed : union(STD_SECONDS, p.duration ? [p.duration] : []).sort((a, b) => a - b);
  rows.push({ key: "duration", label: t("generate.field.duration"), choices: seconds.map((v) => ({ value: v, label: t("generate.seconds", { n: String(v) }), ...(allowed.length && !allowed.includes(v) ? { off: true } : {}) })), current: p.duration });
  const ratios = values(m, "aspect_ratio").filter((v): v is string => typeof v === "string" && v !== "adaptive");
  rows.push({ key: "aspect_ratio", label: t("generate.option.ratio"), choices: union(STD_RATIOS, p.aspect_ratio ? [p.aspect_ratio] : []).map((v) => ({ value: v, label: v, ...(ratios.length && !ratios.includes(v) ? { off: true } : {}) })), current: p.aspect_ratio });
  if (has(m, "audio") || !m?.params) {
    // a model that charges for sound says by how much (per second, at this clarity)
    const table = m?.creditsPerSecond ?? {};
    const res0 = String(p.resolution ?? "");
    const more = table[`${res0}·true`] !== undefined && table[`${res0}·false`] !== undefined ? Math.round((table[`${res0}·true`]! - table[`${res0}·false`]!) * 100) / 100 : 0;
    rows.push({ key: "audio", label: t("generate.option.sound"), choices: [{ value: false, label: t("generate.params.silent") }, { value: true, label: t("generate.params.sound"), ...(more > 0 ? { extra: t("generate.option.extraPerSecond", { n: more }) } : {}) }], current: Boolean(p.audio) });
  } else {
    rows.push({ key: "audio", label: t("generate.option.sound"), choices: [], text: t("generate.model.noSound") });
  }
  return rows;
}

const signature = (r: OptionRow | undefined) => (r ? `${r.text ?? ""}|${r.choices.map((c) => `${String(c.value)}${c.off ? "-" : ""}`).join(",")}` : "");

/** The rows for an item on model `m`; with `before` (the model it was switched from), the rows that changed are marked. */
export function optionRows(kind: GenKind, m: ModelInfo | undefined, p: GenParams, before?: ModelInfo): OptionRow[] {
  const rows = rowsFor(kind, m, p);
  if (!before || before.key === m?.key) return rows;
  const old = new Map(rowsFor(kind, before, p).map((r) => [r.key, r]));
  return rows.map((r) => (signature(r) !== signature(old.get(r.key)) ? { ...r, changed: true } : r));
}
