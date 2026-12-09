import { taskLook, type TaskView } from "./tasks.ts";
import "./ui.css";
import { t as tr } from "../../core/i18n/index.ts";

/**
 * 工作台的步骤条（docs/workbenches.md「交互一步一步」）：1 上传 → 2 方向 → 3 样片确认 → 4 批量生成 → 5 结果。
 * 每一步四种状态：正在这一步、做完了、能回去、还没到（先完成前一步）。悬停显示这一步做什么。
 * 颜色跟当前工作台的主色走，自己不带颜色。
 * 一步可以挂一个后台任务（useJobs 给的）：在做时编号换成转圈、小字是进度；没做成是红点，上次没做完是黄点。
 * 步骤条自己不弹提示（提示由 useJobs 全应用弹一次）。
 */

export interface Step<Id extends string | number> {
  id: Id;
  name: string;
  /** what the step does, shown on hover */
  desc?: string;
  /** one line under the name: 「12 个素材 · 40 镜可用」 */
  summary?: string;
  /** the background task of this step, if any: its state replaces the summary while it runs or after it failed */
  task?: TaskView | null;
}

export type StepState = "on" | "done" | "open" | "locked";

interface StepBarProps<Id extends string | number> {
  steps: ReadonlyArray<Step<Id>>;
  current: Id;
  /** can the user go to this step (done before, or the next one)? */
  reached: (id: Id) => boolean;
  onGo: (id: Id) => void;
  /** names the bar for screen readers: 「混剪步骤」 */
  label: string;
  /** the page's own class for placing it (width, margins); not for restyling the steps */
  className?: string;
}

export function stepState<Id extends string | number>(steps: ReadonlyArray<Step<Id>>, id: Id, current: Id, reached: (id: Id) => boolean): StepState {
  if (id === current) return "on";
  if (!reached(id)) return "locked";
  const before = steps.findIndex((s) => s.id === id) < steps.findIndex((s) => s.id === current);
  return before ? "done" : "open";
}

export function StepBar<Id extends string | number>({ steps, current, reached, onGo, label, className }: StepBarProps<Id>) {
  return (
    <nav className={`ui-steps${className ? ` ${className}` : ""}`} aria-label={label} style={{ "--ui-steps-n": steps.length } as React.CSSProperties}>
      {steps.map((s, i) => {
        const state = stepState(steps, s.id, current, reached);
        const look = s.task && s.task.status !== "done" && s.task.status !== "cancelled" ? taskLook(s.task) : null;
        const working = s.task?.status === "running";
        const flag = look && (look.tone === "danger" || look.tone === "warn") ? look.tone : null;
        // the task's whole line first (the line under the name is cut short: 「没做成：渲染出错…」), then what the step does
        const about = s.desc ? (state === "locked" ? tr("common.stepLocked", { desc: s.desc }) : s.desc) : "";
        const tip = look && (working || flag) ? `${s.name}：${look.text}${about ? `。${about}` : ""}` : about ? `${s.name}：${about}` : s.name;
        return (
          <button key={String(s.id)} type="button" className={`ui-step ${state}`} disabled={state === "locked"} aria-current={state === "on" ? "step" : undefined} title={tip} onClick={() => onGo(s.id)}>
            <span className="ui-step-num" aria-hidden="true">{working ? <i className="spin sm" /> : state === "done" ? "✓" : i + 1}{flag && <i className={`ui-step-flag ${flag}`} />}</span>
            <span className="ui-step-text"><b>{s.name}</b>{(look?.text ?? s.summary) && <small className={flag ?? undefined}>{look?.text ?? s.summary}</small>}</span>
          </button>
        );
      })}
    </nav>
  );
}

/** a grey placeholder while something loads; `lines` stacks several text lines */
export function Skeleton({ width = "100%", height = 14, lines = 1, round = false }: { width?: number | string; height?: number; lines?: number; round?: boolean }) {
  return (
    <span className="ui-skeleton-group" aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className={`ui-skeleton${round ? " round" : ""}`} style={{ width: i === lines - 1 && lines > 1 ? "62%" : width, height }} />
      ))}
    </span>
  );
}

/** the one spinner (app.css `.spin`); sm in buttons and rows, lg alone in a pane */
export function Spinner({ size = "md", label }: { size?: "sm" | "md" | "lg"; label?: string }) {
  return <i className={`spin${size === "md" ? "" : ` ${size}`}`} role={label ? "status" : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}
