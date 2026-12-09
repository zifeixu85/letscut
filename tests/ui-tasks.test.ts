import { describe, expect, it } from "vitest";
import { fromSnapshot, heardSettled, justSettled, latestTask, listTasks, mergeTask, mergeTasks, takePush, taskLook, tasksOn, taskWords, type TaskMap, type TaskView } from "../src/web/ui/tasks.ts";

/** 后台任务在页面上的样子：合并推送、挑出要显示的、统一的说法（docs/glossary.md 第七节） */
const t = (o: Partial<TaskView> & { id: string }): TaskView => ({
  kind: "render", topic: "prj_1", label: "导出", status: "running", progress: 0.5, createdAt: "2026-11-13T10:00:00Z",
  canCancel: true, canRetry: true, rev: 1, ...o,
});
const empty: TaskMap = new Map();

describe("合并任务", () => {
  it("推送和 GET 交叉时留 rev 大的", () => {
    let m = mergeTask(empty, t({ id: "a", rev: 3, progress: 0.6 }));
    m = mergeTask(m, t({ id: "a", rev: 2, progress: 0.4 }));
    expect(m.get("a")?.progress).toBe(0.6);
    m = mergeTask(m, t({ id: "a", rev: 4, status: "done" }));
    expect(m.get("a")?.status).toBe("done");
  });

  it("没变就还是同一个对象（页面不重画）", () => {
    const m = mergeTasks(empty, [t({ id: "a", rev: 2 })]);
    expect(mergeTask(m, t({ id: "a", rev: 2 }))).toBe(m);
  });

  it("最近一个：按种类和挂的东西，新的在前，做完的也算", () => {
    const m = mergeTasks(empty, [
      t({ id: "a", kind: "shot", ref: "shot:1", createdAt: "2026-11-13T10:00:00Z", status: "done" }),
      t({ id: "b", kind: "shot", ref: "shot:2", createdAt: "2026-11-13T10:01:00Z" }),
      t({ id: "c", kind: "render", createdAt: "2026-11-13T10:02:00Z" }),
    ]);
    expect(listTasks(m).map((x) => x.id)).toEqual(["c", "b", "a"]);
    expect(latestTask(m, "shot")?.id).toBe("b");
    expect(latestTask(m, "shot", "shot:1")?.id).toBe("a");
    expect(tasksOn(m, "shot:2").map((x) => x.id)).toEqual(["b"]);
    expect(latestTask(m, "nope")).toBeNull();
  });

  it("做完那一下只算一次", () => {
    expect(justSettled(t({ id: "a" }), t({ id: "a", status: "error" }))).toBe(true);
    expect(justSettled(t({ id: "a", status: "error" }), t({ id: "a", status: "error", rev: 2 }))).toBe(false);
    expect(justSettled(undefined, t({ id: "a", status: "interrupted" }))).toBe(true);
  });
});

describe("统一的说法", () => {
  it("排队、在做、没有百分比、正在停", () => {
    expect(taskLook(t({ id: "a", status: "queued", queuePosition: 2 })).text).toBe("排队中 · 第 2 个");
    expect(taskLook(t({ id: "a", message: "正在识别", progress: 0.424 }))).toMatchObject({ text: "正在识别 · 42%", bar: 0.424, spinner: false, action: "stop" });
    expect(taskLook(t({ id: "a", message: "AI 在写稿", progress: null }), { ai: true })).toMatchObject({ text: "AI 在写稿", tone: "ai", bar: null, spinner: true });
    expect(taskLook(t({ id: "a", stopping: true }))).toMatchObject({ text: "正在停止", action: null });
  });

  it("分段和按部分完成写在前面", () => {
    const look = taskLook(t({ id: "a", stage: { index: 1, total: 3, name: "找数字" }, parts: [{ id: "en", label: "英语", status: "done", progress: 1 }, { id: "ja", label: "日语", status: "running", progress: 0.2 }], progress: null }));
    expect(look.text).toBe("2/3 找数字 · 1/2");
  });

  it("没做成带扣没扣费；上次没做完；停了", () => {
    expect(taskLook(t({ id: "a", status: "error", message: "平台没回应", paid: true, charged: false }))).toMatchObject({ text: "没做成：平台没回应 · 没扣费", tone: "danger", action: "retry" });
    expect(taskLook(t({ id: "a", status: "error", paid: true, charged: null })).text).toBe("没做成");
    expect(taskLook(t({ id: "a", status: "interrupted" }))).toMatchObject({ text: "上次没做完", tone: "warn", action: "retry" });
    expect(taskLook(t({ id: "a", status: "cancelled" }))).toMatchObject({ text: "已停止", action: "restart" });
    expect(taskLook(t({ id: "a", status: "interrupted", canRetry: false })).action).toBeNull();
  });
});

describe("服务端重启后重连（rev 可能从更小的数重新数）", () => {
  const held = mergeTasks(empty, [t({ id: "a", rev: 40, status: "running" }), t({ id: "gone", rev: 9, status: "running" })]);

  it("重连后的快照为准：旧的「在做」换成服务端现在的样子，服务端没有的去掉", () => {
    const m = fromSnapshot(held, [t({ id: "a", rev: 2, status: "interrupted" })], new Set());
    expect(m.get("a")?.status).toBe("interrupted");
    expect(m.has("gone")).toBe(false);
  });

  it("连上以后先到的推送也算数：rev 比手里的小也换上，之后再按 rev 取新的", () => {
    const fresh = new Set<string>();
    let m = takePush(held, t({ id: "a", rev: 3, status: "done" }), fresh);
    expect(m.get("a")?.status).toBe("done");
    fresh.add("a");
    m = takePush(m, t({ id: "a", rev: 2, status: "running" }), fresh);
    expect(m.get("a")?.status).toBe("done");
  });

  it("快照比连上以后的推送旧时，留推送的", () => {
    const fresh = new Set(["a"]);
    const m = takePush(held, t({ id: "a", rev: 5, status: "done" }), new Set());
    const after = fromSnapshot(m, [t({ id: "a", rev: 4, status: "running" })], fresh);
    expect(after.get("a")?.status).toBe("done");
  });
});

describe("任务结束的通知只给跟着这个种类的页面（useJobs 的 onSettled）", () => {
  const running = t({ id: "a", kind: "transcribe" });
  const ended = t({ id: "a", kind: "transcribe", status: "done", rev: 2 });
  it("同一个项目里别的种类结束了，跟着包装台种类的页面听不到", () => {
    expect(heardSettled(running, ended, ["package.analyze"])).toBe(false);
    expect(heardSettled(running, ended, ["transcribe", "package.analyze"])).toBe(true);
  });
  it("没写种类的页面什么都听；还在做、之前没见过的不算刚结束", () => {
    expect(heardSettled(running, ended)).toBe(true);
    expect(heardSettled(running, t({ id: "a", kind: "transcribe", rev: 2 }))).toBe(false);
    expect(heardSettled(undefined, ended)).toBe(false);
  });
});

describe("服务端存成词条的字（labelMsg、messageMsg、stage.nameMsg）", () => {
  it("有词条就按页面的语言查表，没有就用服务端给的字", () => {
    expect(taskWords("服务端那一句", { key: "task.retry" })).toBe("重试");
    expect(taskWords("服务端那一句")).toBe("服务端那一句");
    expect(taskWords(undefined)).toBeUndefined();
    // a key this page does not know yet (a newer server): its text, not the key
    expect(taskWords("服务端那一句", { key: "task.nope" })).toBe("服务端那一句");
  });

  it("进度说明、没做成的原因、步骤名都走词条", () => {
    expect(taskLook(t({ id: "a", message: "Queued · #2", messageMsg: { key: "task.queuedAt", params: { n: 2 } }, progress: null })).text).toBe("排队中 · 第 2 个");
    expect(taskLook(t({ id: "b", status: "error", message: "FFmpeg stopped with an error (exit code 1)", messageMsg: { key: "errors.programFailed", params: { program: "FFmpeg", code: 1 } } })).text).toBe("没做成：FFmpeg 没有正常结束（退出码 1）");
    expect(taskLook(t({ id: "c", stage: { index: 0, total: 2, name: "Working", nameMsg: { key: "task.working" } }, progress: null })).text).toBe("1/2 正在做");
  });
});
