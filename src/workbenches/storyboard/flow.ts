import { askCap, bigChange, handOff, keepMade, notLongYet, othersAsk, targetSeconds, tooLong, earlierWhileSampling, isLanding, isTurn, losesWork, lossText, restoreDirections, restoreVersion, shelveBoard, shelveDirections, stageOf, switchLoss, unexportedText, withChat, writtenFor, type Others, type Ratio, type Sound, type Stage, type Storyboard } from "../../core/storyboard/model.ts";
import { defineKinds } from "../../server/base/tasks/kinds.ts";
import { INTERRUPTED_TEXT, type TaskContext, type TaskView } from "../../server/base/tasks/types.ts";
import type { Job, Services } from "../../server/services.ts";
import { createBoard, type StartInput } from "./ai.ts";
import { defineFilmTasks, makeFilmJob, setSound, setTransition, settleProducing, shotExpect } from "./film.ts";
import { paceOf, shotsNow, type Pace, type ShotNow } from "./progress.ts";
import { animateShotJob, defineShotTask, perShotNow, settleAnimating, singlesNow, stopAnimating, type SinglesNow } from "./single.ts";
import { defineStillsTasks, pauseSampling, sampleDirectionsJob, staleStills, stillsJob, stopStills } from "./stills.ts";
import { animatingShots, jobOf, openTask, producingTask, runnerOf, SB, settleTask, tasksOn, type BoardKey } from "./tasks.ts";
import { WRITE_RETRYING, WRITE_STALLED_TWICE } from "../../core/storyboard/tasks.ts";
import { handAsk, handPlaced, matchHand, othersOn, type Placed } from "./timeline.ts";
import { expectOf, recordTiming, type Expect, type TimedStep } from "./timings.ts";
import { boards } from "../../server/storyboard/store.ts";
import { aboutLong, chooseDirection, draftDirections, enoughShots, fixedRatio, reviseBoard, roughSeconds, withAsk, writeDirectionPart, type PartsChanged, type WrittenPart } from "./vibe.ts";
import { growLong, reviseParts } from "./revise-parts.ts";
import { LONG_FILMS, MAX_PARTS, isLong, isLongBrief, missingParts, partsOf, withPartShots } from "../../core/storyboard/parts.ts";
import { ledgerIssues, withSaid } from "../../core/storyboard/ledger.ts";

/**
 * 三步的操作（页面和 AI 工具共用）：一句话开始 → 出 3 个方向 → 选一个写分镜 → 用一句话改 → 生成成品 → 换声音。
 * AI 写的事在后台任务里跑（本机 AI 要十几秒到几分钟），同一个分镜同时只有一件 AI 在写的事；生成成品时不能再改分镜。
 * 分镜写好或改好以后，马上在后台每镜出一张示意图（先看懂每镜讲什么，点「生成成品」才做动画）；
 * 用户这时再改、换方向，先停下出示意图和单独在做的动画（做好的留着），改完再接着出。
 * 后台的事都是共享运行器上的任务（tasks.ts）：在不在做、做到哪、重启后怎样都问它。
 */

/** 本机 AI 写一步最多等多久（出方向、写分镜一般 2–4 分钟，机器忙时更久） */
const AI_MS = 20 * 60_000;
/** 长片写分镜多给的时间：大纲和第 1 段之后，每一段（一段一般 1–2 分钟） */
const PART_MS = 4 * 60_000;
/** 出错的原因：跳过本机 AI 命令行的开场白，留真正说原因的那一行。limit：这件事最多等多久 */
const errText = (e: unknown, limit = AI_MS) => {
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError" || /operation was aborted/i.test(e.message))) return `本机 AI 写了 ${limit / 60_000} 分钟还没写完（太慢或卡住了）`;
  // eslint-disable-next-line no-control-regex
  const lines = (e instanceof Error ? e.message : String(e)).replace(/\u001b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim()).filter((l) => l && !/^Reading additional input from stdin/i.test(l));
  const head = lines[0] ?? "原因不明";
  const why = lines.slice(1).find((l) => /error|错误|失败|invalid|denied|limit|quota|timeout/i.test(l));
  return (why && why !== head ? `${head.replace(/:\s*$/, "")}：${why}` : head).slice(0, 300);
};

/** 分镜的后台任务都定义上（register 里；页面和 AI 第一次用到时也会先定义） */
export function defineStoryboardTasks(services: Services): void {
  defineWriteTask(services);
  defineStillsTasks(services);
  defineFilmTasks(services);
  defineShotTask(services);
}

// ---------------------------------------------------------------- AI 写的事（storyboard.write）

/** AI 写的一件事：出方向（more 换三个，ask 带着想法）、按第 index 个方向写分镜、按一句话改 */
type WriteInput =
  | { boardId: string; do: "directions"; more?: boolean; ask?: string }
  | { boardId: string; do: "choose"; index: number; name: string; timed?: boolean; /** 一镜到底：写好接着生成成品（重试时也带着） */ then?: "produce" }
  | { boardId: string; do: "ask"; text: string; shotId?: string; /** 长片：只改这一段（1 起） */ part?: number };

/**
 * 这件事是什么（任务的 ref）。右边分镜看法和左边对话可能为同一件事各点一次（在哪边选都算选了）：
 * 后点的接上先点的那件，不再写一遍。带想法的方向、按一句话改的每次都是新的，不接。
 */
const whatOf = (i: WriteInput): string =>
  i.do === "directions" ? `directions:${i.ask?.trim() ? "ask" : i.more ? "more" : "new"}` : i.do === "choose" ? `choose:${i.index}:${i.name}` : "ask";
const joinable = (what: string | undefined) => Boolean(what && (what === "directions:new" || what === "directions:more" || what.startsWith("choose:")));
const labelOf = (i: WriteInput): string =>
  i.do === "directions" ? (i.more ? "换三个方向" : "出方向") : i.do === "choose" ? "写分镜" : "按你的话改";

function defineWriteTask(services: Services): void {
  defineKinds(services, "storyboard.write", (r) => {
    r.define<WriteInput, unknown>(SB.write, { persist: true, onRestart: "interrupt", retry: true, dedupe: (i) => `${i.boardId}:${whatOf(i)}`, run: (t) => writeRun(services, t) });
    r.on("task", (v: TaskView) => {
      if (v.kind !== SB.write) return;
      if (v.status === "interrupted") writeCutOff(v).catch((e: unknown) => console.error("storyboard: could not say in the board's chat that the AI was cut off", e));
      // written in 一镜到底 (autoFilm on the board): the film starts here, whether or not the chat's turn is still there
      if (v.status === "done") followOn(services, v.topic).catch((e: unknown) => console.error("storyboard: could not go on to the film after the storyboard was written", e));
    });
  });
}

/** 应用中途关了，AI 写的事没写完：分镜的对话里说一句（任务半小时后从内存清掉，这句一直在；以前是悄悄没了） */
async function writeCutOff(v: TaskView): Promise<void> {
  const b = await boards().byProject(v.topic);
  if (!b) return;
  const what = v.label.replace(/^分镜：/, "");
  await boards().update(b.id, (cur) => withChat(cur, { who: "ai", text: `${what}${INTERRUPTED_TEXT}。点一下重试，或再说一次。` }), { label: `分镜：${what}上次没做完` });
}

/** AI 正在写这个分镜（等着或在写） */
const writingTask = (services: Services, b: BoardKey): TaskView | undefined => openTask(services, b, SB.write);

/**
 * 跑一件 AI 写的事：同时只一件。同一件事已经在写就是那一件；别的事在写、在生成成品时不开。
 */
function startWrite(services: Services, b: BoardKey, input: WriteInput): Job {
  defineStoryboardTasks(services);
  const what = whatOf(input);
  const w = writingTask(services, b);
  if (w) {
    if (joinable(what) && w.ref === what) return jobOf(services, w);
    throw new Error("AI 正在写这个分镜：等它写完再说");
  }
  if (producingTask(services, b)) throw new Error("正在生成成品：等它做完再改，或先停下");
  return jobOf(services, runnerOf(services).start(SB.write, { topic: b.projectId, label: `分镜：${labelOf(input)}`, ref: what, input }));
}

/**
 * AI 写的事本身：没做成时在对话里说清原因（页面上看得到），任务照样报错（能「重试」：同样的输入再来一次）。
 * 做成了记下用时，给下次估「大约多久」。用户点「重新想」停下的不算没做成，不在对话里说。
 * 本机 AI 没有动静（stalled）时自动重来一次，那一整次任务上都说「AI 没有回应，正在重来」；第二次还这样才算没做成。
 * 这三种都只用本机 AI 的额度，不花钱，重来不会多扣什么。重来过的不记用时（卡住的那几分钟不算平常用时）。
 */
async function writeRun(services: Services, t: TaskContext<WriteInput>): Promise<unknown> {
  const i = t.input;
  const label = labelOf(i);
  const since = Date.now();
  // a long film is written part by part in this one task, and a change to it goes part by part too (a short film asked
  // longer is written again as a long one): the time of its parts on top
  const board = await boards().get(i.boardId);
  const long = i.do === "choose" && isLongBrief(board);
  const byParts = long || (i.do === "ask" && !i.shotId && (isLong(board) || LONG_FILMS));
  const limit = byParts ? AI_MS + (MAX_PARTS - 1) * PART_MS : AI_MS;
  const signal = AbortSignal.any([AbortSignal.timeout(limit), t.signal]);
  // a long film's writing is not the time 「写分镜」 usually takes: not counted in its estimate
  const timed: TimedStep | undefined = i.do === "directions" ? "directions" : i.do === "choose" && i.timed && !long ? "choose" : undefined;
  // the AI writing has no percentage: the page shows a spinner and what it is doing
  t.report(null, i.do === "directions" ? "AI 在想 3 个方向" : i.do === "choose" ? "AI 在写分镜" : "AI 在改");
  const write = (ctx: TaskContext<WriteInput>): Promise<unknown> => (i.do === "directions" ? writeDirections(services, ctx, i, signal)
    : i.do === "choose" ? writeChosen(services, ctx, i, signal)
    : writeAsked(services, ctx, i, signal));
  let again = false;
  try {
    const out = await write(t).catch((e: unknown) => {
      if (!stalled(e) || signal.aborted) throw e;
      console.error(`storyboard: ${label}: the local AI went quiet, trying once more`, e);
      again = true;
      t.report(null, WRITE_RETRYING);
      // the second try's own progress lines would cover it: the whole try says it is the second
      return write({ ...t, report: (progress) => t.report(progress, WRITE_RETRYING) }).catch((e2: unknown) => {
        throw stalled(e2) && !signal.aborted ? new Error(WRITE_STALLED_TWICE, { cause: e2 }) : e2;
      });
    });
    if (timed && !again) await recordTiming(timed, (Date.now() - since) / 1000);
    return out;
  } catch (e) {
    if (t.signal.aborted) throw new Error("停下了，重新来一次");
    console.error(`storyboard: ${label} failed`, e);
    const why = errText(e, limit);
    const said = `${label}没做成：${why}。${long ? "写好的段留着，点一下重试从没写成的那一段接着写。" : "再说一次或点一下重试。"}`;
    try {
      await boards().update(i.boardId, (cur) => withChat(cur, { who: "ai", text: said }), { label: `分镜：${label}没做成` });
    } catch (x) {
      // the board took no line (server-base.md 八-4): the job ends with it instead, the page shows a failed job's message
      console.error(`storyboard: 「${label}没做成」 could not be written on the board`, x);
      throw new Error(said, { cause: e });
    }
    // the task says the same reason as the board, in words the user reads (not 「写分镜 没做成：The operation
    // was aborted」); the error itself stays as the cause and is in the log above
    throw new Error(why, { cause: e });
  }
}

/**
 * 本机 AI 没有动静：src/server/structured.ts 的 StalledError。按名字认、也看 cause，
 * 补丁合进来之前和之后都一样认得（没合时没有谁会抛它，这里认不到，照旧）。
 */
function stalled(e: unknown, depth = 0): boolean {
  return e instanceof Error && depth < 5 && (e.name === "StalledError" || stalled(e.cause, depth + 1));
}

/** 出 3 个方向（换三个、带着想法的也是这里），写完在后台给每个方向写分镜、出第 1 镜的示意图 */
async function writeDirections(services: Services, t: TaskContext<WriteInput>, i: Extract<WriteInput, { do: "directions" }>, signal: AbortSignal) {
  const b = await boards().get(i.boardId);
  await pauseWork(services, b);
  await pauseSampling(services, b);
  t.report(null, "AI 在想 3 个方向");
  const now = await boards().get(b.id);
  const next = await draftDirections(services, now, { more: i.more, ask: i.ask, signal });
  // the three before stay, folded under the new ones, with what was written and drawn for them
  const at = new Date().toISOString();
  await boards().update(b.id, (cur) => ({ ...handOff(cur), ...shelveDirections(cur, at), oneThing: next.oneThing, directions: next.directions, directionsAt: at, avoid: next.avoid, asks: next.asks, scripts: {}, samples: {}, outlines: {}, chat: next.chat.slice(-80) }), { label: i.more ? "分镜：换三个方向" : "分镜：出 3 个方向" });
  await startSampling(services, b.id);
  return { directions: next.directions.length };
}

/** 按选的方向写分镜；新分镜和它带来的画幅算一步撤销（之后的示意图另算一步） */
async function writeChosen(services: Services, t: TaskContext<WriteInput>, i: Extract<WriteInput, { do: "choose" }>, signal: AbortSignal) {
  const b = await boards().get(i.boardId);
  const d = b.directions[i.index];
  if (!d) throw new Error("没有这个方向");
  await pauseWork(services, b);
  await pauseSampling(services, b);
  const label = `分镜：按「${d.name}」写分镜`;
  return services.store.step(label, async () => {
    const from = await boards().get(b.id);
    // 一镜到底: the film follows once this is written (followOn); a choice without it hands the board back to the user
    const autoFilm = i.then === "produce" ? { at: new Date().toISOString() } : undefined;
    // a long film of this direction with parts not written yet (stopped, failed, tried again): go on with those
    const goingOn = isLongBrief(from) && from.chosen === i.index && from.chosenName === d.name && from.parts.length > 0;
    if (goingOn) {
      if (Boolean(autoFilm) !== Boolean(from.autoFilm)) await boards().update(b.id, (cur) => ({ ...cur, autoFilm }), { label });
    } else {
      t.report(null, isLongBrief(from) ? `AI 按「${d.name}」写大纲和第 1 段` : `AI 按「${d.name}」写分镜`);
      const next = await chooseDirection(services, from, i.index, signal);
      // what the user changed meanwhile (a word in a cell) is lost to the new board anyway: the new board wins.
      // The project's assets are not: only what this board changed in them is written.
      // The board written for the direction before is kept as an earlier version (not lost, can come back)
      await boards().update(b.id, (cur) => ({ ...next, autoFilm, ...(from.shots.length ? shelveBoard(cur, "换方向", new Date().toISOString()) : {}) }), { label, anchorsFrom: from.anchors });
      await startStills(services, b.id, { after: t.id });
    }
    if (isLongBrief(from)) await writeMissingParts(services, t, i, d.name, signal, label);
    const now = await boards().get(b.id);
    return { shots: now.shots.length, ...(now.parts.length ? { parts: now.parts.length } : {}) };
  });
}

/**
 * 长片：一段一段写还没有镜头的段（按大纲的顺序，每段接着上一段最后两镜）。每写好一段就放进分镜、出这一段的示意图，
 * 任务上写「第 3/5 段在写」。某一段没写成：写好的留着，这件事报这一段没写成；再来一次（重试、没动静时自动重来）
 * 从没写成的那一段接着写。方向被换掉了就不再写。全写好在分镜的对话里说一句。
 */
async function writeMissingParts(services: Services, t: TaskContext<WriteInput>, i: Extract<WriteInput, { do: "choose" }>, name: string, signal: AbortSignal, label: string): Promise<void> {
  let wrote = 0;
  for (let guard = 0; guard <= MAX_PARTS; guard++) {
    const b = await boards().get(i.boardId);
    if (b.chosenName !== name) return;
    const part = missingParts(b)[0];
    if (!part) break;
    const k = b.parts.findIndex((p) => p.id === part.id);
    t.report(null, `第 ${k + 1}/${b.parts.length} 段在写`);
    const before = k > 0 ? partsOf(b)[k - 1]!.shots : [];
    let written: WrittenPart;
    try {
      written = await writeDirectionPart(services, b, i.index, b.parts, k, before, signal);
    } catch (e) {
      // stopped: as it is; otherwise the task says which part (the cause keeps the error itself, a stall is still seen)
      if (signal.aborted) throw e;
      throw new Error(`第 ${k + 1} 段：${errText(e)}`, { cause: e });
    }
    await boards().update(i.boardId, (cur) => (cur.chosenName === name ? { ...cur, shots: withPartShots(cur, part.id, keepMade(cur.shots, written.shots)), parts: withSaid(cur.parts, part.id, written.said) } : cur), { label });
    wrote++;
    await startStills(services, i.boardId, { after: t.id });
  }
  if (!wrote) return;
  await boards().update(i.boardId, (cur) => withChat(cur, {
    who: "ai", text: `按「${name}」写好了 ${cur.parts.length} 段、${cur.shots.length} 镜，${aboutLong(roughSeconds(cur.shots))}。`,
    did: ["长度先按字数估，生成成品时按音乐的小节定准", "每镜先出一张示意图，点「生成成品」才做成动画", ...booksDid(cur)],
  }), { label });
}

/** 一条里最多说几处账对不上（多了先改这几处，改完再查） */
const BOOKS_SHOWN = 3;

/**
 * 长片的账查出来的问题（前后两个数、到最后没回答的问题、两段用了同一个比喻），对话里一处一句；短片、没问题时没有。
 * 只说不改：要不要改、怎么改由用户一句话定。
 */
function booksDid(b: Pick<Storyboard, "parts" | "shots">): string[] {
  if (!b.parts.length) return [];
  const issues = ledgerIssues(b.parts, { finished: !missingParts(b).length });
  if (!issues.length) return [];
  const shown = issues.slice(0, BOOKS_SHOWN).map((x) => `前后核对：${x.text}`);
  return issues.length > BOOKS_SHOWN ? [...shown, `前后核对还有 ${issues.length - BOOKS_SHOWN} 处，先改上面这几处`] : shown;
}

/** 长片按段改了什么，对话里一条一句（短片改成长片：大纲在 AI 那句话里，这里说镜头从哪来） */
const partsDid = (p: PartsChanged): string[] => (p.grown ? [`第 1 段用原来的镜头改，后面 ${p.grown.parts - 1} 段新写`] : [
  ...(p.revised.length ? [`改了第 ${p.revised.join("、")} 段，其余没动`] : []),
  ...p.added.map((x) => `加了一段「${x}」`),
  ...p.removed.map((x) => `删了「${x}」这一段`),
  ...(p.moved ? ["段的顺序调了"] : []),
]);

/** 按一句话改（用户的话已经记进对话）；AI 的结论和改了哪几镜（长片：哪几段）写在后面 */
async function writeAsked(services: Services, t: TaskContext<WriteInput>, i: Extract<WriteInput, { do: "ask" }>, signal: AbortSignal) {
  const id = i.boardId;
  await pauseWork(services, await boards().get(id));
  t.report(null, "AI 在改");
  const b = await boards().get(id);
  const onStep = (s: string) => t.report(null, s);
  // a long film: the parts to change are picked first and only those written again
  const asked = isLong(b) && !i.shotId
    ? await reviseParts(services, b, i.text, { signal, onStep, ...(i.part ? { only: i.part - 1 } : {}) })
    : await reviseBoard(services, b, i.text, i.shotId ? { shotId: i.shotId } : {}, signal);
  // a short film asked longer than a short one can be: written again as a long film (its change above is not used);
  // while long films are not open it stays short and the chat says why
  const r = asked.longer && LONG_FILMS ? await growLong(services, b, i.text, asked.longer, { signal, onStep }) : asked;
  const stayedShort = asked.longer && !LONG_FILMS ? [notLongYet(asked.longer)] : [];
  let out = { note: "", changed: [] as number[] };
  await boards().update(id, (now) => {
    const applied = r.apply(now);
    // many shots (a long film: more than half its parts) changed at once, or a short film grown long: the board before
    // is kept as an earlier version
    const grown = Boolean(applied.parts?.grown);
    const big = applied.parts ? applied.parts.big : bigChange(applied.changed.length, now.shots.length);
    const done = big ? { ...applied, board: { ...applied.board, ...shelveBoard(now, grown ? "改成长片" : "大改", new Date().toISOString()) } } : applied;
    out = { note: done.note, changed: done.changed };
    const redrawn = done.changed.length > 0 || done.redo.length > 0;
    const did = [
      ...(done.parts ? partsDid(done.parts) : done.changed.length ? [`改了第 ${done.changed.join("、")} 镜，其余没动`] : []),
      ...(redrawn ? ["改了的镜头在后台重出示意图，没改的留着"] : []),
      ...(now.film ? ["成片要重新生成：没改的镜头直接用上次做的"] : []),
      ...(big ? [grown ? "原来的短片收进了「之前的分镜」，随时能换回来" : "改动多，原来那一版收进了「之前的分镜」，随时能换回来"] : []),
      ...stayedShort,
      ...(done.parts ? booksDid(done.board) : []),
    ];
    return withChat(done.board, { who: "ai", text: done.note || "改好了。", did });
  }, { label: "分镜：按你的话改" });
  await startStills(services, id, { after: t.id });
  return out;
}

// ---------------------------------------------------------------- 示意图、单独做的动画

/** 出好方向以后：在后台给每个方向写分镜、出第 1 镜的示意图 */
async function startSampling(services: Services, id: string): Promise<void> {
  try {
    await sampleDirectionsJob(services, id);
  } catch (e) {
    console.error("storyboard: the directions' stills did not start", e);
  }
}

/**
 * 写好或改好分镜以后：在后台出示意图（没改的镜头留着）。已经在出就是那一份：它出完会再看一遍，改了的接着出。
 * 正在生成成品、AI 正在写时不出（after：调用它的那件 AI 写的事，它写完了才调这里，不算）。
 */
export async function startStills(services: Services, id: string, o: { join?: boolean; after?: string } = {}): Promise<void> {
  try {
    const b = await boards().get(id);
    const w = writingTask(services, b);
    if (producingTask(services, b) || (w && w.id !== o.after)) return;
    await stillsJob(services, id, { join: o.join });
  } catch (e) {
    console.error("storyboard: the stills did not start", e);
  }
}

/** 停下出示意图，等它真的停了（出好的留着） */
async function pauseStills(services: Services, b: BoardKey): Promise<void> {
  await settleTask(services, stopStills(services, b));
}

/** 换方向、按一句话改之前：停下出示意图和单独在做的动画（做好的留着） */
async function pauseWork(services: Services, b: BoardKey): Promise<void> {
  stopAnimating(services, b);
  await Promise.all([pauseStills(services, b), settleAnimating(services, b)]);
}

/**
 * 「重新想」：AI 写得比平时久很多时，停下这次，同一件事再来一次（出方向、换三个、按方向写分镜）。
 * 按一句话改的不在这里重来（那句话要用户再说一次）。
 */
export async function retryJob(services: Services, id: string): Promise<Job> {
  const b0 = await boards().get(id);
  const w = writingTask(services, b0);
  if (!w || !joinable(w.ref)) throw new Error("现在没有在写、能重来的事");
  runnerOf(services).cancel(w.id);
  await settleTask(services, w);
  const b = await boards().get(id);
  if (w.ref!.startsWith("directions:")) return directionsJob(services, b, { more: w.ref === "directions:more" });
  const index = Number(w.ref!.split(":")[1]);
  return chooseJob(services, b, index, { replace: true });
}

/** 项目里的分镜（剪辑台的分镜看法、左侧对话都按项目找） */
export async function boardOf(projectId: string): Promise<Storyboard> {
  const b = await boards().byProject(projectId);
  if (!b) throw new Error("这个项目还没有分镜：先用一句话说想做什么");
  return b;
}

/** 一句话开始：在给的项目里（不给就新建项目）开分镜，后台出 3 个方向 */
export async function startFilm(services: Services, input: StartInput): Promise<{ board: Storyboard; job: Job }> {
  if (input.projectId && (await boards().byProject(input.projectId))) throw new Error("这个项目已经有分镜了：要换方向就说「换三个」，要做另一个想法就新建项目");
  const made = await createBoard(services, input);
  const said = withChat(made, { who: "me", text: [input.topic, input.notes].filter(Boolean).join("\n") });
  // longer than a board can be started at (askCap): said at once, it is written at the most it can be
  const board = await boards().create(input.seconds && input.seconds > askCap() ? withChat(said, { who: "ai", text: tooLong(input.seconds) }) : said);
  return { board, job: await directionsJob(services, board) };
}

/** 出方向（more：换三个；ask：顺带说的想法）。「换三个」点了两次（右边一次、对话里一次）：接上正在换的那次；带了想法的每次都重出 */
export async function directionsJob(services: Services, b: Storyboard, o: { more?: boolean; ask?: string } = {}): Promise<Job> {
  return startWrite(services, b, { boardId: b.id, do: "directions", ...(o.more ? { more: true } : {}), ...(o.ask?.trim() ? { ask: o.ask.trim() } : {}) });
}

/** 挑方向时这个方向的分镜已经写好了（选它马上就有分镜，不用等 AI） */
const written = (b: Storyboard, index: number): boolean => (b.scripts[String(index)]?.length ?? 0) >= enoughShots(targetSeconds(b.brief.seconds));

/** 换方向会丢掉做好的东西，用户还没点头（页面先问过再带 replace；AI 拿到这句话去问用户） */
export class NeedsOk extends Error {}

/**
 * 选一个方向（0 起），写分镜。已经按别的方向写好、画了画面（或在画、有成片）时，换方向会丢掉这些：
 * 没带 replace 就不动，说清会丢掉什么（NeedsOk）。
 */
export async function chooseJob(services: Services, b: Storyboard, index: number, o: { replace?: boolean; then?: "produce" } = {}): Promise<Job> {
  const d = b.directions[index];
  if (!d) throw new Error("没有这个方向");
  // 另一边先选了同一个方向：正在写就接上，已经写好就什么都不做（不重写、不停正在画的画面；要重写用一句话改）。
  // 不靠内存记：关掉再打开照样认得
  const input = { boardId: b.id, do: "choose" as const, index, name: d.name, ...(o.then ? { then: o.then } : {}) };
  const w = writingTask(services, b);
  if (w && w.ref === whatOf(input)) return jobOf(services, w);
  if (writtenFor(b, index)) {
    // written already: in 一镜到底 the film starts now (or the board says what to choose first)
    if (o.then === "produce") await goOnToFilm(services, b.id);
    return services.jobs.start(b.projectId, "analyze", "分镜：这个方向已经写好", async () => ({ shots: b.shots.length, already: true }), { quiet: true });
  }
  const loss = switchLoss(b, animatingShots(services, b).length > 0 || Boolean(producingTask(services, b)));
  if (!o.replace && b.chosen !== undefined && b.shots.length > 0 && losesWork(loss)) throw new NeedsOk(lossText(d.name, loss));
  // only a direction whose storyboard was not written while picking takes the AI's time (the rest is at once)
  return startWrite(services, b, { ...input, ...(written(b, index) ? {} : { timed: true }) });
}

/**
 * 选之前一批里的方向（换三个以后收起来的那几批）：那一批换回现在的、现在这批收起来，再走同一条选方向的路。
 * 会丢东西时先问：按别的方向写好的分镜（同换方向），或现在这三个方向的示意图还在出（会停下）。
 */
export async function chooseEarlierJob(services: Services, b: Storyboard, k: number, index: number, o: { replace?: boolean; then?: "produce" } = {}): Promise<Job> {
  const d = b.earlier[k]?.directions[index];
  if (!d) throw new Error("没有这个方向");
  if (writingTask(services, b)) throw new Error("AI 正在写这个分镜：等它写完再说");
  if (!o.replace) {
    const loss = switchLoss(b, animatingShots(services, b).length > 0 || Boolean(producingTask(services, b)));
    if (b.chosen !== undefined && b.shots.length > 0 && losesWork(loss)) throw new NeedsOk(lossText(d.name, loss));
    if (openTask(services, b, SB.sample)) throw new NeedsOk(earlierWhileSampling(d.name));
  }
  await pauseSampling(services, b);
  const swapped = await boards().update(b.id, (cur) => restoreDirections(cur, k, new Date().toISOString()), { label: `分镜：换回之前的「${d.name}」` });
  return chooseJob(services, swapped, index, { replace: true, ...(o.then ? { then: o.then } : {}) });
}

/**
 * 分镜写好了（写分镜的任务做完，包括事后点「重试」做完的）：一镜到底里选的（分镜上有 autoFilm，还没在等用户选）就接着生成成品。
 * 不靠对话那一轮：写好时那一轮往往早结束了。
 */
async function followOn(services: Services, projectId: string): Promise<void> {
  const b = await boards().byProject(projectId);
  if (!b?.autoFilm || b.autoFilm.waiting || !b.shots.length) return;
  await goOnToFilm(services, b.id);
}

/**
 * 接着生成成品，和用户点「生成成品」走同一条路（filmJob）。时间线上有另一条片子、手放了镜头：不替用户选，停下来，
 * 分镜上记下在等什么，分镜的对话里说一句（页面上那一问直接摊开）。别的原因没开始：说一句，不再自动接着做。
 */
async function goOnToFilm(services: Services, id: string): Promise<void> {
  try {
    await filmJob(services, id);
  } catch (e) {
    const waiting = e instanceof OthersOnTimeline ? "others" as const : e instanceof NeedsChoice ? "placed" as const : undefined;
    const text = waiting
      ? `分镜写好了。${e instanceof Error ? e.message : ""}要你先选：在分镜看法里${waiting === "others" ? "换掉时间线上的，或者取消" : "选在上面补，还是拿掉重新排"}，选了就生成成品。`
      : `分镜写好了，没能接着生成成品：${errText(e)}。可以在分镜看法里点「生成成品」。`;
    await boards().update(id, (cur) => withChat({ ...cur, autoFilm: waiting ? { at: cur.autoFilm?.at ?? new Date().toISOString(), waiting } : undefined }, { who: "ai", text }), { label: waiting ? "分镜：写好了，生成成品前等你选" : "分镜：写好了，没能接着生成成品" });
  }
}

/**
 * 对 AI 说一句：还没有分镜时当成对方向的要求（重出 3 个）；有分镜时按这句话改（shotId：只改那一镜；part：长片只改这一段，1 起）。
 * 用户的话先记进对话，AI 的结论和改了哪几镜写在后面。
 */
export async function askJob(services: Services, id: string, text: string, shotId?: string, part?: number): Promise<Job> {
  const said = text.trim();
  if (!said) throw new Error("说一句要怎么改");
  if (part !== undefined) {
    const n = (await boards().get(id)).parts.length;
    if (!n) throw new Error("这条分镜没有分段：不带 part 再说一次");
    if (!Number.isInteger(part) || part < 1 || part > n) throw new Error(`没有第 ${part} 段：这条分镜分 ${n} 段`);
  }
  const head = (cur: Storyboard) => (shotId ? `第 ${cur.shots.findIndex((s) => s.id === shotId) + 1} 镜：` : part ? `第 ${part} 段：` : "");
  const b = await boards().update(id, (cur) => withChat(withAsk(handOff(cur), said), { who: "me", text: `${head(cur)}${said}` }), { label: "分镜：记下你说的", author: "user" });
  if (!b.shots.length) return directionsJob(services, b, { more: Boolean(b.directions.length) });
  return startWrite(services, b, { boardId: id, do: "ask", text: said, ...(shotId ? { shotId } : part ? { part } : {}) });
}

/** 时间线上已经手放了这条分镜的镜头，用户还没说怎么办（页面先问过再带 placed；AI 拿到这句话去问用户） */
export class NeedsChoice extends Error {}

/** 时间线上有另一条片子（不是这条分镜做的画面），用户还没说换掉它（页面先问过再带 others；AI 拿到这句话去问用户，不替他选） */
export class OthersOnTimeline extends Error {}

/** 时间线上另一条片子有多长、几段（没有是 null） */
export async function othersNow(services: Services, b: Storyboard): Promise<Others | null> {
  const o = othersOn(b, await services.store.get(b.projectId));
  return o ? { pictures: o.pictures, seconds: o.seconds } : null;
}

/** 时间线上手放了几镜（这条分镜的画面）、几条和旁白一样的字幕、有没有音乐；成片自己放的不算 */
export async function onTimeline(services: Services, b: Storyboard): Promise<{ shots: number; total: number; captions: number; music: boolean }> {
  const p = await services.store.get(b.projectId);
  const hand = handPlaced(b, p);
  // each shot where the board puts it (by its length): the same matching the film does, by tag first, then by time
  let t = 0;
  const planned = b.shots.map((s) => { const x = { id: s.id, start: Math.round(t * 1e6), duration: Math.round(s.seconds * 1e6) }; t += s.seconds; return x; });
  return { shots: matchHand(planned, hand.pictures).size, total: b.shots.length, captions: hand.captions.length, music: hand.music.length > 0 };
}

/**
 * 生成成品：每镜做成动画（有示意图的从那一页接着做），配音乐、音效、字幕，放进项目，导出。
 * 时间线上有另一条片子（不问就会叠上去导出）：没说 others 就先问换掉还是先不生成（OthersOnTimeline）。
 * 时间线上已经手放了这条分镜的镜头（成片没出来时让 AI 先放上去了）：没说 placed 就先问（NeedsChoice）。
 */
export async function filmJob(services: Services, id: string, o: { placed?: Placed; others?: "replace" } = {}): Promise<Job> {
  const b = await boards().get(id);
  // 两边都点了「生成成品」：接上正在做的那次
  const f = openTask(services, b, SB.film);
  if (f) return jobOf(services, f);
  if (writingTask(services, b)) throw new Error("AI 还在写分镜：等它写完再生成");
  if (!o.others) {
    const x = await othersNow(services, b);
    if (x) throw new OthersOnTimeline(othersAsk(x));
  }
  if (!o.placed) {
    const t = await onTimeline(services, b);
    if (t.shots) throw new NeedsChoice(handAsk(t.shots, t.total));
  }
  // the stills not out yet are not waited for (each animation writes its own page); a shot animated on its own is joined
  await pauseStills(services, b);
  return makeFilmJob(services, id, o.placed, o.others);
}

/**
 * 先做这一镜的动画（在一镜里点的，或改了以后重做）：低思考。fine：「用更细的再做一次」，默认思考、从头做。
 * 正在生成成品时接上它（它会做这一镜）
 */
export async function animateJob(services: Services, id: string, shotId: string, o: { fine?: boolean } = {}): Promise<Job> {
  const b = await boards().get(id);
  const f = openTask(services, b, SB.film);
  if (f) return jobOf(services, f);
  if (writingTask(services, b)) throw new Error("AI 还在写分镜：等它写完再做");
  return animateShotJob(services, id, shotId, o);
}

/** 停下：不给 shotId 是全停（生成成品、再导出、单独在做的动画、出示意图）；给了只停这一镜的动画 */
export async function stopJob(services: Services, id: string, shotId?: string): Promise<boolean> {
  const b = await boards().get(id);
  if (shotId) return stopAnimating(services, b, shotId) > 0;
  const making = producingTask(services, b);
  const film = Boolean(making && runnerOf(services).cancel(making.id));
  const singles = stopAnimating(services, b) > 0;
  stopStills(services, b);
  return film || singles;
}

/**
 * 手动改一镜（旁白、画面说明、画面上的字）、加一镜、删一镜：改动和随后重出的示意图算一步撤销（label），
 * ⌘Z 一次连图带改动一起退回去。只改旁白不重出示意图（图上没有字幕）。shots：改到、删掉的镜头，它们单独在做的
 * 动画先停下（按旧的字在做，做完也不能用）。
 */
export async function editAndRedraw<T>(services: Services, id: string, label: string, edit: () => Promise<T>, shots: readonly string[] = []): Promise<T> {
  const b = await boards().get(id);
  shots.forEach((s) => stopAnimating(services, b, s));
  await settleAnimating(services, b, shots);
  return services.store.step(label, async () => {
    const r = await edit();
    await startStills(services, id, { join: true });
    return r;
  });
}

/**
 * 读分镜时理顺上次留下的标记（以前在打开页面时接着出示意图；现在重启后由运行器接着出，这里只管没有任务对应的旧标记：
 * 11-13 以前的版本留下的，或清标记时没写进去的）：
 * - 「正在生成成品」却没有在做的成片 → 改回去，停在中间的记成「上次没做完」（settleProducing）；
 * - 标着「在做动画」的镜头，却没有成片、单镜的任务 → 回到原样；
 * - 标着排队、在出示意图的镜头，却没有出示意图的任务 → 接着出。
 */
async function settleLeftovers(services: Services, b0: Storyboard): Promise<Storyboard> {
  let b = b0;
  const making = producingTask(services, b);
  if (b.producing && !making) b = await settleProducing(b.id);
  const animating = animatingShots(services, b);
  const stuck = (s: Storyboard["shots"][number]) => s.method === "code" && s.clip.status === "working" && !animating.includes(s.id);
  if (!making && b.shots.some(stuck)) {
    b = await boards().update(b.id, (cur) => ({ ...cur, shots: cur.shots.map((s) => (stuck(s) ? { ...s, clip: { ...s.clip, status: s.clip.assetId ? "ok" as const : "none" as const } } : s)) }), { label: "分镜：上次没做完的动画" });
  }
  const queued = b.shots.some((s) => s.method === "code" && (s.frame.status === "waiting" || s.frame.status === "working"));
  if (queued && !openTask(services, b, SB.stills)) await startStills(services, b.id);
  return b;
}

/**
 * 换回之前那一版分镜：现在这一版先收进去，再换成那一版——一步可撤销的编辑。那一版做好的动画直接用；
 * 示意图按内容认，缺的接着出。正在写、正在出片时不换；单独在做的动画和示意图先停下。
 */
export async function restoreVersionJob(services: Services, id: string, k: number): Promise<Storyboard> {
  const b = await boards().get(id);
  if (writingTask(services, b)) throw new Error("AI 正在写这个分镜：等它写完再换");
  if (producingTask(services, b)) throw new Error("正在生成成品：等它做完再换");
  const v = b.versions[k];
  if (!v) throw new Error("没有这一版分镜");
  await pauseWork(services, b);
  const back = await boards().update(id, (cur) => handOff(restoreVersion(cur, k, new Date().toISOString())), { label: `分镜：换回之前那一版${v.chosenName ? `（「${v.chosenName}」）` : ""}` });
  await startStills(services, id);
  return back;
}

/** 换转场：叠化 / 闪黑 / 模糊 / 硬切（有成片时改片段之间的转场再导出，不重做画面） */
export async function transitionJob(services: Services, id: string, transition: string): Promise<{ board: Storyboard; job?: Job }> {
  if (producingTask(services, await boards().get(id))) throw new Error("正在生成成品：等它做完再换转场");
  return setTransition(services, id, transition);
}

/** 换声音：只有音乐 ⇄ 音乐 + 配音 */
export async function soundJob(services: Services, id: string, sound: Sound): Promise<{ board: Storyboard; job?: Job }> {
  if (producingTask(services, await boards().get(id))) throw new Error("正在生成成品：等它做完再换声音");
  return setSound(services, id, sound);
}

export interface BoardView extends Storyboard {
  stage: Stage;
  /** 估的总长（还没成片时按字数，成片后是成片的长度） */
  seconds: number;
  /** 第几镜是反差、落点（1 起，没有是 0） */
  turn: number;
  landing: number;
  /** 正在生成成品 */
  running: boolean;
  writingJob?: string;
  /** AI 正在写的是什么：出方向（含换三个）/ 按某个方向写分镜 / 按一句话改（页面上跟着标出来） */
  writingFor?: "directions" | "choose" | "ask";
  /** 正在按哪个方向写分镜（0 起） */
  choosing?: number;
  filmJob?: string;
  /** 正在出示意图（每镜一张静图） */
  stillsJob?: string;
  samplingJob?: string;
  /** 正在单独做动画的镜头（点了「先做这一镜的动画」） */
  animating?: string[];
  /** 做动画时：每镜在第几轮、在干什么、从什么时候开始（按镜头 id）；全片几镜做好、大约还要多久 */
  now?: Record<string, ShotNow>;
  pace?: Pace;
  /** 做一镜动画大约几秒（这次做好过的按实际，没有按估的）：「生成成品」「先做这一镜的动画」旁边写大约多久 */
  perShot: number;
  /** 挂着的示意图不是按现在的样子出的（改了还没重出）：卡上不当成这一镜的图 */
  staleStills?: string[];
  /** AI 正在写的那件事什么时候开始的，按最近几次估大约要多久（秒）；挑方向时分镜已经写好的，不给 */
  writingSince?: string;
  expect?: Expect;
  /** 用户自己定的画幅（三个方向都用它，卡上不用再标横竖屏）；自动时没有 */
  aspectFixed?: Ratio;
  /** 单独做动画的这一批做到哪了（第几镜、几镜做好、大约还要多久、一句话） */
  singles?: SinglesNow;
  /** 一镜的动画大约要多久（秒，按这台电脑最近实际用时）：low 单做、重做；fine 用更细的再做一次 */
  expectShot: { low: Expect; fine: Expect };
  /** 时间线上已经手放了这条分镜的几镜（生成成品前先问：在上面补，还是另起重排） */
  onTimeline?: { shots: number; total: number; captions: number; music: boolean };
  /** 时间线上另一条片子（不是这条分镜做的画面）：几段、到第几秒；看法上写一句，生成成品前先问换掉还是先不生成 */
  elsewhere?: Others;
  /**
   * 换了转场、声音以后那次导出没导出好（没在导出时才有）：换的是什么、成片卡上的那一句（上次没做完 / 没导出成 / 停下了）。
   * 成片卡上放的还是换之前那一份，「重试」按时间线现在的样子再导出。
   */
  unexported?: { what: "转场" | "声音"; at: string; text: string };
}

function writingFor(what: string | undefined): Pick<BoardView, "writingFor" | "choosing"> {
  if (what?.startsWith("directions:")) return { writingFor: "directions" };
  if (what?.startsWith("choose:")) return { writingFor: "choose", choosing: Number(what.split(":")[1]) };
  return { writingFor: "ask" };
}

/** 给页面和 AI 看的分镜：数据本身，加上在做的事（都问运行器） */
export async function boardView(services: Services, id: string): Promise<BoardView> {
  defineStoryboardTasks(services);
  const b = await settleLeftovers(services, await boards().get(id));
  const w = writingTask(services, b);
  const f = producingTask(services, b);
  const st = openTask(services, b, SB.stills);
  const sj = openTask(services, b, SB.sample);
  const what = w?.ref;
  const since = w ? w.startedAt ?? w.createdAt : undefined;
  const step: TimedStep | undefined = !w ? undefined : what?.startsWith("directions:") ? "directions" : what?.startsWith("choose:") && !written(b, Number(what.split(":")[1])) ? "choose" : undefined;
  const singles = animatingShots(services, b);
  const pace = paceOf(b);
  const p = await services.store.get(b.projectId);
  const stale = staleStills(b, { width: p.settings.width, height: p.settings.height });
  const producing = Boolean(f);
  const per = singles.length && !f ? await perShotNow() : undefined;
  // the export after 换转场 / 换声音 did not finish (the latest such task says how; one the runner forgot was cut off)
  const behind = b.compose.unexported && !openTask(services, b, SB.export) ? { ...b.compose.unexported, text: unexportedText(tasksOn(services, b, SB.export)[0]) } : undefined;
  return {
    ...b, stage: stageOf({ ...b, producing: producing || b.producing }), seconds: b.film?.seconds ?? roughSeconds(b.shots),
    turn: b.shots.findIndex(isTurn) + 1, landing: b.shots.findIndex(isLanding) + 1, running: producing,
    ...(w ? { writingJob: w.id, ...writingFor(what) } : {}), ...(f ? { filmJob: f.id } : {}), ...(st ? { stillsJob: st.id } : {}), ...(sj ? { samplingJob: sj.id } : {}),
    ...(singles.length ? { animating: singles } : {}),
    ...(per ? (() => { const s = singlesNow(services, b, per); return s ? { singles: s } : {}; })() : {}),
    // shots made on their own (no film): how far those are, not the whole film
    ...(f ? { now: shotsNow(id), pace } : singles.length ? { now: shotsNow(id), pace: paceOf({ id, shots: b.shots.filter((s) => singles.includes(s.id)) }) } : {}),
    perShot: pace.perShot,
    expectShot: { low: await shotExpect({ effort: "low" }), fine: await shotExpect({}) },
    ...(stale.length ? { staleStills: stale } : {}),
    ...(since ? { writingSince: since } : {}),
    ...(step ? { expect: await expectOf(step) } : {}),
    ...(await fixedRatio(services, b.projectId).then((r) => (r ? { aspectFixed: r } : {}))),
    ...(!f && b.shots.length ? await onTimeline(services, b).then((t) => (t.shots ? { onTimeline: t } : {})) : {}),
    ...(!f ? await othersNow(services, b).then((x) => (x ? { elsewhere: x } : {})) : {}),
    ...(behind ? { unexported: behind } : {}),
  };
}
