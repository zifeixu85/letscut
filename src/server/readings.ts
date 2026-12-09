import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { clipEnd, type Asset, type Project } from "../core/model.ts";
import type { OpInput } from "../core/ops.ts";
import { hasRespelling, mergeReadings, respellings, writtenScript, type Reading } from "../core/readings.ts";
import { isVoiceover, spokenText, wordsFromScript } from "../core/script-words.ts";
import { joinWords } from "../core/word-text.ts";
import type { Job, Services } from "./services.ts";
import { runStructured } from "./structured.ts";
import { registerTool } from "./tools.ts";
import { writeAtomic } from "./base/json-file.ts";

/**
 * The project's 读音表: names a voice would misread, as written and as the voice reads them. A
 * voiceover's script keeps the written name and only the text sent to the voice is respelled, so the transcript,
 * the captions and a re-read all see 「Il mio tesoro」. Voiceovers made before (their script respelled) get their
 * written names back: from the table, or the local AI finds them (no extra spending).
 */

export const WRITTEN_LABEL = "配音稿换回原写法";
const FILE = "readings.json";

const Table = z.object({
  readings: z.array(z.object({ text: z.string(), say: z.string() })).default([]),
  /** voiceovers the AI already looked at, so a respelling it could not place is not asked about again */
  checked: z.array(z.string()).default([]),
});
type Table = z.infer<typeof Table>;

let saving: Promise<unknown> = Promise.resolve();

export async function readReadings(services: Services, projectId: string): Promise<Table> {
  const file = join(services.store.projectDir(projectId), FILE);
  if (!existsSync(file)) return { readings: [], checked: [] };
  try { return Table.parse(JSON.parse(await readFile(file, "utf8"))); } catch { return { readings: [], checked: [] }; }
}

/** New readings (a newer one for the same name wins) and checked voiceovers added to the table; returns all of it. */
function updateTable(services: Services, projectId: string, add: Reading[], checked: string[] = []): Promise<Table> {
  const next = saving.then(async () => {
    const t = await readReadings(services, projectId);
    const table = { readings: mergeReadings(t.readings, add), checked: [...new Set([...t.checked, ...checked])] };
    if (add.length || checked.length) await writeAtomic(join(services.store.projectDir(projectId), FILE), JSON.stringify(table));
    return table;
  });
  saving = next.catch(() => {});
  return next;
}

/** The project's readings, with `add` (from a voiceover request) remembered for later voiceovers and re-reads. */
export async function projectReadings(services: Services, projectId: string, add: Reading[] = []): Promise<Reading[]> {
  return (await updateTable(services, projectId, add)).readings;
}

/** Names and text of this video, so the AI knows how its names are written. */
function context(p: Project, respelled: Asset[]): string {
  const out = new Set<string>();
  for (const a of p.assets) out.add(a.name.replace(/^配音[：:]\s*/, "").replace(/\.[a-z0-9]{2,4}$/i, ""));
  for (const a of p.assets) if (isVoiceover(a) && !respelled.includes(a) && !hasRespelling(a.code!)) out.add(a.code!);
  for (const t of p.tracks) for (const c of t.clips) if (t.kind === "caption" || t.kind === "text") out.add([c.text, ...Object.values(c.translations ?? {})].filter(Boolean).join(" / "));
  return [...out].filter(Boolean).join("\n").slice(0, 4000);
}

const Found = z.object({ items: z.array(z.object({ say: z.string(), text: z.string() })) });

/** How the respelled names in these scripts are written, from the local AI; only respellings found in a script. */
async function findWritten(services: Services, p: Project, respelled: Asset[]): Promise<Reading[]> {
  const prompt = [
    "下面是几段 AI 配音的配音稿。为了让配音声音读准外语名字，稿子里有些名字被改成了拼读写法：音节用连字符分开、重读音节大写，比如 DAHL-lah SOO-ah PAH-cheh 是 Dalla sua pace，eel MEE-oh teh-ZOH-roh 是 Il mio tesoro。",
    "请找出每一处拼读写法，给出：",
    "- say：稿子里的拼读写法，一字不差，整个名字连同其中没有连字符的音节（如 eel、lah、dee）；",
    "- text：这个名字原来的写法，按通行拼写和大小写。",
    `这些词是拼读写法，每个都要落在某一项的 say 里：${[...new Set(respelled.flatMap((a) => respellings(a.code!)))].join("、")}。`,
    "同一个名字只列一次。普通单词不列，拿不准原写法的不列。",
    "",
    "这条视频里的名字和文字，供参考：",
    context(p, respelled),
    "",
    "配音稿：",
    ...respelled.map((a, i) => `${i + 1}. ${a.code}`),
  ].join("\n");
  const out = await runStructured(prompt, Found, { usage: { projectDir: services.store.projectDir(p.id), label: WRITTEN_LABEL } });
  return out.items
    .map((r) => ({ say: r.say.trim(), text: r.text.trim() }))
    .filter((r) => r.say && r.text && r.say !== r.text && r.text.length <= 80 && !hasRespelling(r.text) && respelled.some((a) => a.code!.includes(r.say)));
}

/** Captions shown while a voiceover plays that still have its respellings: written again (their word timings follow). */
function captionOps(p: Project, asset: Asset, readings: Reading[]): OpInput[] {
  const spans = p.tracks.flatMap((t) => t.clips.filter((c) => c.assetId === asset.id).map((c) => [c.start, clipEnd(c)] as const));
  return p.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips.flatMap((c): OpInput[] => {
    if (!c.text || !spans.some(([s, e]) => c.start < e && clipEnd(c) > s)) return [];
    const text = writtenScript(c.text, readings);
    return text === c.text ? [] : [{ type: "updateClip", clipId: c.id, patch: { text, words: undefined } }];
  }));
}

/**
 * Respelled voiceovers of `assetIds` not handled before: each is handled once, so a change the user undid stays undone
 * (`again`: those too).
 */
function writtenTodo(p: Project, table: Table, assetIds: string[], again: boolean): Asset[] {
  return p.assets.filter((a) => assetIds.includes(a.id) && isVoiceover(a) && a.words?.length && hasRespelling(a.code!) && (again || !table.checked.includes(a.id)));
}

/** Voiceovers there is something to do for: names the table already knows, or (`ai`) ones the local AI can look for. */
export async function writtenWork(services: Services, projectId: string, assetIds: string[], ai: boolean, again = false): Promise<string[]> {
  const table = await readReadings(services, projectId);
  return writtenTodo(await services.store.get(projectId), table, assetIds, again).filter((a) => ai || writtenScript(a.code!, table.readings) !== a.code).map((a) => a.id);
}

/**
 * Respelled voiceovers of `assetIds` get their written names back, in one edit (undoable): the script, its words on
 * the times they have, and the captions shown meanwhile. A name the AI is not sure of stays as it is, and so does a
 * voiceover whose text was changed in the transcript. `ai`: whether the local AI may be asked about names the table
 * does not know.
 */
export function writtenJob(services: Services, projectId: string, assetIds: string[], opts: { ai: boolean; again?: boolean }): Job {
  return services.jobs.start(projectId, "transcribe", WRITTEN_LABEL, async (report) => {
    let table = await readReadings(services, projectId);
    const todo = writtenTodo(await services.store.get(projectId), table, assetIds, opts.again ?? false);
    const unknown = todo.filter((a) => hasRespelling(writtenScript(a.code!, table.readings)));
    if (unknown.length && opts.ai) {
      report(0.1, `正在找 ${unknown.length} 段配音里名字的原写法`);
      const p = await services.store.get(projectId);
      table = await updateTable(services, projectId, await findWritten(services, p, unknown), unknown.map((a) => a.id));
    }
    report(0.9, "正在换回原写法");
    const now = await services.store.get(projectId);
    const ops: OpInput[] = [];
    const done: string[] = [];
    for (const a of now.assets.filter((x) => todo.some((t) => t.id === x.id) && x.words?.length)) {
      const code = writtenScript(a.code!, table.readings);
      // a voiceover changed in the transcript meanwhile keeps what the user made of it
      if (code === a.code || spokenText(joinWords(a.words!.map((w) => w.text))) !== spokenText(a.code!)) continue;
      ops.push({ type: "updateAsset", assetId: a.id, patch: { code, words: wordsFromScript(code, a.words!, a.duration) } }, ...captionOps(now, a, table.readings));
      done.push(a.id);
    }
    if (ops.length) {
      if (now.tracks.some((t) => t.kind === "caption" && t.clips.length)) ops.push({ type: "alignCaptionWords" });
      await services.store.edit(projectId, ops, { author: "system", label: `配音文字显示原写法：${done.length} 段` });
      await updateTable(services, projectId, [], done);
    }
    return { voiceovers: done.length, readings: table.readings.length };
  });
}

const ProjectId = z.string().describe("项目 id，如 prj_xxx");
const ReadingInput = z.object({ text: z.string().min(1).max(80).describe("名字的正常写法，如 Il mio tesoro"), say: z.string().min(1).max(160).describe("让声音读准的拼读写法，如 eel MEE-oh teh-ZOH-roh") });

registerTool({
  name: "voice_readings",
  title: "配音读音表",
  description: "The project's pronunciation table for voiceovers: names a voice would misread, as written (`text`) and as respelled for the voice (`say`). create_voiceover reads every name in it by its respelling, while the transcript and captions keep the written name. Pass `add` to remember new ones (a newer entry for the same name replaces the old); without it, lists the table.",
  input: z.object({ projectId: ProjectId, add: z.array(ReadingInput).max(40).optional() }),
  mutates: true,
  handler: async (ctx, i) => ({ readings: await projectReadings(ctx.services, i.projectId, i.add ?? []) }),
});

registerTool({
  name: "restore_written_names",
  title: "配音稿换回原写法",
  description: "Voiceovers whose script was respelled for the voice (eel MEE-oh teh-ZOH-roh) get their names back as written (Il mio tesoro) in the script, the transcript and the captions, without reading them again: from the project's pronunciation table, or found by the local AI (no extra spending). Runs in the background; the sound does not change. Each voiceover is handled once (the project does it when it opens); `again` handles ones done before too.",
  input: z.object({ projectId: ProjectId, assetIds: z.array(z.string()).optional().describe("默认：所有 AI 配音"), again: z.boolean().default(false).describe("已经处理过（包括用户撤销过）的也再处理一次") }),
  mutates: true,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const job = await ctx.services.writtenSoon(i.projectId, i.assetIds ?? p.assets.map((a) => a.id), i.again);
    return job ? { jobId: job.id } : { nothing: "没有用拼读写法的配音稿" };
  },
});
