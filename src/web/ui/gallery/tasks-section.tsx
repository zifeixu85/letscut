import { StepBar } from "../StepBar.tsx";
import { TaskLine } from "../TaskLine.tsx";
import type { TaskView } from "../tasks.ts";
import { useJobs } from "../useJobs.ts";
import { tIn } from "../../../core/i18n/index.ts";

/** every task state as the shared line and the step bar show it; ?topic=<项目 id> adds that topic's real tasks */

const base: TaskView = { id: "x", kind: "render", topic: "demo", label: "导出成片", status: "running", progress: 0.42, createdAt: "2026-11-13T10:00:00Z", canCancel: true, canRetry: true, rev: 1 };
const SAMPLES: Array<[string, TaskView, boolean?]> = [
  ["排队", { ...base, id: "q", status: "queued", queuePosition: 2 }],
  ["在做 · 有百分比", { ...base, id: "r", message: "正在渲染" }],
  ["在做 · 没有百分比（AI）", { ...base, id: "a", label: "写分镜稿", message: "AI 在写稿", progress: null }, true],
  ["分段 · 按部分完成", { ...base, id: "p", label: "多语言出片", message: "", progress: null, stage: { index: 1, total: 3, name: "配音" }, parts: [{ id: "en", label: "英语", status: "done", progress: 1 }, { id: "ja", label: "日语", status: "running", progress: 0.3 }] }],
  ["正在停", { ...base, id: "s", stopping: true }],
  ["没做成 · 没扣费", { ...base, id: "e", label: "生成视频", status: "error", message: "平台没回应", paid: true, charged: false }],
  ["上次没做完", { ...base, id: "i", label: "识别口播", status: "interrupted" }],
  ["已停止", { ...base, id: "c", status: "cancelled" }],
  ["做好了", { ...base, id: "d", status: "done" }],
];

const noop = () => undefined;

function LiveTasks({ topic }: { topic: string }) {
  const jobs = useJobs(topic);
  return (
    <div className="gl-tasks">
      <p className="gl-note">实时：主题 <code>{topic}</code>，{jobs.list.length} 个任务（GET /api/tasks + 推送）。</p>
      {jobs.list.map((t) => <TaskLine key={t.id} task={t} onStop={() => jobs.cancel(t.id)} onRetry={() => jobs.retry(t.id)} />)}
    </div>
  );
}

export function TasksSection() {
  const topic = new URLSearchParams(location.search).get("topic");
  return (
    <section className="gl-sec">
      <h2>后台任务 <code>TaskLine</code> · <code>useJobs</code></h2>
      <div className="gl-tasks">
        {SAMPLES.map(([name, t, ai]) => (
          <div key={t.id} className="gl-task-row"><small>{name}</small><TaskLine task={t} ai={ai} onStop={noop} onRetry={noop} /></div>
        ))}
      </div>
      <StepBar label="带任务的步骤条" current={2} reached={(id) => id <= 4} onGo={noop}
        steps={[
          { id: 1, name: "导入", summary: "1 条长视频" },
          { id: 2, name: "识别与分析", task: SAMPLES[1]![1] },
          { id: 3, name: "主题与候选", task: SAMPLES[6]![1] },
          { id: 4, name: "样片确认", task: SAMPLES[5]![1] },
          { id: 5, name: "批量导出" },
        ]} />
      <p className="gl-note">说法和 docs/glossary.md 第七节一致。失败和「上次没做完」的提示由 useJobs 全应用弹一次，页面不自己弹。花钱的重试在应用窗口外只显示「{tIn("zh", "common.payInWindow")}」。</p>
      {topic && <LiveTasks topic={topic} />}
    </section>
  );
}
