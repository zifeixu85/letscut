import { I } from "../components/icons.tsx";
import { Coin, fmt } from "../generate/parts.tsx";
import { showTalkTask, useTalkTask } from "./talkTask.ts";
import { approxCost, cost } from "../keys/cost.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * The AI's line in the chat for a talking photo it got ready (the place of GenerationRef): what it costs and where it
 * stands. Deciding happens on the 「AI 生成」 dock, which the button opens at the task.
 */
export function TalkRef({ projectId, taskId }: { projectId: string; taskId: string }) {
  const { task, job, loaded } = useTalkTask(projectId);
  const mine = task?.id === taskId ? task : null;
  if (!mine) return <div className="gen-ref off"><span className="gen-ref-icon"><I.close size={14} /></span><div className="gen-ref-main"><b>{t("editor.talk.title")}</b><span>{loaded ? t("editor.talk.refGone") : t("editor.talk.refLoading")}</span></div></div>;
  const status = job ? "running" : mine.status;
  const price = mine.quote ? ` · ${approxCost(mine.quote.credits)}` : "";
  const line = status === "waiting" ? { tone: "wait", text: `${mine.quote ? `${mine.quote.pieces} 段${price}` : "等你确认"} · 在右下角等你确认`, button: "去确认" }
    : status === "running" ? { tone: "run", text: t("editor.talk.refRunning", { pct: Math.round((job?.progress ?? 0) * 100) }), button: t("editor.talk.refView") }
      : status === "done" ? { tone: "done", text: `做好了 · ${mine.result?.pieces ?? 0} 段 · 花了 ${cost(mine.result?.credits ?? 0)}`, button: t("editor.talk.refView") }
        : { tone: "off", text: mine.error ?? t("editor.talk.refFailed"), button: t("editor.talk.refView") };
  return (
    <div className={`gen-ref ${line.tone}`}>
      <span className="gen-ref-icon">{line.tone === "wait" ? <Coin size={14} /> : line.tone === "run" ? <I.sparkle size={14} /> : line.tone === "done" ? <I.check size={14} /> : <I.close size={14} />}</span>
      <div className="gen-ref-main"><b>{t("editor.talk.title")}</b><span>{line.text}</span></div>
      <button type="button" className={`btn sm ${line.tone === "wait" ? "primary" : "ghost"}`} onClick={showTalkTask}>{line.button}</button>
      {line.tone === "run" && <span className="gen-bar"><i style={{ width: `${Math.max(2, Math.round((job?.progress ?? 0) * 100))}%` }} /></span>}
    </div>
  );
}
