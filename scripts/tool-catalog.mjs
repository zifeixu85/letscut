#!/usr/bin/env node
// The tools the app offers to AI agents (the list MCP and the in-app AI both see, GET /api/tools), written as a
// Markdown reference. It starts a checkout's server from source on a free port with an empty data folder of its own,
// reads the list, stops the server it started (by its process group, nothing found by name) and writes the file.
//
//   node scripts/tool-catalog.mjs [<out.md>] [--json <out.json>] [--root <checkout>]
//
// The server it starts never touches the user's data, Keychain or AI: AICUT_HOME is a temp folder, AICUT_KEYCHAIN=none,
// AICUT_AGENT_LOOKUP=none, logs off.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const option = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const ROOT = resolve(option("--root") ?? join(import.meta.dirname, ".."));

/** what each part of the list is about, by the tool's name (first match wins); the rest are 「其他」 */
export const GROUPS = [
  ["交给工作台", /^(localize_video|open_clips_workbench|start_remix|open_workbench)$/],
  ["项目和素材", /^(create_project|list_projects|get_project|switch_project|import_media|locate_files|search_library|open_editor|get_editor_state|set_canvas)$/],
  ["文稿和口播", /transcri|proofread|clean_speech|relisten|readings|restore_written|cut_transcript/],
  ["时间线和撤销", /^(edit_timeline|undo|get_history|add_audio|show_change_clip|use_change_version)$|transition/],
  ["字幕", /caption/],
  ["场景和流程", /^(list_scenes|get_scene|set_scene|confirm_plan|make_sample|offer_choices|set_conversation_title|offer_model_download)$/],
  ["分镜", /^storyboard_/],
  ["画布", /^canvas_/],
  ["图形、动画和画面", /graphic|motion|code_shot|chart|packaging|pip|broll|mask|reframe|photo|talking|number_moments|visual|render_3d|look_at|progress|fieldnotes|composition|scene_graphic|follow_object|record_page|read_web_deck|plan_deck/],
  ["声音和配音", /voice|audio|music|sound|enhance|analyze_media|match_voices/],
  ["AI 生成（花钱要在窗口里确认）", /generat|reroll|take|estimate/],
  ["品牌、规则和体检", /brand|rule|check_video|mistake|review_sheet|parity|cost|facts|measure_reference/],
  ["导出和剪映草稿", /render|export|jianying|format|wait_job/],
  ["Skill", /skill|overlay/],
];

const groupOf = (name) => GROUPS.find(([, re]) => re.test(name))?.[0] ?? "其他";
const firstSentence = (text) => {
  const t = text.replace(/\s+/g, " ").trim();
  const m = /^(.{20,}?[.。:：])(\s|$)/.exec(t);
  const s = m ? m[1] : t;
  return s.length > 160 ? `${s.slice(0, 157)}…` : s;
};
const inputs = (schema) => {
  const props = Object.keys(schema?.properties ?? {});
  const required = new Set(schema?.required ?? []);
  return props.map((p) => (required.has(p) ? `**${p}**` : p)).join("、") || "—";
};

/** the catalog as Markdown: one table per group, in GROUPS order; tools in `marked` get ★ (`note` says what it means) */
export function catalogMarkdown(tools, { title, note = "", marked = new Set() }) {
  const byGroup = new Map();
  for (const t of [...tools].sort((a, b) => a.name.localeCompare(b.name))) {
    const g = groupOf(t.name);
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(t);
  }
  const order = [...GROUPS.map(([g]) => g), "其他"].filter((g) => byGroup.has(g));
  const out = [`# ${title}`, "", `共 ${tools.length} 个。参数里加粗的是必填；完整的参数格式用 GET /api/tools 或 MCP 的 tools/list 看。${note}`, ""];
  for (const g of order) {
    out.push(`## ${g}（${byGroup.get(g).length}）`, "", "| 工具 | 是什么 | 参数 |", "|---|---|---|");
    for (const t of byGroup.get(g)) out.push(`| ${marked.has(t.name) ? "★ " : ""}\`${t.name}\`（${t.title}） | ${firstSentence(t.description).replace(/\|/g, "\\|")} | ${inputs(t.inputSchema)} |`);
    out.push("");
  }
  return out.join("\n");
}

const freePort = () => new Promise((ok, no) => {
  const s = createServer();
  s.once("error", no);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); });
});

/** start `root`'s server, read its tools, stop it */
export async function readCatalog(root = ROOT) {
  const port = await freePort();
  const home = mkdtempSync(join(tmpdir(), "aicut-tool-catalog-"));
  const env = { ...process.env, AICUT_PORT: String(port), AICUT_HOME: home, AICUT_KEYCHAIN: "none", AICUT_KEYS_FILE: join(home, "keys.json"), AICUT_AGENT_LOOKUP: "none", AICUT_LOG: "off" };
  const child = spawn(join(root, "node_modules/.bin/tsx"), [join(root, "src/server/index.ts")], { cwd: root, env, stdio: ["pipe", "ignore", "pipe"], detached: true });
  child.stdin.end();
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d; });
  const stop = () => { try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ } };
  try {
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (child.exitCode !== null) throw new Error(`服务没起来：${stderr.slice(-400)}`);
      const ok = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false);
      if (ok) return await (await fetch(`http://127.0.0.1:${port}/api/tools`)).json();
    }
    throw new Error("等了 60 秒服务还没起来");
  } finally {
    stop();
    await new Promise((r) => { if (child.exitCode !== null) r(); else { child.once("exit", r); setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } r(); }, 5000); } });
    rmSync(home, { recursive: true, force: true });
  }
}

async function main() {
  const tools = await readCatalog();
  const out = process.argv[2] && !process.argv[2].startsWith("--") ? resolve(process.argv[2]) : undefined;
  const json = option("--json");
  if (json) writeFileSync(resolve(json), `${JSON.stringify(tools, null, 2)}\n`);
  const md = catalogMarkdown(tools, { title: "给 AI 用的工具" });
  if (out) writeFileSync(out, `${md}\n`); else process.stdout.write(`${md}\n`);
  console.error(`✓ ${tools.length} 个工具${out ? `：${out}` : ""}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main().catch((e) => { console.error(`✗ ${e instanceof Error ? e.message : e}`); process.exit(1); });
