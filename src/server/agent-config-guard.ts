import { lstat, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { ChatAccess } from "./agent-prompt.ts";
import { claudeSandbox, claudeWindowsLockdown } from "./agent-sandbox.ts";
import { serverLang, wordsIn } from "./base/words.ts";

/**
 * Configuration the AI's CLI would load from its own working folder (the project's agent folder), which the AI itself
 * can write: Claude Code reads hooks from `.claude/settings.json` and `.claude/settings.local.json` and from skills in
 * `.claude/skills/`, and runs them outside its sandbox (code.claude.com/docs/en/sandboxing: "The sandbox covers shell
 * commands only. Claude's file tools, MCP servers, and hooks run outside it."); in `-p` there is no trust prompt for the
 * folder. `.mcp.json` names servers to start, `CLAUDE.md` / `CLAUDE.local.md` are read as instructions; `.codex/` holds
 * Codex's project config and execpolicy rules, `.agents/` its skills, and `AGENTS.override.md` takes the place of the
 * app's AGENTS.md. Run from source, the aicut MCP server starts under tsx in this folder, and tsx follows the `paths` of a
 * `tsconfig.json` (or `jsconfig.json`) it finds here when it resolves imports (config.ts points it at the checkout's own
 * as well); a `.git/` here would have its config read by the git commands a CLI runs at the start. A prompt injection in
 * a file name, a transcript or an attachment
 * could have the AI write one in one turn and have it run at the next start, outside the sandbox that keeps its shell
 * to this folder and away from the platform key. The app writes none of these (AGENTS.md is the app's own, rewritten
 * every turn), so they are cleared before each turn and kept out of reach during it.
 */
export const AGENT_CONFIG_NAMES = [
  ".claude", ".mcp.json", "CLAUDE.md", "CLAUDE.local.md", ".codex", ".agents", "AGENTS.override.md", "tsconfig.json", "jsconfig.json", ".git",
] as const;

const FOLDERS = new Set<string>([".claude", ".codex", ".agents", ".git"]);

/**
 * Claude Code makes an empty `.claude/.cc-writes` folder in its working folder itself (in about half the real agent
 * folders). A `.claude` holding only that, or nothing, is its own: left alone, so the log only speaks of what was planted.
 */
const CLAUDE_OWN = ".cc-writes";

async function claudesOwn(path: string): Promise<boolean> {
  const st = await lstat(path);
  if (!st.isDirectory()) return false;
  const names = await readdir(path);
  if (names.length === 0) return true;
  if (names.length !== 1 || names[0] !== CLAUDE_OWN) return false;
  return (await lstat(join(path, CLAUDE_OWN))).isDirectory();
}

/** Remove those names from the agent folder (a link is removed, not what it points at). Returns the names removed. */
export async function clearAgentConfig(dir: string): Promise<string[]> {
  const removed: string[] = [];
  for (const name of AGENT_CONFIG_NAMES) {
    const path = join(dir, name);
    const there = await lstat(path).then(() => true, () => false);
    if (!there) continue;
    if (name === ".claude" && await claudesOwn(path)) continue;
    // rm works on the entry itself: a symbolic link goes, its target stays
    await rm(path, { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

/**
 * Whether `cwd` is a project's own agent folder, `<projects>/prj_<id>/agent` with links resolved. The folder a
 * conversation runs in comes from its chat file (a handed-over one keeps the first project's), which nothing checks:
 * only a folder that passes this is ever cleared, so a path pointing at the user's home never costs them their ~/.claude.
 */
export async function isAgentFolder(cwd: string, projectsDir: string): Promise<boolean> {
  const [real, root] = await Promise.all([realpath(cwd), realpath(projectsDir)]).catch(() => [null, null]);
  if (!real || !root) return false;
  return basename(real) === "agent" && dirname(dirname(real)) === root && /^prj_[A-Za-z0-9_-]+$/.test(basename(dirname(real)));
}

/** Claude Code deny rules for its file tools (relative to its working folder; a deny rule beats the 开放 allow rule). */
export function claudeConfigDeny(): string[] {
  return AGENT_CONFIG_NAMES.flatMap((name) => {
    const rel = FOLDERS.has(name) ? `./${name}/**` : `./${name}`;
    return [`Write(${rel})`, `Edit(${rel})`];
  });
}

/** The same places as absolute paths, for its shell's sandbox (`sandbox.filesystem.denyWrite`, where `/` is absolute). */
export function claudeConfigDenyPaths(cwd: string): string[] {
  return AGENT_CONFIG_NAMES.map((name) => join(cwd, name));
}

/**
 * Claude where its shell is sandboxed (macOS): the settings in its working folder are not read (--setting-sources
 * user: the user's own settings stay as before; the folder's project and local ones go, and any hooks with them), and
 * its file tools are refused on those names. Windows has its own lockdown (agent-sandbox.ts claudeWindowsLockdown).
 */
export function claudeConfigLockdown(): string[] {
  return ["--disallowedTools", ...claudeConfigDeny(), "--setting-sources", "user"];
}

interface SandboxSettings { sandbox?: { filesystem?: { denyWrite?: string[] } & Record<string, unknown> } & Record<string, unknown> }

/** The `--settings` JSON (agent-sandbox.ts claudeSandbox) with those names in the folder added to what its shell may not write. */
export function withConfigDenyWrite(settings: string, cwd: string): string {
  const s = JSON.parse(settings) as SandboxSettings;
  const sandbox = s.sandbox ?? {};
  const fs = sandbox.filesystem ?? {};
  return JSON.stringify({ ...s, sandbox: { ...sandbox, filesystem: { ...fs, denyWrite: [...(fs.denyWrite ?? []), ...claudeConfigDenyPaths(cwd)] } } });
}

/**
 * The agent folder made ready for a turn: created, and cleared of the configuration the AI may have written there,
 * said in the server log; a folder that is not a project's own agent folder is left as it is. On Windows too, on top of
 * its lockdown (agent-sandbox.ts claudeWindowsLockdown): there the lookup by name finds `.Claude` or a folder made as
 * `CLAUDE~1` as well, NTFS telling neither from `.claude`. Throws, in the app's words, when it cannot be made ready:
 * the turn then ends as a failed one (agent.ts failBeforeStart). On Windows, a folder that is not one and holds a
 * `.claude` beyond Claude's own stops the turn too: it is not ours to clear, and no OS sandbox stands behind the
 * lockdown there, whose reach into `.claude/skills` is not known.
 */
export async function prepareAgentFolder(cwd: string, projectsDir: string): Promise<void> {
  let planted = false;
  try {
    await mkdir(cwd, { recursive: true });
    if (await isAgentFolder(cwd, projectsDir)) {
      const cleared = await clearAgentConfig(cwd);
      if (cleared.length) console.warn(`agent folder ${cwd}: removed ${cleared.join(", ")} before the turn`);
      return;
    }
    console.warn(`agent folder ${cwd} is not a project's own agent folder under ${projectsDir}: left as it is`);
    const claude = join(cwd, ".claude");
    planted = process.platform === "win32" && (await lstat(claude).then(() => true, () => false)) && !(await claudesOwn(claude));
  } catch (e) {
    throw new Error(wordsIn(serverLang(), "models.agentFolderFailed", { why: e instanceof Error ? e.message : String(e) }));
  }
  if (planted) throw new Error(wordsIn(serverLang(), "models.claudeFolderLeft", { path: join(cwd, ".claude") }));
}

/**
 * Claude's own variables for a turn: its auto-memory off (kept under ~/.claude/projects/<folder>/memory and read back at
 * every start, so a planted note would outlive the turn). A variable, not the `autoMemoryEnabled` setting, so a Claude
 * Code that predates it passes over it instead of rejecting the settings it came with.
 */
export function claudeGuardEnv(): Record<string, string> {
  return { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
}

/** Claude's lockdown and sandbox arguments: Windows as its own lockdown says, elsewhere with the folder's configuration guarded. */
export function claudeConfigArgs(access: ChatAccess, web: boolean, cwd: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "win32") return [...claudeWindowsLockdown(access, web), "--settings", claudeSandbox(access)];
  return [...claudeConfigLockdown(), "--settings", withConfigDenyWrite(claudeSandbox(access), cwd)];
}
