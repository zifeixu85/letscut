/**
 * 固定考题：每次改完，三个固定题目重跑，出一张表，和参考片的数字并排；每次的人工评价也记进去，
 * 看是在变好还是在来回摆。只花 token：代码动画、本机合成的音乐音效、本机配音。
 *
 *   AICUT_HOME=$PWD/.aicut-dev/home-motion npx tsx src/server/motion/bench.ts run "标签"      # 三支片重做再量
 *   AICUT_HOME=… npx tsx src/server/motion/bench.ts measure "标签"                            # 不重做，量现在做好的
 *   AICUT_HOME=… npx tsx src/server/motion/bench.ts note "评价原话" ["标签"]               # 记到某一次（默认最近一次）
 *
 * 结果：DATA_ROOT/motion/bench/history.json；表格写到仓库的 docs/requests/motion-bench.md。
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { DATA_ROOT, REPO_ROOT } from "../config.ts";
import type { HookResult, ViewerScan } from "./film-ai.ts";
import { makeVibeFilm, readingOfShots, vibeDir, type VibeOptions } from "./film3.ts";
import { picturePace, type PicturePace } from "./pace.ts";
import type { InspectFrame } from "../../core/motion/inspect.ts";
import { copyCheck, type CopyReport } from "../../core/motion/copy.ts";
import { localVoice } from "./voice.ts";

export const BENCH_TOPICS: Array<{ name: string; topic: string; options: Pick<VibeOptions, "structure">; /** 片子里该说出来的概念名（文案检查量说没说出来） */ concept?: string }> = [
  { name: "冰", topic: "冰为什么浮在水上：大多数东西冻住了会沉下去，水偏偏不", options: { structure: "two-act" } },
  { name: "邓巴数", topic: "邓巴数：为什么你真正维持得住的关系，大约只有 150 个", options: {}, concept: "邓巴数" },
  { name: "幸存者偏差", topic: "幸存者偏差：为什么我们看到的成功故事，总让成功显得很容易", options: {}, concept: "幸存者偏差" },
];
/** 参考片不进产品和仓库：这里只有当天量出来的数字 */
const AVOID = "信息论、星空和金色光线、Windows 98 对话框、旧电脑、音效素材库、产品发布会界面、蝴蝶效应、单摆和双摆、中国古建筑屋顶和斗拱、剪映节点画布";

export const REFERENCE = {
  hook: "2–8 分（只有旧电脑 8 分）",
  picture: "49–110 次/分，最长隔 3–14 秒",
  reading: "—（参考片的字量不出来）",
  bed: "0.4–6.7%",
  sfx: "2–53 个/分",
};

export interface BenchRow {
  name: string;
  seconds: number;
  hook: { ok: boolean; stay: number } | null;
  picture: PicturePace;
  reading: { states: number; rushed: number; over: number };
  quiet: number;
  voiceOverMusic: number | null;
  sfxPerMinute: number;
  reproducible: { ok: number; total: number };
  viewer: number | null;
  /** 文案检查（11-11 起才有）：开头是不是问句、几镜结尾留了钩子、禁用写法几处、几镜有具体数字 */
  copy?: Pick<CopyReport, "opening" | "hooks" | "banned" | "numbers" | "named">;
}
export interface BenchRun { label: string; date: string; commit: string; rows: BenchRow[]; notes: Array<{ date: string; text: string }> }

const HISTORY = join(DATA_ROOT, "motion", "bench", "history.json");
const TABLE = join(REPO_ROOT, "docs", "requests", "motion-bench.md");

interface FilmJson {
  seconds: number; textVersion: string; hook?: HookResult | null; viewer?: ViewerScan | null;
  sound: { text: { bed: { silentShare: number } }; sfxPerMinute: number; voiceOverMusic?: { final: number } };
  directions?: Array<{ name: string; oneLine: string }>;
  shots: Array<{ index: number; seconds: number; narration: string; lines?: string[]; reproducible: boolean }>;
}

/** 文案检查只看字：方向的名字、简介和每镜的旁白、画面字 */
export function copyOfFilm(film: Pick<FilmJson, "directions" | "shots">, concept?: string): NonNullable<BenchRow["copy"]> {
  const { opening, hooks, banned, numbers, named } = copyCheck({ concept, directions: film.directions, shots: film.shots });
  return { opening, hooks, banned, numbers, ...(named !== undefined ? { named } : {}) };
}

/** 量一支做好的片子（film.json 所在的目录） */
export async function measureFilm(name: string, dir: string, signal?: AbortSignal): Promise<BenchRow> {
  const film = JSON.parse(await readFile(join(dir, "film.json"), "utf8")) as FilmJson;
  const shots = await Promise.all(film.shots.map(async (s) => {
    const craft = JSON.parse(await readFile(join(dir, `shot${s.index}`, "craft.json"), "utf8")) as { measure?: InspectFrame[] };
    const v = await localVoice(s.narration, { signal });
    return { seconds: s.seconds, narration: s.narration, chars: v.chars, measure: craft.measure };
  }));
  return {
    name,
    seconds: +film.seconds.toFixed(1),
    hook: film.hook ? { ok: film.hook.ok, stay: film.hook.stay } : null,
    // 目录可能改过名（旧版本挪到一边）：视频按这个目录里的找，找不到才用 film.json 里记的路径
    picture: await picturePace(existsSync(join(dir, basename(film.textVersion))) ? join(dir, basename(film.textVersion)) : film.textVersion, signal),
    reading: readingOfShots(shots),
    quiet: film.sound.text.bed.silentShare,
    voiceOverMusic: film.sound.voiceOverMusic?.final ?? null,
    sfxPerMinute: film.sound.sfxPerMinute,
    reproducible: { ok: film.shots.filter((s) => s.reproducible).length, total: film.shots.length },
    viewer: film.viewer?.stay ?? null,
    copy: copyOfFilm(film, BENCH_TOPICS.find((t) => t.name === name)?.concept),
  };
}

/** 把一次的数字放进历史：同一个标签已经有了就只换数字，评价、日期和 commit 留着（commit 明说了就用明说的） */
export function putRun(runs: readonly BenchRun[], label: string, rows: BenchRow[], at: { date: string; commit?: string; head: () => string }): { runs: BenchRun[]; run: BenchRun } {
  const old = runs.find((r) => r.label === label);
  const run: BenchRun = { label, date: old?.date ?? at.date, commit: at.commit ?? old?.commit ?? at.head(), rows, notes: old?.notes ?? [] };
  return { runs: old ? runs.map((r) => (r === old ? run : r)) : [...runs, run], run };
}

async function loadHistory(): Promise<BenchRun[]> {
  return existsSync(HISTORY) ? (JSON.parse(await readFile(HISTORY, "utf8")) as BenchRun[]) : [];
}

async function saveHistory(runs: BenchRun[]): Promise<void> {
  await mkdir(join(HISTORY, ".."), { recursive: true });
  await writeFile(HISTORY, JSON.stringify(runs, null, 1));
  await writeFile(TABLE, benchTable(runs));
}

const commit = (): string => {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** 表格：参考片一行在最上面，每次一组；评价跟在那一次下面 */
export function benchTable(runs: BenchRun[]): string {
  const head = "| 题目 | 秒 | 开头 3 秒（想看 / 过没过） | 画面更新（次/分，最长隔） | 读得完（没读完就没了的 / 一共几段字，差几秒） | 背景声几乎无声 | 说话处人声比音乐 | 音效/分 | 同一帧渲两次一样（镜） | 观众想看完 | 文案（开头 / 镜尾留钩子 / 禁用写法） |\n|---|---|---|---|---|---|---|---|---|---|---|";
  const ref = `| 参考片 | 30–300 | ${REFERENCE.hook} | ${REFERENCE.picture} | ${REFERENCE.reading} | ${REFERENCE.bed} | — | ${REFERENCE.sfx} | — | — | — |`;
  const row = (r: BenchRow) => `| ${r.name} | ${r.seconds} | ${r.hook ? `${r.hook.stay}/10 ${r.hook.ok ? "过" : "没过"}` : "—"} | ${r.picture.perMin}，${r.picture.longestGap} 秒 | ${r.reading.rushed}/${r.reading.states}，${r.reading.over} 秒 | ${pct(r.quiet)} | ${r.voiceOverMusic !== null ? `${r.voiceOverMusic} dB` : "—"} | ${r.sfxPerMinute} | ${r.reproducible.ok}/${r.reproducible.total} | ${r.viewer !== null ? `${r.viewer}/10` : "—"} | ${r.copy ? `${r.copy.opening ? "问句" : "不是问句"}，${r.copy.hooks.open}/${r.copy.hooks.total}，${r.copy.banned} 处${r.copy.named === undefined ? "" : r.copy.named ? "，说出概念名" : "，没说概念名"}` : "—"} |`;
  const blocks = runs.map((run) => [
    `## ${run.label}（${run.date}${run.commit ? `，${run.commit}` : ""}）`,
    "",
    head,
    ref,
    ...run.rows.map(row),
    "",
    ...(run.notes.length ? ["评价：", ...run.notes.map((n) => `- ${n.date}：「${n.text}」`), ""] : []),
  ].join("\n"));
  return `# 代码动画讲解片 · 固定考题

每次改完重跑三个固定题目，和参考片的数字并排，人工评价记在每一次下面，用来看是在变好还是在来回摆。由 \`src/server/motion/bench.ts\` 生成，别手改。

量法：开头 3 秒是 \`hookTest\`（没看过题目的 AI 只看前 3 秒）；画面更新是 \`picturePace\`（只看画面里有东西的地方，变了一半以上算一次，字幕带不算）；读得完是 \`readingStates\`（字幕每一行 + 和字幕不同的画面字，按没有配音时每秒 4.5 个字排着读，字没读完就没了算读不完；11-10 ④ 起换画面不再算要等的时间）；背景声是剪辑台体检的尺子（每 0.1 秒，低于 −50 dBFS）；文案是 \`copyCheck\`（11-11 起：第一镜第一句是不是问题，除最后一镜每镜结尾有没有给下一镜留钩子，「不是……而是」、排比、引号强调、抽象大词、升华式结尾一共几处）。

${blocks.reverse().join("\n")}`;
}

/**
 * 量现在做好的几支片记成一次；dirs 指定每个题目量哪个目录，commit 是做出这一版的代码（补测旧版本时用，默认现在的 HEAD）。
 * 同一个标签再量一次（量法改了，旧版本用新尺子重量）：评价、日期和 commit 都留着，只换数字。
 */
export async function benchMeasure(label: string, dirs?: Record<string, string>, signal?: AbortSignal, o: { commit?: string } = {}): Promise<BenchRun> {
  const rows: BenchRow[] = [];
  for (const t of BENCH_TOPICS) {
    const dir = dirs?.[t.name] ?? join(vibeDir(t.topic, { seconds: 60, ...t.options }), "d1");
    if (!existsSync(join(dir, "film.json"))) continue;
    rows.push(await measureFilm(t.name, dir, signal));
  }
  const next = putRun(await loadHistory(), label, rows, { date: new Date().toISOString().slice(0, 10), commit: o.commit, head: commit });
  await saveHistory(next.runs);
  return next.run;
}

export async function benchRun(label: string, o: { onLog?: (line: string) => void; signal?: AbortSignal } = {}): Promise<BenchRun> {
  await Promise.all(BENCH_TOPICS.map((t) => makeVibeFilm(t.topic, { seconds: 60, ...t.options, avoid: AVOID, concurrency: 2, signal: o.signal, onLog: (l) => o.onLog?.(`[${t.name}] ${l}`) })));
  return benchMeasure(label, undefined, o.signal);
}

export async function benchNote(text: string, label?: string): Promise<BenchRun> {
  const runs = await loadHistory();
  const run = label ? runs.find((r) => r.label === label) : runs[runs.length - 1];
  if (!run) throw new Error(label ? `没有「${label}」这一次` : "还没有跑过考题");
  run.notes.push({ date: new Date().toISOString().slice(0, 10), text });
  await saveHistory(runs);
  return run;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, a, b] = process.argv.slice(2);
  const log = (l: string) => process.stdout.write(`${l}\n`);
  const done = (r: BenchRun) => log(`${r.label}：${r.rows.map((x) => `${x.name} ${x.seconds} 秒、读不完 ${x.reading.rushed}/${x.reading.states}、画面 ${x.picture.perMin} 次/分`).join("；")}\n表格：${TABLE}`);
  if (cmd === "run") done(await benchRun(a ?? new Date().toISOString().slice(0, 16), { onLog: log }));
  else if (cmd === "measure") done(await benchMeasure(a ?? new Date().toISOString().slice(0, 16)));
  else if (cmd === "note" && a) done(await benchNote(a, b));
  else log("用法：bench.ts run [标签] | measure [标签] | note \"评价原话\" [标签]");
}
