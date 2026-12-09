#!/usr/bin/env node
// pnpm package:win — the Windows installer (NSIS, x64, not signed yet). The same steps as `pnpm package`, written as
// one Node script because cmd.exe, which pnpm runs scripts with on Windows, has no `$(…)` or `VAR=value cmd`:
// module lists, typecheck, web pages, server bundle, resources (scripts/prepare-resources.mjs), electron-builder --win.
// Run it on Windows; macOS keeps `pnpm package`.
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { builderConfig } from "./edition-slots.mjs";

const ROOT = resolve(import.meta.dirname, "..");
if (process.platform !== "win32") {
  console.error("✗ package:win 在 Windows 上跑；Mac 上用 pnpm package");
  process.exit(2);
}
const node = (script, args = []) => execFileSync(process.execPath, [join(ROOT, script), ...args], { cwd: ROOT, stdio: "inherit" });
node("scripts/workbench-modules.mjs");
node("node_modules/typescript/bin/tsc", ["--noEmit"]);
node("node_modules/vite/bin/vite.js", ["build"]);
node("scripts/bundle.mjs");
node("scripts/prepare-resources.mjs");
node("node_modules/electron-builder/cli.js", ["--win", "--x64", "--config", builderConfig(ROOT)]);
