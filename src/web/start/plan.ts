/**
 * What happens when 「开始」 is pressed on the home page: the project's name and shape, which files are imported
 * into it, which ride with the first chat message, and that message. Pure, so the rules are tested on their own.
 */
import { t } from "../../core/i18n/index.ts";

/** 尺寸 in the home composer: "auto" follows the footage, or what the user said, or 16:9. */
export type StartSize = "auto" | "16:9" | "9:16" | "1:1" | "4:3";
export type StartAspect = Exclude<StartSize, "auto">;
export type StartKind = "video" | "audio" | "image" | "file";

/** A file waiting in the composer. `path` is known when the file was picked, or found on this Mac after a drop. */
export interface StartFile {
  key: string;
  name: string;
  kind: StartKind;
  path?: string;
  size?: number;
}

export interface StartScene {
  name: string;
  aspect: StartAspect;
}

export interface StartInput {
  text: string;
  files: readonly StartFile[];
  size: StartSize;
  scene?: StartScene;
  /** for naming a project that has nothing else to be named after, e.g. 「11月10日」 */
  today: string;
  /** 「先多看几种」: the project opens on the canvas and the AI prepares versions there (canvas_propose) */
  explore?: boolean;
}

export interface StartPlan {
  title: string;
  /** the shape the project is created with */
  aspect: StartAspect;
  /** absolute paths imported into the project (originals stay read-only) */
  media: string[];
  /** files that go out with the first message: documents, and media the browser could not locate */
  chatFiles: StartFile[];
  /** set right after creating: "footage" = the first footage added decides; a size = it wins over the footage */
  canvas: StartAspect | "footage" | null;
  /** the first chat message; null = just open the editor */
  message: string | null;
  /**
   * the editor view the project opens on: 「先多看几种」 → canvas; only words, no footage → storyboard
   * (只说一句话、没给素材，默认进分镜); null = where it would anyway (the timeline)
   */
  view: "canvas" | "storyboard" | null;
}

export const SIZE_OPTIONS: ReadonlyArray<{ id: StartSize; label: string; note: string }> = [
  { id: "auto", label: t("start.size.auto"), note: t("start.size.autoNote") },
  { id: "16:9", label: t("start.size.16:9"), note: t("start.size.16:9.note") },
  { id: "9:16", label: t("start.size.9:16"), note: t("start.size.9:16.note") },
  { id: "1:1", label: t("start.size.1:1"), note: t("start.size.1:1.note") },
  { id: "4:3", label: t("start.size.4:3"), note: t("start.size.4:3.note") },
];

const VIDEO = /\.(mp4|m4v|mov|webm|mkv|avi|mts)$/i;
const AUDIO = /\.(mp3|wav|m4a|aac|ogg|flac|aiff?)$/i;
const IMAGE = /\.(png|jpe?g|webp|gif|heic|heif|bmp|tiff?)$/i;

const TITLE_MAX = 24;
/** The AI still gets a turn when only documents were attached. */
const FILES_ONLY_MESSAGE = t("start.filesOnly");
/** 「先多看几种」 tells the AI where to work: on the canvas, prepared for the user to send */
const EXPLORE_NOTE = t("start.exploreNote");

export function kindOfName(name: string): StartKind {
  if (VIDEO.test(name)) return "video";
  if (AUDIO.test(name)) return "audio";
  if (IMAGE.test(name)) return "image";
  return "file";
}

const isMedia = (f: StartFile): boolean => f.kind !== "file";
const stem = (name: string): string => name.replace(/\.[^.]+$/, "");

function titleOf(text: string, media: readonly StartFile[], scene: StartScene | undefined, today: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line) return line.length > TITLE_MAX ? line.slice(0, TITLE_MAX) : line;
  if (media[0]) return stem(media[0].name);
  if (scene) return `${scene.name} · ${today}`;
  return t("home.untitled");
}

export function planStart(input: StartInput): StartPlan {
  const text = input.text.trim();
  const imported = input.files.filter((f) => isMedia(f) && f.path);
  const chatFiles = input.files.filter((f) => !isMedia(f) || !f.path);
  const media = imported.map((f) => f.path as string);
  const explicit = input.size === "auto" ? null : input.size;

  const aspect: StartAspect = explicit ?? (media.length ? "16:9" : input.scene?.aspect ?? "16:9");
  let canvas: StartPlan["canvas"] = null;
  if (explicit && media.length) canvas = explicit;
  else if (!explicit && !media.length && !input.scene) canvas = "footage";

  const said = text ? text : chatFiles.length ? FILES_ONLY_MESSAGE : null;
  const message = said && input.explore ? `${said}\n\n${EXPLORE_NOTE}` : said;
  // footage = any picture, video or sound, found on this Mac or not; documents (a script) are not footage
  const footage = input.files.some(isMedia);
  const view: StartPlan["view"] = input.explore ? "canvas" : text && !footage ? "storyboard" : null;
  return { title: titleOf(text, imported, input.scene, input.today), aspect, media, chatFiles, canvas, message, view };
}

export function canStart(input: { text: string; files: readonly StartFile[]; scene?: StartScene }): boolean {
  return Boolean(input.text.trim() || input.files.length || input.scene);
}
