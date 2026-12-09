#!/usr/bin/env node
// Stand-in `codex exec --json … -o <out>` for tests/structured-quiet.test.ts (the quiet watch in src/server/structured.ts).
//   QUIET_CODEX=stall   one event, then nothing until it is ended (the answer never came)
//   QUIET_CODEX=steady  an event every 100 ms for QUIET_CODEX_MS, then the answer
// QUIET_CODEX_PID: a file it writes its pid to (the test checks it was ended).
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const out = args[args.indexOf("-o") + 1];
if (process.env.QUIET_CODEX_PID) writeFileSync(process.env.QUIET_CODEX_PID, String(process.pid));
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
say({ type: "thread.started", thread_id: "quiet" });
if (process.env.QUIET_CODEX === "stall") {
  say({ type: "item.completed", item: { id: "item_0", type: "reasoning", text: "想好了" } });
  setInterval(() => {}, 1000);
} else {
  let n = 0;
  const tick = setInterval(() => say({ type: "item.completed", item: { id: `item_${++n}`, type: "reasoning", text: `第 ${n} 段` } }), 100);
  setTimeout(() => {
    clearInterval(tick);
    writeFileSync(out, JSON.stringify({ ok: true }));
    say({ type: "turn.completed", usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 } });
  }, Number(process.env.QUIET_CODEX_MS ?? 1000));
}
