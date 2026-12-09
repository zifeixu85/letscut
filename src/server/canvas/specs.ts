import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SPEC_ID } from "../../core/canvas/model.ts";
import type { ProjectStore } from "../store.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * 画布上代码视频的做法（ShotSpec）：存在项目目录里的 canvas/specs/<id>.json，卡上只记 id（CanvasItem.spec）。
 * - 跟着项目目录走：复制、备份、导出整个项目目录时一起带上。
 * - 只读：id 是内容的 sha256 前 16 位，同样的内容只存一份，写过就不再改；重渲出新卡、新 spec。
 * - 不进撤销：撤销回到旧卡时，旧 spec 还在原处。删卡也不删 spec（撤销可能要它回来）。
 */

export const specDir = (store: ProjectStore, projectId: string): string => join(store.projectDir(projectId), "canvas", "specs");

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** 内容一样，id 就一样（键的顺序不算） */
export const specId = (spec: Readonly<Record<string, unknown>>): string => createHash("sha256").update(stable(spec)).digest("hex").slice(0, 16);

/** 存一份 spec，返回 id；已经存过就不再写 */
export async function saveSpec(store: ProjectStore, projectId: string, spec: Readonly<Record<string, unknown>>): Promise<string> {
  const id = specId(spec);
  const dir = specDir(store, projectId);
  const file = join(dir, `${id}.json`);
  if (existsSync(file)) return id;
  await mkdir(dir, { recursive: true });
  await writeAtomic(file, JSON.stringify(spec));
  return id;
}

/** 读一份 spec；id 不对或文件不在是 null */
export async function readSpec(store: ProjectStore, projectId: string, id: string): Promise<Record<string, unknown> | null> {
  if (!SPEC_ID.test(id)) return null;
  try {
    const raw: unknown = JSON.parse(await readFile(join(specDir(store, projectId), `${id}.json`), "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
