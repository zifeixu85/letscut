#!/usr/bin/env node
// 假 AI：开发数据目录（.aicut-dev/ 下）默认用它顶替本机的 Codex 和 Claude Code（src/server/dev-ai.ts）。
// 它不联网、不调模型、不花额度，马上回答；回答里的文字都带「（假 AI）」，一眼认得出不是真效果。
//
// 它认这几种调用（和应用起真 Codex / Claude Code 的参数一样）：
//   --version                                  → 「假AI（开发目录）」
//   codex login status / claude auth status    → 已登录
//   codex exec … --output-schema <f> -o <out>  → 按 schema 生成一份合法的样本，写进 <out>（runStructured）
//   codex exec [resume] --json …               → 一轮对话，只回一句话，不调工具（左侧对话）
//   claude -p … --json-schema <schema>         → 按 schema 生成样本，放在 structured_output（runStructured）
//   claude -p … --output-format stream-json    → 一轮对话，只回一句话（左侧对话）
// 要真 AI：node scripts/dev-ai.mjs real <数据目录>
//
// AICUT_FAKE_AI_LOGOUT=<文件>：这个文件在的时候，假 AI 是「登录过期」的样子：检测说未登录，一轮对话和一次性调用
// 照真 Claude Code / Codex 的样子失败（JSON 行里报错、退出码 1）。删掉文件就算重新登录了。用来看「还不能用」和重新检测。
// AICUT_FAKE_AI_EXPIRED=<文件>：文件在的时候，检测照样说已登录，但对话和一次性调用照上面那样被拒（存着的登录已经刷新不了）。
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const MARK = "（假 AI）";
const REPLY = `${MARK}收到。这里是开发数据目录的假 AI：没有调用真模型，也没有改项目。要看真效果：node scripts/dev-ai.mjs real <数据目录>`;
const after = (flag) => { const k = args.indexOf(flag); return k >= 0 ? args[k + 1] : undefined; };
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

/** A value that fits a JSON schema (zod's toJSONSchema, draft 2020-12 or 7); strings carry the mark. */
export function sample(s, defs = {}, name = "", depth = 0) {
  if (!s || typeof s !== "object" || depth > 20) return null;
  if (s.$ref) return sample(defs[s.$ref.replace(/^#\/(\$defs|definitions)\//, "")], defs, name, depth + 1);
  if ("const" in s) return s.const;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  if (s.default !== undefined) return s.default;
  const any = s.anyOf ?? s.oneOf;
  if (Array.isArray(any) && any.length) return sample(any.find((x) => x.type !== "null") ?? any[0], defs, name, depth + 1);
  if (Array.isArray(s.allOf) && s.allOf.length) return Object.assign({}, ...s.allOf.map((x) => sample(x, defs, name, depth + 1)));
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") ?? s.type[0] : s.type ?? (s.properties ? "object" : s.items ? "array" : "string");
  switch (type) {
    case "object": {
      const out = {};
      const required = new Set(s.required ?? Object.keys(s.properties ?? {}));
      for (const [k, v] of Object.entries(s.properties ?? {})) if (required.has(k)) out[k] = sample(v, defs, k, depth + 1);
      return out;
    }
    case "array": {
      if (Array.isArray(s.prefixItems)) return s.prefixItems.map((x, k) => sample(x, defs, `${name}${k + 1}`, depth + 1));
      const n = Math.min(Math.max(s.minItems ?? 1, 1), s.maxItems ?? Number.POSITIVE_INFINITY);
      return Array.from({ length: n }, (_, k) => sample(s.items ?? {}, defs, n > 1 ? `${name}${k + 1}` : name, depth + 1));
    }
    case "integer":
    case "number": {
      let v = s.minimum ?? (s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + (type === "integer" ? 1 : 0.5) : 0);
      if (s.maximum !== undefined && v > s.maximum) v = s.maximum;
      return type === "integer" ? Math.ceil(v) : v;
    }
    case "boolean": return false;
    case "null": return null;
    default: {
      let v = `${MARK}${name}`;
      while (v.length < (s.minLength ?? 0)) v += "…";
      return s.maxLength !== undefined ? v.slice(0, s.maxLength) : v;
    }
  }
}
const fill = (schema) => sample(schema, schema.$defs ?? schema.definitions ?? {});

const marked = (name) => Boolean(process.env[name] && existsSync(process.env[name]));
const loggedOut = () => marked("AICUT_FAKE_AI_LOGOUT");
const expired = () => marked("AICUT_FAKE_AI_EXPIRED");
const EXPIRED = "Failed to authenticate: OAuth session expired and could not be refreshed";
const CODEX_EXPIRED = "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.";

/** What the real ones print when the login ran out (the same lines src/server/agent-failure.ts reads). */
function refuse() {
  process.exitCode = 1;
  if (args[0] === "login" && args[1] === "status") return console.log("Not logged in");
  if (args[0] === "auth" && args[1] === "status") return console.log(JSON.stringify({ loggedIn: false }));
  if (args[0] === "exec") {
    say({ type: "thread.started", thread_id: `fake_${process.pid}` });
    say({ type: "error", message: CODEX_EXPIRED });
    return say({ type: "turn.failed", error: { message: CODEX_EXPIRED } });
  }
  const session = `fake_${process.pid}`;
  say({ type: "system", subtype: "init", session_id: session, model: "fake-ai", claude_code_version: "0.0.0" });
  say({ type: "assistant", session_id: session, error: "authentication_failed", message: { role: "assistant", content: [{ type: "text", text: EXPIRED }] } });
  return say({ type: "result", subtype: "success", session_id: session, is_error: true, result: EXPIRED, usage: { input_tokens: 0, output_tokens: 0 } });
}

function main() {
  if (args[0] === "--version") return console.log("假AI（开发目录）");
  if (loggedOut()) return refuse();
  if (expired() && !(args[1] === "status")) return refuse();
  if (args[0] === "login" && args[1] === "status") return console.log("Logged in using 假 AI（开发目录）");
  if (args[0] === "auth" && args[1] === "status") return console.log(JSON.stringify({ loggedIn: true, authMethod: "假 AI（开发目录）" }));
  if (args[0] === "exec") {
    const schemaFile = after("--output-schema");
    const out = after("-o");
    say({ type: "thread.started", thread_id: `fake_${process.pid}` });
    if (schemaFile && out) writeFileSync(out, JSON.stringify(fill(JSON.parse(readFileSync(schemaFile, "utf8")))));
    else say({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: REPLY } });
    return say({ type: "turn.completed", usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 } });
  }
  if (args.includes("-p")) {
    const schema = after("--json-schema");
    const usage = { input_tokens: 0, output_tokens: 0 };
    if (schema) return say({ type: "result", is_error: false, result: MARK, structured_output: fill(JSON.parse(schema)), usage, total_cost_usd: 0, modelUsage: { "fake-ai": {} } });
    const session = `fake_${process.pid}`;
    say({ type: "system", subtype: "init", session_id: session, model: "fake-ai", claude_code_version: "0.0.0" });
    return say({ type: "result", session_id: session, is_error: false, result: REPLY, usage, total_cost_usd: 0, modelUsage: { "fake-ai": {} } });
  }
  process.stderr.write(`假 AI 不认识这个调用：${args.slice(0, 3).join(" ")}\n`);
  process.exitCode = 2;
}

main();
