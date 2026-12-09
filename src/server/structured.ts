import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { claudeEffortArgs, codexEffortArgs, type ReasoningEffort } from "../core/agent-effort.ts";
import { CODEX_LEAN } from "./codex-flags.ts";
import { devCacheGet, devCacheKey, devCacheOn, devCachePut } from "./dev-cache.ts";
import { agentEnv, resolveBinary, runAgentTurn } from "./runtimes.ts";
import { codexChatOffered, codexNotOffered } from "./agent-sandbox.ts";
import { knownFailure, noteAgentWorked } from "./agent-failure.ts";
import { readSettings, userCodexModel } from "./services.ts";
import { claudeTokens, codexTokens, recordUsage } from "./usage.ts";

/**
 * One-shot structured call to the user's local Codex / Claude Code (no tools except reading the attached
 * images), used for batch jobs such as caption translation, keyword picking and template advice. The answer
 * is validated against a zod schema. `images` are JPEG data to look at. With `usage` the tokens it used go to that
 * project's usage ledger, labelled.
 */
export async function runStructured<S extends z.ZodTypeAny>(prompt: string, schema: S, opts: { signal?: AbortSignal; images?: Buffer[]; /** allow web search (when the user allows it) */ web?: boolean; usage?: { projectDir: string; label: string }; /** how hard the AI thinks for this one call; not given = as before (Codex low, Claude Code its own default) */ effort?: ReasoningEffort; /** dev data folders: ask again even when the same call was answered before (src/server/dev-cache.ts) */ fresh?: boolean; /** ms with no output before the call counts as stalled (default: Codex QUIET_MS by effort, Claude Code CLAUDE_QUIET_MS; tests set it short) */ quietMs?: number } = {}): Promise<z.infer<S>> {
  const settings = await readSettings();
  const agent = settings.agent;
  if (agent === "codex" && !codexChatOffered()) throw new Error(codexNotOffered());
  const web = Boolean(opts.web && settings.webAccess);
  const jsonSchema = z.toJSONSchema(schema, { target: agent === "codex" ? "draft-2020-12" : "draft-7" });
  // a dev data folder running real AI answers the same call again from its cache: in the ledger as 缓存, no tokens
  const asked = agent === "codex" ? settings.codexModel || userCodexModel() : settings.claudeModel || undefined;
  const cacheKey = devCacheOn(opts.fresh)
    ? devCacheKey({ agent, model: asked, effort: opts.effort ?? (agent === "codex" ? "low" : undefined), web, prompt, schema: jsonSchema, images: opts.images ?? [] })
    : null;
  if (cacheKey) {
    const kept = schema.safeParse(await devCacheGet(cacheKey));
    if (kept.success) {
      await note(opts.usage && { ...opts.usage, label: `缓存：${opts.usage.label}` }, agent, asked, { input: 0, cached: 0, output: 0 });
      return kept.data;
    }
  }
  const bin = await resolveBinary(agent);
  if (!bin) throw new Error("没有可用的本机 Codex / Claude Code，请在设置里检测");
  const dir = await mkdtemp(join(tmpdir(), "aicut-llm-"));
  try {
    const images = await Promise.all((opts.images ?? []).map(async (data, i) => {
      const file = join(dir, `frame-${i + 1}.jpg`);
      await writeFile(file, data);
      return file;
    }));
    let raw: string;
    if (agent === "codex") {
      await writeFile(join(dir, "schema.json"), JSON.stringify(jsonSchema));
      const model = settings.codexModel || userCodexModel();
      const out = join(dir, "answer.txt");
      const quiet = quietWatch(opts.quietMs ?? QUIET_MS[opts.effort ?? "low"]);
      // a refused login is a line on stdout, which a failed run does not hand back: kept as it comes
      let printed = "";
      const r = await runAgentTurn("codex", bin, ["exec", "--json", "--ignore-user-config", "--skip-git-repo-check", ...CODEX_LEAN, "-s", "read-only", "-C", dir, "--output-schema", join(dir, "schema.json"), "-o", out,
        ...codexEffortArgs(opts.effort ?? "low"), "-c", web ? 'web_search="live"' : 'web_search="disabled"', ...(model ? ["-m", model] : []), ...images.map((f) => `--image=${f}`), "--", prompt], { env: agentEnv(bin), signal: quiet.signal(opts.signal), cwd: dir, onStdout: (d) => { printed = (printed + d).slice(-PRINTED_TAIL); quiet.heard(); } })
        // ended for going quiet (not by the caller): say that, not 「The operation was aborted」; a refused login in words
        .catch((e: unknown) => { throw quiet.stalled() && !opts.signal?.aborted ? quiet.stalled()! : knownFailure("codex", printed) ?? e; })
        .finally(quiet.stop);
      raw = await readFile(out, "utf8");
      const done = r.stdout.split("\n").map((l) => { try { return JSON.parse(l) as { type?: string; usage?: Record<string, unknown> }; } catch { return null; } }).find((e) => e?.type === "turn.completed");
      await note(opts.usage, "codex", model, codexTokens(done?.usage));
    } else {
      // Claude Code reads the frames with its Read tool (the only tool it gets)
      const ask = images.length ? `${prompt}\n\n先用 Read 工具依次查看这些画面截图：\n${images.join("\n")}` : prompt;
      const allowed = [...(images.length ? ["Read"] : []), ...(web ? ["WebSearch", "WebFetch"] : [])];
      const tools = allowed.length ? ["--tools", allowed.join(","), "--allowedTools", ...allowed] : ["--tools", ""];
      // stream-json with partial messages: it prints as it thinks and writes, not only when it is done, so it is watched
      // for going quiet like Codex; its last line is the envelope --output-format json printed (same fields)
      const quiet = quietWatch(opts.quietMs ?? CLAUDE_QUIET_MS);
      let printed = "";
      const r = await runAgentTurn("claude", bin, ["-p", ask, "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--json-schema", JSON.stringify(jsonSchema), ...tools, "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
        "--no-session-persistence", ...(settings.claudeModel ? ["--model", settings.claudeModel] : []), ...(opts.effort ? claudeEffortArgs(opts.effort) : [])], { env: agentEnv(bin), signal: quiet.signal(opts.signal), cwd: dir, onStdout: (d) => { printed = (printed + d).slice(-PRINTED_TAIL); quiet.heard(); } })
        // ended for going quiet (not by the caller): say that, not 「The operation was aborted」; a refused login in words
        .catch((e: unknown) => { throw quiet.stalled() && !opts.signal?.aborted ? quiet.stalled()! : knownFailure("claude", printed) ?? e; })
        .finally(quiet.stop);
      const envelope = claudeResult(r.stdout);
      if (!envelope) throw new Error(`Claude Code 没给出结果${r.stderr.trim() ? `：${r.stderr.trim().slice(-300)}` : ""}`);
      await note(opts.usage, "claude", Object.keys(envelope.modelUsage ?? {})[0] ?? settings.claudeModel, claudeTokens(envelope.usage), envelope.total_cost_usd);
      if (envelope.is_error) throw knownFailure("claude", r.stdout) ?? new Error(envelope.result ?? "Claude Code 执行失败");
      raw = envelope.structured_output !== undefined ? JSON.stringify(envelope.structured_output) : envelope.result ?? "";
    }
    const json = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    const answer = schema.parse(json);
    noteAgentWorked(agent);
    if (cacheKey) await devCachePut(cacheKey, { agent, ...(asked ? { model: asked } : {}), ...(opts.usage ? { label: opts.usage.label } : {}), answer: json }).catch((e: unknown) => console.error("dev cache not written:", e));
    return answer;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The local AI went quiet: a `codex exec --json` call printed no event (a Claude Code call in stream-json no line) for
 * this long, so its answer is not coming
 * (once the model's reasoning ended 14 s in, then nothing for 19 minutes until the caller's 20-minute limit; its
 * stream had stopped). The process is ended with what it started, like any stopped call. Callers may try once more.
 */
export class StalledError extends Error {
  override readonly name = "StalledError";
  constructor(readonly ms: number) {
    super(`本机 AI 超过 ${ms >= 60_000 ? `${Math.round(ms / 60_000)} 分钟` : `${Math.max(1, Math.round(ms / 1000))} 秒`}没有动静`);
  }
}

/**
 * How long a Codex call may print nothing before it counts as stalled. `codex exec --json` prints an event when a step
 * is complete (the reasoning, the answer), not while it streams, so a quiet stretch is at most one whole step; the
 * limit has to be longer than the longest normal one, with room. Measured on a development Mac (whole calls, low effort, the
 * page writer of the storyboard's stills, 2026-11-11 to 11-13): 61 calls, median 54 s, 90 % within 82 s; in dev timing
 * runs the longest Codex call took 101 s (Claude 63 s); a storyboard (two calls) 186 s. Every one-shot call asks for
 * low effort today (none passes more). Five minutes is about three times the longest normal call, and as long as
 * Codex's own wait on a quiet stream before it retries (stream_idle_timeout_ms, 300 000). Higher efforts think longer
 * before the first event and are not measured: they get twice that.
 */
export const QUIET_MS: Record<ReasoningEffort, number> = { low: 5 * 60_000, medium: 10 * 60_000, high: 10 * 60_000, max: 10 * 60_000 };

/**
 * How long a Claude Code call may print nothing before it counts as stalled, at any effort. In stream-json with partial
 * messages it prints as it goes: while it thinks too (the thinking itself, and a thinking_tokens line about every second),
 * unlike Codex, which prints a step only when it is done. Measured on a development Mac (claude-opus-5-5, 2026-11-13, the flags
 * below): a one-line answer at low effort 5 s, at most 1.9 s between two lines; a still's page at low effort 87 s, at most
 * 3.8 s; the same at Claude Code's own effort 348 s, at most 2.1 s. The longest quiet is always the wait for the
 * first message. Three minutes is far beyond that and leaves room for a slow start and Claude Code's own retries.
 */
export const CLAUDE_QUIET_MS = 3 * 60_000;

/** How much of a one-off call's output is kept for reading a refused login: the lines that say it come last. */
const PRINTED_TAIL = 64 * 1024;

/** The result envelope a stream-json run of Claude Code ends with: its last line of type "result" (null when there is none). */
export function claudeResult(stdout: string): ClaudeEnvelope | null {
  const lines = stdout.split("\n");
  for (let k = lines.length - 1; k >= 0; k--) {
    const line = lines[k]!.trim();
    if (!line.startsWith("{")) continue;
    try {
      const o = JSON.parse(line) as ClaudeEnvelope & { type?: string };
      if (o.type === "result") return o;
    } catch {
      // a line that is not JSON (a stray message on stdout) is not the result: keep looking further up
    }
  }
  return null;
}

/** What Claude Code reports at the end of a one-shot call (the same with --output-format json and stream-json). */
interface ClaudeEnvelope { structured_output?: unknown; result?: string; is_error?: boolean; usage?: Record<string, unknown>; total_cost_usd?: number; modelUsage?: Record<string, unknown> }

/** A quiet limit for one call: heard() on every output starts it again; when it runs out the call's signal aborts. */
function quietWatch(ms: number) {
  const quiet = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => quiet.abort(new StalledError(ms)), ms);
  };
  arm();
  return {
    signal: (outer?: AbortSignal): AbortSignal => (outer ? AbortSignal.any([outer, quiet.signal]) : quiet.signal),
    heard: (): void => { if (!quiet.signal.aborted) arm(); },
    stop: (): void => clearTimeout(timer),
    stalled: (): StalledError | null => (quiet.signal.aborted ? (quiet.signal.reason as StalledError) : null),
  };
}

/** Tokens of a structured call, when the caller said which project it was for (a ledger write never fails the call). */
async function note(usage: { projectDir: string; label: string } | undefined, source: string, model: string | undefined, tokens: ReturnType<typeof codexTokens>, usd?: number): Promise<void> {
  if (!usage || !tokens) return;
  await recordUsage(usage.projectDir, { kind: "agent", source, model, ...tokens, ...(usd ? { usd } : {}), label: usage.label }).catch((e) => console.error("usage not recorded:", e));
}
