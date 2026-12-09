import { ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

/**
 * Every test file, both groups (vite.config.ts): no test reads or changes the real Keychain, not even to read
 *. The platform key and the user's own vendor keys live there.
 * - `AICUT_KEYCHAIN=none`: src/server/process.ts answers every `security` call with 「not found」 without running it.
 * - `AICUT_KEYS_FILE`: the own-key store is a file in the temp folder (a test may point it elsewhere, or delete it to
 *   test the Keychain code with `run` stubbed — tests/keys-keychain.test.ts).
 * - A test file that still starts the real /usr/bin/security (some other way, or with the switch taken off) fails here.
 */
process.env.AICUT_KEYCHAIN = "none";
process.env.AICUT_KEYS_FILE ??= join(tmpdir(), `aicut-test-keys-${process.pid}.json`);

// No test delivers into the real Downloads or Desktop (once a test whose export folder did not exist yet
// fell back to the default and left a file in ~/Downloads). The default export folder is a temp folder in every test
// file; src/server/delivery.ts reads this only when no home is passed, and the app never sets it.
process.env.AICUT_DEFAULT_EXPORT_DIR = join(tmpdir(), `aicut-test-exports-${process.pid}`);
mkdirSync(process.env.AICUT_DEFAULT_EXPORT_DIR, { recursive: true });

// The other places a test would otherwise reach of the user's own (tests/arch-test-homes.test.ts): set only
// when the test file did not choose its own (a test's vi.hoisted runs after this and may set them again).
// - the app's data folder (the default data folder: projects, settings, generated media, tasks, logs)
process.env.AICUT_HOME ??= join(tmpdir(), `aicut-test-home-${process.pid}`);
// - 剪映's draft folder (drafts and its draft list root_meta_info.json)
process.env.AICUT_JIANYING_DRAFTS ??= join(tmpdir(), `aicut-test-jianying-${process.pid}`);
// - 我的声音's voice profiles (the local voice toolkit's home)
process.env.AICUT_VOICE_TOOLKIT_HOME ??= join(tmpdir(), `aicut-test-voice-home-${process.pid}`);
// - Codex's own folder (its config.toml and models_cache.json, src/server/settings.ts codexHome), while HOME is the
//   user's own: an empty temp folder, so no test's answer depends on the model in the real Codex config
process.env.AICUT_TEST_CODEX_HOME = join(tmpdir(), `aicut-test-codex-home-${process.pid}`);
// - the Trash, while HOME is the user's own (src/server/files.ts); a test that points HOME elsewhere keeps that .Trash
process.env.AICUT_TEST_TRASH = join(tmpdir(), `aicut-test-trash-${process.pid}`);

// The user's own Codex / Claude Code are never looked for (src/server/runtimes.ts resolveBinary): a test sets codexPath /
// claudePath, or stubs the call. A lookup still made fails the file below, saying where it came from (
// a quick test started zsh twice under load, a lookup through the login shell nobody had stubbed).
process.env.AICUT_AGENT_LOOKUP = "none";
// the server's own sentences in Chinese whatever the machine prefers ("system" would read the Mac's languages)
process.env.AICUT_SYSTEM_LANG ??= "zh";
const lookups: string[] = [];
process.on("warning", (w: Error & { code?: string }) => { if (w.code === "AICUT_AGENT_LOOKUP") lookups.push(w.message); });

const reached: string[] = [];
const proto = ChildProcess.prototype as unknown as { spawn(this: ChildProcess, options: { file?: string; args?: string[] }): unknown };
const original = proto.spawn;
proto.spawn = function keychainGuard(options) {
  if (String(options?.file ?? "") === "/usr/bin/security") reached.push((options.args ?? []).slice(1, 2).join(" ") || "security");
  return original.call(this, options);
};

afterAll(() => {
  if (lookups.length) throw new Error(`这个测试文件去找了本机真的 AI（${lookups.length} 次）：测试要在设置里给 codexPath / claudePath，或给 resolveBinary、probeRuntime 打桩。\n${[...new Set(lookups)].join("\n\n")}`);
  if (reached.length) throw new Error(`这个测试文件碰了真的钥匙串（security ${reached.join("、")}）：测试不许读写真的钥匙串。用 AICUT_KEYCHAIN=none（默认已设）或给 run 打桩`);
});
