import { useEffect, useState } from "react";
import { modelName } from "../../core/agent-models.ts";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import type { ChatMessage } from "../lib/api.ts";
import { stepNote } from "../lib/auto-flow.ts";
import { chatActivityKey, chatWorkingLabel, chatWorkingTime, runningChatStep, stepLabel, waitingForChatCard } from "../lib/chat-status.ts";
import { useEditor, useJobPlaces } from "../lib/store.ts";
import { StepTimeChip, useStepMarks } from "./ChatTimeChip.tsx";

function useWorkingClock(activity: string) {
  const [progressAt, setProgressAt] = useState(Date.now);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const now = Date.now();
    setProgressAt(now);
    setNow(now);
  }, [activity]);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  return { progressAt, now };
}

function Working({ m, onStop }: { m: ChatMessage; onStop: () => void }) {
  const tool = runningChatStep(m.tools ?? []);
  const job = useJobPlaces(true).turn;
  const first = useStepMarks(tool)[0];
  const { progressAt, now } = useWorkingClock(chatActivityKey(m, job));
  const { seconds, quiet } = chatWorkingTime(m.at, tool?.at, progressAt, now);
  const doing = chatWorkingLabel(m.text, tool && stepLabel(tool), job);
  const note = tool?.summary ? stepNote(tool, now) : null;
  const time = seconds >= 60
    ? t("editor.chat.working.elapsedMin", { m: Math.floor(seconds / 60), s: seconds % 60 })
    : t("editor.chat.working.elapsedSec", { s: seconds });
  return (
    <div className="msg-working" role="status" aria-live="polite">
      <i className="spin" aria-hidden="true" />
      <span>{doing}{quiet && <em>{" · "}{t("editor.chat.working.quiet")}</em>}</span>
      {first && <StepTimeChip mark={first} />}
      <em>{m.model ? `${modelName(m.model)} · ` : ""}{time}</em>
      <button type="button" className="msg-stop" title={t("editor.chat.working.stopTip")} onClick={onStop}><I.stop size={9} />{t("editor.chat.stop")}</button>
      {note && <small className="msg-step" title={note}>{note}</small>}
    </div>
  );
}

export function ChatStatus({ m, live, onStop }: { m: ChatMessage; live: boolean; onStop: () => void }) {
  const storyboard = useEditor((s) => s.project?.storyboard);
  if (m.pending) return <Working m={m} onStop={onStop} />;
  return waitingForChatCard(m, live, storyboard)
    ? <div className="msg-working" role="status">{t("editor.chat.working.confirm")}</div>
    : null;
}
