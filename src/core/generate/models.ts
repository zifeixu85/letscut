import { t } from "../i18n/index.ts";
import type { GenKind, GenParams, GenStage, MusicParams } from "./plan.ts";

/**
 * What we rely on about the platform's models, and the default choices settled on 2026-10-29: drafts on
 * 万相 3.0 480p, finals on the platform default (Seedance 2.5 720p), pictures on GPT Image 2.5 Flare 1K medium,
 * pictures with Chinese text on Seedream 5.0 Pro. This keeps a request valid for the model it names (allowed
 * seconds, resolutions, ratios, sound); which model to offer for an item is ./recommend.ts.
 */

/** A model parameter: the values it may take, or (music duration) a range. */
export interface ModelParam { name: string; values: unknown[]; default?: unknown; min?: number; max?: number }

/** One model as /api/generation/models lists it (from the platform's /v1/models). */
export interface ModelInfo {
  key: string;
  kind: GenKind;
  name: string;
  intro?: string;
  modes?: string[];
  params?: ModelParam[];
  creditsPerSecond?: Record<string, number>;
  creditsPerImage?: number;
  creditsPerTier?: Record<string, number>;
  /** music: one price per request, however many pieces it returns (接入协议 4.4e) */
  creditsPerCall?: number;
  /** music: pieces one request returns (Suno: 2) */
  outputsPerCall?: number;
  /** music: false when the duration asked for is only a guide (Suno often makes longer pieces) */
  exactDuration?: boolean;
  /** about how long one request takes, for the progress bar */
  typicalSeconds?: number;
  /** licence for commercial use: true, false (personal only), null (not confirmed yet: shown as 商用待确认) */
  commercial?: boolean | null;
  /** what to mind about the licence (「EvoLink 为 Suno 提供授权保障」) */
  licenseNote?: string;
}

/** Models that run outside China: a frame of the user's footage sent to them leaves the country. */
export const OVERSEAS = new Set(["veo-3.1-lite", "veo-3.1-fast"]);

export const DRAFT_VIDEO = { model: "wan3.0", resolution: "480p" };
export const FINAL_VIDEO = { model: "seedance-2.5", resolution: "720p" };
export const IMAGE_DEFAULT = { resolution: "1K", quality: "medium" };
export const TEXT_IMAGE = "seedream-5-pro";

export type Stage = GenStage;

const RATIOS: Record<string, number> = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:3": 4 / 3, "3:4": 3 / 4, "4:5": 4 / 5, "5:4": 5 / 4, "2:3": 2 / 3, "3:2": 3 / 2, "21:9": 21 / 9, "9:21": 9 / 21 };
const ratioOf = (s: string): number | null => {
  if (RATIOS[s]) return RATIOS[s]!;
  const m = /^(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)$/.exec(s);
  return m ? Number(m[1]) / Number(m[2]) : null;
};

/** The ratio name closest to a picture of this size (in log space, so 9:16 and 16:9 are equally far from 1:1). */
export function nearestRatio(width: number, height: number, choices: readonly string[] = ["16:9", "9:16", "1:1", "4:3", "3:4", "4:5", "21:9"]): string {
  const want = Math.log(width / height);
  let best = choices[0]!;
  let gap = Infinity;
  for (const c of choices) {
    const r = ratioOf(c);
    if (r === null) continue;
    const d = Math.abs(Math.log(r) - want);
    if (d < gap) { gap = d; best = c; }
  }
  return best;
}

const same = (a: unknown, b: unknown) => (typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * Make the parameters valid for the model: seconds snap up to an allowed length (Veo: 4 / 6 / 8, MiniMax H3 Max:
 * from 5), a resolution or ratio it does not have falls back to its default or the nearest ratio, sound is off
 * unless asked for (B-roll plays under the speech, and some models charge more for it). Notes say what changed.
 */
export function fitParams(model: ModelInfo | undefined, kind: GenKind, want: GenParams, canvas: { width: number; height: number }, stage: Stage = "draft"): { params: GenParams; notes: string[] } {
  const notes: string[] = [];
  const out: GenParams = {};
  const param = (name: string) => model?.params?.find((p) => p.name === name);
  const pick = (name: keyof GenParams, value: unknown, label: string) => {
    const p = param(name);
    if (value === undefined) return;
    if (!p) { if (!model?.params) (out as Record<string, unknown>)[name] = value; return; }
    const hit = p.values.find((v) => same(v, value));
    if (hit !== undefined) { (out as Record<string, unknown>)[name] = hit; return; }
    if (p.default !== undefined) {
      (out as Record<string, unknown>)[name] = p.default;
      notes.push(t("generate.fit.noValue", { what: label, value: String(value), fallback: String(p.default) }));
    }
  };
  if (kind === "video") {
    // resolution: asked for, else the stage's default when the model has it, else the model's own default
    const stageRes = stage === "draft" ? DRAFT_VIDEO.resolution : FINAL_VIDEO.resolution;
    const res = param("resolution");
    pick("resolution", want.resolution ?? (res?.values.some((v) => same(v, stageRes)) ? stageRes : res?.default), t("generate.fit.resolution"));
    // seconds: the smallest allowed length that is at least what was asked (or the longest there is)
    const seconds = want.duration ?? 5;
    const dur = param("duration");
    const allowed = (dur?.values ?? []).filter((v): v is number => typeof v === "number").sort((a, b) => a - b);
    if (allowed.length) {
      const fit = allowed.find((v) => v >= seconds) ?? allowed.at(-1)!;
      if (fit !== seconds) notes.push(t("generate.fit.duration", { allowed: allowed.length <= 4 ? allowed.join(" / ") : `${allowed[0]}–${allowed.at(-1)}`, fit }));
      out.duration = fit;
    } else out.duration = seconds;
    // ratio: asked for, else the canvas; the nearest one the model has
    const ar = param("aspect_ratio");
    const ratios = (ar?.values ?? []).filter((v): v is string => typeof v === "string" && v !== "adaptive");
    const wanted = want.aspect_ratio ?? nearestRatio(canvas.width, canvas.height);
    if (!ar) out.aspect_ratio = model?.params ? undefined : wanted;
    else if (ar.values.some((v) => same(v, wanted))) out.aspect_ratio = wanted;
    else if (ratios.length) {
      const r = ratioOf(wanted);
      const near = r === null ? ratios[0]! : nearestRatio(r, 1, ratios);
      notes.push(t("generate.fit.ratio", { wanted, near }));
      out.aspect_ratio = near;
    }
    // sound: off unless asked for; models without a sound switch make silent video
    if (param("audio")) out.audio = want.audio ?? false;
    else if (!model?.params && want.audio !== undefined) out.audio = want.audio;
    else if (want.audio) notes.push(t("generate.model.noSound"));
  } else {
    out.size = want.size ?? nearestRatio(canvas.width, canvas.height, ["16:9", "9:16", "1:1", "4:3", "3:4", "4:5", "3:2", "2:3", "21:9"]);
    pick("resolution", want.resolution ?? (param("resolution")?.values.some((v) => same(v, IMAGE_DEFAULT.resolution)) ? IMAGE_DEFAULT.resolution : undefined), t("generate.fit.resolution"));
    pick("quality", want.quality ?? (param("quality")?.values.some((v) => same(v, IMAGE_DEFAULT.quality)) ? IMAGE_DEFAULT.quality : undefined), t("generate.fit.quality"));
  }
  for (const k of Object.keys(out) as Array<keyof GenParams>) if (out[k] === undefined) delete out[k];
  return { params: out, notes };
}

/** Short Chinese description of the parameters, for the card and the AI's report: 「5 秒 · 480p · 9:16 · 无声」, 「95 秒 · 纯音乐 · 72 BPM」. */
export function describeParams(kind: GenKind, p: GenParams, music?: MusicParams): string {
  if (kind === "music") return [music?.duration && t("generate.seconds", { n: String(music.duration) }), music?.lyrics?.trim() ? t("generate.music.sung") : t("generate.music.instrumental"), music?.bpm && `${music.bpm} BPM`, music?.key].filter(Boolean).join(" · ");
  if (kind === "image") return [p.resolution, p.quality && t("generate.params.quality", { q: p.quality }), p.size].filter(Boolean).join(" · ");
  return [p.duration && t("generate.seconds", { n: String(p.duration) }), p.resolution, p.aspect_ratio, p.audio === undefined ? undefined : p.audio ? t("generate.params.sound") : t("generate.params.silent")].filter(Boolean).join(" · ");
}
