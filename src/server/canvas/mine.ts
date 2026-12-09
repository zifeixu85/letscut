import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { nanoid } from "nanoid";
import { MyAsset } from "../../core/canvas/anchors.ts";
import { DATA_ROOT } from "../config.ts";
import { writeAtomic } from "../base/json-file.ts";
import { AppError } from "../base/app-error.ts";

/**
 * 「我的资产」（跨项目）：DATA_ROOT/anchors/anchors.json，图片复制在 files/ 里（按内容命名，同一张只存一份）。
 * 不进哪个项目的撤销；拿进项目时复制成那个项目的素材，之后改「我的资产」不会悄悄改掉旧片子（只提示有新版）。
 */

export const MINE_DIR = join(DATA_ROOT, "anchors");
const FILE = join(MINE_DIR, "anchors.json");
const FILES = join(MINE_DIR, "files");
const PICTURE = /\.(png|jpe?g|webp|gif|heic)$/i;

let chain: Promise<unknown> = Promise.resolve();
/** 一次只有一个人在写这个文件 */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

export async function readMine(): Promise<MyAsset[]> {
  try {
    const raw: unknown = JSON.parse(await readFile(FILE, "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((x) => { const r = MyAsset.safeParse(x); return r.success ? [r.data] : []; });
  } catch {
    return [];
  }
}

const writeAll = async (list: readonly MyAsset[]): Promise<void> => {
  await mkdir(MINE_DIR, { recursive: true });
  await writeAtomic(FILE, JSON.stringify(list, null, 1));
};

/** 复制一张图进「我的资产」，返回保存的路径（同样内容只存一份）；不是图片就拒绝 */
export async function keepPicture(source: string): Promise<string> {
  if (!PICTURE.test(source)) throw new AppError("canvas.server.minePicturesOnly");
  const data = await readFile(source);
  const name = `${createHash("sha256").update(data).digest("hex").slice(0, 16)}${extname(source).toLowerCase()}`;
  const into = join(FILES, name);
  if (!existsSync(into)) {
    await mkdir(FILES, { recursive: true });
    await copyFile(source, into);
  }
  return into;
}

/** 这个路径是不是「我的资产」里存的图（只给这些开文件、只导入这些） */
export const isMineFile = (path: string): boolean => {
  const full = resolve(path);
  return full.startsWith(`${resolve(FILES)}${sep}`) && PICTURE.test(full) && existsSync(full);
};

/** 我的资产里的一张图按文件名找（地址里只放文件名，不放绝对路径）；名字不对或不在是 null */
export function mineFileByName(name: string): string | null {
  if (!/^[a-f0-9]{16}\.(png|jpe?g|webp|gif|heic)$/i.test(name)) return null;
  const full = join(FILES, name);
  return isMineFile(full) ? full : null;
}

export interface MineInput { kind: string; name: string; look?: string; pictures: string[]; state?: string; stateOf?: string }

/** 存进我的资产（图片先复制一份） */
export function addMine(input: MineInput): Promise<MyAsset> {
  return serial(async () => {
    const files = await Promise.all(input.pictures.slice(0, 12).map(keepPicture));
    const asset = MyAsset.parse({ id: `my_${nanoid(8)}`, kind: input.kind, name: input.name, look: input.look ?? "", files, ...(input.state ? { state: input.state } : {}), ...(input.stateOf ? { stateOf: input.stateOf } : {}), rev: 1, at: new Date().toISOString() });
    await writeAll([...(await readMine()), asset]);
    return asset;
  });
}

/** 改一条：外观（种类、描述、图片）变了 rev 加 1 */
export function updateMine(id: string, patch: Partial<Pick<MineInput, "kind" | "name" | "look" | "pictures">>): Promise<MyAsset> {
  return serial(async () => {
    const list = await readMine();
    const old = list.find((a) => a.id === id);
    if (!old) throw new AppError("canvas.server.noMine", { status: 404 });
    const files = patch.pictures ? await Promise.all(patch.pictures.slice(0, 12).map(keepPicture)) : old.files;
    const next: MyAsset = { ...old, ...(patch.kind ? { kind: patch.kind } : {}), ...(patch.name ? { name: patch.name } : {}), ...(patch.look !== undefined ? { look: patch.look } : {}), files };
    const looksChanged = next.kind !== old.kind || next.look !== old.look || JSON.stringify(next.files) !== JSON.stringify(old.files);
    const saved = { ...next, rev: looksChanged ? old.rev + 1 : old.rev };
    await writeAll(list.map((a) => (a.id === id ? saved : a)));
    return saved;
  });
}

/** 删一条（图片留着：拿进项目的那些已经各自复制过了） */
export function removeMine(id: string): Promise<void> {
  return serial(async () => { await writeAll((await readMine()).filter((a) => a.id !== id)); });
}
