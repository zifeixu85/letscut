import { describe, expect, it } from "vitest";
import { latestGate, taskStates } from "../src/web/ui/latest.ts";
import type { TaskView } from "../src/web/ui/tasks.ts";

/**
 * 「旧回答盖住新状态」（分镜台 59aaccfc）：同一份数据取了好几次，早发出的那次晚回来，只认最后发出的那次。
 * 各界面用的是 src/web/ui/latest.ts 的 useLatestRead；界面各自的端到端测试在 tests/ui-stale-e2e.test.ts。
 */
const later = <T,>() => { let done!: (v: T) => void; const p = new Promise<T>((r) => { done = r; }); return { p, done }; };

async function read<T>(gate: ReturnType<typeof latestGate>, answer: Promise<T>, shown: T[]) {
  const latest = gate.start();
  const v = await answer;
  if (latest()) shown.push(v);
}

describe("只认最后发出的那次回答", () => {
  it("早发出的那次晚到：不盖住新的", async () => {
    const gate = latestGate();
    const shown: string[] = [];
    const first = later<string>();
    const second = later<string>();
    const a = read(gate, first.p, shown);
    const b = read(gate, second.p, shown);
    second.done("已停下");
    await b;
    first.done("在做");
    await a;
    expect(shown).toEqual(["已停下"]);
  });

  it("按顺序到的照常用最后一次", async () => {
    const gate = latestGate();
    const shown: string[] = [];
    await read(gate, Promise.resolve("一"), shown);
    await read(gate, Promise.resolve("二"), shown);
    expect(shown).toEqual(["一", "二"]);
  });

  it("页面直接用了写入的回答（drop）之后，还在路上的读都不算", async () => {
    const gate = latestGate();
    const shown: string[] = [];
    const slow = later<string>();
    const a = read(gate, slow.p, shown);
    gate.drop();
    shown.push("改名后的");
    slow.done("改名前的");
    await a;
    expect(shown).toEqual(["改名后的"]);
  });

  it("任务开始、结束、停下都会让指纹变", () => {
    const t = (id: string, status: TaskView["status"]) => ({ id, status }) as TaskView;
    expect(taskStates([t("a", "running"), t("b", "queued")])).toBe(taskStates([t("b", "queued"), t("a", "running")]));
    expect(taskStates([t("a", "running")])).not.toBe(taskStates([t("a", "cancelled")]));
  });
});
