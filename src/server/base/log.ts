import { closeSync, existsSync, fstatSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

/**
 * The server's log file: `<data folder>/logs/server.log`. The installed app has no terminal, so what the server
 * writes to stdout and stderr would otherwise be lost. Bounded: when a file would pass `maxBytes` it becomes
 * server.1.log (server.1 → server.2 …) and only `keep` files stay, so the folder never grows past keep × maxBytes.
 * Lines get a timestamp; tokens and keys that look like secrets are masked before they reach the disk.
 */

export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_KEEP = 3;

export interface LogOptions {
  dir: string;
  /** file name without extension */
  name?: string;
  maxBytes?: number;
  /** files kept, the current one included */
  keep?: number;
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(sk|pk|rk|sess|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{12,}/g, "$1-***"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***"],
  [/(["']?(?:api[_-]?key|apikey|token|secret|password|authorization|x-api-key)["']?\s*[:=]\s*["']?)[^"'\s,}&]{4,}/gi, "$1***"],
];

/** the same text with what looks like a key or token masked */
export function maskSecrets(text: string): string {
  let out = text;
  for (const [re, to] of SECRET_PATTERNS) out = out.replace(re, to);
  return out;
}

export class LogFile {
  readonly path: string;
  private readonly dir: string;
  private readonly name: string;
  private readonly maxBytes: number;
  private readonly keep: number;
  private fd: number | null = null;
  private size = 0;
  /** a write that failed (disk full, folder gone) is not retried for every line; the next rotation tries again */
  private broken = false;

  constructor(opts: LogOptions) {
    this.dir = opts.dir;
    this.name = opts.name ?? "server";
    this.maxBytes = Math.max(1024, opts.maxBytes ?? LOG_MAX_BYTES);
    this.keep = Math.max(1, opts.keep ?? LOG_KEEP);
    this.path = join(this.dir, `${this.name}.log`);
  }

  private file(n: number): string {
    return n === 0 ? this.path : join(this.dir, `${this.name}.${n}.log`);
  }

  private open(): void {
    mkdirSync(this.dir, { recursive: true });
    this.fd = openSync(this.path, "a");
    this.size = fstatSync(this.fd).size;
  }

  private rotate(): void {
    if (this.fd !== null) { closeSync(this.fd); this.fd = null; }
    rmSync(this.file(this.keep - 1), { force: true });
    for (let n = this.keep - 2; n >= 0; n--) if (existsSync(this.file(n))) renameSync(this.file(n), this.file(n + 1));
    this.broken = false;
    this.open();
  }

  /** append text as is (callers add the newline); never throws */
  write(text: string): void {
    if (!text) return;
    const bytes = Buffer.from(maskSecrets(text), "utf8");
    try {
      if (this.fd === null) { if (this.broken) return; this.open(); }
      if (this.size > 0 && this.size + bytes.length > this.maxBytes) this.rotate();
      // one write bigger than a whole file: keep its end
      const body = bytes.length > this.maxBytes ? bytes.subarray(bytes.length - this.maxBytes) : bytes;
      writeSync(this.fd!, body);
      this.size += body.length;
    } catch {
      this.broken = true;
      if (this.fd !== null) { try { closeSync(this.fd); } catch { /* already closed */ } this.fd = null; }
    }
  }

  /** one line with a timestamp and a level */
  line(level: "out" | "err", text: string): void {
    const at = new Date().toISOString();
    const lines = text.replace(/\n+$/, "").split("\n");
    this.write(`${lines.map((l) => `${at} ${level} ${l}`).join("\n")}\n`);
  }

  close(): void {
    if (this.fd !== null) { try { closeSync(this.fd); } catch { /* already closed */ } this.fd = null; }
  }
}

type Write = typeof process.stdout.write;

/**
 * Copy everything the process writes to stdout and stderr into `log`, line by line with a timestamp; uncaught errors
 * (which Node prints without going through process.stderr.write) are written too. Returns a function that undoes it.
 */
export function teeToLog(log: LogFile): () => void {
  const undo: Array<() => void> = [];
  for (const [stream, level] of [[process.stdout, "out"], [process.stderr, "err"]] as const) {
    const original = stream.write.bind(stream) as Write;
    let partial = "";
    const patched = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      const text = partial + (typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      const end = text.lastIndexOf("\n");
      if (end >= 0) { log.line(level, text.slice(0, end)); partial = text.slice(end + 1); } else partial = text;
      if (partial.length > 64 * 1024) { log.line(level, partial); partial = ""; }
      return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as Write;
    stream.write = patched;
    undo.push(() => { if (partial) log.line(level, partial); stream.write = original; });
  }
  const onUncaught = (err: Error, origin: string) => log.line("err", `${origin}: ${err?.stack ?? String(err)}`);
  process.on("uncaughtExceptionMonitor", onUncaught);
  undo.push(() => process.off("uncaughtExceptionMonitor", onUncaught));
  return () => { for (const u of undo.reverse()) u(); };
}
