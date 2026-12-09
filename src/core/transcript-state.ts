import type { Asset } from "./model.ts";
import type { TaskView } from "./tasks.ts";

/**
 * Where an asset's transcript stands, the same for every page and the AI:
 * - done: it has words
 * - running: being recognized (or waiting its turn)
 * - interrupted: the app stopped while it was being recognized 「上次没识别完」: retry it
 * - failed: recognition failed 「上次识别失败」
 * - todo: it has speech and was never recognized
 * - none: nothing to recognize (a picture, a video without sound, music or a sound effect)
 * Only "none" means there is no sound: an asset cut off halfway is never shown as if it had none.
 */
export type TranscriptState = "done" | "running" | "interrupted" | "failed" | "todo" | "none";

/** the kind of the recognition task (src/server/services.ts); each of its parts is one asset */
export const TRANSCRIBE_KIND = "transcribe";

type AssetFacts = Pick<Asset, "id" | "kind" | "hasAudio" | "role" | "words" | "tags">;
type TaskFacts = Pick<TaskView, "kind" | "status" | "parts" | "createdAt">;

/** has speech that recognition could turn into words */
export function hasSpeech(a: Pick<Asset, "kind" | "hasAudio" | "role">): boolean {
  if (a.kind === "video") return Boolean(a.hasAudio);
  return a.kind === "audio" && a.role !== "music" && a.role !== "sfx";
}

/** `tasks`: the project's tasks as GET /api/tasks?topic=<project> gives them (any order; other kinds are ignored) */
export function transcriptState(asset: AssetFacts, tasks: readonly TaskFacts[]): TranscriptState {
  const mine = tasks
    .filter((t) => t.kind === TRANSCRIBE_KIND && t.parts?.some((p) => p.id === asset.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const partOf = (t: TaskFacts) => t.parts!.find((p) => p.id === asset.id)!;
  if (mine.some((t) => (t.status === "queued" || t.status === "running") && partOf(t).status !== "done")) return "running";
  if (asset.words?.length) return "done";
  if (!hasSpeech(asset)) return "none";
  // the latest recognition of this asset says how it ended
  const last = mine.find((t) => t.status !== "queued" && t.status !== "running");
  if (last?.status === "interrupted" && partOf(last).status !== "done") return "interrupted";
  if (asset.tags.includes("asr-failed")) return "failed";
  return "todo";
}
