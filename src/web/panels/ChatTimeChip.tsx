import { chatStepMarks, type ChatStep, type ChatStepMark } from "../../core/chat-steps.ts";
import { t } from "../../core/i18n/index.ts";
import { projectDuration, US } from "../../core/model.ts";
import { tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";

export function TimeChip({ label, start, end }: { label: string; start: number; end?: number }) {
  const seek = useEditor((s) => s.seek);
  const select = useEditor((s) => s.select);
  return (
    <button
      type="button"
      className="ts-chip"
      title={end !== undefined ? t("editor.chat.md.seekRangeTip", { start: label.split(/[–—\-~～至到]|\s+to\s+/)[0]?.trim() ?? label }) : t("editor.chat.md.seekTip", { time: label })}
      onClick={() => {
        useEditor.getState().setPlaying(false);
        select([]);
        seek(start * US);
      }}
    >
      <svg width="9" height="9" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      {label}
    </button>
  );
}

export function useStepMarks(step: ChatStep | undefined): ChatStepMark[] {
  const project = useEditor((s) => s.project);
  return project && step?.marks?.length ? chatStepMarks(step, project.id, projectDuration(project)) : [];
}

const clock = (us: number) => tc(Math.round(us / 10_000) * 10_000).replace(/\.00$|(\.\d)0$/, "$1");

export function StepTimeChip({ mark: { startUs, endUs } }: { mark: ChatStepMark }) {
  const start = clock(startUs);
  return <TimeChip label={endUs === undefined ? start : `${start}–${clock(endUs)}`} start={startUs / US} end={endUs === undefined ? undefined : endUs / US} />;
}
