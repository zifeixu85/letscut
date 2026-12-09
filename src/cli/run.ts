#!/usr/bin/env node
/**
 * Headless automation: create a project from media, let the local agent edit it with an instruction,
 * then export. Example:
 *   pnpm aicut --media ~/Movies/口播/0501 --aspect 9:16 --prompt "精修口播，加字幕和轻快音乐" --export jianying,mp4
 * Uses the same server, tools and history as the editor, so results can be reviewed and undone there.
 */
import { PRODUCT } from "../core/product.ts";
import { fileBaseName } from "../core/file-names.ts";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    media: { type: "string", multiple: true },
    name: { type: "string" },
    aspect: { type: "string", default: "9:16" },
    prompt: { type: "string" },
    agent: { type: "string" },
    export: { type: "string", default: "" },
    port: { type: "string", default: process.env.AICUT_PORT ?? "4719" },
  },
});

const BASE = `http://127.0.0.1:${values.port}`;
const H = { "content-type": "application/json", "x-aicut-client": "1" };

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}${path}`, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await r.json()) as T & { error?: string };
  if (!r.ok || data.error) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data;
}

const log = (s: string) => process.stdout.write(`${s}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitJobs(projectId: string) {
  for (;;) {
    const jobs = await api<Array<{ status: string; label: string }>>("GET", `/api/projects/${projectId}/jobs`);
    if (!jobs.some((j) => j.status === "running")) return jobs;
    await sleep(1000);
  }
}

async function main() {
  if (!values.media?.length) throw new Error("需要 --media <文件或文件夹>");
  await api("GET", "/api/health").catch(() => { throw new Error(`连不上 ${PRODUCT.name}服务 ${BASE}，请先运行 pnpm start 或打开桌面版`); });
  const project = await api<{ id: string }>("POST", "/api/projects", { name: values.name ?? fileBaseName(values.media[0]!), aspect: values.aspect, media: values.media });
  log(`项目 ${project.id} 已创建，${BASE}/?project=${project.id}`);
  await waitJobs(project.id);
  log("素材识别完成");
  if (values.prompt) {
    await api("POST", `/api/projects/${project.id}/chat`, { text: values.prompt, agent: values.agent });
    for (;;) {
      const chat = await api<{ running: boolean; messages: Array<{ role: string; text: string }> }>("GET", `/api/projects/${project.id}/chat`);
      if (!chat.running) { log(`AI：${chat.messages.at(-1)?.text ?? ""}`); break; }
      await sleep(1500);
    }
  }
  const targets = values.export.split(",").map((s) => s.trim()).filter(Boolean);
  if (targets.includes("jianying")) {
    const r = await api<{ name: string; folder: string; notes: string[] }>("POST", `/api/projects/${project.id}/jianying`, {});
    log(`剪映草稿：${r.name}（${r.folder}）${r.notes.length ? `\n  ${r.notes.join("\n  ")}` : ""}`);
  }
  if (targets.includes("mp4")) {
    await api("POST", `/api/projects/${project.id}/render`, { quality: "final" });
    const jobs = await waitJobs(project.id);
    const done = (jobs as Array<{ kind?: string; status: string; result?: { path: string; qa: { ok: boolean } } }>).filter((j) => j.kind === "render").at(-1);
    log(done?.result ? `成片：${done.result.path}（质检${done.result.qa.ok ? "通过" : "有提示"}）` : "导出失败");
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
