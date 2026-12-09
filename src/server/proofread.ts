import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { shiftWords } from "../core/derived.ts";
import type { Asset, Project, Word } from "../core/model.ts";
import type { OpInput } from "../core/ops.ts";
import { captionFixOps, placeCount, plausibleFix, proofLines, rewriteLine, timelineFixes, type ProofMark } from "../core/proofread.ts";
import { isVoiceover } from "../core/script-words.ts";
import type { Job, Services } from "./services.ts";
import type { Author } from "./store.ts";
import { runStructured } from "./structured.ts";
import { registerTool } from "./tools.ts";
import { writeAtomic } from "./base/json-file.ts";

/**
 * 识别后 AI 校对: after a recording is recognized, the local AI (the same one as caption translation,
 * no extra spending) reads the transcript and fixes wrong characters only — homophones, names, terms. The fixes go
 * straight in; the transcript marks each one with what was heard, and the captions change with it.
 */

export const PROOF_LABEL = "AI 校对文字";
/** characters of transcript per call */
const CHUNK = 1500;
const FILE = "proofread.json";

const Marks = z.object({ assets: z.record(z.string(), z.array(z.object({ start: z.number(), end: z.number(), heard: z.string(), fixed: z.string() }))).default({}) });
type Marks = z.infer<typeof Marks>;

const running = new Set<string>();
let saving: Promise<unknown> = Promise.resolve();

export async function readMarks(services: Services, projectId: string): Promise<Marks> {
  const file = join(services.store.projectDir(projectId), FILE);
  if (!existsSync(file)) return { assets: {} };
  try { return Marks.parse(JSON.parse(await readFile(file, "utf8"))); } catch { return { assets: {} }; }
}

/** New marks of an asset replace the old ones at the same words; the rest stay. */
function addMarks(services: Services, projectId: string, assetId: string, marks: ProofMark[]): Promise<void> {
  const next = saving.then(async () => {
    const all = await readMarks(services, projectId);
    const kept = (all.assets[assetId] ?? []).filter((m) => !marks.some((n) => n.start < m.end && n.end > m.start));
    const assets = { ...all.assets, [assetId]: [...kept, ...marks].sort((a, b) => a.start - b.start) };
    await writeAtomic(join(services.store.projectDir(projectId), FILE), JSON.stringify({ assets }));
  });
  saving = next.catch(() => {});
  return next;
}

/** Names and terms of this video, so the AI knows how they are written. */
function terms(p: Project): string[] {
  const out = new Set<string>();
  const add = (s: string | undefined) => { const t = s?.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[（(].*$/, "").trim(); if (t && t.length <= 24) out.add(t); };
  add(p.name.replace(/^样片｜/, ""));
  for (const t of p.tracks) if (t.kind === "text") for (const c of t.clips) add(c.text);
  for (const a of p.assets) if (!/^配音：|^AI 音乐|^音效/.test(a.name)) add(a.name);
  return [...out].slice(0, 40);
}

function prompt(lines: string[], glossary: string[]): string {
  return [
    "下面是一段口播录音的语音识别结果，一行一句，带编号。语音识别常把同音字、近音字、专有名词、英文和数字写错。",
    "请逐句检查，只改识别错的字词，让文字和说话人实际说的一致：",
    "- 只改错字，不改说法：不润色、不调整语序、不删口头禅和重复（这些另有工具处理）。",
    "- 拿不准的不改。",
    "- 标点只在明显缺失或用错时改。",
    "- 英文和产品名用通行写法（如 AI、Claude、Premiere）。",
    ...(glossary.length ? [`这条视频里出现的名字和术语，供参考：${glossary.join("、")}`] : []),
    "只返回需要改的句子：编号 n 和改好的整句 text。没有要改的就返回空列表。",
    "",
    ...lines.map((l, i) => `${i + 1}. ${l}`),
  ].join("\n");
}

const Answer = z.object({ items: z.array(z.object({ n: z.number().int(), text: z.string() })) });

/** Corrected text per line of `words`, from the AI, a chunk at a time. */
async function proofread(services: Services, projectId: string, words: Word[], glossary: string[], report: (f: number) => void, signal?: AbortSignal): Promise<Map<number, string>> {
  const lines = proofLines(words);
  const fixed = new Map<number, string>();
  let start = 0;
  while (start < lines.length) {
    let end = start;
    let size = 0;
    while (end < lines.length && (end === start || size + lines[end]!.text.length <= CHUNK)) size += lines[end++]!.text.length;
    const chunk = lines.slice(start, end);
    const out = await runStructured(prompt(chunk.map((l) => l.text), glossary), Answer, { signal, usage: { projectDir: services.store.projectDir(projectId), label: PROOF_LABEL } });
    for (const it of out.items) {
      const line = chunk[it.n - 1];
      if (line && plausibleFix(line.text, it.text.trim())) fixed.set(start + it.n - 1, it.text.trim());
    }
    start = end;
    report(start / lines.length);
  }
  return fixed;
}

/** The asset's words with the fixed lines put back, and what changed. */
function applyLines(words: Word[], fixed: Map<number, string>): { words: Word[]; marks: ProofMark[] } {
  const out: Word[] = [];
  const marks: ProofMark[] = [];
  proofLines(words).forEach((line, i) => {
    const part = words.slice(line.from, line.to);
    const text = fixed.get(i);
    if (!text) { out.push(...part); return; }
    const r = rewriteLine(part, text);
    out.push(...r.words);
    marks.push(...r.marks);
  });
  return { words: out, marks };
}

/** Ops that put fixed words on an asset, its processed copies and the captions shown while they are spoken. */
export function proofOps(p: Project, asset: Asset, words: Word[], marks: ProofMark[]): OpInput[] {
  const ops: OpInput[] = [{ type: "updateAsset", assetId: asset.id, patch: { words } }];
  for (const d of p.assets) {
    if (d.derivedFrom?.assetId === asset.id) ops.push({ type: "updateAsset", assetId: d.id, patch: { words: shiftWords(words, d.derivedFrom.offset, d.duration) } });
  }
  return [...ops, ...captionFixOps(p, timelineFixes(p, asset.id, marks))];
}

/** Recordings of `assetIds` worth proofreading: recognized speech, not AI voiceovers (their script is right) or copies. */
function proofreadable(p: Project, assetIds: string[]): Asset[] {
  return p.assets.filter((a) => assetIds.includes(a.id) && a.words?.length && !isVoiceover(a) && !a.derivedFrom);
}

/**
 * Proofread recognized recordings in the background, one at a time; each gets one edit (「AI 校对：…改了 N 处」). A
 * stretch the user changed meanwhile is left as it is.
 */
export function proofreadJob(services: Services, projectId: string, assetIds: string[], author: Author): Job {
  return services.jobs.start(projectId, "transcribe", PROOF_LABEL, async (report) => {
    const p = await services.store.get(projectId);
    const todo = proofreadable(p, assetIds).filter((a) => !running.has(`${projectId}:${a.id}`));
    const glossary = terms(p);
    let places = 0;
    for (const [k, asset] of todo.entries()) {
      const key = `${projectId}:${asset.id}`;
      running.add(key);
      try {
        report(k / todo.length, `正在校对「${asset.name}」`);
        const heard = asset.words!;
        const fixed = await proofread(services, projectId, heard, glossary, (f) => report((k + f) / todo.length, `正在校对「${asset.name}」${Math.round(f * 100)}%`));
        if (!fixed.size) continue;
        const now = await services.store.get(projectId);
        const cur = now.assets.find((a) => a.id === asset.id);
        if (!cur?.words?.length) continue;
        // lines whose words changed while the AI was reading are left as the user has them
        const lines = proofLines(heard);
        const same = cur.words.length === heard.length;
        const kept = new Map([...fixed].filter(([i]) => same && lines[i] && JSON.stringify(cur.words!.slice(lines[i]!.from, lines[i]!.to)) === JSON.stringify(heard.slice(lines[i]!.from, lines[i]!.to))));
        const r = applyLines(cur.words, kept);
        if (!r.marks.length) continue;
        const n = placeCount(r.marks);
        await services.store.edit(projectId, proofOps(now, cur, r.words, r.marks), { author, label: `AI 校对：「${cur.name}」改了 ${n} 处错字` });
        await addMarks(services, projectId, asset.id, r.marks);
        places += n;
      } finally {
        running.delete(key);
      }
    }
    return { places };
  });
}

const ProjectId = z.string().describe("项目 id，如 prj_xxx");

registerTool({
  name: "proofread_transcript",
  title: "AI 校对识别文字",
  description: "Proofread the recognized speech of recordings with the local AI: fixes wrong characters only (homophones, names, terms), keeps every word's time, updates the captions shown while they are spoken, and marks each fixed word in the transcript with what was heard. Runs in the background; recordings are proofread automatically after recognition, so call this for ones recognized before, or when the user asks. AI voiceovers are skipped (their script is right).",
  input: z.object({ projectId: ProjectId, assetIds: z.array(z.string()).optional().describe("默认：时间线上所有识别过的录音") }),
  mutates: true,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const ids = i.assetIds ?? p.assets.map((a) => a.id);
    if (!proofreadable(p, ids).length) throw new Error("没有识别过的录音可以校对（AI 配音按原稿，不用校对）");
    return { jobId: proofreadJob(ctx.services, i.projectId, ids, ctx.author).id };
  },
});

registerTool({
  name: "proofread_marks",
  title: "AI 校对改过的字",
  description: "The words AI proofreading changed, per asset: recording time (µs), what was heard and what it says now. The transcript uses this to mark them.",
  input: z.object({ projectId: ProjectId }),
  handler: async (ctx, i) => readMarks(ctx.services, i.projectId),
});
