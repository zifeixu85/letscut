import { PRODUCT } from "../../core/product.ts";
import { readFileSync, unlinkSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { stillRunning } from "./leftovers.ts";

/**
 * One server per data folder: two servers on one AICUT_HOME each keep the projects in memory and
 * write over each other. A server takes `<dir>/server.lock` before it starts; the file says which process holds it
 * (pid, and when it started, so a pid reused by another program is not taken for it — the same check as
 * base/leftovers.ts) and on which port it answers.
 * - Free, or held by a process that is gone (or by a pid now running something else), or not readable: taken.
 * - Held by a server that answers on its port: refused at once, saying which one.
 * - Held by a server that is still there but no longer answers (stopping: it closes its port first, base/shutdown.ts):
 *   waited for, `waitMs` at most. So replacing a server (SIGTERM the old one, start the new one) and the MCP plugin
 *   starting one while the desktop app's is going away both work.
 * The lock is let go when the process exits (a crash leaves it; the next start sees its holder is gone).
 */

const Holder = z.object({ pid: z.number().int().positive(), startedAt: z.number(), port: z.number().int() });
export type LockHolder = z.infer<typeof Holder>;

export type TakeLock = { ok: true; release: () => void } | { ok: false; holder: LockHolder; message: string };

/** does a server answer on this port as that process (its /api/health says the same pid) */
export async function answering(holder: LockHolder): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${holder.port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await r.json()) as { app?: string; pid?: number };
    return body.app === "ai-cut" && body.pid === holder.pid;
  } catch {
    return false;
  }
}

/** the lock file's text (null when there is none) and its holder (null when it cannot be read) */
async function readLock(file: string): Promise<{ text: string | null; holder: LockHolder | null }> {
  const text = await readFile(file, "utf8").catch(() => null); // not there (just let go): read as free
  if (text === null) return { text, holder: null };
  try {
    return { text, holder: Holder.parse(JSON.parse(text)) };
  } catch {
    return { text, holder: null };
  }
}

/**
 * Remove a lock whose holder is gone, only if it is still that same file: two servers starting at once may both find
 * it stale, and the second must not remove the lock the first has just written. A short guard file makes the check
 * and the removal one step; a guard left by a crash (older than 10 s) is cleared.
 */
async function clearStale(file: string, staleText: string): Promise<void> {
  const guard = `${file}.takeover`;
  try {
    await writeFile(guard, String(process.pid), { flag: "wx" });
  } catch (e) {
    if ((e as { code?: string }).code !== "EEXIST") throw e;
    const s = await stat(guard).catch(() => null); // gone meanwhile: the other one finished
    if (s && Date.now() - s.mtimeMs > 10_000) await rm(guard, { force: true });
    return;
  }
  try {
    if ((await readLock(file)).text === staleText) await rm(file, { force: true });
  } finally {
    await rm(guard, { force: true });
  }
}

export interface TakeOptions {
  /** the port this server will answer on (written down for the next one to check) */
  port: number;
  /** how long to wait for a holder that is there but no longer answering */
  waitMs?: number;
  /** tests: whether the holder answers (default: its /api/health) */
  answers?: (holder: LockHolder) => Promise<boolean>;
}

export async function takeDataLock(dir: string, opts: TakeOptions): Promise<TakeLock> {
  const file = join(dir, "server.lock");
  const me: LockHolder = { pid: process.pid, startedAt: Date.now() - Math.round(process.uptime() * 1000), port: opts.port };
  const answers = opts.answers ?? answering;
  const until = Date.now() + (opts.waitMs ?? 20_000);
  await mkdir(dir, { recursive: true });
  for (;;) {
    try {
      await writeFile(file, JSON.stringify(me), { flag: "wx" });
      return { ok: true, release: () => release(file, me) };
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
    }
    const { text, holder } = await readLock(file);
    if (text === null) continue; // let go meanwhile: try again
    if (!holder || !(await stillRunning(holder))) {
      // gone (or unreadable): cleared, then taken; of two starting at once one wins
      await clearStale(file, text);
      continue;
    }
    if (await answers(holder)) return { ok: false, holder, message: refused(dir, holder) };
    if (Date.now() >= until) return { ok: false, holder, message: `${refused(dir, holder)}（它已经不回应了，但进程还在；等了 ${Math.round((opts.waitMs ?? 20_000) / 1000)} 秒没退出）` };
    await new Promise((r) => setTimeout(r, 250));
  }
}

const refused = (dir: string, h: LockHolder): string =>
  `数据目录 ${dir} 正被另一个 ${PRODUCT.name} 服务使用（进程 ${h.pid}，端口 ${h.port}）。两个服务用同一个数据目录会互相覆盖项目，这个不再启动`;

/** let go of the lock, only if it is still this process's (a later server may have taken it over) */
function release(file: string, me: LockHolder): void {
  try {
    const now = JSON.parse(readFileSync(file, "utf8")) as Partial<LockHolder>;
    if (now.pid === me.pid && now.startedAt === me.startedAt) unlinkSync(file);
  } catch {
    // already gone, or someone else's now: nothing to let go
  }
}
