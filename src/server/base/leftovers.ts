import { existsSync, unlinkSync } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { onStartedChange, run, signalGroup, startedProcesses } from "../process.ts";
import { writeAtomic } from "./json-file.ts";
import { windowsProcesses } from "./os.ts";

/**
 * What a server that crashed left running (步骤 D). A clean stop ends everything the server started
 * (base/shutdown.ts, process.ts); a crash, a SIGKILL or a power cut does not, and its ffmpeg, renderers or agents go on.
 *
 * - While it runs, the server keeps the processes it started in a file of its own in the app's data folder
 *   (`<dir>/processes-<server pid>.json`), written whole each time; a clean exit deletes it.
 * - At the next start, every other server's file is read. A server still running (its pid there, started when the file
 *   says) is left alone. For a server that is gone, a process is stopped, with the group it leads, only when all of
 *   these hold: it is still there, it started when the file says (to the second), it is the program the file names,
 *   and it still leads its own group. Anything else is left as it is: better one left running than one wrong process
 *   stopped. A file that cannot be read, or does not have the expected shape, is not acted on at all.
 */

const VERSION = 1;
const Entry = z.object({ pid: z.number().int().positive(), cmd: z.string().min(1), startedAt: z.number() });
const Record = z.object({ schemaVersion: z.literal(VERSION), server: Entry, processes: z.array(Entry) });
type Entry = z.infer<typeof Entry>;

const FILE = /^processes-(\d+)\.json$/;
/** a started process's real start time (from ps, whole seconds) against the time the server wrote down just after */
const EARLIER_MS = 2000;
const LATER_MS = 1000;

const fileOf = (dir: string, pid: number) => join(dir, `processes-${pid}.json`);

/** Keep this server's started processes in `dir` until it exits (index.ts calls it once, at start). */
export function keepProcessRecord(dir: string): () => void {
  const file = fileOf(dir, process.pid);
  const server: Entry = { pid: process.pid, cmd: process.execPath, startedAt: Date.now() - Math.round(process.uptime() * 1000) };
  let writing = false;
  let again = false;
  const write = async (): Promise<void> => {
    if (writing) { again = true; return; }
    writing = true;
    try {
      do {
        again = false;
        const processes = startedProcesses().map(({ pid, exe, startedAt }) => ({ pid, cmd: exe, startedAt }));
        await mkdir(dir, { recursive: true });
        await writeAtomic(file, JSON.stringify({ schemaVersion: VERSION, server, processes }));
      } while (again);
    } catch (e) {
      process.stderr.write(`没能记下起的进程（${file}）：${String(e)}\n`);
    } finally {
      writing = false;
    }
  };
  const stop = onStartedChange(() => void write());
  void write();
  const atExit = () => { try { unlinkSync(file); } catch { /* not written yet, or already gone */ } };
  // a clean exit: everything it started has been ended (process.ts), nothing for the next start to look at
  process.on("exit", atExit);
  return () => { stop(); process.off("exit", atExit); atExit(); };
}

interface Seen { pid: number; pgid: number; startedAt: number; args: string }

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** ps's start time ("Fri Nov 13 18:41:36 2026", local time, LC_ALL=C) as epoch ms; NaN when it is not that */
export function psStart(text: string): number {
  const m = /^\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(text.trim());
  const month = m ? MONTHS.indexOf(m[1]!) : -1;
  if (!m || month < 0) return Number.NaN;
  return new Date(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])).getTime();
}

/**
 * the processes among `pids` that are there now, as ps sees them. null: the list could not be read (only on Windows:
 * PowerShell blocked or failed), which is 「not known」 and never 「none of them there」
 */
async function look(pids: number[]): Promise<Map<number, Seen> | null> {
  const out = new Map<number, Seen>();
  if (!pids.length) return out;
  // Windows has no ps: the same four facts from its process list (start time, command line; pgid is the pid)
  if (process.platform === "win32") return windowsProcesses(pids);
  // exit code 1 when none of them is there
  const r = await run("/bin/ps", ["-o", "pid=,pgid=,lstart=,args=", "-p", pids.join(",")], { check: false, env: { ...process.env, LC_ALL: "C" } });
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), { pid: Number(m[1]), pgid: Number(m[2]), startedAt: psStart(m[3]!), args: m[4]!.trim() });
  }
  return out;
}

const sameStart = (seen: Seen, e: Entry): boolean => seen.startedAt >= e.startedAt - EARLIER_MS && seen.startedAt <= e.startedAt + LATER_MS;

/** the program the record names: its command line starts with it, or runs it (a script through its interpreter) */
export function runsCommand(args: string, cmd: string): boolean {
  return args === cmd || args.startsWith(`${cmd} `) || args.endsWith(` ${cmd}`) || args.includes(` ${cmd} `);
}

/** all four hold: there, started then, the program named, still leading its own group */
const isOurs = (seen: Seen | undefined, e: Entry): boolean => Boolean(seen && seen.pgid === e.pid && sameStart(seen, e) && runsCommand(seen.args, e.cmd));

/**
 * Whether what the process list showed is still the one written down. A list that could not be read (null) counts as
 * still running: a data lock that may still be serving is never taken away (two servers on one folder overwrite each
 * other's projects), so a server that cannot tell waits rather than guesses.
 */
export function stillRunningFrom(seenAll: Map<number, Seen> | null, e: { pid: number; startedAt: number }): boolean {
  if (seenAll === null) return true;
  const seen = seenAll.get(e.pid);
  return Boolean(seen && seen.startedAt >= e.startedAt - EARLIER_MS && seen.startedAt <= e.startedAt + LATER_MS);
}

/** this process is still the one written down: there, and started when written (to the second; base/data-lock.ts) */
export async function stillRunning(e: { pid: number; startedAt: number }): Promise<boolean> {
  return stillRunningFrom(await look([e.pid]), e);
}

export interface Reaped { server: number; pid: number; cmd: string }

/**
 * Stop what servers that are gone left running (see the top of this file). Returns what was stopped. `graceMs`:
 * after SIGTERM, how long before what is still there (and still checks out) gets SIGKILL.
 */
export async function reapLeftovers(dir: string, graceMs = 5000): Promise<Reaped[]> {
  if (!existsSync(dir)) return [];
  const names = await readdir(dir);
  const reaped: Reaped[] = [];
  for (const name of names) {
    const m = FILE.exec(name);
    if (!m || Number(m[1]) === process.pid) continue;
    const file = join(dir, name);
    let record: z.infer<typeof Record>;
    try {
      record = Record.parse(JSON.parse(await readFile(file, "utf8")));
    } catch (e) {
      // not acted on: nothing is guessed from a file that cannot be read
      process.stderr.write(`上次留下的进程记录读不出来或格式不对，不处理，删掉：${name}（${e instanceof Error ? e.message.slice(0, 120) : String(e)}）\n`);
      await rm(file, { force: true });
      continue;
    }
    const seen = await look([record.server.pid, ...record.processes.map((p) => p.pid)]);
    // not known (the list could not be read): nothing is stopped and the record stays for the next start
    if (seen === null) continue;
    const server = seen.get(record.server.pid);
    if (server && sameStart(server, record.server)) continue; // that server is still running: its processes are its own
    const ours = record.processes.filter((p) => isOurs(seen.get(p.pid), p));
    for (const p of ours) signalGroup(p.pid, "SIGTERM");
    if (ours.length) await settle(ours, graceMs);
    // still there after the grace: checked again, so a pid that ended and was reused meanwhile is not touched
    const left = await look(ours.map((p) => p.pid));
    for (const p of ours) if (left && isOurs(left.get(p.pid), p)) signalGroup(p.pid, "SIGKILL");
    for (const p of ours) reaped.push({ server: record.server.pid, pid: p.pid, cmd: p.cmd });
    await rm(file, { force: true });
  }
  // temporary files of records being written when their server went (writeAtomic's `<file>.<id>.tmp`)
  for (const name of names) {
    const m = /^processes-(\d+)\.json\..+\.tmp$/.exec(name);
    const pid = m ? Number(m[1]) : 0;
    if (pid && pid !== process.pid && !existsSync(fileOf(dir, pid)) && (await look([pid]))?.size === 0) await rm(join(dir, name), { force: true });
  }
  return reaped;
}

/** wait until none of them is there, `graceMs` at most */
async function settle(entries: Entry[], graceMs: number): Promise<void> {
  const until = Date.now() + graceMs;
  while (Date.now() < until) {
    const now = await look(entries.map((p) => p.pid));
    if (now === null || !entries.some((p) => isOurs(now.get(p.pid), p))) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}
