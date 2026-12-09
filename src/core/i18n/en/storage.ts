import { BRAND } from "../brand.ts";
import type { Shape } from "../types.ts";
import type { storage as zh } from "../zh/storage.ts";

export const storage = {
  title: "Storage",
  recalc: "Recalculate",
  summaryWith: (p: { size: string }) => `${BRAND} data takes ${p.size} in total. Cleaned items go to the Trash; space is freed once you empty it.`,
  summary: "Cleaned items go to the Trash; space is freed once you empty it.",
  calculating: "Calculating. This reads the other editor's project files, so the first time takes a few seconds…",
  prores: "ProRes copies for other editors",
  proresFree: "No project is using them. They're rebuilt automatically the next time you export to another editor.",
  proresFreeInUse: (p: { size: string }) => `No project is using them. They're rebuilt automatically the next time you export to another editor. Another ${p.size} is in use by projects and won't be touched.`,
  tools: "Tools installed by the AI",
  toolsHint: "Python environments and download caches the AI installed in your projects. It reinstalls them when needed.",
  exports: "Exported videos",
  exportsHint: "Every version is kept and never deleted automatically. To delete one, use the project's export history.",
  cache: "Cache",
  cacheHint: "Thumbnails, waveforms and voiceover cache. Some projects of other editors need it, so it isn't cleaned here.",
  toTrash: "Move to Trash",
  clean: "Clean",
  cleaning: "Cleaning…",
  done: (p: { size: string }) => `Moved ${p.size} to the Trash. Space is freed once you empty it.`,
  "server.exporting": "Exporting to the editor; clean up after it finishes",
  "server.chatting": "An AI is working; clean up after it finishes",
  "server.cleaning": "Cleaning, please wait",
  "server.noDraftsFolder": "The drafts folder wasn't found, so it's unclear which copies the drafts use. Nothing was cleaned this time",
  "server.unreadDrafts": (p: { n: number }) => `${p.n} ${p.n === 1 ? "draft" : "drafts"} couldn't be read, so it's unclear which copies the drafts use. Nothing was cleaned this time`,
} satisfies Shape<typeof zh>;
