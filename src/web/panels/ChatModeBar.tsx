import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { AUTO_STEPS, type ChatAccess, type ChatFlow } from "../lib/auto-flow.ts";

const FLOWS: Array<{ id: ChatFlow; label: string; title: string }> = [
  { id: "guided", label: t("editor.chat.flow.guided"), title: t("editor.chat.flow.guidedTip") },
  { id: "auto", label: t("editor.chat.flow.auto"), title: t("editor.chat.flow.autoTip") },
];

const GUIDED_STEPS = [t("editor.chat.guidedStep.ask"), t("editor.chat.guidedStep.plan"), t("editor.chat.guidedStep.sample"), t("editor.chat.guidedStep.full")];

interface Props {
  flow: ChatFlow;
  access: ChatAccess;
  onFlow: (flow: ChatFlow) => void;
  onAccess: (access: ChatAccess) => void;
  /** a turn is running */
  running: boolean;
  /** 逐步确认 progress (0 = none) */
  guidedStage: number;
  /** 一镜到底 progress of the latest turn */
  auto: { stage: number; finished: boolean };
}

/** Where the work is, as one thin line: only while something is in progress (a finished turn says so in the chat). */
function progressOf({ running, guidedStage, auto }: Pick<Props, "running" | "guidedStage" | "auto">): { steps: readonly string[]; at: number; ai: boolean } | null {
  if (auto.stage && !auto.finished) return { steps: AUTO_STEPS, at: auto.stage, ai: true };
  if (guidedStage > 0 && (guidedStage < GUIDED_STEPS.length || running)) return { steps: GUIDED_STEPS, at: guidedStage, ai: false };
  return null;
}

/** Top of the chat: how the next message runs, the AI's permissions, and where the current work is. */
export function ChatModeBar({ flow, access, onFlow, onAccess, running, guidedStage, auto }: Props) {
  const open = access === "open";
  const progress = progressOf({ running, guidedStage, auto });
  return (
    <div className="chat-mode">
      <div className="cm-tabs" role="radiogroup" aria-label={t("editor.chat.flow.groupLabel")}>
        {FLOWS.map((f) => (
          <button key={f.id} role="radio" aria-checked={flow === f.id} className={`${flow === f.id ? "on" : ""} ${f.id}`} title={f.title} onClick={() => onFlow(f.id)}>
            {f.id === "auto" ? <I.bolt size={13} /> : <I.check size={13} />}<span className="cm-label">{f.label}</span>
          </button>
        ))}
        <button className={`cm-access ${open ? "open" : ""}`} aria-pressed={open} onClick={() => onAccess(open ? "limited" : "open")}
          title={open ? t("editor.chat.access.openTip") : t("editor.chat.access.limitedTip")}>
          {open ? <I.unlock size={13} /> : <I.lock size={13} />}<span>{open ? t("editor.chat.access.open") : t("editor.chat.access.limited")}</span>
        </button>
      </div>
      {progress && (
        <div className={`cm-progress ${progress.ai ? "ai" : ""}`} role="status" aria-label={t("editor.chat.progress.label", { step: progress.steps[progress.at - 1]!, at: progress.at, total: progress.steps.length })}>
          <span className="cm-track" style={{ ["--steps" as string]: progress.steps.length }}>
            <i style={{ transform: `scaleX(${progress.at / progress.steps.length})` }} />
          </span>
          <span className="cm-status">{progress.steps[progress.at - 1]}<em>{progress.at}/{progress.steps.length}</em></span>
        </div>
      )}
    </div>
  );
}
