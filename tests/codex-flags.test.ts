import { vi } from "vitest";
// settings in a temp dir of their own (before any module reads them)
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-codex-flags-test-${process.pid}`;
  return { before };
});
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentHub, type ChatEvent } from "../src/server/agent.ts";
import { CODEX_LEAN } from "../src/server/codex-flags.ts";
import { writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { runStructured } from "../src/server/structured.ts";

/**
 * Every `codex exec` the app starts switches off plugins and apps (Codex 0.166 downloads ~30 MB of their lists on each
 * start), in the form an unknown feature cannot fail (`-c features.x=false`, never `--disable x`).
 */
let dir: string;
let log: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "aicut-codex-flags-"));
  await mkdir(process.env.AICUT_HOME!, { recursive: true });
  log = join(dir, "args.log");
  // stands in for both CLIs: writes down how it was started; as codex it answers in the -o file (runStructured) or as a
  // chat turn on stdout, as claude it answers in JSON on stdout
  const cli = join(dir, "cli.sh");
  await writeFile(cli, `#!/bin/sh
printf '%s\\037' "$@" >> '${log}'
printf '\\036' >> '${log}'
claude=1; exec=0
for a in "$@"; do [ "$a" = exec ] && exec=1; done
while [ $# -gt 0 ]; do [ "$1" = -o ] && { printf '{"ok":true}' > "$2"; claude=0; exec=0; }; shift; done
if [ $exec = 1 ]; then
  printf '{"type":"thread.started","thread_id":"thr_flags"}\\n{"type":"item.completed","item":{"type":"agent_message","text":"好"}}\\n{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}\\n'
elif [ $claude = 1 ]; then
  printf '{"type":"result","structured_output":{"ok":true},"usage":{"input_tokens":1,"output_tokens":1}}\\n'
fi
exit 0
`);
  await chmod(cli, 0o755);
  await writeSettings({ codexPath: cli, claudePath: cli, codexModel: "model-for-test" });
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(process.env.AICUT_HOME!, { recursive: true, force: true });
  if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
});

/** Each start of the stand-in since the log was cleared, as its arguments. */
const starts = async (): Promise<string[][]> => (await readFile(log, "utf8")).split("\x1e").filter(Boolean).map((s) => s.split("\x1f").slice(0, -1));
/** The values given with -c. */
const configs = (args: string[]) => args.flatMap((a, k) => (args[k - 1] === "-c" ? [a] : []));

const leanOk = (args: string[]) => {
  expect(configs(args)).toEqual(expect.arrayContaining(["features.plugins=false", "features.apps=false", "analytics.enabled=false"]));
  expect(args).not.toContain("--disable");
};

describe("runStructured", { timeout: 30_000 }, () => {
  const call = async (agent: "codex" | "claude", web: boolean, webAccess: boolean) => {
    await rm(log, { force: true });
    await writeSettings({ agent, webAccess });
    await runStructured("看一下", z.object({ ok: z.boolean() }), { web });
    return (await starts())[0]!;
  };

  it("Codex: plugins and apps off, as -c settings an older Codex passes over", async () => {
    const args = await call("codex", false, true);
    expect(args[0]).toBe("exec");
    leanOk(args);
    expect(configs(args)).toContain("analytics.enabled=false");
    expect(CODEX_LEAN).toEqual(["-c", "features.plugins=false", "-c", "features.apps=false", "-c", "analytics.enabled=false"]);
  });

  it("Codex: live web search only when the call asks for it and the settings allow it", async () => {
    expect(configs(await call("codex", true, true))).toContain('web_search="live"');
    expect(configs(await call("codex", true, false))).toContain('web_search="disabled"');
    expect(configs(await call("codex", false, true))).toContain('web_search="disabled"');
  });

  it("Claude Code: started as before, nothing of Codex's", async () => {
    const args = await call("claude", true, true);
    expect(args[0]).toBe("-p");
    expect(args).not.toContain("-c");
    expect(args.some((a) => a.startsWith("features."))).toBe(false);
    expect(args).toContain("WebSearch");
  });
});

describe("the chat (Codex), a first turn and one that resumes", { timeout: 30_000 }, () => {
  it("switches plugins and apps off on exec and on exec resume, with the web as the settings say", async () => {
    await writeSettings({ agent: "codex", webAccess: false });
    const store = new ProjectStore(join(dir, "projects"));
    const hub = new AgentHub(store);
    const p = await store.create("参数");
    const turn = async () => {
      const ended = new Promise<void>((done) => {
        const on = (e: ChatEvent) => { if (e.type === "chat-state" && e.projectId === p.id && !e.running) { hub.off("event", on); done(); } };
        hub.on("event", on);
      });
      await hub.send(p.id, { text: "剪一下" }, "codex");
      await ended;
    };
    await rm(log, { force: true });
    await turn();
    await turn();
    const [first, second] = await starts();
    expect(first!.slice(0, 2)).toEqual(["exec", "--json"]);
    expect(second!.slice(0, 2)).toEqual(["exec", "resume"]);
    for (const args of [first!, second!]) {
      leanOk(args);
      expect(configs(args)).toContain('web_search="disabled"');
    }
  });
});
