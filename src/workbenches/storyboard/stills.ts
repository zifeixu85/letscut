import { createHash } from "node:crypto";
import { musicGrid } from "../../core/motion/music.ts";
import { RATIO_SIZE, estimateSeconds, shotFromVibe, vibeOf, type DirectionSample, type Piece, type Shot, type Storyboard } from "../../core/storyboard/model.ts";
import { shotBars, VIBE_STEP } from "../../server/motion/film3.ts";
import type { VibeDirection, VibeShot } from "../../server/motion/film-ai.ts";
import { defineKinds } from "../../server/base/tasks/kinds.ts";
import type { TaskContext, TaskView } from "../../server/base/tasks/types.ts";
import type { Job, Services } from "../../server/services.ts";
import { filmSource } from "./film.ts";
import { planFilm } from "./plan.ts";
import { clipMade, pool, SHOTS_AT_ONCE } from "./progress.ts";
import { stepLog } from "./steplog.ts";
import { boards } from "../../server/storyboard/store.ts";
import { animatingShots, jobOf, openTask, runnerOf, SB, settleTask, type BoardKey } from "./tasks.ts";
import { ratioOf, userBrief, withWritten, writeDirectionOutline, writeDirectionPart, writeDirectionScript } from "./vibe.ts";
import { isLongBrief } from "../../core/storyboard/parts.ts";

/**
 * 示意图：分镜写好，每镜先出一张静图，看懂这一镜在讲什么；点「生成成品」（或一镜里的
 * 「先做这一镜的动画」）才做成动画，动画从示意图那一页接着做。挑方向时每个方向的第 1 镜也先出示意图。
 * 一张示意图是代码动画会话的 renderVibeStill：低思考写一次页面、渲一帧，约 1 分钟；有硬伤（字被切、出画、页面报错）
 * 不交图，卡上写原因。只花 token。
 */

type Size = { width: number; height: number };

/** 卡上写的原因：没交图又没说为什么时 */
const NO_REASON = "页面出错，画不出来";
/** 不是硬伤，是 AI 这次没写出来（命令行出错、超时）：不记指纹，下次出示意图时再试 */
const AI_FAILED = "AI 这次没写出来";

/**
 * 一镜示意图的内容指纹：画面、画面上的字、节拍、风格、画幅、方向。没变就不再出；前后镜改了不重出（没改的镜头留着）。
 * 旁白不在里面：示意图上没有字幕，只改旁白（字幕）不用重出一张图。
 */
export function stillKey(b: Pick<Storyboard, "style" | "chosenName" | "directions" | "chosen">, s: Shot, size: Size): string {
  const direction = b.chosenName ?? b.directions[b.chosen ?? 0]?.name ?? "";
  const { narration: _spoken, ...look } = vibeOf(s);
  return createHash("sha1").update(JSON.stringify({ v: 1, look, style: b.style ?? null, size: [size.width, size.height], direction })).digest("hex").slice(0, 16);
}

/** 这一镜要出示意图吗：代码动画、动画还没做好、示意图不是按现在的样子出的 */
export const wantsStill = (s: Shot, key: string): boolean =>
  s.method === "code" && !clipMade(s) && !(s.frame.key === key && (s.frame.status === "ok" || s.frame.status === "failed"));

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 200);
const LABEL = "分镜：出示意图";

/** 改几镜的示意图（一次写回，别的镜头不动）；一镜都没变就不写（不占一步撤销、不清掉重做） */
const setFrames = (id: string, change: (s: Shot) => Piece | null) =>
  boards().update(id, (cur) => {
    let changed = false;
    const shots = cur.shots.map((s) => {
      const f = change(s);
      if (!f || JSON.stringify(f) === JSON.stringify(s.frame)) return s;
      changed = true;
      // a new still is the picture redone: the mark an edit left (stale "frame") goes, or the AI is told it still has to be redone
      // (without this, shots whose stills came out again still showed redo ["frame"])
      return { ...s, frame: f, ...(f.status === "ok" ? { stale: s.stale.filter((x) => x !== "frame") } : {}) };
    });
    return changed ? { ...cur, shots } : cur;
  }, { label: LABEL });

/** 停下或出错后：还标着排队、在出的镜头回到没有示意图 */
const clearQueued = (id: string) => setFrames(id, (s) => (s.frame.status === "waiting" || s.frame.status === "working" ? { status: "none" } : null));

/**
 * 出示意图出错后清排队标记（server-base.md 八-3：清不掉时那几镜一直「排队中」）：没写进去重试一次，还不行打日志，
 * 下次读分镜时（flow.ts settleLeftovers）看到排队的镜头没有在出的任务，就接着出。
 */
export async function clearQueuedAfterFailure(id: string, clear: (id: string) => Promise<unknown> = clearQueued): Promise<void> {
  try {
    await clear(id);
  } catch (first) {
    try {
      await clear(id);
    } catch (e) {
      console.error("storyboard stills: the shots marked queued could not be cleared; they are drawn when the board is read next", first, e);
    }
  }
}

/** 这一镜现在的指纹（删掉了是 null） */
async function keyNow(id: string, shotId: string, size: Size): Promise<string | null> {
  const cur = await boards().get(id);
  const s = cur.shots.find((x) => x.id === shotId);
  return s ? stillKey(cur, s, size) : null;
}

/** 这一镜正在做动画（单独做的，或做到一半），不另出示意图：动画会自己写页面 */
const animatingNow = (services: Services, b: BoardKey, s: Shot) => animatingShots(services, b).includes(s.id) || s.clip.status === "working";

type Outcome = "ok" | "failed" | "skipped";

/**
 * 出一镜的示意图，写回这一镜。开始前和出完后都再看一眼这一镜：改了（或删了、开始做动画了）就不出 / 不写，
 * 留给下一轮按新的样子出（不把旧样子的图挂在新的字上）。
 */
async function oneStill(services: Services, id: string, b: Storyboard, plan: ReturnType<typeof planFilm>, i: number, key: string, size: Size & { fps: number }, signal: AbortSignal): Promise<Outcome> {
  const p = plan.planned[i]!;
  const d = b.directions[b.chosen ?? 0]!;
  const shotId = p.shot.id;
  const cur = await boards().get(id);
  const now = cur.shots.find((s) => s.id === shotId);
  if (!now || stillKey(cur, now, size) !== key || animatingNow(services, cur, now)) {
    await setFrames(id, (s) => (s.id === shotId && s.frame.status === "waiting" ? { status: "none" } : null));
    return "skipped";
  }
  await setFrames(id, (s) => (s.id === shotId ? { status: "working" } : null));
  await stepLog(id, "示意图：开始", { shot: i + 1 });
  let frame: Piece;
  try {
    const r = await filmSource.still(services, {
      projectId: b.projectId, storyboardId: b.id, shotId, topic: b.brief.topic, oneThing: b.oneThing!,
      direction: d as unknown as VibeDirection, style: b.style!, script: plan.planned.map((x) => x.vibe), index: i,
      bars: p.bars, grid: plan.grid, size: { width: size.width, height: size.height }, fps: size.fps, captions: false,
      userBrief: userBrief(b), signal,
    });
    const at = new Date().toISOString();
    frame = r.assetId ? { status: "ok", assetId: r.assetId, key, at } : { status: "failed", error: (r.reason ?? NO_REASON).slice(0, 80), key, at };
  } catch (e) {
    if (signal.aborted) { await setFrames(id, (s) => (s.id === shotId && s.frame.status === "working" ? { status: "none" } : null)); throw e; }
    console.error(`storyboard: the still of shot ${i + 1} failed`, e);
    frame = { status: "failed", error: AI_FAILED };
  }
  await stepLog(id, "示意图：出完", { shot: i + 1, ...(frame.assetId ? { assetId: frame.assetId } : { reason: frame.error }) });
  // changed meanwhile (an edit, an undo): this picture is for words that are gone; the next round draws the new ones
  if ((await keyNow(id, shotId, size)) !== key) {
    await setFrames(id, (s) => (s.id === shotId && s.frame.status === "working" ? { status: "none" } : null));
    return "skipped";
  }
  await setFrames(id, (s) => (s.id === shotId ? frame : null));
  return frame.status === "ok" ? "ok" : "failed";
}

/** 一次出示意图最多看几轮（每轮看一遍分镜，改了的接着出；同样的内容一次只出一回，不会一直花） */
const MAX_ROUNDS = 20;

/**
 * 出示意图：要出的镜头先标「排队」，3 镜一起出。出的时候分镜又改了（用户改了一镜），出完再看一遍，改了的接着出，
 * 直到一轮下来没有要出的。
 */
async function drawStills(services: Services, id: string, signal: AbortSignal, report: (x: number, m: string) => void): Promise<{ made: number; failed: number }> {
  let made = 0;
  let failed = 0;
  // each shot once per content in this run: one the AI could not write is not tried over and over
  const tried = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS && !signal.aborted; round++) {
    const b = await boards().get(id);
    const d = b.directions[b.chosen ?? 0];
    if (!b.music || !b.style || !b.oneThing || !d) break;
    const p = await services.store.get(b.projectId);
    const size = { width: p.settings.width, height: p.settings.height, fps: p.settings.fps };
    const keys = new Map(b.shots.map((s) => [s.id, stillKey(b, s, size)]));
    const todo = b.shots.map((s, i) => ({ s, i })).filter(({ s }) => wantsStill(s, keys.get(s.id)!) && !animatingNow(services, b, s) && !tried.has(`${s.id}:${keys.get(s.id)}`));
    if (!todo.length) break;
    todo.forEach(({ s }) => tried.add(`${s.id}:${keys.get(s.id)}`));
    // lengths by word count: the still is one moment of the shot, the animation is timed to the voice later
    const plan = planFilm(b.shots, [], b.music);
    const ids = new Set(todo.map((x) => x.s.id));
    await setFrames(id, (s) => (ids.has(s.id) ? { status: "waiting" } : null));
    let done = 0;
    await pool(todo, SHOTS_AT_ONCE, async ({ s, i }) => {
      if (signal.aborted) return;
      report(done / todo.length, `第 ${i + 1} 镜：出示意图`);
      try {
        const out = await oneStill(services, id, b, plan, i, keys.get(s.id)!, size, signal);
        if (out === "ok") made++;
        else if (out === "failed") failed++;
      } catch (e) {
        if (!signal.aborted) throw e;
      }
      report(++done / todo.length, `第 ${i + 1} 镜的示意图${done === todo.length ? "都" : ""}出好了`);
    });
  }
  // stopped: the shots still waiting go back to having none
  if (signal.aborted) await clearQueued(id);
  return { made, failed };
}

interface BoardInput { boardId: string }

/**
 * 出示意图和给方向出第 1 镜的示意图，两种任务（在 register 里定义；测试里第一次用时定义）。都只花 token、出过的不再出，
 * 重启后接着出（resume），不用等页面打开。同一个分镜同时只出一份（再要一次就是正在出的那份）。
 */
export function defineStillsTasks(services: Services): void {
  defineKinds(services, "storyboard.stills", (r) => {
    r.define<BoardInput, unknown>(SB.stills, { persist: true, onRestart: "resume", retry: true, dedupe: (i) => i.boardId, run: (t) => stillsRun(services, t) });
    r.define<BoardInput, unknown>(SB.sample, { persist: true, onRestart: "resume", retry: true, dedupe: (i) => i.boardId, run: (t) => sampleRun(services, t) });
  });
}

/**
 * Set while stillsJob starts a run that joins the caller's undo step (an edit by hand: ⌘Z takes back the edit and its
 * stills together). The runner calls run() inside start(), so only that first run sees it; a run after a restart or a
 * 重试 is a step of its own.
 */
let joinCaller = false;

/** 停下出示意图（出好的留着） */
export function stopStills(services: Services, b: BoardKey): TaskView | undefined {
  const t = openTask(services, b, SB.stills);
  if (t) runnerOf(services).cancel(t.id);
  return t;
}

/**
 * 出示意图（后台任务）：写好或改好分镜以后。不占住分镜：这时照样能改、能单独做一镜的动画。没有要出的镜头时不开任务；
 * 已经在出就是那一份（它出完会再看一遍，改了的接着出）。
 * join：用户手改一镜后出的，跟那一下改动算一步撤销（⌘Z 一次连图带改动一起退回去），不另起一步。
 */
export async function stillsJob(services: Services, id: string, o: { join?: boolean } = {}): Promise<Job | undefined> {
  defineStillsTasks(services);
  const b = await boards().get(id);
  if (!b.shots.length || !b.music || !b.style || !b.oneThing || b.chosen === undefined) return undefined;
  const p = await services.store.get(b.projectId);
  const size = { width: p.settings.width, height: p.settings.height };
  if (!b.shots.some((s) => wantsStill(s, stillKey(b, s, size)))) return undefined;
  joinCaller = Boolean(o.join);
  try {
    return jobOf(services, runnerOf(services).start(SB.stills, { topic: b.projectId, label: LABEL, input: { boardId: id } }));
  } finally {
    joinCaller = false;
  }
}

function stillsRun(services: Services, t: TaskContext<BoardInput>): Promise<unknown> {
  const join = joinCaller;
  const id = t.input.boardId;
  const work = async () => {
    try {
      return await drawStills(services, id, t.signal, t.report);
    } catch (e) {
      // one shot failed for good (the board is gone…): nothing is left marked queued; stopped, drawStills cleared them
      if (!t.signal.aborted) await clearQueuedAfterFailure(id);
      throw e;
    }
  };
  return join ? work() : services.store.step(LABEL, work);
}

/** 哪些镜头挂着的示意图不是按现在的样子出的（改了还没重出）：卡上不当成这一镜的图 */
export function staleStills(b: Storyboard, size: Size): string[] {
  return b.shots.filter((s) => (s.frame.status === "ok" || s.frame.status === "failed") && s.frame.key && s.frame.key !== stillKey(b, s, size)).map((s) => s.id);
}

// ---------- 挑方向时：每个方向第 1 镜的示意图 ----------

/** 停下给方向出示意图（选了方向、换三个时），等它真的停了（写好的分镜和出好的示意图留着） */
export async function pauseSampling(services: Services, b: BoardKey): Promise<void> {
  const t = openTask(services, b, SB.sample);
  if (!t) return;
  runnerOf(services).cancel(t.id);
  await settleTask(services, t);
}

/**
 * 一个方向第 1 镜的示意图：按它自己的风格和画幅。分镜先按「写成分镜后的样子」理一遍（vibeOf(shotFromVibe)），
 * 选了这个方向以后第 1 镜的示意图就是这一张，不再出一次。
 */
async function openingStill(services: Services, b: Storyboard, i: number, raw: VibeShot[], signal: AbortSignal): Promise<DirectionSample | undefined> {
  const d = b.directions[i]!;
  const script = raw.map((v) => vibeOf(shotFromVibe(v)) as VibeShot);
  const first = script[0];
  if (!first || !b.oneThing) return undefined;
  const grid0 = musicGrid(d.music, 1);
  const bars = shotBars(first, estimateSeconds(first.narration), grid0, VIBE_STEP);
  const seconds = +(bars * grid0.bar).toFixed(3);
  const r = await filmSource.still(services, {
    projectId: b.projectId, storyboardId: b.id, shotId: `opening-${i}`, topic: b.brief.topic, oneThing: b.oneThing,
    direction: d as unknown as VibeDirection, style: d.style, script, index: 0, bars, grid: musicGrid(d.music, seconds + grid0.bar),
    size: RATIO_SIZE[ratioOf(d.aspect)], fps: 30, captions: false, userBrief: userBrief(b), signal,
  });
  return { still: true, seconds, ...(r.assetId ? { assetId: r.assetId } : { reason: (r.reason ?? NO_REASON).slice(0, 80) }) };
}

const SAMPLE_LABEL = "分镜：每个方向出第 1 镜的示意图";

/**
 * 挑方向时（后台任务）：三个方向各写一份分镜，再出第 1 镜的示意图，卡片上一个一个出来。只花 token；
 * 选了方向就直接用它写好的分镜。方向换了（换三个）就作废。写好的分镜、出过的示意图不再做（重启后接着出时也是）。
 */
export async function sampleDirectionsJob(services: Services, id: string): Promise<Job> {
  defineStillsTasks(services);
  const b0 = await boards().get(id);
  if (!b0.directions.length || !b0.oneThing) throw new Error("还没有方向");
  // one for the directions before, asked to stop and winding down: the new one starts once it has
  const old = openTask(services, b0, SB.sample);
  if (old?.stopping) await settleTask(services, old);
  return jobOf(services, runnerOf(services).start(SB.sample, { topic: b0.projectId, label: SAMPLE_LABEL, input: { boardId: id } }));
}

async function sampleRun(services: Services, t: TaskContext<BoardInput>): Promise<unknown> {
  const id = t.input.boardId;
  const signal = t.signal;
  const b0 = await boards().get(id);
  if (!b0.directions.length || !b0.oneThing) return { directions: 0 };
  const names = b0.directions.map((d) => d.name);
  const same = (b: Storyboard) => b.directions.map((d) => d.name).join("|") === names.join("|");
  const label = "分镜：每个方向写分镜、出第 1 镜的示意图";
  // every direction's storyboard and still is one undo step
  return services.store.step(label, async () => {
    let done = 0;
    await pool(names.map((_, i) => i), 3, async (i) => {
      if (signal.aborted) return;
      const d = { direction: i + 1 };
      try {
        const cur = await boards().get(id);
        if (!same(cur)) return;
        // its still came out already (before the app was closed): nothing to do for it
        if (cur.samples[String(i)]) { t.report(++done / names.length, `「${names[i]}」的示意图出好了`); return; }
        const kept = cur.scripts[String(i)] as VibeShot[] | undefined;
        await stepLog(id, kept ? "方向：分镜已写好" : "方向：写分镜开始", d);
        // a long film: this direction's outline and its first part only (the rest is written once it is chosen)
        const long = isLongBrief(cur);
        const planned = long ? (cur.outlines[String(i)]?.length ? cur.outlines[String(i)]! : await writeDirectionOutline(services, cur, i, signal)) : undefined;
        // the first part's books go on the outline with it (choosing this direction uses both)
        const first = !kept && planned ? await writeDirectionPart(services, cur, i, planned, 0, [], signal) : null;
        const outline = planned && first ? withWritten(planned, 0, first) : planned;
        const script = kept ?? (first ? first.shots.map((s) => vibeOf(s) as VibeShot) : await writeDirectionScript(services, cur, i, signal));
        if (!kept) await stepLog(id, "方向：写分镜完", { ...d, shots: script.length, ...(outline ? { parts: outline.length } : {}) });
        await boards().update(id, (x) => (same(x) ? { ...x, scripts: { ...x.scripts, [String(i)]: script }, ...(outline ? { outlines: { ...x.outlines, [String(i)]: outline } } : {}) } : x), { label });
        t.report((done + 0.5) / names.length, `「${names[i]}」的分镜写好了，出第 1 镜的示意图`);
        await stepLog(id, "方向：第 1 镜示意图开始", d);
        const sample = await openingStill(services, await boards().get(id), i, script, signal);
        await stepLog(id, "方向：第 1 镜示意图出完", { ...d, ...(sample?.assetId ? { assetId: sample.assetId } : { reason: sample?.reason ?? "没有" }) });
        if (sample) await boards().update(id, (x) => (same(x) ? { ...x, samples: { ...x.samples, [String(i)]: sample } } : x), { label });
      } catch (e) {
        await stepLog(id, signal.aborted ? "方向：停下" : "方向：出错", { ...d, ...(signal.aborted ? {} : { error: errText(e) }) });
        if (!signal.aborted) console.error(`storyboard: the still of direction ${i + 1} failed: ${errText(e)}`);
      }
      t.report(++done / names.length, `「${names[i]}」的示意图出好了`);
    });
    return { directions: names.length };
  });
}
