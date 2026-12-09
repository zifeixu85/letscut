// For tests/agent-lookup.test.ts: resolveBinary with no path set, under AICUT_AGENT_LOOKUP (as every test file runs).
// Prints what it answered, the warnings it raised and every process started on the way.
import { ChildProcess } from "node:child_process";
import { basename } from "node:path";
const started: string[] = [];
const proto = ChildProcess.prototype as unknown as { spawn(this: ChildProcess, o: { file?: string }): unknown };
const original = proto.spawn;
proto.spawn = function counted(o) { started.push(basename(String(o?.file ?? "?"))); return original.call(this, o); };
const warnings: Array<{ code?: string; message: string }> = [];
process.on("warning", (w: Error & { code?: string }) => warnings.push({ code: w.code, message: w.message }));
const { resolveBinary } = await import("../../src/server/runtimes.ts");
const codex = await resolveBinary("codex");
await new Promise((r) => setTimeout(r, 50));
process.stdout.write(JSON.stringify({ codex: codex ?? null, warnings, started }));
