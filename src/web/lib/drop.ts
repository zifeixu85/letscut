import { api } from "./api.ts";

declare global {
  interface Window {
    aicutDesktop?: {
      pathForFile?: (file: File) => string;
      claimExternalFollow?: (rev: number) => Promise<boolean>;
    };
  }
}

const MEDIA = /\.(mp4|m4v|mov|webm|mkv|avi|mts|mp3|wav|m4a|aac|ogg|flac|aiff?|jpe?g|png|webp|gif|heic)$/i;

/** True when a drag carries files (not text or an in-app asset). */
export const dragHasFiles = (e: DragEvent | React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * Absolute paths of dropped files. Browsers hide paths, so the local server finds each file on this Mac by
 * name, size and modification time (the desktop shell can answer directly when it exposes pathForFile).
 */
export async function droppedPaths(list: FileList | File[]): Promise<{ paths: string[]; missing: string[]; skipped: string[] }> {
  const files = Array.from(list);
  const media = files.filter((f) => MEDIA.test(f.name));
  const skipped = files.filter((f) => !MEDIA.test(f.name)).map((f) => f.name);
  const direct = media.map((f) => { try { return window.aicutDesktop?.pathForFile?.(f) || null; } catch { return null; } });
  const ask = media.filter((_, i) => !direct[i]);
  const found = ask.length ? (await api.locateFiles(ask.map((f) => ({ name: f.name, size: f.size, modified: f.lastModified })))).paths : [];
  let k = 0;
  const paths: string[] = [];
  const missing: string[] = [];
  media.forEach((f, i) => {
    const p = direct[i] ?? found[k++] ?? null;
    if (p) paths.push(p); else missing.push(f.name);
  });
  return { paths, missing, skipped };
}
