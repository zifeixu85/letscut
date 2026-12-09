import { useCallback, useState } from "react";
import { State } from "../components/States.tsx";
import { I } from "../components/icons.tsx";
import { askConfirm } from "../ui/ConfirmDialog.tsx";
import { Spinner } from "../ui/StepBar.tsx";
import { earlierWhileSampling, filmFailedText, handAsk, othersAsk, othersLine, type Sound } from "../../core/storyboard/model.ts";
import { SB } from "../../core/storyboard/tasks.ts";
import { useEditor } from "../lib/store.ts";
import { TaskLine } from "../ui/TaskLine.tsx";
import { isActive, type TaskView } from "../ui/tasks.ts";
import { sbApi } from "./api.ts";
import { chatTeller, chooseWords, pickedInChat } from "./chat.ts";
import { Directions } from "./Directions.tsx";
import { ideaOf } from "./idea.ts";
import { waitLine } from "./wait.ts";
import { Waiting } from "./Waiting.tsx";
import { filmSeconds, stillCount, toAnimate } from "./face.ts";
import { FilmCard } from "./FilmCard.tsx";
import { NameCard } from "./NameCard.tsx";
import { ShotDrawer } from "./ShotDrawer.tsx";
import { Cards, Curve, List, useShotsLook } from "./Shots.tsx";
import { useStoryboard } from "./useStoryboard.ts";
import { errText, minutes, toast } from "./ui.tsx";
import "./storyboard.css";

/**
 * 编辑页的「分镜」看法：没有分镜时等左边对话开一个；挑方向时 3 张大卡；有分镜时是作品名片、情绪条和镜头（默认一镜一行的列表），
 * 点开一镜在右边；出片后成片在名片下面，下一步是到时间线精修。对话只在编辑页左边那一套：要改什么都在那里说，
 * 这里的按钮只往对话里填一句话。
 */

export interface StoryboardViewProps {
  projectId: string;
  /** 往左边对话的输入框里填一句（用户再发） */
  onSay: (text: string) => void;
  onTimeline: () => void;
}

export function StoryboardView({ projectId, onSay, onTimeline }: StoryboardViewProps) {
  const { board: b, expect, loaded, error, reload, jobs } = useStoryboard(projectId);
  const chatRunning = useEditor((s) => s.chatRunning);
  const chat = useEditor((s) => s.chat);
  // the AI's latest write (directions, a storyboard, a sentence): what it is doing now, or that it did not finish
  const write = jobs.latest(SB.write);
  const writeStatus = write && isActive(write) ? write.message : undefined;
  const writeFailed = write && (write.status === "error" || write.status === "interrupted") ? write : undefined;
  const hasClips = useEditor((s) => (s.project?.tracks ?? []).some((t) => t.clips.length > 0));
  const [mode, setMode] = useShotsLook();
  const [sel, setSel] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * 生成成品前在问：时间线上有另一条片子（换掉 / 取消），或手放了这条分镜的镜头（在上面补 / 另起重排）。
   * replace：前一问已经选了换掉（两样都有时先问另一条片子）
   */
  const [ask, setAsk] = useState<{ what: "others" | "placed"; replace?: boolean } | null>(null);
  /** 写好以后自动接着生成成品时停下来等选的那一问：用户点了「取消 / 先不做」的那一次（按 autoFilm.at 认）不再摊开 */
  const [waived, setWaived] = useState<string | null>(null);

  const run = useCallback(async (what: () => Promise<unknown>) => {
    setBusy(true);
    try { await what(); } catch (e) { toast(errText(e), "error"); } finally { setBusy(false); await reload(); }
  }, [reload]);
  /** 重试 on a task that did not finish (the app closed) or did not work: the same thing again */
  const retryTask = (t: TaskView) => run(() => jobs.retry(t.id));
  const stopTask = (t: TaskView) => run(() => jobs.cancel(t.id));

  if (!loaded) return <main className="sbv"><div className="sbv-center"><Spinner size="lg" /></div></main>;
  if (!b) {
    return (
      <main className="sbv" aria-label="分镜">
        {error ? <div className="sbv-center"><State size="page" tone="error" icon={<I.close size={26} />} title="分镜没读出来" actions={<button className="btn" onClick={() => void reload()}>再试一次</button>}>{error}</State></div>
          // the chat's AI is about to start the storyboard: what was said, what is happening, about how long
          : chatRunning ? <div className="sbv-scroll"><Waiting said={lastSaid(chat)} line={waitLine("正在想 3 个方向", { expect })} /></div>
          : <Empty hasClips={hasClips} onSay={onSay} onTimeline={onTimeline} />}
      </main>
    );
  }

  const writing = Boolean(b.writingJob);
  const making = b.running || Boolean(b.filmJob);
  const locked = busy || writing || making;
  const pid = b.projectId;
  // done here, said in the chat too when it waits for an answer: its card counts as answered (see chat.ts)
  const choose = (i: number, replace = false) => { const tell = chatTeller(); return run(async () => { await sbApi.choose(pid, i, replace); tell(chooseWords(b, i)); }); };
  const more = () => { const tell = chatTeller(); return run(async () => { await sbApi.directions(pid, { more: true }); tell("换三个"); }); };
  // one of the three shown before 换三个: asked first when the current three's stills are still coming (they stop)
  const chooseEarlier = async (k: number, i: number) => {
    const d = b.earlier[k]?.directions[i];
    if (!d) return;
    const stopping = Boolean(b.samplingJob);
    // the app's own confirm box (src/web/ui/ConfirmDialog.tsx), same words as before
    if (stopping && !(await askConfirm({ title: "换吗？", body: earlierWhileSampling(d.name), ok: "换", danger: true }))) return;
    const tell = chatTeller();
    void run(async () => { await sbApi.choose(pid, i, stopping, k); tell(`用之前的「${d.name}」`); });
  };
  const sound = (s: Sound) => run(() => sbApi.sound(pid, s));
  const transition = (t: string) => run(() => sbApi.transition(pid, t));
  const restore = (k: number) => { setOpen(null); void run(async () => { await sbApi.restoreVersion(pid, k); toast("换回了那一版：现在这一版收进了「之前的分镜」，⌘Z 能退回", "ok"); }); };
  // another film on the timeline (the film was laid on top of it): ask first, nothing is laid over it unasked.
  // Shots already put on the timeline by hand: ask too, filling in around them is the default
  const film = (placed?: "keep" | "fresh", replace = false) => {
    if (!replace && b.elsewhere) { setAsk({ what: "others" }); return; }
    if (!placed && b.onTimeline?.shots) { setAsk({ what: "placed", replace }); return; }
    setAsk(null);
    setOpen(null);
    const tell = chatTeller();
    void run(async () => { await sbApi.film(pid, placed, replace ? "replace" : undefined); tell("生成成品"); });
  };

  if (b.stage === "direction") {
    const picked = b.writingFor === "choose" ? b.choosing : writing ? undefined : pickedInChat(chat, chatRunning, b);
    return (
      <main className="sbv" aria-label="分镜：挑方向">
        <div className="sbv-scroll">
          <Directions b={b} busy={locked} writing={writing} picked={picked} renewing={writing && b.writingFor === "directions"}
            status={picked !== undefined && !writing ? "左边对话里选了，AI 在接手" : writeStatus}
            failed={writing ? undefined : writeFailed} onRetryTask={(t) => void retryTask(t)}
            onChoose={(i) => void choose(i)} onMore={() => void more()} onRetry={() => void run(() => sbApi.directions(pid))}
            onRetryLate={() => void run(() => sbApi.retry(pid))} onChooseEarlier={chooseEarlier} />
        </div>
      </main>
    );
  }

  // the film that was to follow the storyboard by itself (一镜到底) stopped for the user to choose: that question is open
  const asking = ask ?? (b.autoFilm?.waiting && b.autoFilm.at !== waived && !making ? { what: b.autoFilm.waiting } : null);
  const unask = () => { setAsk(null); setWaived(b.autoFilm?.at ?? null); };
  const pace = b.pace;
  const failed = b.filmError;
  const stale = Boolean(b.film) && b.shots.some((s) => s.stale.includes("clip") || s.clip.status === "none" || s.clip.status === "failed");
  const done = b.shots.filter((s) => s.clip.status === "ok" && !s.stale.includes("clip")).length;
  const openShot = open ? b.shots.find((s) => s.id === open) : undefined;
  const openIt = (id: string) => { setSel(id); setOpen(id); };
  const stills = stillCount(b);
  const right = (
    <>
      {/* the AI changing the board, or a change that did not finish: the shared task line (停止 / 重试) */}
      {write && (isActive(write) || writeFailed) && (
        <span className="sbv-state" data-testid="sbv-write"><TaskLine task={write} ai onStop={() => stopTask(write)} onRetry={() => retryTask(write)} /></span>
      )}
      {/* shots animated on their own (先做这一镜的动画): how many done, about how long (看不出在干什么) */}
      {b.singles && !making && (
        <span className="sbv-state" data-testid="sbv-singles" title={b.singles.say}>
          <Spinner />动画 {b.singles.done}/{b.singles.total}{b.singles.etaSeconds > 0 && ` · 大约还要 ${minutes(b.singles.etaSeconds)}`}
        </span>
      )}
      {b.stillsJob && !making && !writing && (
        <span className="sbv-state" data-testid="sbv-stills" title="每镜一张静图，3 镜一起出，一张约 1 分钟"><Spinner />示意图 {stills.done}/{stills.total}</span>
      )}
      {making && (
        <span className="sbv-state" data-testid="sbv-making" title={pace ? (pace.measured ? `按这次做好的镜头估：一镜约 ${minutes(pace.perShot)}，${pace.working} 镜同时在做` : `一镜大约 ${minutes(pace.perShot)}，${pace.working} 镜同时在做`) : undefined}>
          <Spinner />动画 {done}/{b.shots.length}{pace && pace.etaSeconds > 0 && ` · 大约还要 ${minutes(pace.etaSeconds)}`}
          <button className="btn sm ghost" onClick={() => void run(() => sbApi.stop(pid))} title="停下，做好的镜头留着">停下</button>
        </span>
      )}
      {(!b.film || failed) && !making && (
        <button className="btn primary" disabled={locked || !b.shots.length} onClick={() => film()} data-testid="sbv-film-go"
          title={failed ? `从「${failed.step}」接着做，做好的动画不重做` : "每镜做成动画，配音乐、音效、字幕，放上时间线（只花 token）"}>{failed ? "接着做" : "生成成品"}</button>
      )}
    </>
  );
  // under the button: what it does and about how long; while it runs, that the user can go do something else
  const hint = making ? "可以先去干别的，做完会提醒你。做好的镜头留着，停下后再点只做没做的。"
    : failed && b.shots.length ? `从「${failed.step}」接着做，约 ${minutes(filmSeconds(b))} · 做好的动画不重做`
    : !b.film && b.shots.length ? `做成动画、配音乐音效和字幕，约 ${minutes(filmSeconds(b))} · 只花 token` : null;
  const stillsOnly = !b.film && !making && toAnimate(b) > 0;
  const addShot = () => onSay("在最后加一镜：");

  return (
    <main className="sbv" aria-label="分镜">
      <div className="sbv-scroll">
        <NameCard b={b} busy={locked} right={right} onChoose={(i) => void choose(i, true)} onMore={() => void more()} onSound={(s) => void sound(s)} onTransition={(t) => void transition(t)} onRestore={restore} />
        {hint && <p className="sbv-hint" data-testid="sbv-hint">{hint}</p>}
        {/* the film did not come out (等了半小时「没有反应」): where it stopped and why, 接着做 is the button up top */}
        {failed && !making && <p className="sbv-alert" role="alert" data-testid="sbv-film-error">{filmFailedText(failed.step, failed.message)}</p>}
        {/* another film on the timeline, not from this storyboard: said here, and asked before 生成成品 */}
        {b.elsewhere && !making && asking?.what !== "others" && <p className="sbv-hint" data-testid="sbv-elsewhere">{othersLine(b.elsewhere)}</p>}
        {asking?.what === "others" && b.elsewhere && !making && (
          <div className="sbv-ask" role="group" aria-label="时间线上有另一条片子" data-testid="sbv-others-ask">
            <span>{othersAsk(b.elsewhere)}</span>
            <span className="row">
              <button className="btn sm primary" disabled={locked} onClick={() => film(undefined, true)} title="那些片段从时间线上拿掉，素材还在；和成品是同一步，能撤销">换掉时间线上的</button>
              <button className="btn sm ghost" onClick={unask}>取消</button>
            </span>
          </div>
        )}
        {asking?.what === "placed" && b.onTimeline && !making && (
          <div className="sbv-ask" role="group" aria-label="时间线上已经有这些镜头" data-testid="sbv-placed-ask">
            <span>{handAsk(b.onTimeline.shots, b.onTimeline.total)}</span>
            <span className="row">
              <button className="btn sm primary" disabled={locked} onClick={() => film("keep", asking.replace)} title="画面不动，放的是旧动画的换成新的；已有的字幕、音乐不再放">在上面补配乐、音效、字幕</button>
              <button className="btn sm" disabled={locked} onClick={() => film("fresh", asking.replace)}>拿掉它们重新排</button>
              <button className="btn sm ghost" onClick={unask}>先不做</button>
            </span>
          </div>
        )}
        {b.film && !making && <FilmCard b={b} stale={stale} busy={locked} onTimeline={onTimeline} onFilm={() => film()} onReexport={() => void run(() => sbApi.reexport(pid))} onSay={onSay} />}
        <Curve b={b} selected={sel ?? undefined} onSelect={(x) => setSel(x === sel ? null : x)} />
        {/* the list / cards switch sits with the shots, away from 生成成品 (one orange button up top); a choose-one control,
            the default first */}
        <div className="sbv-tools">
          <div className="seg" role="radiogroup" aria-label="分镜的样子">
            <button role="radio" aria-checked={mode === "list"} className={mode === "list" ? "on" : ""} onClick={() => setMode("list")}>列表</button>
            <button role="radio" aria-checked={mode === "cards"} className={mode === "cards" ? "on" : ""} onClick={() => setMode("cards")}>卡片</button>
          </div>
          {stillsOnly && <span className="sbv-stillnote">示意图 · 点「生成成品」才做成动画</span>}
        </div>
        {mode === "cards"
          ? <Cards b={b} selected={sel ?? undefined} making={making} onOpen={openIt} onAdd={addShot} />
          : <List b={b} selected={sel ?? undefined} locked={locked} making={making} onOpen={openIt} onAdd={addShot} reload={reload} />}
      </div>
      {openShot && (
        <ShotDrawer b={b} shot={openShot} locked={locked} reload={reload} onSay={onSay} onClose={() => setOpen(null)}
          onStep={(d) => { const x = b.shots[b.shots.findIndex((s) => s.id === openShot.id) + d]; if (x) openIt(x.id); }} />
      )}
    </main>
  );
}

/** 左边对话里用户最后说的那句（分镜还没开时，等方向那一屏放在最上面） */
const lastSaid = (chat: ReadonlyArray<{ role: string; text: string }>): string | undefined => {
  const t = [...chat].reverse().find((m) => m.role === "user")?.text;
  return t ? ideaOf(t) : undefined;
};

/** 还没有分镜：空项目就在左边说一句；从素材开始的片子，从素材写分镜在下一版 */
function Empty({ hasClips, onSay, onTimeline }: { hasClips: boolean; onSay: (text: string) => void; onTimeline: () => void }) {
  return (
    <section className="sbv-center" aria-label="还没有分镜">
      {hasClips
        ? <State size="page" icon={<I.film size={26} />} title="这条片子是从你的素材开始的，还没有分镜" actions={<button className="btn" onClick={onTimeline}>回时间线</button>}>从素材写分镜在下一版。现在可以在左边说一个新想法，做成一条讲解片。</State>
        : <State size="page" icon={<I.sparkle size={26} />} title="想做什么视频，在左边说一句" actions={<button className="btn primary" onClick={() => onSay("用分镜做一条讲解片：")}>让 AI 写分镜</button>}>比如「讲清楚为什么冰会浮在水上，1 分钟左右」。AI 先给 3 个方向，你挑一个，它写分镜、做成片。</State>}
    </section>
  );
}
