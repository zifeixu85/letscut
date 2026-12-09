import { PRODUCT } from "../core/product.ts";
import { createHash, randomUUID } from "node:crypto";
import { diskSize, moveToTrash } from "../server/files.ts";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { inside } from "../server/base/paths.ts";
import { run } from "../server/process.ts";
import { fontName, langName, secondLineScale, templateById, type CaptionBox } from "../core/captions.ts";
import { CANNOT_READ, codecAvailable, codecKind, encryptDraftJson, readDraftJson } from "./codec.ts";
import { Mask, TextStyle, clipEnd, projectDuration, type Asset, type Clip, type Project, type Track } from "../core/model.ts";
import { OVERLAY_WIDTH, clipGeometry } from "../core/visuals/layout.ts";
import { BACKDROP_DIM_DEFAULT, backdropDim, dimLabel } from "../core/visuals/backdrop.ts";
import { duckLevel, trackVolume } from "../core/speech-spans.ts";
import { trackAudioFades } from "../core/seams.ts";
import { bakeShapes } from "../server/visuals/bake.ts";
import { ensureAltFiles } from "../server/graphics.ts";
import { bakeProgressBar } from "../server/progressbar/bake.ts";
import { bakeCovers } from "./covers.ts";
import { BAR_TRACK } from "../core/progressbar/model.ts";
import { draftTransitions, transitionNotes } from "../server/transitions/jianying.ts";
import { writeAtomic } from "../server/base/json-file.ts";

/**
 * 剪映 (JianyingPro / VideoFusion, macOS 11.x) draft writer and reader.
 *
 * Drafts are written as plaintext JSON. Jianying's loader checks whether a file looks encrypted
 * (base64 first byte) and otherwise parses it as JSON, then re-encrypts on its next save.
 * Fields follow what Jianying itself writes; omitted fields fall back to its defaults.
 */

export const SIDE_CAR = "aicut-project.json";
const JY_FONTS = "/Applications/VideoFusion-macOS.app/Contents/Resources/Font/SystemFont";
const FONT_PATH = `${JY_FONTS}/zh-hans.ttf`;

/**
 * 剪映's own font for a line of text, by its writing system (双语成片). Fonts 剪映 ships open wherever 剪映
 * is installed, a draft shared through a 云小组 too; for Chinese and Latin they are the very designs we use (思源黑体 is
 * Source Han Sans, and Noto Sans). Whether 剪映 also opens a font file of ours by its path is not verified.
 * Measured on 剪映's files: zh-hans (思源黑体 CN) also has Latin, Vietnamese, Cyrillic, Greek and kana; ko (본고딕) adds
 * Hangul; NotoSans has Latin, Vietnamese, Cyrillic, Greek and Devanagari but no Chinese.
 */
const SCRIPT_FONTS: Array<[RegExp, string, string]> = [
  [/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/u, "ko.ttf", "思源黑体 KR"],
  [/[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/u, "zh-hans.ttf", "思源黑体"],
  [/[\u0E00-\u0E7F]/u, "NotoSansThai-Regular.ttf", "Noto Sans Thai"],
  [/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/u, "NotoSansArabic-Regular.ttf", "Noto Sans Arabic"],
  [/[\u0590-\u05FF]/u, "NotoSansHebrew-Regular.ttf", "Noto Sans Hebrew"],
  [/[\u0980-\u09FF]/u, "NotoSansBengali-Regular.ttf", "Noto Sans Bengali"],
  [/[\u1780-\u17FF]/u, "NotoSansKhmer-Regular.ttf", "Noto Sans Khmer"],
  [/[\u1000-\u109F]/u, "NotoSansMyanmar-Regular.ttf", "Noto Sans Myanmar"],
  [/[A-Za-z\u00C0-\u024F\u1E00-\u1EFF\u0370-\u03FF\u0400-\u04FF\u0900-\u097F]/u, "NotoSans-Regular.ttf", "Noto Sans"],
];

export function jyFontFor(text: string, exists: (path: string) => boolean = existsSync): { path: string; name: string } {
  const hit = SCRIPT_FONTS.find(([re]) => re.test(text));
  const path = hit ? `${JY_FONTS}/${hit[1]}` : FONT_PATH;
  return hit && exists(path) ? { path, name: hit[2] } : { path: FONT_PATH, name: "思源黑体" };
}
const UID = () => randomUUID().toUpperCase();
/**
 * 剪映 text size unit in canvas pixels on a 1920-wide canvas (one em: CJK glyphs are one em apart). Measured on a 剪映
 * screenshot of a 720×1280 draft: two texts at size × scale 22.5 and 11.5 stood 4.17 px per unit apart, i.e. 11.1 at
 * 1920 wide (2026-11-08; it was 13, eyeballed, which drew imported text about 17 % too big).
 */
const JY_PX_PER_SIZE = 11.1;

/**
 * 剪映 sizes text against the canvas width (calibrated on 1920 wide), our captions against the short side.
 * Our size divided by JY_PX_PER_SIZE is times this: 1 for 16:9, about 1.78 for 9:16, 1:1, 4:5 and 3:4.
 */
export const jyTextFactor = (width: number, height: number): number => (1920 / width) * (Math.min(width, height) / 1080);

export interface DraftInfo {
  name: string;
  folder: string;
  id: string;
  modified: number;
  duration: number;
  cover?: string;
  /** "plain" can be read back; "encrypted" drafts are locked by the 剪映 runtime key */
  format: "plain" | "encrypted" | "missing";
  /** can be imported now (plaintext, our sidecar, or decryptable with the local codec) */
  readable: boolean;
  /** why it cannot be (jianying/codec.ts: the sentence this build says about an encrypted draft) */
  unreadable?: string;
  sizeBytes: number;
  /** The project this draft was exported from */
  projectId?: string;
  fromAicut: boolean;
  /** opened from a 剪映 云小组: kept in a hidden .cloud_cache_<n>/ folder that 剪映 may clear */
  cloud: boolean;
}

interface Extra { id: string; type: string; [k: string]: unknown }

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "").padEnd(6, "0");
  return [0, 2, 4].map((i) => Math.round((parseInt(h.slice(i, i + 2), 16) / 255) * 1000) / 1000) as [number, number, number];
}

function rgbToHex(rgb?: number[]): string {
  if (!rgb || rgb.length < 3) return "#FFFFFF";
  return `#${rgb.slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

/** Split text into plain / keyword runs (ranges in code points, as 剪映 counts them). */
function styleRuns(text: string, keywords: string[] = []): Array<{ from: number; to: number; keyword: boolean }> {
  const chars = [...text];
  const mask = new Array<boolean>(chars.length).fill(false);
  for (const k of keywords) {
    const kc = [...k];
    for (let i = 0; i + kc.length <= chars.length; i++) {
      if (kc.every((ch, j) => chars[i + j] === ch)) for (let j = 0; j < kc.length; j++) mask[i + j] = true;
    }
  }
  const runs: Array<{ from: number; to: number; keyword: boolean }> = [];
  chars.forEach((_, i) => {
    const last = runs[runs.length - 1];
    if (last && last.keyword === mask[i]) last.to = i + 1;
    else runs.push({ from: i, to: i + 1, keyword: mask[i]! });
  });
  return runs.length ? runs : [{ from: 0, to: 0, keyword: false }];
}

/**
 * A caption box (bar / pill / note / news / bubble templates) as 剪映's own text background: shape from the
 * template, centred. 剪映 only draws text effects whose bit is set in the material's check_flag (7 base,
 * +8 stroke, +16 background), the way texts made in 剪映 itself carry them.
 */
const DEFAULT_BOX: CaptionBox = { radius: 0.24, padX: 0.5, padY: 0.2 };

function textBackground(color: string | null, box: CaptionBox | undefined): Record<string, unknown> {
  if (!color) return {};
  const b = box ?? DEFAULT_BOX;
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)) * 100) / 100;
  // 剪映's radius 1 is a full pill: half the box height (1 em of text plus the padding above and below)
  const half = (1 + 2 * b.padY) / 2;
  return {
    background_style: 1, background_color: color, background_alpha: b.opacity ?? 1,
    background_round_radius: clamp(b.radius / half, 0, 1),
    // 0.14 is 剪映's default padding; the templates' padding scales it
    background_width: clamp((0.14 * b.padX) / 0.5, 0.05, 0.5), background_height: clamp((0.14 * b.padY) / 0.22, 0.05, 0.5),
    background_horizontal_offset: 0, background_vertical_offset: 0,
  };
}

export const textCheckFlag = (stroke: boolean, background: boolean): number => 7 | (stroke ? 8 : 0) | (background ? 16 : 0);

/**
 * One 剪映 subtitle track per displayed caption language (bilingual = two editable tracks):
 * the first line sits above, the second line below at the caption position.
 */
function expandCaptionLines(p: Project, tracks: Track[]): Track[] {
  const lines = p.settings.captionLines.length ? p.settings.captionLines : ["src"];
  const cap = p.settings.captionStyle;
  const second = secondLineScale(p.settings);
  return tracks.flatMap((t) => {
    if (t.kind !== "caption") return [t];
    return lines.map((lang, i) => ({
      ...t,
      id: `${t.id}_${lang}`,
      name: lang === "src" ? t.name : `字幕·${langName(lang)}`,
      clips: t.clips.flatMap((c) => {
        const text = lang === "src" ? c.text : c.translations?.[lang];
        if (!text) return [];
        const y = lines.length > 1 ? (i === 0 ? cap.y - (cap.size * second * 1.3) / 1080 : cap.y) : cap.y;
        return [{ ...c, text, keywords: lang === "src" ? c.keywords : undefined, style: { ...c.style, y, ...(i > 0 ? { size: Math.round(cap.size * second) } : {}) } }];
      }),
    }));
  });
}

/** Same design under another name: our 思源黑体 and Noto Sans are the fonts 剪映 ships. */
const sameDesign = (font: string, jy: string): boolean =>
  jy === "思源黑体" || jy === "思源黑体 KR" ? /^(Noto Sans (SC|TC|JP|KR|CJK)|Source Han Sans|思源黑体)/i.test(font) : font.replace(/ Variable$/, "") === jy;

/** What the 剪映 draft writes in another font than the one chosen here (for the export notes; same designs are not listed). */
export function draftFontNotes(p: Project): string[] {
  const cap = p.settings.captionStyle;
  const swaps = new Map<string, Set<string>>();
  for (const t of expandCaptionLines(p, p.tracks.filter((x) => (x.kind === "caption" || x.kind === "text") && !x.hidden))) {
    for (const c of t.clips) {
      if (!c.text) continue;
      const chosen = TextStyle.parse({ ...cap, ...(t.kind === "text" ? { size: 96, y: 0.45 } : {}), ...c.style }).font;
      const jy = jyFontFor(c.text).name;
      if (sameDesign(chosen, jy)) continue;
      swaps.set(chosen, (swaps.get(chosen) ?? new Set()).add(jy));
    }
  }
  if (!swaps.size) return [];
  // our default family is 思源黑体 whatever the version of its name
  const shown = (f: string) => (/^Noto Sans SC/.test(f) ? "思源黑体" : fontName(f));
  return [`剪映草稿里的文字用剪映自带的字体：${[...swaps].map(([from, to]) => `「${shown(from)}」换成 ${[...to].join("、")}`).join("；")}。需要时在剪映里换字体。`];
}

/**
 * How strongly 剪映 blurs a blurred backdrop ("背景填充 · 模糊"), as written into `canvas_blur.blur`. 剪映 has four levels,
 * 0.0625 / 0.375 / 0.75 / 1.0 (pyJianYingDraft, add_background_filling; its default is the first), and blurs the
 * picture itself with a Gaussian of σ = 1000 × the value, in pixels, without darkening it (compared by eye against
 * drafts it rendered). Our export
 * blurs by σ ≈ 60 output pixels (server/render.ts: 1/12 size, σ 5; measured in tests/jianying-blur.test.ts), so the
 * first level (σ ≈ 62) looks like our video; the second (σ ≈ 375) is six times as strong.
 */
export const JY_BACKDROP_BLUR = 0.0625;

/** Build draft_info.json content for a project. Media paths stay absolute (sources are not copied). */
export function buildDraftInfo(p: Project, draftId: string, draftFolder: string, appVersion: string): Record<string, unknown> {
  const materials: Record<string, Extra[] | unknown[]> = {
    videos: [], audios: [], texts: [], speeds: [], canvases: [], placeholder_infos: [], sound_channel_mappings: [], material_colors: [],
    vocal_separations: [], audio_fades: [], beats: [], material_animations: [], transitions: [],
  };
  const push = (key: string, m: unknown) => (materials[key] as unknown[]).push(m);
  const assets = new Map<string, Asset>(p.assets.map((a) => [a.id, a]));
  const tracks: unknown[] = [];
  const W = p.settings.width;
  const H = p.settings.height;
  const cap = p.settings.captionStyle;
  const textFactor = jyTextFactor(W, H);

  // Jianying lists visual tracks bottom-first followed by audio tracks; ours are top-first like the UI
  const isAudioKind = (t: Track) => t.kind === "voice" || t.kind === "music" || t.kind === "sfx";
  const ordered = expandCaptionLines(p, [...p.tracks.filter((t) => !isAudioKind(t)).reverse(), ...p.tracks.filter(isAudioKind)]);
  const tpl = templateById(p.settings.captionTemplate);
  let renderIndex = 0;
  // transitions as 剪映's own (server/transitions/jianying.ts), referenced from the first clip of each pair
  const transitions = draftTransitions(p);

  const extra = (key: string, body: Omit<Extra, "id">): string => {
    const id = UID();
    push(key, { id, ...body });
    return id;
  };

  const transitionRef = (clipId: string): string[] => {
    const t = transitions.get(clipId);
    if (!t) return [];
    push("transitions", t.material);
    return [String(t.material.id)];
  };

  for (const t of ordered) {
    if (!t.clips.length) continue;
    const isAudio = t.kind === "voice" || t.kind === "music" || t.kind === "sfx";
    const isText = t.kind === "caption" || t.kind === "text";
    const segments: unknown[] = [];
    const trackIdx = tracks.length;
    // the user's fades, and short ones at hard seams in speech (the same as the preview and the MP4 export)
    const fades = trackAudioFades(p, t);
    for (const c of t.clips) {
      const segId = UID();
      const target = { start: c.start, duration: c.duration };
      if (isText) {
        const st = TextStyle.parse({ ...cap, ...(t.kind === "text" ? { size: 96, y: 0.45 } : {}), ...c.style });
        const text = c.text ?? "";
        const jyFont = jyFontFor(text);
        // keywords become their own style runs (colour + size), which stay editable in 剪映
        const runs = styleRuns(text, t.kind === "caption" ? c.keywords : undefined);
        const content = {
          styles: runs.map((r) => ({
            fill: { alpha: 1, content: { solid: { alpha: 1, color: hexToRgb(r.keyword ? tpl.keyword.color : st.color) }, render_type: "solid" } },
            range: [r.from, r.to],
            size: Math.round(((st.size * (r.keyword ? tpl.keyword.scale : 1) * textFactor) / JY_PX_PER_SIZE) * 100) / 100,
            bold: st.bold,
            font: { path: jyFont.path, id: "" },
            ...(st.strokeWidth > 0 ? { strokes: [{ content: { solid: { alpha: 1, color: hexToRgb(st.strokeColor) } }, width: Math.min(0.2, st.strokeWidth / 50) }] } : {}),
          })),
          text,
        };
        const matId = UID();
        push("texts", {
          id: matId, type: t.kind === "caption" ? "subtitle" : "text", content: JSON.stringify(content), words: {}, current_words: {}, combo_info: {},
          caption_template_info: { resource_id: "", path: "" }, layer_weight: 1, border_width: Math.min(0.2, st.strokeWidth / 50),
          // the text box as the 文字 panel lays it out (the inverse of textClip's reading)
          line_spacing: st.lineHeight ? Math.max(0, Math.round((st.lineHeight - 1) * 100) / 100) : 0.02,
          ...(st.letterSpacing ? { letter_spacing: st.letterSpacing } : {}),
          ...(st.width ? { fixed_width: Math.round(st.width * W) } : {}),
          ...(st.effect?.kind === "shadow" ? { has_shadow: true, shadow_color: st.effect.color, shadow_alpha: 0.8, shadow_distance: 8, shadow_angle: -45, shadow_smoothing: 0.45 } : {}),
          text_color: st.color, font_size: Math.round(((st.size * textFactor) / JY_PX_PER_SIZE) * 100) / 100, font_path: jyFont.path, initial_scale: 1.0, force_apply_line_max_width: true, alignment: st.align === "left" ? 0 : st.align === "right" ? 2 : 1,
          check_flag: textCheckFlag(st.strokeWidth > 0, Boolean(st.background)),
          ...textBackground(st.background, t.kind === "caption" ? tpl.look.box : undefined),
          lyrics_template: { resource_id: "", path: "" },
        });
        const anim = extra("material_animations", { type: "sticker_animation", animations: [] });
        renderIndex += 1;
        segments.push({
          id: segId, target_timerange: target, render_timerange: {},
          // ours is the bottom edge of the text, 剪映's the centre of its box: half the box's height up
          clip: { scale: { x: c.transform?.scale ?? 1, y: c.transform?.scale ?? 1 }, transform: { x: (c.transform?.x ?? 0) * 2, y: -(((st.y - textBoxHeight(st, text, W, H) / 2) * 2 - 1)) - (c.transform?.y ?? 0) * 2 }, flip: {}, alpha: c.transform?.opacity ?? 1, rotation: c.transform?.rotation ?? 0 },
          uniform_scale: {}, material_id: matId, extra_material_refs: [anim], render_index: 14000 + renderIndex, track_render_index: trackIdx,
          enable_lut: false, enable_adjust: false, enable_hsl: false, responsive_layout: {}, enable_adjust_mask: false, source: "segmentsourcenormal", visible: !t.hidden && !c.disabled,
        });
        continue;
      }
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      if (!a) continue;
      const source = { start: c.in, duration: Math.round(c.duration * c.speed) };
      const speed = extra("speeds", { type: "speed", mode: 0, speed: c.speed, curve_speed: null });
      const placeholder = extra("placeholder_infos", { type: "placeholder_info", meta_type: "none" });
      const channel = extra("sound_channel_mappings", { type: "none", audio_channel_mapping: 0 });
      const vocal = extra("vocal_separations", { type: "vocal_separation", choice: 0 });
      const matId = UID();
      if (isAudio || a.kind === "audio") {
        push("audios", {
          id: matId, type: t.kind === "music" ? "music" : t.kind === "sfx" ? "sound" : "extract_music", name: a.name, duration: a.duration, path: a.path,
          category_name: "local", music_id: randomUUID(), resource_id: "", local_material_id: randomUUID(), similiar_music_info: {}, tts_benefit_info: { benefit_type: "none" },
        });
        const refs = [speed, placeholder];
        const fade = fades.get(c.id) ?? { fadeIn: c.fadeIn, fadeOut: c.fadeOut };
        if (fade.fadeIn || fade.fadeOut) refs.push(extra("audio_fades", { type: "audio_fade", fade_in_duration: fade.fadeIn, fade_out_duration: fade.fadeOut, fade_type: 0 }));
        refs.push(extra("beats", { type: "beats", ai_beats: { melody_percents: [0.0] } }), channel, vocal);
        segments.push({
          id: segId, source_timerange: source, target_timerange: target, render_timerange: {}, speed: c.speed, volume: t.muted ? 0 : c.volume * trackVolume(t), last_nonzero_volume: c.volume * trackVolume(t) || 1,
          material_id: matId, extra_material_refs: refs, track_render_index: trackIdx, enable_lut: false, enable_adjust: false, enable_hsl: false,
          responsive_layout: {}, enable_adjust_mask: false, source: "segmentsourcenormal", visible: true,
        });
      } else {
        push("videos", {
          id: matId, type: a.kind === "image" ? "photo" : "video", duration: a.kind === "image" ? 10_800_000_000 : a.duration, path: a.altPath ?? a.path, has_audio: a.hasAudio,
          width: a.width ?? W, height: a.height ?? H, category_name: "local", material_id: "", material_name: a.name, crop: {}, stable: { time_range: {} },
          matting: { path: "" }, check_flag: 62978047, video_algorithm: { path: "" }, local_material_id: randomUUID(),
        });
        // a blurred copy of the picture fills the bars: 剪映's canvas blur ("背景填充 · 模糊"); otherwise the project's
        // canvas colour, as 剪映 writes colours there (#RRGGBBAA, its defaults are #FFFFFFFF / #00000000; "" is its black)
        const canvas = extra("canvases", c.backdrop === "blur" ? { type: "canvas_blur", color: "", blur: JY_BACKDROP_BLUR } : { type: "canvas_color", color: p.settings.background && p.settings.background !== "#000000" ? `${p.settings.background.toUpperCase()}FF` : "", blur: 0 });
        const color = extra("material_colors", { type: "material_color" });
        // a video's own sound fades in and out like an audio segment's (until now only audio segments carried fades)
        const soundFade = (clip: Clip): string[] => {
          const fade = fades.get(clip.id) ?? { fadeIn: clip.fadeIn, fadeOut: clip.fadeOut };
          return a.hasAudio && (fade.fadeIn || fade.fadeOut) ? [extra("audio_fades", { type: "audio_fade", fade_in_duration: fade.fadeIn, fade_out_duration: fade.fadeOut, fade_type: 0 })] : [];
        };
        // same placement as the preview and the MP4 export: 剪映 fits a material inside the canvas at scale 1
        const g = clipGeometry({ width: W, height: H }, t.kind, c, a);
        const mw = a.width || W;
        const mh = a.height || H;
        const fitW = mw * Math.min(W / mw, H / mh);
        const sc = Math.round((g.box.w / fitW) * 10_000) / 10_000;
        const tx = Math.round((((g.box.x + g.box.w / 2) - W / 2) / (W / 2)) * 10_000) / 10_000;
        const ty = Math.round((-((g.box.y + g.box.h / 2) - H / 2) / (H / 2)) * 10_000) / 10_000;
        segments.push({
          id: segId, source_timerange: source, target_timerange: target, render_timerange: {}, speed: c.speed, volume: t.muted ? 0 : c.volume * trackVolume(t), last_nonzero_volume: c.volume * trackVolume(t) || 1,
          clip: { scale: { x: sc, y: sc }, transform: { x: tx, y: ty }, flip: {}, alpha: g.opacity, rotation: g.rotation },
          // in 剪映's own order: the sound fade right after speed and placeholder (as 剪映 saves a video's fade)
          uniform_scale: {}, material_id: matId, extra_material_refs: [speed, placeholder, ...soundFade(c), canvas, channel, color, vocal, ...transitionRef(c.id)], enable_hsl: false, hdr_settings: { mode: 1 },
          responsive_layout: {}, enable_adjust_mask: false, source: "segmentsourcenormal", visible: !t.hidden && !c.disabled, track_render_index: trackIdx,
        });
      }
    }
    if (!segments.length) continue;
    tracks.push({ id: UID(), type: isAudio ? "audio" : "mixed", segments, attribute: 0, flag: isText || t.kind === "overlay" ? 2 : 0, is_default_name: false, name: t.name });
  }

  const platform = { os: "mac", os_version: "", app_id: 3704, app_version: appVersion, app_source: "lv" };
  return {
    id: draftId,
    version: 360000,
    new_version: "185.0.0",
    name: p.name,
    duration: projectDuration(p),
    fps: p.settings.fps,
    color_space: 0,
    config: {},
    canvas_config: { ratio: "custom", width: W, height: H, background: null },
    tracks,
    materials,
    keyframes: { videos: [], audios: [], texts: [], stickers: [], effects: [], filters: [], adjusts: [], handwrites: [] },
    platform,
    last_modified_platform: platform,
    mixed_track_mode_on: true,
    render_index_track_mode_on: true,
    path: draftFolder,
    create_time: 0,
    update_time: 0,
  };
}

/** The version in 剪映's own Info.plist, if it can be read. */
async function installedVersion(app: string): Promise<string | undefined> {
  try {
    const plist = await readFile(join(app, "Contents", "Info.plist"), "utf8");
    return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  } catch {
    return undefined;
  }
}

/** What a draft claims when 剪映's version cannot be read. */
const ASSUMED_JIANYING = "11.6.0";

const jianyingVersion = async (app: string): Promise<string> => (await installedVersion(app)) ?? ASSUMED_JIANYING;

/** The newest 剪映 our drafts have been opened in and read back from; a later one may have changed the format. */
const TESTED_JIANYING = { major: 11, minor: 6 };

/** The line for the export report: which version the draft was written for, and whether that version is proven. */
export function jianyingVersionNote(version: string): string {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const newer = major > TESTED_JIANYING.major || (major === TESTED_JIANYING.major && minor > TESTED_JIANYING.minor);
  return newer ? `按剪映 ${version} 的格式写入：这个版本还没验证过，打开后看一眼草稿是否完整。` : `按剪映 ${version} 的格式写入。`;
}

/**
 * Is the 剪映 main app running? Process names are truncated to 15 chars ("VideoFusion-mac"), so match the
 * executable path instead, and ignore the always-on tray helper. If `ps` fails we assume it is running.
 */
async function jianyingRunning(): Promise<boolean> {
  if (process.env.AICUT_JIANYING_RUNNING === "0") return false; // test hook for isolated draft roots
  // not able to tell: counted as running (nothing is written into 剪映's list then)
  const out = await run("/bin/ps", ["-Ao", "command="], { check: false }).catch(() => null);
  if (!out || out.code !== 0) return true;
  return out.stdout.split("\n").some((l) => /\/Contents\/MacOS\/VideoFusion-macOS(\s|$)/.test(l));
}

export interface JianyingStatus { installed: boolean; version?: string; draftsRoot: string; draftsFound: boolean; codec: boolean; running: boolean; pending: number }

/** What the 剪映 integration can do on this machine right now. */
export async function jianyingStatus(app: string, draftsRoot: string): Promise<JianyingStatus> {
  const installed = existsSync(app);
  const version = installed ? await jianyingVersion(app) : undefined;
  const root = await readRootMeta(join(draftsRoot, "root_meta_info.json"));
  const known = new Set((root?.all_draft_store ?? []).map((e) => String(e.draft_fold_path)));
  let pending = 0;
  if (existsSync(draftsRoot)) {
    for (const e of await readdir(draftsRoot, { withFileTypes: true })) {
      if (e.isDirectory() && existsSync(join(draftsRoot, e.name, SIDE_CAR)) && !known.has(join(draftsRoot, e.name))) pending++;
    }
  }
  return { installed, version, draftsRoot, draftsFound: existsSync(draftsRoot), codec: installed && (await codecAvailable().catch(() => false)), running: await jianyingRunning(), pending };
}

async function writeRootMeta(rootFile: string, root: RootMeta): Promise<void> {
  const backup = `${rootFile}.aicut-backup-${new Date().toISOString().slice(0, 10)}`;
  if (!existsSync(backup)) await copyFile(rootFile, backup);
  await writeAtomic(rootFile, JSON.stringify(root));
}

async function updateRootEntry(draftsRoot: string, folder: string, patch: Record<string, unknown>): Promise<void> {
  const rootFile = join(draftsRoot, "root_meta_info.json");
  const root = await readRootMeta(rootFile);
  if (!root) return;
  const entry = root.all_draft_store.find((e) => e.draft_fold_path === folder);
  if (!entry) return;
  Object.assign(entry, patch);
  await writeRootMeta(rootFile, root);
}

/** Delete a draft that the app exported: unregister it from 剪映 and move the folder to the Trash. */
export async function deleteAicutDraft(draftsRoot: string, folder: string): Promise<void> {
  // by folder, after `..` is worked out: "<drafts>/../elsewhere" is not a draft (2026-11-13)
  if (!inside(draftsRoot, folder) || !existsSync(join(folder, SIDE_CAR))) throw new Error(`只能删除 ${PRODUCT.name} 导出的草稿；其他草稿请在剪映里管理`);
  if (await jianyingRunning()) throw new Error("请先退出剪映再删除草稿，避免和剪映同时修改草稿列表");
  const rootFile = join(draftsRoot, "root_meta_info.json");
  const root = await readRootMeta(rootFile);
  if (root) {
    const before = root.all_draft_store.length;
    root.all_draft_store = root.all_draft_store.filter((e) => e.draft_fold_path !== folder);
    if (root.all_draft_store.length !== before) {
      root.draft_ids = Math.max(0, (root.draft_ids ?? before) - (before - root.all_draft_store.length));
      await writeRootMeta(rootFile, root);
    }
  }
  await moveToTrash(folder);
}

interface RootMeta { all_draft_store: Array<Record<string, unknown>>; draft_ids?: number; root_path?: string }

async function readRootMeta(file: string): Promise<RootMeta | null> {
  try {
    const root = JSON.parse(await readFile(file, "utf8")) as RootMeta;
    return Array.isArray(root.all_draft_store) ? root : null;
  } catch {
    return null;
  }
}

function safeName(name: string) {
  const short = name.slice(0, 60);
  const illegal = /[/\\:*?"<>|\x00-\x1F]/g;
  const safe = short.replace(illegal, "_");
  if (!short.replace(illegal, "").trim() || /^\.{1,2}$/.test(safe.trim())) return `${PRODUCT.name}草稿`;
  return safe;
}

export interface ExportResult { folder: string; draftId: string; name: string; registered: boolean; updated: boolean; notes: string[] }

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/**
 * The draft's two JSON files the way 剪映 itself writes them: encrypted when the local codec bridge works, else plain
 * (剪映 converts them on open). Both or neither, and a failed encryption never fails the export.
 */
async function sealDraft(info: string, meta: string): Promise<{ info: Buffer | string; meta: Buffer | string; note?: string }> {
  // a build without a codec (the open-source one, core/edition) always writes plain: nothing to say about it
  if (codecKind === "none") return { info, meta };
  if (!(await codecAvailable().catch(() => false))) return { info, meta, note: "没有可用的剪映编解码组件，草稿以明文写入（剪映打开后会自动转换）。" };
  try {
    return { info: await encryptDraftJson(info), meta: await encryptDraftJson(meta) };
  } catch {
    return { info, meta, note: "这个版本的剪映加密没对上，草稿以明文写入（剪映打开后会自动转换）。" };
  }
}

/** The newest draft previously exported from this project, and whether 剪映 has saved changes into it since. */
async function previousExport(draftsRoot: string, projectId: string, format?: string): Promise<{ folder: string; side: Sidecar; untouched: boolean } | null> {
  let best: { folder: string; side: Sidecar; untouched: boolean } | null = null;
  for (const e of await readdir(draftsRoot, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    const folder = join(draftsRoot, e.name);
    const sideFile = join(folder, SIDE_CAR);
    if (!existsSync(sideFile) || !existsSync(join(folder, "draft_info.json"))) continue;
    let side: Sidecar;
    try { side = JSON.parse(await readFile(sideFile, "utf8")) as Sidecar; } catch { continue; }
    if (side.projectId !== projectId || (side.format ?? undefined) !== format) continue;
    if (best && best.side.exportedAt > side.exportedAt) continue;
    const untouched = Boolean(side.infoHash) && sha(await readFile(join(folder, "draft_info.json"))) === side.infoHash;
    best = { folder, side, untouched };
  }
  return best;
}

/**
 * Switched-off clips (Clip.disabled) in a draft: 剪映 marks its own 停用片段 with the segment's `visible: false` (seen read
 * only in some real drafts, on picture segments), so pictures, texts and captions go over switched off. For sound there is
 * no sample of how 剪映 marks it: switched-off sound is left out, and so are switched-off progress-bar parts (the bar is
 * one picture made from the parts that play). Both are said in the export notes.
 */
export function switchedOff(p: Project): { project: Project; notes: string[] } {
  const sound = (t: Track) => t.kind === "voice" || t.kind === "music" || t.kind === "sfx";
  const dropped = p.tracks.filter((t) => sound(t) || t.id === BAR_TRACK).reduce((n, t) => n + t.clips.filter((c) => c.disabled).length, 0);
  if (!dropped) return { project: p, notes: [] };
  return {
    project: { ...p, tracks: p.tracks.map((t) => (sound(t) || t.id === BAR_TRACK ? { ...t, clips: t.clips.filter((c) => !c.disabled) } : t)) },
    notes: [`停用的声音和进度条段落有 ${dropped} 段没有放进剪映草稿（剪映里没有能确认的停用写法）；停用的画面、文字和字幕照样放进去，在剪映里是停用状态。`],
  };
}

/**
 * 背景压暗 (core/visuals/backdrop.ts) cannot go into a draft: 剪映's blurred backdrop is the picture blurred, never
 * darkened, and nothing can sit between it and the picture. A fill darker than the default is said in the notes, so the
 * draft looking lighter than the video is not a surprise (a lighter one is close enough: 剪映's is lighter still).
 */
export function backdropNotes(p: Project): string[] {
  const darker = p.tracks
    .filter((t) => (t.kind === "video" || t.kind === "overlay") && !t.hidden)
    .flatMap((t) => t.clips.filter((c) => c.backdrop === "blur" && !c.disabled && backdropDim(c) > BACKDROP_DIM_DEFAULT + 0.02));
  if (!darker.length) return [];
  const amounts = [...new Set(darker.map((c) => dimLabel(backdropDim(c))))].join("、");
  return [`剪映的模糊背景不能压暗：${darker.length} 段画面的「背景压暗 ${amounts}」没有带进草稿，剪映里的模糊背景会比成片亮。要一样暗，可以在剪映里把原画面放到画中画轨，主轨那份铺满后加模糊特效、调低亮度。`];
}

/** Write a new draft into 剪映's draft folder and register it in root_meta_info.json (never touches existing drafts). */
let draftsBeingWritten = 0;
/** 清理空间 (server/storage.ts) must not move a ProRes copy while a draft that may point at it is being written. */
export const draftExportRunning = (): boolean => draftsBeingWritten > 0;

export const exportDraft: typeof writeDraft = async (p, opts) => {
  draftsBeingWritten++;
  try {
    // covers become pictures of their colour (src/jianying/covers.ts); what changes on the way is said with the rest
    const off = switchedOff(p);
    const covered = await bakeCovers(await bakeProgressBar(off.project));
    const r = await writeDraft(covered.project, opts);
    const more = [...off.notes, ...covered.notes, ...draftFontNotes(p), ...backdropNotes(off.project)];
    return more.length ? { ...r, notes: [...r.notes, ...more] } : r;
  } finally {
    draftsBeingWritten--;
  }
};

async function writeDraft(p: Project, opts: { draftsRoot: string; app: string; name?: string; cover?: string; mode?: "auto" | "new"; format?: string; onProgress?: (x: number, detail: string) => void }): Promise<ExportResult> {
  if (!existsSync(opts.draftsRoot)) throw new Error(`没有找到剪映草稿目录：${opts.draftsRoot}`);
  const report = opts.onProgress ?? (() => {});
  report(0.02, "正在检查剪映和上次导出的草稿");
  const notes: string[] = [];
  // what an export cut off by the app stopping left (a hidden draft, or the last draft set aside): settled first, so
  // the previous export below is found where it belongs
  await settleUnfinishedDrafts(opts.draftsRoot);
  // decide about registration before writing anything
  const rootFile = join(opts.draftsRoot, "root_meta_info.json");
  const running = await jianyingRunning();
  const root = existsSync(rootFile) ? await readRootMeta(rootFile) : null;
  // Re-exporting the same project updates its last draft in place, as long as 剪映 is closed and nobody has
  // edited that draft in 剪映 since (otherwise those edits would be lost, so a new draft is created instead).
  const prev = opts.mode === "new" ? null : await previousExport(opts.draftsRoot, p.id, opts.format);
  const reuse = prev && prev.untouched && !running && prev.side.draftId ? prev : null;
  if (prev && !reuse) notes.push(running ? "剪映正在运行，为安全起见另存为新草稿；关闭剪映后再导出会直接更新原草稿。" : `上次导出的「${basename(prev.folder)}」已在剪映里改过，为保留这些修改，这次另存为新草稿。`);
  // graphics need a transparent ProRes copy for 剪映: the slow part of an export with many graphics, and the likeliest
  // to fail (a full disk), so it comes before the last draft goes to the Trash
  await ensureAltFiles(p, (done, total) => report(0.05 + 0.7 * (done / Math.max(1, total)), `正在把动态图形转成剪映能用的格式 ${done + 1} / ${total}`));
  let name = reuse ? basename(reuse.folder) : safeName(opts.name ?? p.name);
  if (!reuse) {
    let n = 2;
    while (existsSync(join(opts.draftsRoot, name))) name = `${safeName(opts.name ?? p.name)} (${n++})`;
  }
  const folder = join(opts.draftsRoot, name);
  // the whole draft is written into a hidden folder beside it and renamed into place at the end (the same volume, so
  // the rename is one step): an export cut off leaves nothing in 剪映's draft list or its folder. Updating the last
  // export: that one is first set aside under a hidden name, the new one takes its place, then the old one goes to the
  // Trash; wherever the app stops, one of them is in place or put back (settleUnfinishedDrafts).
  const work = join(opts.draftsRoot, `.aicut-writing-${process.pid}-${randomUUID().slice(0, 8)}`);
  const draftId = reuse?.side.draftId ?? UID();
  const timelineId = UID();
  const installed = await installedVersion(opts.app);
  const now = Date.now();
  const nowUs = now * 1000;
  // shapes (circle speaker window, rounded footage) are baked into transparent pictures 剪映 can show as is
  report(0.78, "正在处理形状画面（圆形小窗、圆角）");
  const baked = await bakeShapes(p);
  report(0.86, "正在写入草稿");
  notes.push(...baked.notes);
  const info = buildDraftInfo(baked.project, draftId, folder, installed ?? ASSUMED_JIANYING);
  notes.push(...transitionNotes(draftTransitions(baked.project).values()));
  Object.assign(info, { create_time: Math.floor(now / 1000), update_time: Math.floor(now / 1000) });
  const used = new Set(baked.project.tracks.flatMap((t) => t.clips.map((c) => c.assetId)).filter(Boolean));
  const materialRecords = baked.project.assets.filter((a) => used.has(a.id)).map((a) => ({
    create_time: Math.floor(now / 1000), duration: a.kind === "image" ? 5_000_000 : a.duration, extra_info: a.name, file_Path: a.path, height: a.height ?? 0, id: randomUUID(),
    import_time: Math.floor(now / 1000), import_time_ms: now * 1000, item_source: 1, md5: "", metetype: a.kind === "image" ? "photo" : a.kind === "audio" ? "music" : "video",
    roughcut_time_range: { duration: a.duration, start: 0 }, sub_time_range: { duration: -1, start: -1 }, type: 0, width: a.width ?? 0,
  }));
  const metaJson = JSON.stringify({
    draft_cloud_last_action_download: false, draft_cloud_purchase_info: "", draft_cloud_template_id: "", draft_cloud_tutorial_info: "", draft_cloud_videocut_purchase_info: "",
    draft_cover: "draft_cover.jpg", draft_deeplink_url: "", draft_enterprise_info: { draft_enterprise_extra: "", draft_enterprise_id: "", draft_enterprise_name: "", enterprise_material: [] },
    draft_fold_path: folder, draft_id: draftId, draft_is_ai_packaging_used: false, draft_is_ai_shorts: false, draft_is_ai_translate: false, draft_is_article_video_draft: false,
    draft_is_from_deeplink: "false", draft_is_invisible: false, draft_materials: [{ type: 0, value: materialRecords }, { type: 1, value: [] }, { type: 2, value: [] }, { type: 3, value: [] }, { type: 6, value: [] }, { type: 7, value: [] }, { type: 8, value: [] }],
    draft_materials_copied_info: [], draft_name: name, draft_new_version: "", draft_removable_storage_device: "", draft_root_path: opts.draftsRoot, draft_segment_extra_info: [],
    draft_timeline_materials_size_: 0, draft_type: "", tm_draft_cloud_completed: "", tm_draft_cloud_modified: 0, tm_draft_create: nowUs, tm_draft_modified: nowUs, tm_draft_removed: 0, tm_duration: projectDuration(p),
  });
  const sealed = await sealDraft(JSON.stringify(info), metaJson);
  if (sealed.note) notes.push(sealed.note);
  const infoBytes = sealed.info;

  try {
    await writeDraftFiles(work, { infoBytes, metaBytes: sealed.meta, timelineId, now, nowUs, cover: opts.cover, sidecar: { projectId: p.id, version: p.version, exportedAt: new Date(now).toISOString(), draftId, name, durationUs: projectDuration(p), createdUs: reuse?.side.createdUs ?? nowUs, infoHash: sha(infoBytes), project: p, ...(opts.format ? { format: opts.format } : {}) } });
  } catch (e) {
    await rm(work, { recursive: true, force: true });
    throw e;
  }
  const aside = reuse ? join(opts.draftsRoot, `.aicut-replaced-${process.pid}-${randomUUID().slice(0, 8)}`) : null;
  if (reuse && aside) await rename(reuse.folder, aside);
  try {
    await rename(work, folder);
  } catch (e) {
    // the new draft could not take the place: the old one goes back, as if nothing happened
    if (reuse && aside) await rename(aside, reuse.folder).catch((err: unknown) => console.error("旧草稿没能放回原处", aside, err));
    await rm(work, { recursive: true, force: true });
    throw e;
  }
  if (aside) {
    await moveToTrash(aside, name).catch((e: unknown) => {
      console.error("上次的草稿没能移到废纸篓", aside, e);
      notes.push(`上次的草稿没能移到废纸篓，暂时留在草稿目录里的隐藏文件夹「${basename(aside)}」，下次启动后导出时会再移。`);
    });
  }


  report(0.95, "正在登记到剪映的草稿列表");
  let registered = false;
  if (running) {
    notes.push(`剪映正在运行：草稿已写好，退出剪映后会自动登记到草稿列表（${PRODUCT.name}需保持打开）。`);
  } else if (existsSync(rootFile) && !root) {
    notes.push("剪映的草稿列表文件格式无法识别，草稿已写入文件夹但未登记；打开剪映后如果看不到，请在剪映里手动导入该文件夹。");
  } else if (root && reuse && root.all_draft_store.some((e) => e.draft_fold_path === folder)) {
    await updateRootEntry(opts.draftsRoot, folder, { tm_duration: projectDuration(p), tm_draft_modified: nowUs, draft_id: draftId });
    registered = true;
  } else if (root) {
    registered = (await registerPendingDrafts(opts.draftsRoot)).includes(folder);
  } else notes.push("没有找到 root_meta_info.json，草稿已写入文件夹，打开剪映后可能需要手动导入。");

  const skipped = p.tracks.flatMap((t) => t.clips).filter((c) => c.assetId && !p.assets.some((a) => a.id === c.assetId)).length;
  if (skipped) notes.push(`${skipped} 个片段的素材缺失，已跳过`);
  if (duckLevel(p.settings) < 1 && p.tracks.some((t) => t.kind === "music" && t.clips.length)) notes.push("音乐自动避让在剪映中需手动开启（剪映：音频 → 智能避让/人声增强）");
  if (reuse) notes.unshift(`已更新上次导出的剪映草稿「${name}」（旧版本已移到废纸篓）。`);
  if (installed) notes.push(jianyingVersionNote(installed));
  return { folder, draftId, name, registered, updated: Boolean(reuse), notes };
}

/** Every file of a draft, into `dir` (the hidden folder writeDraft renames into place). */
async function writeDraftFiles(dir: string, d: { infoBytes: Buffer | string; metaBytes: Buffer | string; timelineId: string; now: number; nowUs: number; cover?: string; sidecar: Sidecar }): Promise<void> {
  const { infoBytes, timelineId, now, nowUs } = d;
  await mkdir(join(dir, "Timelines", timelineId), { recursive: true });
  for (const f of ["draft_info.json", "draft_info.json.bak", "template-2.tmp"]) await writeFile(join(dir, f), infoBytes);
  for (const f of ["draft_info.json", "draft_info.json.bak", "template-2.tmp"]) await writeFile(join(dir, "Timelines", timelineId, f), infoBytes);
  const projectJson = JSON.stringify({ config: { color_space: -1, mixed_track_mode_on: true, render_index_track_mode_on: true, use_float_render: false }, create_time: nowUs, id: UID(), main_timeline_id: timelineId, timelines: [{ create_time: nowUs, id: timelineId, is_marked_delete: false, name: "时间线01", update_time: nowUs }], update_time: nowUs, version: 0 });
  await writeFile(join(dir, "Timelines", "project.json"), projectJson);
  await writeFile(join(dir, "Timelines", "project.json.bak"), projectJson);
  await writeFile(join(dir, "timeline_layout.json"), JSON.stringify({ activeTimeline: timelineId, dockItems: [{ dockIndex: 0, ratio: 1, timelineIds: [timelineId], timelineNames: ["时间线01"] }], layoutOrientation: 1 }));
  await writeFile(join(dir, "draft_settings"), `[General]\ndraft_create_time=${Math.floor(now / 1000)}\ndraft_last_edit_time=${Math.floor(now / 1000)}\nreal_edit_keys=0\nreal_edit_seconds=0\n`);
  await writeFile(join(dir, "draft_virtual_store.json"), JSON.stringify({ draft_materials: [], draft_virtual_store: [{ type: 0, value: [] }, { type: 1, value: [] }, { type: 2, value: [] }] }));
  await writeFile(join(dir, "key_value.json"), "{}");
  await writeFile(join(dir, "performance_opt_info.json"), JSON.stringify({ manual_cancle_precombine_segs: null, need_auto_precombine_segs: null }));
  await writeFile(join(dir, "draft_meta_info.json"), d.metaBytes);
  if (d.cover && existsSync(d.cover)) await copyFile(d.cover, join(dir, "draft_cover.jpg"));
  // sidecar lets the app re-open its own drafts losslessly even after 剪映 encrypts them on save
  await writeFile(join(dir, SIDE_CAR), JSON.stringify(d.sidecar));
}

const UNFINISHED = /^\.aicut-(writing|replaced)-(\d+)-[0-9a-f]{8}$/;

/**
 * What an app instance that is no longer running left mid-export (this process's own are left alone):
 * - a draft set aside while updating it (.aicut-replaced-…): put back under its name when that place is empty (the new
 *   one never got there: as if nothing happened), else moved to the Trash under its name (the new one is in place);
 * - a hidden half-written draft (.aicut-writing-…): removed (ours; never registered with 剪映).
 * The set-aside ones first: a draft put back must be there before anything else is decided.
 */
async function settleUnfinishedDrafts(draftsRoot: string): Promise<void> {
  const left = (await readdir(draftsRoot).catch(() => [] as string[]))
    .map((name) => ({ name, m: UNFINISHED.exec(name) }))
    .filter((x): x is { name: string; m: RegExpExecArray } => Boolean(x.m) && Number(x.m![2]) !== process.pid && !processAlive(Number(x.m![2])))
    .sort((a, b) => (a.m[1] === b.m[1] ? 0 : a.m[1] === "replaced" ? -1 : 1));
  for (const { name, m } of left) {
    const path = join(draftsRoot, name);
    try {
      if (m[1] === "writing") { await rm(path, { recursive: true, force: true }); continue; }
      const side = JSON.parse(await readFile(join(path, SIDE_CAR), "utf8").catch(() => "{}")) as Partial<Sidecar>;
      // the folder's own name, as the sidecar has it (never a path)
      const was = side.name && !/[/\\]/.test(side.name) && side.name !== "." && side.name !== ".." ? side.name : null;
      if (was && !existsSync(join(draftsRoot, was))) await rename(path, join(draftsRoot, was));
      else await moveToTrash(path, was ?? undefined);
    } catch (e) {
      console.error("上次没导完的草稿没能收拾好", name, e);
    }
  }
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

interface Sidecar { projectId: string; version: number; exportedAt: string; draftId?: string; name?: string; durationUs?: number; createdUs?: number; infoHash?: string; project: Project; /** size version ("9:16"); absent for the main version */ format?: string }

/**
 * Register drafts exported by the app that are not yet in 剪映's draft list. Only runs while 剪映 is closed, keeps a
 * dated backup of the index, and writes it atomically. Returns the folders that were registered.
 */
export async function registerPendingDrafts(draftsRoot: string): Promise<string[]> {
  const rootFile = join(draftsRoot, "root_meta_info.json");
  if (!existsSync(rootFile) || (await jianyingRunning())) return [];
  const root = await readRootMeta(rootFile);
  if (!root) return [];
  const known = new Set(root.all_draft_store.map((e) => String(e.draft_fold_path)));
  const added: string[] = [];
  for (const entry of await readdir(draftsRoot, { withFileTypes: true })) {
    // a hidden folder is a draft still being written (writeDraft): never registered
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const folder = join(draftsRoot, entry.name);
    const sideFile = join(folder, SIDE_CAR);
    if (known.has(folder) || !existsSync(sideFile) || !existsSync(join(folder, "draft_info.json"))) continue;
    let side: Sidecar;
    try { side = JSON.parse(await readFile(sideFile, "utf8")) as Sidecar; } catch { continue; }
    if (!side.draftId) continue;
    const created = side.createdUs ?? Date.now() * 1000;
    root.all_draft_store.unshift({
      cloud_draft_cover: false, cloud_draft_sync: false, draft_cloud_last_action_download: false, draft_cloud_purchase_info: "", draft_cloud_template_id: "", draft_cloud_tutorial_info: "",
      draft_cloud_videocut_purchase_info: "", draft_cover: join(folder, "draft_cover.jpg"), draft_fold_path: folder, draft_id: side.draftId, draft_is_ai_shorts: false,
      draft_is_cloud_temp_draft: false, draft_is_infinite_canvas_draft: false, draft_is_invisible: false, draft_is_pippit_draft: false, draft_is_web_article_video: false,
      draft_json_file: join(folder, "draft_info.json"), draft_name: side.name ?? entry.name, draft_new_version: "", draft_root_path: draftsRoot, draft_timeline_materials_size: 0, draft_type: "",
      draft_web_article_video_enter_from: "", pippit_avatar_url: "", pippit_extra_info: "", pippit_id: "", pippit_user_name: "", streaming_edit_draft_ready: true,
      tm_draft_cloud_completed: "", tm_draft_cloud_entry_id: -1, tm_draft_cloud_modified: 0, tm_draft_cloud_parent_entry_id: -1, tm_draft_cloud_space_id: -1, tm_draft_cloud_user_id: -1,
      tm_draft_create: created, tm_draft_modified: created, tm_draft_removed: 0, tm_duration: side.durationUs ?? projectDuration(side.project),
    });
    added.push(folder);
  }
  if (!added.length) return [];
  root.draft_ids = (root.draft_ids ?? 0) + added.length;
  await writeRootMeta(rootFile, root);
  return added;
}

/**
 * The file a draft keeps its timeline in: draft_info.json, or draft_content.json (drafts opened from a 剪映 云小组, and
 * older ones). Null when the folder is not a draft.
 */
export function draftFile(folder: string): string | null {
  for (const f of ["draft_info.json", "draft_content.json"]) if (existsSync(join(folder, f))) return join(folder, f);
  return null;
}

/** Where drafts opened from a 剪映 云小组 are kept: hidden folders next to the ordinary drafts. */
const isCloudCache = (name: string) => name.startsWith(".cloud_cache_");

/** A cover 剪映 made for the draft. */
const coverOf = (folder: string) => ["draft_cover.jpg", "cover.png"].map((f) => join(folder, f)).find((p) => existsSync(p));

/** A draft's length from its own meta file (剪映 encrypts it too), remembered while the file does not change. */
const metaLengths = new Map<string, { at: number; duration: number }>();
async function metaDuration(folder: string, canDecrypt: boolean): Promise<number> {
  const file = join(folder, "draft_meta_info.json");
  const at = (await stat(file).catch(() => null))?.mtimeMs;
  if (at === undefined) return 0;
  const known = metaLengths.get(file);
  if (known?.at === at) return known.duration;
  const head = (await readFile(file)).subarray(0, 1).toString();
  if (head !== "{" && !canDecrypt) return 0;
  const duration = Number(((await readDraftJson(file).catch(() => null)) as { tm_duration?: unknown } | null)?.tm_duration) || 0;
  metaLengths.set(file, { at, duration });
  return duration;
}

async function describeDraft(folder: string, o: { canDecrypt: boolean; indexed: Map<string, number>; cloud: boolean }): Promise<DraftInfo | null> {
  const info = draftFile(folder);
  const s = await stat(folder).catch(() => null);
  if (!s?.isDirectory() || !info) return null;
  const name = basename(folder);
  const head = (await readFile(info)).subarray(0, 1).toString();
  const fromAicut = existsSync(join(folder, SIDE_CAR));
  let duration = o.indexed.get(folder) ?? 0;
  if (!duration && head === "{") {
    try { duration = (JSON.parse(await readFile(info, "utf8")) as { duration?: number }).duration ?? 0; } catch { /* unreadable */ }
  } else if (!duration && fromAicut) {
    try { duration = projectDuration((JSON.parse(await readFile(join(folder, SIDE_CAR), "utf8")) as { project: Project }).project); } catch { /* ignore */ }
  }
  if (!duration) duration = await metaDuration(folder, o.canDecrypt);
  let projectId: string | undefined;
  if (fromAicut) {
    try { projectId = (JSON.parse(await readFile(join(folder, SIDE_CAR), "utf8")) as Sidecar).projectId; } catch { /* ignore */ }
  }
  const readable = head === "{" || fromAicut || o.canDecrypt;
  return { name, folder, id: o.cloud ? `${basename(join(folder, ".."))}/${name}` : name, modified: (await stat(info)).mtimeMs, duration, sizeBytes: await diskSize(folder), projectId, cover: coverOf(folder), format: head === "{" ? "plain" : "encrypted", fromAicut, cloud: o.cloud, readable, ...(readable ? {} : { unreadable: CANNOT_READ }) };
}

/** List drafts known to 剪映 (read-only), those opened from a 云小组 included. */
export async function listDrafts(draftsRoot: string): Promise<DraftInfo[]> {
  const out: DraftInfo[] = [];
  if (!existsSync(draftsRoot)) return out;
  const canDecrypt = await codecAvailable().catch(() => false);
  // durations come from 剪映's own index (cheap) instead of decrypting every draft
  const root = await readRootMeta(join(draftsRoot, "root_meta_info.json"));
  const indexed = new Map((root?.all_draft_store ?? []).map((e) => [String(e.draft_fold_path), Number(e.tm_duration) || 0]));
  for (const name of await readdir(draftsRoot)) {
    const folder = join(draftsRoot, name);
    if (!isCloudCache(name)) {
      const d = await describeDraft(folder, { canDecrypt, indexed, cloud: false });
      if (d) out.push(d);
      continue;
    }
    for (const inner of await readdir(folder).catch(() => [] as string[])) {
      const d = await describeDraft(join(folder, inner), { canDecrypt, indexed, cloud: true });
      if (d) out.push(d);
    }
  }
  return out.sort((a, b) => b.modified - a.modified);
}

/** A folder picked by hand that is not a draft: said in a sentence the person can act on. */
export class NotADraftError extends Error {}

async function notADraft(folder: string): Promise<NotADraftError> {
  const inside = await readdir(folder).catch(() => [] as string[]);
  const drafts = inside.filter((n) => draftFile(join(folder, n)));
  if (drafts.length) return new NotADraftError(`这个文件夹里放着 ${drafts.length} 份草稿，请选其中一份草稿自己的文件夹（比如「${drafts[0]}」）`);
  return new NotADraftError("这不是剪映草稿：草稿文件夹里应该有 draft_info.json 或 draft_content.json。请选剪映草稿自己的那个文件夹");
}

/** 剪映's placement of a picture: scale of the picture fitted into the canvas, centre in -1..1 (up positive), degrees clockwise */
interface JyClip { scale?: { x?: number }; transform?: { x?: number; y?: number }; alpha?: number; rotation?: number; flip?: { horizontal?: boolean; vertical?: boolean } }
interface JyTrack { type: string; name?: string; segments: Array<{ material_id: string; source_timerange?: { start?: number; duration?: number }; target_timerange: { start?: number; duration: number }; volume?: number; speed?: number; clip?: JyClip; extra_material_refs?: string[] }> }
/** the part of a picture 剪映 keeps, as its four corners (0–1); a side left out is the picture's edge */
type JyCrop = Partial<Record<"upper_left_x" | "upper_left_y" | "upper_right_x" | "upper_right_y" | "lower_left_x" | "lower_left_y" | "lower_right_x" | "lower_right_y", number>>;
interface JyDraft { canvas_config?: { width?: number; height?: number }; fps?: number; tracks: JyTrack[]; materials: { videos?: Array<{ id: string; path: string; type: string; duration: number; width?: number; height?: number; has_audio?: boolean; material_name?: string; crop?: JyCrop; matting?: { flag?: number; path?: string } }>; canvases?: Array<{ id: string; type?: string; color?: string; blur?: number; image?: string }>; audios?: Array<{ id: string; path: string; type: string; duration: number; name?: string }>; texts?: Array<{ id: string; type?: string; content: string }> } }

export interface ImportedDraft {
  name: string; width: number; height: number; fps: number; assets: Asset[]; tracks: Array<{ kind: Track["kind"]; name: string; clips: Clip[] }>; warnings: string[]; project?: Project;
  /** the canvas colour, when not black */
  background?: string;
  /** videos 剪映 cut the person out of (智能抠像): made again here with our own cut-out */
  cutouts?: string[];
}

/** 剪映's text: its words, the first style run, and the settings of the whole text box */
interface JyTextStyle { size?: number; fill?: { content?: { solid?: { color?: number[]; alpha?: number } } }; strokes?: Array<{ width?: number; content?: { solid?: { color?: number[] } } }>; font?: { path?: string } }
interface JyText {
  id: string; type?: string; content: string; font_title?: string; font_path?: string; alignment?: number | null; line_spacing?: number | null; letter_spacing?: number | null;
  fixed_width?: number | null; background_color?: string | null; background_alpha?: number | null; has_shadow?: boolean | null; shadow_color?: string | null; shadow_alpha?: number | null;
}

/**
 * The font here closest to a 剪映 font, by its name (剪映's own fonts are licensed to 剪映 and are not copied). What
 * cannot be told falls back to the bundled 思源黑体.
 */
export function fontLike(title: string | undefined, path: string | undefined): { font: string; bold: boolean } {
  const name = `${title ?? ""} ${(path ?? "").split("/").pop() ?? ""}`;
  const light = /轻|细|纤|light|thin|qingyin/i.test(name);
  const by: Array<[RegExp, string]> = [[/宋|song|ming/i, "Noto Serif SC Variable"], [/行书|行楷|xing/i, "Xingkai SC"], [/楷|kai/i, "Kaiti SC"], [/隶|li(shu|bian)/i, "Libian SC"], [/魏碑|weibei/i, "Weibei SC"], [/圆|yuan/i, "Yuanti SC"], [/手写|手札|hand/i, "Hannotate SC"]];
  return { font: by.find(([re]) => re.test(name))?.[1] ?? "Noto Sans SC Variable", bold: !light };
}

/** A text's height as a fraction of the canvas height: its lines at its line height. */
const textBoxHeight = (st: Pick<TextStyle, "size" | "lineHeight">, text: string, W: number, H: number) => (text.split("\n").length * st.size * (Math.min(W, H) / 1080) * (st.lineHeight ?? 1.3)) / H;

/** How wide a line of text is, in font sizes: Chinese and other full-width characters are one, others about half. */
const lineEms = (line: string) => [...line].reduce((n, ch) => n + (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/.test(ch) ? 1 : 0.68), 0);
const within = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A crop of the whole picture is no crop. */
function cropMask(crop: JyCrop | undefined, size: { width: number; height: number }): Mask | undefined {
  if (!crop || !size.width || !size.height) return undefined;
  const x0 = Math.min(crop.upper_left_x ?? 0, crop.lower_left_x ?? 0);
  const x1 = Math.max(crop.upper_right_x ?? 1, crop.lower_right_x ?? 1);
  const y0 = Math.min(crop.upper_left_y ?? 0, crop.upper_right_y ?? 0);
  const y1 = Math.max(crop.lower_left_y ?? 1, crop.lower_right_y ?? 1);
  if (x0 < 0.002 && y0 < 0.002 && x1 > 0.998 && y1 > 0.998) return undefined;
  const w = (x1 - x0) * size.width;
  const h = (y1 - y0) * size.height;
  const aspect = Math.min(5, Math.max(0.2, w / h));
  // the largest window of that shape in the picture, and how much smaller the crop is
  const widest = Math.min(size.width, size.height * aspect);
  return Mask.parse({ shape: "rect", aspect: Math.round(aspect * 10_000) / 10_000, cx: Math.round(((x0 + x1) / 2) * 10_000) / 10_000, cy: Math.round(((y0 + y1) / 2) * 10_000) / 10_000, zoom: Math.min(8, Math.max(1, widest / w)) });
}

/**
 * A 剪映 text as ours: size, colour, stroke, font, alignment, line height, letter spacing, a box width, background and
 * shadow, placed where 剪映 puts it. 剪映 places a text box by its centre; ours by the middle (or one side) of its bottom
 * edge, so the box's height is worked out from its lines. Text that 剪映 aligns to one side keeps its box (as wide as its
 * longest line) so the lines line up inside it.
 */
function textClip(m: JyText, text: string, c: JyClip | undefined, canvas: { width: number; height: number }, textFactor: number): Pick<Clip, "text" | "style" | "transform"> {
  let st: JyTextStyle | undefined;
  try { st = (JSON.parse(m.content) as { styles?: JyTextStyle[] }).styles?.[0]; } catch { st = undefined; }
  const scale = c?.scale?.x ?? 1;
  const size = st?.size ? Math.round((st.size * scale * JY_PX_PER_SIZE) / textFactor) : undefined;
  const px = (size ?? 96) * (Math.min(canvas.width, canvas.height) / 1080);
  const stroke = st?.strokes?.[0];
  const { font, bold } = fontLike(m.font_title, st?.font?.path ?? m.font_path);
  // 剪映 puts lines one em plus line_spacing em apart (measured: 0.8 → 1.78 em on its screenshot)
  const lineHeight = m.line_spacing && m.line_spacing > 0.01 ? Math.round(within(1 + m.line_spacing, 0.8, 3) * 100) / 100 : null;
  // 剪映 sets letters one em apart unless spaced; ours adds 0.02 em unless told, so an imported text says 0
  const letterSpacing = Math.round(within(m.letter_spacing ?? 0, -0.2, 1) * 1000) / 1000;
  const align = m.alignment === 0 ? "left" : m.alignment === 2 ? "right" : "center";
  const lines = text.split("\n");
  // a box as wide as 剪映's: its own fixed width, else the widest line (CJK one em each, as in 剪映) with a little room
  // and the stroke, so a title does not wrap where 剪映 keeps it on one line and a left-aligned one starts where it does
  const strokePx = stroke ? Math.min(20, (stroke.width ?? 0) * 50) * (px / (size ?? 96)) : 0;
  const alpha = Math.round(Math.max(0, Math.min(1, m.background_alpha ?? 0)) * 255);
  const background = m.background_color && alpha > 0 ? `${m.background_color.slice(0, 7)}${alpha.toString(16).padStart(2, "0")}` : null;
  // a background box keeps 0.35 em of padding each side inside the width (border-box)
  const widest = Math.max(...lines.map((l) => lineEms(l) + [...l].length * letterSpacing)) * px + (0.12 + (background ? 0.7 : 0)) * px + strokePx * 2;
  const width = within(m.fixed_width && m.fixed_width > 0 ? m.fixed_width / canvas.width : widest / canvas.width, 0.05, 1);
  const boxHeight = textBoxHeight({ size: size ?? 96, lineHeight }, text, canvas.width, canvas.height) * canvas.height;
  const ty = c?.transform?.y ?? -0.8;
  const shadow = m.has_shadow && (m.shadow_alpha ?? 1) > 0 && m.shadow_color ? { kind: "shadow" as const, color: m.shadow_color.slice(0, 7) } : null;
  return {
    text,
    style: {
      color: rgbToHex(st?.fill?.content?.solid?.color), font, bold, align,
      ...(size ? { size } : {}),
      strokeWidth: stroke ? Math.round(Math.min(20, (stroke.width ?? 0) * 50) * 10) / 10 : 0,
      ...(stroke?.content?.solid?.color ? { strokeColor: rgbToHex(stroke.content.solid.color) } : {}),
      // what this text does not have is said ("none"), or it would take it from the project's subtitle style
      lineHeight, letterSpacing, width: Math.round(width * 1000) / 1000, background, effect: shadow,
      // 剪映 positions the text centre in -1..1 (up is positive); ours anchors the bottom edge as a fraction from the top
      y: Math.round(Math.min(0.98, Math.max(0.04, (1 - ty) / 2 + boxHeight / 2 / canvas.height)) * 10_000) / 10_000,
    },
    ...(c?.transform?.x ? { transform: { x: Math.round((c.transform.x / 2) * 10_000) / 10_000, y: 0, scale: 1, rotation: 0, opacity: c.alpha ?? 1 } } : {}),
  };
}

/**
 * 剪映's placement as ours. 剪映 scales a picture from its size fitted into the canvas; we scale the main picture the same
 * way but a picture-in-picture from 40 % of the canvas width (core/visuals/layout.ts), so its scale is converted.
 */
function placement(c: JyClip | undefined, kind: Track["kind"], content: { width: number; height: number }, canvas: { width: number; height: number }): Clip["transform"] {
  if (!c) return undefined;
  const fitted = content.width && content.height ? content.width * Math.min(canvas.width / content.width, canvas.height / content.height) : canvas.width;
  const ours = kind === "overlay" ? canvas.width * OVERLAY_WIDTH : fitted;
  const turn = ((((c.rotation ?? 0) % 360) + 540) % 360) - 180;
  return { x: (c.transform?.x ?? 0) / 2, y: -(c.transform?.y ?? 0) / 2, scale: Math.round(((c.scale?.x ?? 1) * fitted) / ours * 10_000) / 10_000, rotation: Math.round(turn * 100) / 100, opacity: c.alpha ?? 1 };
}

/** What 剪映 has that a project here does not, in the words the person knows from 剪映. */
const LEFT_BEHIND: Array<[string, string]> = [["text_templates", "文字模板"], ["text_effect", "花字"], ["stickers", "贴纸"], ["effects", "特效"], ["filters", "滤镜"], ["adjusts", "调节"], ["transitions", "转场"], ["material_animations", "动画"]];

/** One sentence on what this draft has that does not come over (null when everything does). */
function leftBehind(d: JyDraft): string | null {
  const where = new Map<string, string>();
  for (const [kind, list] of Object.entries(d.materials as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    for (const m of list as Array<{ id?: string; type?: string; animations?: unknown[] }>) {
      if (!m.id) continue;
      // 花字 are effects of their own kind; an animation entry with no animation in it is not one
      if (kind === "material_animations" && !m.animations?.length) continue;
      where.set(m.id, kind === "effects" && m.type === "text_effect" ? "text_effect" : kind);
    }
  }
  const used = new Map<string, Set<string>>();
  const note = (id: string) => { const k = where.get(id); if (k) { if (!used.has(k)) used.set(k, new Set()); used.get(k)!.add(id); } };
  for (const t of d.tracks) for (const s of t.segments as Array<{ material_id: string; extra_material_refs?: string[] }>) {
    if (!["videos", "audios", "texts"].includes(where.get(s.material_id) ?? "")) note(s.material_id);
    for (const r of s.extra_material_refs ?? []) note(r);
  }
  const parts = LEFT_BEHIND.flatMap(([k, word]) => (used.get(k)?.size ? [`${word} ${used.get(k)!.size} 个`] : []));
  return parts.length ? `剪映里的${parts.join("、")}没有带过来` : null;
}

/** Read a draft as a project copy. The original draft is only read, never modified. */
export async function readDraft(folder: string): Promise<ImportedDraft> {
  const name = basename(folder);
  const side = join(folder, SIDE_CAR);
  const info = draftFile(folder);
  if (!info && !existsSync(side)) throw await notADraft(folder);
  let d: JyDraft;
  try {
    if (!info) throw new Error("no timeline file");
    d = (await readDraftJson(info)) as JyDraft;
  } catch (e) {
    if (existsSync(side)) {
      const project = (JSON.parse(await readFile(side, "utf8")) as { project: Project }).project;
      return { name, width: project.settings.width, height: project.settings.height, fps: project.settings.fps, assets: project.assets, tracks: [], warnings: [`无法读取剪映保存后的草稿，已按 ${PRODUCT.name} 导出时的版本恢复。`], project };
    }
    throw e;
  }
  const warnings: string[] = [];
  const missing: string[] = [];
  const left = leftBehind(d);
  const assets = new Map<string, Asset>();
  const textFactor = jyTextFactor(d.canvas_config?.width || 1920, d.canvas_config?.height || 1080);
  const assetFor = (m: { id: string; path: string; type: string; duration: number; width?: number; height?: number; has_audio?: boolean; material_name?: string; name?: string }, audio: boolean): Asset | null => {
    const path = m.path.replace(/^##_draftpath_placeholder_[^#]+_##/, folder);
    if (!existsSync(path)) { missing.push(path); return null; }
    const hit = [...assets.values()].find((a) => a.path === path);
    if (hit) return hit;
    const a: Asset = {
      id: `ast_jy_${m.id.slice(0, 8)}_${assets.size}`, kind: audio ? "audio" : m.type === "photo" ? "image" : "video", name: m.material_name ?? m.name ?? basename(path), path,
      duration: m.type === "photo" ? 5_000_000 : m.duration, width: m.width, height: m.height, hasAudio: audio || Boolean(m.has_audio),
      role: audio ? (m.type === "music" ? "music" : m.type === "sound" ? "sfx" : "voice") : m.type === "photo" ? "image" : "footage", tags: [],
    };
    assets.set(a.id, a);
    return a;
  };
  const vids = new Map((d.materials.videos ?? []).map((m) => [m.id, m]));
  const auds = new Map((d.materials.audios ?? []).map((m) => [m.id, m]));
  const texts = new Map((d.materials.texts ?? []).map((m) => [m.id, m]));
  const tracks: ImportedDraft["tracks"] = [];
  let seenMainVideo = false;
  const canvas = { width: d.canvas_config?.width || 1920, height: d.canvas_config?.height || 1080 };
  const canvases = new Map((d.materials.canvases ?? []).map((m) => [m.id, m]));
  const cutouts = new Set<string>();
  // our cut-out applies to every clip of a video: one 剪映 cut out in some places only is left as it is
  const uncut = new Set<string>();
  let background: string | undefined;
  let flipped = 0;
  let unlikeCanvas = 0;
  let photosCut = 0;
  for (const t of d.tracks) {
    const clips: Clip[] = [];
    // the first track of pictures is the main picture; the others lie over it
    let kind: Track["kind"] = t.type === "audio" ? "music" : t.type === "text" ? "caption" : seenMainVideo ? "overlay" : "video";
    for (const s of t.segments) {
      const base = { id: `clp_jy_${clips.length}_${tracks.length}`, start: s.target_timerange.start ?? 0, duration: s.target_timerange.duration, in: s.source_timerange?.start ?? 0, speed: s.speed ?? 1, volume: s.volume ?? 1, fadeIn: 0, fadeOut: 0 };
      const v = vids.get(s.material_id);
      const au = auds.get(s.material_id);
      const tx = texts.get(s.material_id);
      if (tx) {
        kind = tx.type === "subtitle" ? "caption" : "text";
        let text = "";
        try { text = (JSON.parse(tx.content) as { text: string }).text; } catch { text = tx.content; }
        clips.push({ ...base, in: 0, speed: 1, volume: 1, ...textClip(tx as JyText, text, s.clip, canvas, textFactor) });
      } else if (v) {
        const a = assetFor(v, false);
        if (!a) continue;
        const size = { width: v.width ?? a.width ?? 0, height: v.height ?? a.height ?? 0 };
        const mask = cropMask(v.crop, size);
        const content = mask ? { width: size.width / mask.zoom, height: size.width / mask.zoom / (mask.aspect ?? 1) } : size;
        if (s.clip?.flip?.horizontal || s.clip?.flip?.vertical) flipped++;
        if (v.matting?.flag && a.kind === "video") cutouts.add(a.id);
        else if (a.kind === "video") uncut.add(a.id);
        else if (v.matting?.flag) photosCut++;
        // the canvas behind the main picture: a colour for the whole project, a blur of the picture itself
        const cv = (s.extra_material_refs ?? []).map((r) => canvases.get(r)).find(Boolean);
        if (kind === "video" && cv?.type === "canvas_color" && cv.color && background === undefined) background = cv.color.slice(0, 7).toUpperCase();
        if (kind === "video" && cv?.type === "canvas_image") unlikeCanvas++;
        clips.push({ ...base, assetId: a.id, transform: placement(s.clip, kind, content, canvas), ...(mask ? { mask } : {}), ...(kind === "video" && cv?.type === "canvas_blur" ? { backdrop: "blur" as const } : {}) });
      } else if (au) {
        const a = assetFor(au, true);
        if (!a) continue;
        kind = a.role === "sfx" ? "sfx" : a.role === "voice" ? "voice" : "music";
        clips.push({ ...base, assetId: a.id });
      }
    }
    if (kind === "video" && clips.length) seenMainVideo = true;
    if (clips.length) tracks.push({ kind, name: t.name ?? kind, clips: clips.sort((x, y) => x.start - y.start) });
  }
  // only the densest subtitle track stays the auto-caption track; others (chapter titles etc.) become text
  const caps = tracks.filter((t) => t.kind === "caption").sort((a, b) => b.clips.length - a.clips.length);
  for (const t of caps.slice(1)) t.kind = "text";
  // captions wrap by the caption style, not each line's own box (and one shared style is lifted from them)
  if (caps[0]) caps[0].clips = caps[0].clips.map((c) => (c.style?.width === undefined ? c : { ...c, style: (({ width: _w, ...st }) => st)(c.style) }));
  const LABEL: Record<Track["kind"], string> = { caption: "字幕", text: "文字", overlay: "画中画", video: "主画面", voice: "人声", music: "音乐", sfx: "音效" };
  for (const t of tracks) if (!t.name || t.name in LABEL) t.name = LABEL[t.kind];
  const partlyCut = [...cutouts].filter((id) => uncut.has(id));
  for (const id of partlyCut) cutouts.delete(id);
  const unshown = [flipped ? `镜像翻转 ${flipped} 个` : "", unlikeCanvas ? `图片画布背景 ${unlikeCanvas} 个` : "", photosCut ? `照片的智能抠像 ${photosCut} 个` : "", partlyCut.length ? `只在部分片段抠像的视频 ${partlyCut.length} 个的抠像` : ""].filter(Boolean);
  if (left) warnings.push(unshown.length ? left.replace(/没有带过来$/, `、${unshown.join("、")}没有带过来`) : left);
  else if (unshown.length) warnings.push(`剪映里的${unshown.join("、")}没有带过来`);
  if (missing.length) warnings.push(`有 ${missing.length} 个素材找不到，没有带过来：${missing.slice(0, 3).map((p) => basename(p)).join("、")}${missing.length > 3 ? " 等" : ""}`);
  return {
    name, width: canvas.width, height: canvas.height, fps: d.fps ?? 30, assets: [...assets.values()], tracks, warnings,
    ...(background && /^#[0-9A-F]{6}$/.test(background) && background !== "#000000" ? { background } : {}),
    ...(cutouts.size ? { cutouts: [...cutouts] } : {}),
  };
}

export { clipEnd };
