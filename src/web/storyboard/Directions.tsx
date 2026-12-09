import { WRITE_RETRYING } from "../../core/storyboard/tasks.ts";
import { State } from "../components/States.tsx";
import { I } from "../components/icons.tsx";
import { TaskLine } from "../ui/TaskLine.tsx";
import type { TaskView } from "../ui/tasks.ts";
import type { BoardView } from "./api.ts";
import { DirCard } from "./DirCard.tsx";
import { Earlier } from "./Earlier.tsx";
import { ideaOf } from "./idea.ts";
import { waitLine } from "./wait.ts";
import { Waiting } from "./Waiting.tsx";
import { Spinner } from "../ui/StepBar.tsx";

/**
 * 挑方向：3 张大卡并排，每张上面是这个方向第 1 镜的示意图（按它自己的风格和画幅出的静图，约 1 分钟），下面一句话说清怎么讲。
 * 情绪曲线、开头怎么拍、主角、推荐理由这些写给 AI 的说明不摆出来（太有深意、AI 味太重；看示意图就知道）。
 * 推荐的排第一。还在想时是 Waiting（他说的话、在做什么、大约多久、三张骨架卡），方向出来就原地换上、一张接一张淡入。
 * 选了一个（在这里点，或在左边对话里选），那张卡马上标出来、写着在写分镜，别的卡变淡；分镜写好就换成分镜。
 */

export interface DirectionsProps {
  b: BoardView;
  busy: boolean;
  writing: boolean;
  /** 选了哪个方向、正在按它写分镜（或刚在对话里选了、AI 正要接手） */
  picked?: number;
  /** AI 在换三个方向 */
  renewing?: boolean;
  /** 正在写的那件事走到哪了（任务的进度说明） */
  status?: string;
  /** AI 上一件写的事没做成、或应用关掉时没写完：说清楚，给「重试」 */
  failed?: TaskView;
  onRetryTask?: (t: TaskView) => void;
  onChoose: (i: number) => void;
  onMore: () => void;
  onRetry: () => void;
  /** 比平时久很多时「重新想」「重新写」：停下这次，同一件事再来一次 */
  onRetryLate?: () => void;
  /** 选之前一批里的方向（batch 0 是最近那批） */
  onChooseEarlier: (batch: number, index: number) => void;
}

export function Directions({ b, busy, writing, picked, renewing, status, failed, onRetryTask, onChoose, onMore, onRetry, onRetryLate, onChooseEarlier }: DirectionsProps) {
  // bare under a heading that already says what it was (方向上次没做完); named under 挑一个方向 (写分镜 / 换三个方向)
  const failedLine = (bare: boolean) => (failed && onRetryTask ? <div className="sbv-task" data-testid="sbv-write-failed"><TaskLine task={failed} ai bare={bare} onRetry={() => onRetryTask(failed)} /></div> : null);
  const said = ideaOf(b.chat.find((c) => c.who === "me")?.text ?? b.brief.topic);
  // the local AI went quiet and the write is being tried again (the task says so): every wait line says that
  const timing = { since: b.writingSince, expect: b.expect, retrying: status === WRITE_RETRYING };
  if (!b.directions.length) {
    if (writing) return <Waiting said={said} line={waitLine("正在想 3 个方向", timing)} onRetry={onRetryLate} busy={busy} />;
    // the app was closed while the AI was thinking (it used to be silently gone): said so, 重试 thinks again
    if (failed?.status === "interrupted") {
      return (
        <section className="sbv-center" aria-label="方向上次没做完">
          <State size="page" icon={<I.history size={26} />} title="方向上次没做完" actions={failedLine(true)}>应用关掉的时候 AI 还在想。可以重试，或在左边说你的想法。</State>
        </section>
      );
    }
    return (
      <section className="sbv-center" aria-label="方向没出成">
        <State size="page" tone="error" icon={<I.close size={26} />} title="方向这次没出成" actions={<button className="btn primary" disabled={busy} onClick={onRetry} data-testid="sbv-retry">再出一次</button>}>原因写在左边对话里。可以再试一次，或在左边说你的想法。</State>
      </section>
    );
  }
  const chosen = picked !== undefined ? b.directions[picked] : undefined;
  // writing the picked direction's storyboard: about how long (none when it was written while picking: it is there at once)
  const writingLine = writing && b.expect ? waitLine("在写分镜", timing) : null;
  const renewLine = renewing ? waitLine("正在想 3 个新的", timing) : null;
  const retry = (line: { late: boolean } | null) => line?.late && onRetryLate ? <button className="btn sm" disabled={busy} onClick={onRetryLate} title="停下这次，同一件事再来一次">{renewing ? "重新想" : "重新写"}</button> : null;
  return (
    <section className="sbv-pad" aria-label="挑一个方向" aria-busy={chosen || renewing ? "true" : undefined}>
      <div className="sbv-head">
        {chosen ? (
          <div data-testid="sbv-writing">
            <h1>用「{chosen.name}」，在写分镜</h1>
            <p className="sbv-now" data-testid="sbv-wait-line"><Spinner />{writingLine?.text ?? status ?? "AI 在写分镜"}。写好就换成一镜一张卡，不用再点什么。{retry(writingLine)}</p>
          </div>
        ) : renewing ? (
          <div>
            <h1>挑一个方向</h1>
            <p className="sbv-now" data-testid="sbv-wait-line"><Spinner />{renewLine!.text}。新的出来就换掉这三个。{retry(renewLine)}</p>
          </div>
        ) : (
          <div>
            <h1>挑一个方向</h1>
            <p>点「用这个」就开始写分镜。在左边对话里选也一样。</p>
            {failedLine(false)}
          </div>
        )}
        {!chosen && <button className="btn" disabled={busy} onClick={onMore} title="再想三个不一样的（这三个不再出）">换三个</button>}
      </div>
      <div className="sbv-dirs">
        {b.directions.map((d, i) => (
          <DirCard key={`${d.name}-${i}`} pid={b.projectId} d={d} sample={b.samples[String(i)]} script={b.scripts[String(i)]} seconds={b.brief.seconds}
            sampling={Boolean(b.samplingJob)} aspectFixed={b.aspectFixed} recommended={i === 0} picked={picked === i} dim={(Boolean(chosen) && picked !== i) || renewing}
            disabled={busy || Boolean(chosen)} onChoose={() => onChoose(i)} testId={`sbv-dir-${i}`} />
        ))}
      </div>
      <Earlier b={b} disabled={busy || Boolean(chosen) || Boolean(renewing)} onChoose={onChooseEarlier} />
    </section>
  );
}
