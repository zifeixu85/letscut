import { defineKinds } from "../../server/base/tasks/kinds.ts";
import type { TaskContext, TaskView } from "../../server/base/tasks/types.ts";
import type { Shot, Storyboard } from "../../core/storyboard/model.ts";
import type { Job, Services } from "../../server/services.ts";
import { drawShots, shotExpect, singleHow } from "./film.ts";
import { STEP_NAME, clipMade, minutesSay, paceOf, shotsNow } from "./progress.ts";
import { stepLog } from "./steplog.ts";
import { boards } from "../../server/storyboard/store.ts";
import { isOpen, jobOf, openShotTask, runnerOf, SB, settleTask, shotOfRef, shotRef, tasksOn, type BoardKey } from "./tasks.ts";

/**
 * 单独做一镜的动画（用户在一镜里点了「先做这一镜的动画」，或让 AI 重做某几镜）：每镜一个任务（storyboard.shot，指着那一镜）。
 * 不占住分镜：别的镜头照样出示意图，几镜可以同时单独做；生成成品时接上它（等它做完直接用），不再做一遍。
 * 重启后标「上次没做完」，那一镜回到原样（有示意图回到示意图）。
 */

interface ShotInput { boardId: string; shotId: string; fine?: boolean }

/** 「用更细的再做一次」的任务名里有这几个字（页面上和 AI 看到的名字；估时间按默认思考） */
const FINE_WORDS = "更细地重做";
const labelOf = (n: number, fine: boolean) => (fine ? `分镜：${FINE_WORDS}第 ${n} 镜的动画` : `分镜：做第 ${n} 镜的动画`);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 200);

/** 一镜大约几秒：低思考（单做、重做）和默认思考（更细的那次） */
export interface PerShot { low: number; fine: number }
const mid = (e: { lo: number; hi: number }) => Math.round((e.lo + e.hi) / 2);

export function defineShotTask(services: Services): void {
  defineKinds(services, "storyboard.shot", (r) => {
    r.define<ShotInput, unknown>(SB.shot, { persist: true, onRestart: "interrupt", retry: true, dedupe: (i) => `${i.boardId}:${i.shotId}`, run: (t) => animateRun(services, t) });
    r.on("task", (v: TaskView) => {
      if (v.status !== "interrupted" || v.kind !== SB.shot) return;
      shotCutOff(v).catch((e: unknown) => console.error("storyboard: could not put back a shot whose animation was cut off", e));
    });
  });
}

/** 应用中途关了：那一镜回到原样（做过的回到做过的，没做过的回到示意图） */
async function shotCutOff(v: TaskView): Promise<void> {
  const shotId = shotOfRef(v.ref);
  const b = await boards().byProject(v.topic);
  if (!b || !shotId) return;
  await boards().update(b.id, (cur) => ({ ...cur, shots: cur.shots.map((s) => (s.id === shotId && s.clip.status === "working" ? { ...s, clip: { ...s.clip, status: s.clip.assetId ? "ok" as const : "none" as const } } : s)) }), { label: "分镜：上次没做完的动画" });
}

/**
 * 这一批单独做的镜头（一镜还在做时又点了别的，算同一批；都做完了下一次是新的一批）：在做的，加上和它们接连重叠着做完的
 * （停下的、重启打断的不算）。
 */
export function batchOf(tasks: readonly TaskView[]): TaskView[] {
  let batch = tasks.filter(isOpen);
  if (!batch.length) return [];
  for (;;) {
    const from = batch.reduce((m, t) => (t.createdAt < m ? t.createdAt : m), batch[0]!.createdAt);
    const more = tasks.filter((t) => !batch.includes(t) && t.endedAt && t.endedAt >= from && t.status !== "cancelled" && t.status !== "interrupted");
    if (!more.length) return batch;
    batch = [...batch, ...more];
  }
}

export interface SinglesNow {
  /** 这一批是第几镜（1 起，按镜头顺序） */
  shots: number[];
  done: number;
  total: number;
  /** 大约还要几秒（几镜一起做，按最慢那镜） */
  etaSeconds: number;
  /** 一句话：「正在做第 2 镜的动画 · 第 2/3 轮 · 自己检查 · 已经 6 分钟 · 大约还要 4 分钟」（不到 1 分钟写「刚开始」，和卡片上一样） */
  say: string;
}

/**
 * 单独做动画的这一批做到哪了（让 AI 改两镜时，对话里不能只看到「正在等待任务」）。
 * 对话正在等的任务报这句话，分镜页顶上写「动画 1/2 · 大约还要 …」。
 */
export function singlesNow(services: Services, b: Pick<Storyboard, "id" | "projectId" | "shots">, per: PerShot, at = Date.now()): SinglesNow | undefined {
  const batch = batchOf(tasksOn(services, b, SB.shot));
  const runningTasks = batch.filter(isOpen);
  if (!runningTasks.length) return undefined;
  const shotOf = (t: TaskView) => shotOfRef(t.ref) ?? "";
  const running = runningTasks.map(shotOf);
  const number = (shotId: string) => b.shots.findIndex((s) => s.id === shotId) + 1;
  const shots = [...new Set(batch.map(shotOf))].map(number).filter((n) => n > 0).sort((x, y) => x - y);
  const now = shotsNow(b.id);
  const perShot = (t: TaskView) => (t.label.includes(FINE_WORDS) ? per.fine : per.low) || paceOf(b, at).perShot;
  const took = (shotId: string) => (now[shotId] ? (at - Date.parse(now[shotId]!.since)) / 1000 : 0);
  const etaSeconds = Math.round(Math.max(...runningTasks.map((t) => Math.max(60, perShot(t) - took(shotOf(t))))));
  // made: came out (a stopped shot leaves the batch; one that failed stays in the count, not done)
  const done = batch.filter((t) => !isOpen(t) && b.shots.some((s) => s.id === shotOf(t) && clipMade(s))).length;
  // what the one furthest along is doing (one shot: that one)
  const lead = running.slice().sort((x, y) => (now[y]?.round ?? 0) - (now[x]?.round ?? 0) || took(y) - took(x))[0]!;
  const st = now[lead];
  const stage = st?.round && st.step ? `第 ${st.round}/${st.of ?? st.round} 轮 · ${STEP_NAME[st.step]}` : "开始写画面";
  const head = shots.length > 1 ? `正在做第 ${shots.join("、")} 镜的动画 · ${done}/${shots.length} 做好 · 第 ${number(lead)} 镜${stage}` : `正在做第 ${shots[0]} 镜的动画 · ${stage}`;
  return { shots, done, total: shots.length, etaSeconds, say: `${head} · ${took(lead) < 60 ? "刚开始" : `已经 ${minutesSay(took(lead))}`} · 大约还要 ${minutesSay(etaSeconds)}` };
}

/** 一镜大约几秒，低思考和默认思考（按这台电脑最近实际用时） */
export const perShotNow = async (): Promise<PerShot> => ({ low: mid(await shotExpect(singleHow(false))), fine: mid(await shotExpect(singleHow(true))) });

/** 停下单独在做的动画（给了 shotId 只停这一镜）；停了几镜 */
export function stopAnimating(services: Services, b: BoardKey, shotId?: string): number {
  const which = tasksOn(services, b, SB.shot).filter((t) => isOpen(t) && (!shotId || t.ref === shotRef(shotId)));
  return which.filter((t) => runnerOf(services).cancel(t.id)).length;
}

/** 等单独在做的动画停下（换方向、按一句话改、手改那一镜之前；给了 shotIds 只等这几镜），每镜最多一分钟 */
export async function settleAnimating(services: Services, b: BoardKey, shotIds?: readonly string[]): Promise<void> {
  const which = tasksOn(services, b, SB.shot).filter((t) => isOpen(t) && (!shotIds || shotIds.some((x) => t.ref === shotRef(x))));
  await Promise.all(which.map((t) => settleTask(services, t)));
}

const check = (b: Storyboard) => {
  if (!b.shots.length) throw new Error("还没有分镜：先选一个方向");
  if (!b.music) throw new Error("这条分镜还没有音乐和风格：先选一个方向");
  if (b.shots.some((s: Shot) => s.method !== "code")) throw new Error("这一版只做代码动画的镜头：写实镜头和你的片段以后再接");
};

/**
 * 先做这一镜的动画（后台任务；分镜先出示意图，点了「生成成品」才做动画，单看一镜时也能先做它）。
 * 只花 token；别的镜头不动；能停，停了回到示意图。生成成品时直接用做好的这一镜。同一镜再点一次就是正在做的那个。
 */
export async function animateShotJob(services: Services, id: string, shotId: string, o: { fine?: boolean } = {}): Promise<Job> {
  defineShotTask(services);
  const b0 = await boards().get(id);
  check(b0);
  const n = b0.shots.findIndex((s) => s.id === shotId) + 1;
  if (!n) throw new Error("没有这一镜");
  const running = openShotTask(services, b0, shotId);
  // stopped a moment ago and still winding down: let it finish first, then start afresh
  if (running?.stopping) await settleTask(services, running);
  const fine = Boolean(o.fine);
  return jobOf(services, runnerOf(services).start(SB.shot, { topic: b0.projectId, label: labelOf(n, fine), ref: shotRef(shotId), input: { boardId: id, shotId, ...(fine ? { fine: true } : {}) } }));
}

async function animateRun(services: Services, t: TaskContext<ShotInput>): Promise<unknown> {
  const { boardId: id, shotId } = t.input;
  const how = singleHow(Boolean(t.input.fine));
  const per = await perShotNow();
  const b0 = await boards().get(id);
  const n = b0.shots.findIndex((s) => s.id === shotId) + 1;
  if (!n) throw new Error("这一镜已经删掉了");
  const label = labelOf(n, Boolean(t.input.fine));
  return services.store.step(label, async () => {
    // what is said while it runs (the chat waiting on it shows this): the shots, their round and step, how long, about how long still;
    // said again every 15 seconds so the minutes move, and when another shot of the batch starts or ends
    let at = 0;
    const say = async (x: number) => { at = x; const now = singlesNow(services, await boards().get(id), per); t.report(x, now?.say ?? `正在做第 ${n} 镜的动画`); };
    // a progress line not said (the board busy) is said again at the next step or in 15 seconds
    const sayAgain = () => void say(at).catch((e: unknown) => console.error("storyboard: a progress line of a shot was not said", e));
    const seen = new Map<string, string>();
    const others = (v: TaskView) => {
      if (v.kind !== SB.shot || v.topic !== b0.projectId || v.id === t.id || seen.get(v.id) === v.status) return;
      seen.set(v.id, v.status);
      sayAgain();
    };
    const runner = runnerOf(services);
    runner.on("task", others);
    const tick = setInterval(sayAgain, 15_000);
    sayAgain();
    await stepLog(id, "单镜动画：开始", { shot: n, effort: how.effort ?? "默认" });
    try {
      // progress lines only: one not said is said again (see sayAgain)
      const d = await drawShots(services, id, t.signal, (x) => void say(x).catch(() => sayAgain()), 0, 1, new Set([shotId]), () => how);
      await stepLog(id, t.signal.aborted ? "单镜动画：停下" : "单镜动画：做完", { shot: n, made: d.made });
      return { shot: n, made: d.made };
    } catch (e) {
      await stepLog(id, t.signal.aborted ? "单镜动画：停下" : "单镜动画：出错", { shot: n, ...(t.signal.aborted ? {} : { error: errText(e) }) });
      throw e;
    } finally {
      clearInterval(tick);
      runner.off("task", others);
    }
  });
}
