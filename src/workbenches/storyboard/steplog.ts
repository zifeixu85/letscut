import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { boards } from "../../server/storyboard/store.ts";

/**
 * 每一步什么时候开始、结束（分镜目录里的 steps.jsonl，一步一行）：真用的时候慢了或停了，看得出卡在哪一步
 * （比如出方向多等了几分钟、生成成品停在配乐，没有记录就看不出来）。写不了不影响正事。
 */
export async function stepLog(id: string, step: string, extra: Record<string, unknown> = {}): Promise<void> {
  try {
    const dir = await boards().filesDir(id);
    await mkdir(dir, { recursive: true });
    await appendFile(join(dir, "steps.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), step, ...extra })}\n`);
  } catch (e) {
    console.warn("storyboard: the step log was not written", e);
  }
}

/** 步骤日志里最后一条以 prefix 开头的步骤名（还没有日志、读不了是 undefined） */
export async function lastStep(id: string, prefix: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await readFile(join(await boards().filesDir(id), "steps.jsonl"), "utf8");
  } catch (e) {
    // no log yet (never made into a film on this Mac) is the usual case; anything else is worth a line in the log
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.warn("storyboard: the step log could not be read", e);
    return undefined;
  }
  const steps = text.trim().split("\n").map((l) => {
    try {
      return (JSON.parse(l) as { step?: unknown }).step;
    } catch {
      return undefined; // a line cut off by a crash: the others still say where it was
    }
  });
  return steps.filter((x): x is string => typeof x === "string" && x.startsWith(prefix)).at(-1);
}
