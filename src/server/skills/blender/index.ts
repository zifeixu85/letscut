import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { nanoid } from "nanoid";
import { CACHE_DIR } from "../../config.ts";
import { run } from "../../process.ts";
import { BLENDER_SCRIPT } from "./script.ts";

/**
 * The Blender plugin: the app drives the user's own Blender headless (`blender -b -P`), never a Blender MCP and never
 * the Blender window. Each render is one process in a macOS sandbox — no network (DNS included), no other programs,
 * writes only in its job folder and Blender's own caches, the user's key and document folders unreadable — that
 * leaves transparent RGBA PNG frames for import_overlay. Blender is GPL and installed by the user; we only call it.
 */

const CANDIDATES = [
  process.env.AICUT_BLENDER,
  "/Applications/Blender.app/Contents/MacOS/Blender",
  join(homedir(), "Applications", "Blender.app", "Contents", "MacOS", "Blender"),
].filter((x): x is string => Boolean(x));

export const blenderPath = (): string | undefined => CANDIDATES.find((p) => existsSync(p));

export interface BlenderStatus { installed: boolean; path?: string; version?: string; download: string }

/** The .app a Blender binary sits in (…/Blender.app/Contents/MacOS/Blender → …/Blender.app), if any. */
const appBundle = (bin: string): string | undefined => {
  const i = bin.indexOf(".app/Contents/MacOS/");
  return i >= 0 ? bin.slice(0, i + ".app".length) : undefined;
};

/**
 * Blender's version from its app bundle's Info.plist. Asking `blender --version` starts Blender: seconds on the first
 * chat turn, and one Blender per test that builds the AI's turn rules. Undefined for a binary outside a
 * bundle or a plist we cannot read; Blender itself is only started to render.
 */
export async function readBlenderVersion(bin: string): Promise<string | undefined> {
  const app = appBundle(bin);
  if (!app) return undefined;
  let plist: string;
  try {
    plist = await readFile(join(app, "Contents", "Info.plist"), "utf8");
  } catch {
    return undefined; // no readable Info.plist: the status shows Blender without a version, rendering does not need it
  }
  return /<key>CFBundleShortVersionString<\/key>\s*<string>\s*(\d[^<]{0,40}?)\s*<\/string>/.exec(plist)?.[1];
}

/** What settings and the AI's turn rules show about Blender at `bin` (none found: not installed). Starts no process. */
export async function statusOf(bin: string | undefined): Promise<BlenderStatus> {
  const download = "https://www.blender.org/download/";
  if (!bin) return { installed: false, download };
  return { installed: true, path: bin, version: await readBlenderVersion(bin), download };
}

export const blenderStatus = (): Promise<BlenderStatus> => statusOf(blenderPath());

export type BlenderTemplate = "text3d" | "turntable" | "script";

export interface BlenderJob {
  template: BlenderTemplate;
  params: Record<string, unknown>;
  /** the AI's own bpy program (template "script", 开放 only) */
  script?: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
}

/** Folders under the user's home a render never needs to read (keys, mail, documents); its inputs are copied in. */
const PRIVATE = [".ssh", ".aws", ".gnupg", ".config", ".codex", ".claude", ".agents", ".netrc", "Library/Keychains", "Library/Cookies", "Library/Mail", "Library/Messages", "Documents", "Desktop", "Downloads"];

/**
 * macOS sandbox profile: what Blender needs to render (GPU included) and nothing else it could misuse — no network
 * (DNS included), no other programs, writes only in the job folder and Blender's / Metal's caches. Tested 11-01 on
 * Blender 5.2.3: renders; DNS, TCP, ~/.ssh, writes to $HOME and running /bin/echo are refused.
 */
export function sandboxProfile(jobDir: string, o: { blender: string; userCache: string; home: string }): string {
  const q = (p: string) => JSON.stringify(p);
  const cache = o.userCache.replace(/\/+$/, "");
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny process-exec)",
    `(allow process-exec (literal ${q(o.blender)}))`,
    "(deny file-write*)",
    `(allow file-write* (subpath ${q(jobDir)}) (subpath ${q(`${cache}/com.apple.metal`)}) (subpath ${q(`${cache}/org.blenderfoundation.blender`)}) (literal "/dev/null"))`,
    `(deny file-read* ${PRIVATE.map((p) => `(subpath ${q(join(o.home, p))})`).join(" ")})`,
  ].join("\n");
}

let userCache: Promise<string> | null = null;
/** the per-user cache folder (where Metal keeps compiled shaders) */
const darwinUserCache = () => (userCache ??= run("/usr/bin/getconf", ["DARWIN_USER_CACHE_DIR"]).then((r) => realpath(r.stdout.trim())).catch(() => "/private/var/folders"));

/** Only what Blender needs from the environment: the server's keys (platform key and others) stay out. */
function renderEnv(tmp: string): NodeJS.ProcessEnv {
  const keep = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "__CF_USER_TEXT_ENCODING"];
  return { ...Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])), TMPDIR: tmp };
}

const MODEL_BYTES = 500 * 1024 * 1024;

/** Render a job into PNG frames; returns the frames folder. The caller imports it and then removes the job folder. */
export async function renderBlender(job: BlenderJob, report: (progress: number, message?: string) => void, signal?: AbortSignal): Promise<{ dir: string; frames: string; count: number }> {
  const bin = blenderPath();
  if (!bin) throw new Error("这台电脑还没装 Blender：请从 https://www.blender.org/download/ 安装（装到「应用程序」），再试一次");
  const dir = join(CACHE_DIR, "blender", `job_${nanoid(8)}`);
  const frames = join(dir, "frames");
  await mkdir(frames, { recursive: true });
  await mkdir(join(dir, "tmp"), { recursive: true });
  const total = Math.max(1, Math.round(job.duration * job.fps));
  // the sandbox cannot read the user's folders: a model (or font) given by path is copied into the job folder first
  const params = { ...job.params };
  for (const key of ["model", "font"] as const) {
    const from = params[key];
    if (typeof from !== "string" || !from) continue;
    const st = await stat(from).catch(() => null);
    if (!st?.isFile()) { await rm(dir, { recursive: true, force: true }); throw new Error(`找不到文件：${from}`); }
    if (st.size > MODEL_BYTES) { await rm(dir, { recursive: true, force: true }); throw new Error(`文件太大（超过 ${MODEL_BYTES / 1048576} MB）：${from}`); }
    const to = join(dir, `${key}${extname(from).toLowerCase()}`);
    await copyFile(from, to);
    params[key] = to;
  }
  const spec = { out: frames, width: job.width, height: job.height, fps: job.fps, duration: job.duration, template: job.template, params, ...(job.script ? { script: join(dir, "user_script.py") } : {}) };
  await writeFile(join(dir, "job.json"), JSON.stringify(spec));
  await writeFile(join(dir, "aicut_blender.py"), BLENDER_SCRIPT);
  if (job.script) await writeFile(join(dir, "user_script.py"), job.script);
  // the sandbox matches real paths (/var is a link to /private/var)
  await writeFile(join(dir, "sandbox.sb"), sandboxProfile(await realpath(dir), { blender: await realpath(bin), userCache: await darwinUserCache(), home: await realpath(homedir()) }));
  let done = 0;
  report(0.02, "Blender 启动中");
  // a stuck render is stopped: about 4 s per frame at worst, never less than 2 minutes
  const timeout = AbortSignal.timeout(Math.max(120_000, total * 4000));
  const r = await run("/usr/bin/sandbox-exec", ["-f", join(dir, "sandbox.sb"), bin, "-b", "--factory-startup", "--offline-mode", "--python-exit-code", "1", "-P", join(dir, "aicut_blender.py"), "--", join(dir, "job.json")], {
    check: false,
    nice: true,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    env: renderEnv(join(dir, "tmp")),
    onStdout: (chunk) => {
      const saved = chunk.match(/Saved: /g)?.length ?? 0;
      if (!saved) return;
      done += saved;
      report(0.05 + 0.85 * Math.min(1, done / total), `Blender 渲染第 ${Math.min(done, total)} / ${total} 帧`);
    },
  }).catch((e: unknown) => ({ code: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) }));
  const count = (await readdir(frames)).filter((f) => f.endsWith(".png")).length;
  if (r.code !== 0 || count === 0) {
    await rm(dir, { recursive: true, force: true });
    const why = `${r.stdout}\n${r.stderr}`.split("\n").filter((l) => /Error|Traceback|SystemExit|line \d+/.test(l)).slice(-6).join("\n");
    throw new Error(`Blender 渲染失败${why ? `：\n${why}` : `（退出码 ${r.code}）`}`);
  }
  return { dir, frames, count };
}
