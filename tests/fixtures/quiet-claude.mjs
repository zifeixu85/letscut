#!/usr/bin/env node
// Stand-in `claude -p … --output-format stream-json --verbose --include-partial-messages --json-schema <s>` for
// tests/structured-quiet.test.ts (the quiet watch on Claude Code in src/server/structured.ts). It speaks only stream-json,
// as runStructured starts Claude Code now: anything else is refused (exit 2), so the tests fail on the old json mode.
//   QUIET_CLAUDE=stall     the start of a message, then nothing until it is ended
//   QUIET_CLAUDE=steady    a partial message every 100 ms for QUIET_CLAUDE_MS, then the result line with the answer
//   QUIET_CLAUDE=noresult  a few events and an end, but no result line
// QUIET_CLAUDE_PID: a file it writes its pid to (the test checks it was ended).
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const after = (flag) => args[args.indexOf(flag) + 1];
if (!has("-p") || after("--output-format") !== "stream-json" || !has("--verbose") || !has("--include-partial-messages")) {
  process.stderr.write(`this stand-in only answers -p with --output-format stream-json --verbose --include-partial-messages, got: ${args.filter((a) => a.startsWith("--")).join(" ")}\n`);
  process.exit(2);
}
if (process.env.QUIET_CLAUDE_PID) writeFileSync(process.env.QUIET_CLAUDE_PID, String(process.pid));
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const event = (e) => say({ type: "stream_event", event: e, session_id: "quiet", parent_tool_use_id: null });
say({ type: "system", subtype: "init", session_id: "quiet", model: "claude-test-model", tools: [] });
event({ type: "message_start", message: { id: "msg_quiet", role: "assistant", content: [] } });

/** The usage and cost the test checks land in the ledger the same as with the old json mode (the test has the same numbers) */
const USAGE ={ input_tokens: 1200, cache_creation_input_tokens: 100, cache_read_input_tokens: 300, output_tokens: 45 };
const result = () => say({
  type: "result", subtype: "success", is_error: false, duration_ms: 1000, num_turns: 2, result: "", session_id: "quiet",
  structured_output: { ok: true }, usage: USAGE, total_cost_usd: 0.0123, modelUsage: { "claude-test-model": { inputTokens: 1200, outputTokens: 45 } },
});

const mode = process.env.QUIET_CLAUDE;
if (mode === "stall") {
  event({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } });
  setInterval(() => {}, 1000);
} else if (mode === "noresult") {
  event({ type: "message_stop" });
} else {
  let n = 0;
  event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  const tick = setInterval(() => event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `第 ${++n} 段` } }), 100);
  setTimeout(() => {
    clearInterval(tick);
    event({ type: "content_block_stop", index: 0 });
    event({ type: "message_stop" });
    result();
  }, Number(process.env.QUIET_CLAUDE_MS ?? 1000));
}
