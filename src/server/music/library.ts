import { copyFile, mkdir, readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { z } from "zod";
import { jsonFile } from "../base/json-file.ts";
import { DATA_ROOT } from "../config.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * The「AI 音乐」library: every generated piece, kept once with a note beside it (prompt, model, length, tempo, what
 * it cost, licence, when), so any project of this user can use it again for free. Never shared across users.
 */

export const LIBRARY_DIR = join(DATA_ROOT, "generated", "music");

export interface LibraryNote {
  title: string;
  prompt: string;
  model: string;
  seconds: number;
  bpm?: number;
  /** null: could not be checked on this Mac */
  vocals: boolean | null;
  credits?: number;
  license: { commercial: boolean | null; note?: string };
  source: string;
  projectId: string;
  createdAt: string;
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|\s，。！？、「」]+/g, "").slice(0, 24) || "AI音乐";

/** Copy a generated file into the library with its note; the same file again returns the earlier copy. */
export async function keepInLibrary(file: string, note: LibraryNote, id: string): Promise<string> {
  await mkdir(LIBRARY_DIR, { recursive: true });
  const day = note.createdAt.slice(0, 10).replaceAll("-", "");
  const dest = join(LIBRARY_DIR, `${day}-${safe(note.title)}-${id}${extname(file) || ".mp3"}`);
  if (!existsSync(dest)) await copyFile(file, dest);
  await writeAtomic(`${dest}.json`, JSON.stringify(note, null, 2));
  return dest;
}

/** Everything in the library, newest first. */
export async function listLibrary(): Promise<Array<{ path: string; note: LibraryNote }>> {
  if (!existsSync(LIBRARY_DIR)) return [];
  const names = (await readdir(LIBRARY_DIR)).filter((n) => n.endsWith(".json")).sort().reverse();
  const out: Array<{ path: string; note: LibraryNote }> = [];
  for (const n of names) {
    const path = join(LIBRARY_DIR, n.slice(0, -".json".length));
    if (!existsSync(path)) continue;
    try { out.push({ path, note: JSON.parse(await readFile(join(LIBRARY_DIR, n), "utf8")) as LibraryNote }); } catch { /* a damaged note: skip it */ }
  }
  return out;
}

/**
 * Pieces that were paid for and put in their project but could not be copied into the library (2026-11-13 review:
 * the failure used to be dropped, so a paid piece never showed up in the library and nobody knew). Kept here and
 * tried again at the next start and before the next piece is kept.
 */
const PENDING_FILE = join(DATA_ROOT, "generated", "music-pending.json");
const Pending = z.object({ file: z.string(), id: z.string(), note: z.record(z.string(), z.unknown()), reason: z.string(), at: z.string() });
const pending = jsonFile<Array<z.infer<typeof Pending>>>({ path: PENDING_FILE, schema: z.array(Pending), fallback: () => [] });

const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/**
 * Keep a generated piece in the library; when that fails, say so (the piece is in its project already) and remember
 * it to try again. Never throws: the generation it belongs to was paid and succeeded.
 */
export async function saveToLibrary(file: string, note: LibraryNote, id: string): Promise<{ path?: string; warning?: string }> {
  try {
    const path = await keepInLibrary(file, note, id);
    void retryPendingLibrary().catch((e: unknown) => console.error("AI 音乐库：补存失败", e));
    return { path };
  } catch (e) {
    const reason = why(e);
    console.error(`AI 音乐库：「${note.title}」没能存进去（${reason}），记下来下次再存`);
    await pending.update((list) => [...list.filter((x) => x.id !== id), { file, id, note: { ...note }, reason, at: new Date().toISOString() }])
      .catch((err: unknown) => console.error("AI 音乐库：连「下次再存」也没记下", err));
    return { warning: `已放进这个项目，但没能存进 AI 音乐库（${reason}）：下次启动时会再存一次` };
  }
}

let retrying: Promise<number> | null = null;

/** Try the pieces that could not be kept before; returns how many are in the library now. One run at a time. */
export function retryPendingLibrary(): Promise<number> {
  retrying ??= (async () => {
    const list = await pending.read();
    if (!list.length) return 0;
    const done = new Set<string>();
    let kept = 0;
    for (const p of list) {
      if (!existsSync(p.file)) {
        console.error(`AI 音乐库：「${String(p.note.title)}」的原文件已经不在了（${p.file}），不再补存`);
        done.add(p.id);
        continue;
      }
      try {
        await keepInLibrary(p.file, p.note as unknown as LibraryNote, p.id);
        done.add(p.id);
        kept += 1;
      } catch (e) {
        console.error(`AI 音乐库：「${String(p.note.title)}」还是存不进去（${why(e)}）`);
      }
    }
    if (done.size) await pending.update((cur) => cur.filter((x) => !done.has(x.id)));
    return kept;
  })().finally(() => { retrying = null; });
  return retrying;
}
