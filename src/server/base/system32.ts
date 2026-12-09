import { win32 } from "node:path";

/**
 * Windows' own programs, run from the Windows folder by full path and never found through PATH, so a folder earlier on
 * the user's PATH (or the AI's working folder) cannot put its own `taskkill.exe` in their place. No imports of the
 * server: process.ts uses it too.
 */
export type SystemTool = "powershell" | "taskkill" | "where" | "explorer";

export function systemTool(name: SystemTool): string {
  const root = process.env.SystemRoot || "C:\\Windows";
  if (name === "explorer") return win32.join(root, "explorer.exe");
  if (name === "powershell") return win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return win32.join(root, "System32", `${name}.exe`);
}
