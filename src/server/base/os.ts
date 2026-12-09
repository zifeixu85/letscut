import { dirname, posix, win32 } from "node:path";
import { run, type RunResult } from "../process.ts";
import { systemTool } from "./system32.ts";

/**
 * What differs between macOS and Windows when the server reaches the desktop: opening a file or folder, showing one in
 * its folder, picking files, the Recycle Bin, the process list. macOS keeps exactly what it did (open, osascript, ps);
 * the Windows paths go through Windows' own programs by full path (base/system32.ts), with every value passed in the
 * environment or on stdin and never pasted into a script, so a file name with quotes, `$` or a newline cannot change
 * what runs.
 */

export const IS_WINDOWS = process.platform === "win32";

/** how long a PowerShell call may take (its first start on a cold machine is slow); then it counts as not answered */
const POWERSHELL_MS = 20_000;

/** Run a PowerShell script (Windows only): UTF-8 out, no profile, the data in `env` or on stdin. Never rejects. */
export function powershell(script: string, o: { env?: Record<string, string>; input?: string; signal?: AbortSignal; sta?: boolean } = {}): Promise<RunResult> {
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...(o.sta ? ["-STA"] : []), "-Command", `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`];
  return run(systemTool("powershell"), args, { check: false, env: { ...process.env, ...o.env }, input: o.input, signal: o.signal ?? AbortSignal.timeout(POWERSHELL_MS) })
    .catch((e: unknown) => ({ stdout: "", stderr: String(e), code: -1 }));
}

/** A Mac's `open`: /usr/bin/open, or the bare name for the callers that always ran it that way. */
interface MacOpen { macOpen?: string }

/** Open a file or folder the way a double-click would (Finder, File Explorer). */
export async function openPath(path: string, o: MacOpen = {}): Promise<void> {
  if (!IS_WINDOWS) { await run(o.macOpen ?? "/usr/bin/open", [path]); return; }
  // explorer.exe answers 1 even when it opened the window: its exit code says nothing
  await run(systemTool("explorer"), [path], { check: false });
}

/**
 * explorer.exe's `/select,` takes the path quoted as one piece, given as it is (Node's own quoting would put the
 * switch inside the quotes). A comma ends the path for it even inside quotes, so such a file is shown by its folder.
 */
export function explorerSelect(path: string): { args: string[]; verbatim: true } | null {
  return path.includes(",") ? null : { args: [`/select,"${path}"`], verbatim: true };
}

/** Show a file selected in its folder (Finder's 「显示」, File Explorer's /select). */
export async function revealPath(path: string, o: MacOpen = {}): Promise<void> {
  if (!IS_WINDOWS) { await run(o.macOpen ?? "/usr/bin/open", ["-R", path]); return; }
  const select = explorerSelect(path);
  if (!select) { await openPath(dirname(path)); return; }
  await run(systemTool("explorer"), select.args, { check: false, verbatim: true });
}

/**
 * A path a request names, as a file on this computer: absolute, and on Windows not a network share (`\\host\share`,
 * `//host/share`), which the server would connect to, handing the share the user's Windows sign-in (NTLM). macOS: what
 * isAbsolute said.
 */
export function localAbsolutePath(path: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return posix.isAbsolute(path);
  return win32.isAbsolute(path) && !/^[\\/]{2}/.test(path);
}

/** Windows: the system's own file or folder picker; the paths chosen, or none when it was cancelled. */
export async function pickOnWindows(kind: "files" | "folder", prompt: string): Promise<string[]> {
  const script = kind === "folder"
    ? "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = $env:AICUT_PICK_PROMPT; if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $d.SelectedPath }"
    : "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = $env:AICUT_PICK_PROMPT; $d.Multiselect = $true; if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $d.FileNames -join [char]10 }";
  // a person choosing: no time limit (the dialog itself is closed by them)
  const r = await powershell(script, { env: { AICUT_PICK_PROMPT: prompt }, sta: true, signal: new AbortController().signal });
  return r.code === 0 ? r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
}

/** Windows: move a file or folder to the Recycle Bin (recoverable there); false when Windows refused. */
export async function recycleOnWindows(path: string): Promise<boolean> {
  const r = await powershell(
    "Add-Type -AssemblyName Microsoft.VisualBasic; $p = $env:AICUT_RECYCLE; if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
    { env: { AICUT_RECYCLE: path } },
  );
  return r.code === 0;
}

/** A process as the process list shows it (base/leftovers.ts): Windows has no process groups, so pgid is the pid. */
export interface SeenProcess { pid: number; pgid: number; startedAt: number; args: string }

/** `pid|start in epoch ms|command line` lines, as windowsProcesses asks PowerShell for them */
export function parseWindowsProcesses(stdout: string): Map<number, SeenProcess> {
  const out = new Map<number, SeenProcess>();
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^(\d+)\|(-?\d+)\|(.*)$/.exec(line.trim());
    if (!m) continue;
    // the program is often quoted ("C:\Program Files\…\ffmpeg.exe" -y …): compared without the quotes, as ps shows it
    const args = m[3]!.trim().replace(/^"([^"]*)"/, "$1");
    out.set(Number(m[1]), { pid: Number(m[1]), pgid: Number(m[1]), startedAt: Number(m[2]), args });
  }
  return out;
}

/**
 * Windows: the processes among `pids` that are there now (start time and command line), like ps -p does on macOS;
 * null when the list could not be read (PowerShell blocked, failed or too slow): not known, which is not 「none there」.
 */
export async function windowsProcesses(pids: number[], ps: typeof powershell = powershell): Promise<Map<number, SeenProcess> | null> {
  const ids = pids.filter((p) => Number.isInteger(p) && p > 0);
  if (!ids.length) return new Map();
  // the filter holds whole numbers only (checked above), never text from elsewhere
  const filter = ids.map((p) => `ProcessId=${p}`).join(" OR ");
  const r = await ps(`Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { '{0}|{1}|{2}' -f $_.ProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.CommandLine }`);
  return r.code === 0 ? parseWindowsProcesses(r.stdout) : null;
}
