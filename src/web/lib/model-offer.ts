import { t } from "../../core/i18n/index.ts";
import type { ModelOffer } from "../../server/enhance/packs.ts";

export type DownloadStage = "loading" | "ask" | "running" | "failed" | "done" | "declined";

/** 262 MB / 1.5 GB */
export const sizeText = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

export function waitText(seconds: number): string {
  return seconds < 60 ? t("editor.chat.model.waitUnder") : t("editor.chat.model.waitAbout", { n: Math.round(seconds / 60) });
}

export function offerRows(o: ModelOffer): Array<[string, string]> {
  return [[t("editor.chat.model.rowName"), o.name], [t("editor.chat.model.rowSize"), sizeText(o.size)], ...(o.seconds === undefined ? [] : [[t("editor.chat.model.rowTime"), waitText(o.seconds)] as [string, string]]), [t("editor.chat.model.rowPurpose"), o.purpose]];
}

/** Where the card stands: from the pack as the server has it and what the user answered in the chat. */
export function downloadStage(pack: { installed: boolean; download: { status: string } | null } | null, answer: string | undefined): DownloadStage {
  if (!pack) return "loading";
  if (pack.installed) return "done";
  if (pack.download) return pack.download.status === "error" ? "failed" : "running";
  return answer ? "declined" : "ask";
}
