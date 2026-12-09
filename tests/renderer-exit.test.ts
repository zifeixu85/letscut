import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildMotionPage } from "../src/core/motion/page.ts";
import { REPO_ROOT } from "../src/server/config.ts";
import { renderFrames, stopMotionRenderers } from "../src/server/motion/renderer.ts";
import { KILL_GRACE_MS, run } from "../src/server/process.ts";

/**
 * 后台渲染进程出错不能弹窗、临时目录不能删早（2026-11-10：测试删了临时 AICUT_HOME，还在启动的渲染进程
 * 读不到 job.json，Electron 在用户屏幕上弹了「主进程出错」）。
 */

const ELECTRON = join(REPO_ROOT, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const electron = existsSync(ELECTRON) && process.env.AICUT_SKIP_ELECTRON !== "1" ? describe : describe.skip;

let dir = "";
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "aicut-renderer-exit-")); });
afterAll(async () => {
  await stopMotionRenderers();
  await rm(dir, { recursive: true, force: true });
});

describe("run() 中止时等子进程真的退出", () => {
  it("收到 SIGTERM 后子进程还要收尾：等它退出了才 reject，错误名是 AbortError", async () => {
    const mark = join(dir, "exited");
    // 子进程收到 SIGTERM 后过 300 毫秒才写文件、退出
    const script = `process.on("SIGTERM", () => setTimeout(() => { require("fs").writeFileSync(${JSON.stringify(mark)}, "x"); process.exit(0); }, 300)); console.log("up"); setInterval(() => {}, 1000);`;
    const stop = new AbortController();
    const p = run(process.execPath, ["-e", script], { signal: stop.signal, onStdout: () => stop.abort() });
    const err = await p.then(() => null, (e: unknown) => e);
    expect((err as Error).name).toBe("AbortError");
    expect(existsSync(mark)).toBe(true);
  });

  it("不理 SIGTERM 的子进程过一会儿被 SIGKILL，不会一直挂着", { timeout: KILL_GRACE_MS + 10_000 }, async () => {
    const script = `process.on("SIGTERM", () => {}); console.log("up"); setInterval(() => {}, 1000);`;
    const stop = new AbortController();
    const t0 = Date.now();
    const err = await run(process.execPath, ["-e", script], { signal: stop.signal, onStdout: () => stop.abort() }).then(() => null, (e: unknown) => e);
    expect((err as Error).name).toBe("AbortError");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(KILL_GRACE_MS - 100);
  });

  it("已经中止的 signal 不再起进程", async () => {
    const stop = new AbortController();
    stop.abort();
    const mark = join(dir, "never");
    const err = await run(process.execPath, ["-e", `require("fs").writeFileSync(${JSON.stringify(mark)}, "x")`], { signal: stop.signal }).then(() => null, (e: unknown) => e);
    expect((err as Error).name).toBe("AbortError");
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(mark)).toBe(false);
  });
});

electron("离屏渲染进程出错时安静退出（真实 Electron）", () => {
  it.each([
    ["render-motion", "src/server/motion/render-motion.cjs"],
    ["render-graphic", "src/desktop/render-graphic.cjs"],
  ])("%s 读不到任务文件：只写 stderr，退出码 2", { timeout: 30_000 }, async (name, entry) => {
    const missing = join(dir, "gone", "job.json");
    const r = await run(ELECTRON, [join(REPO_ROOT, entry), missing], { check: false, signal: AbortSignal.timeout(25_000) });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`${name}:`);
    expect(r.stderr).toContain("ENOENT");
  });

  it("stopMotionRenderers 停下正在跑的渲染，等进程退出了才返回", { timeout: 60_000 }, async () => {
    const page = buildMotionPage(`window.render = (t) => { document.body.style.opacity = String(t % 1); };`, { width: 270, height: 480, background: "#101010" });
    const out = join(dir, "stopped");
    let settled = false;
    const job = renderFrames(out, { page, width: 270, height: 480, fps: 10 }, Array.from({ length: 200 }, (_, i) => i)).then(
      () => { settled = true; return null; },
      (e: unknown) => { settled = true; return e; },
    );
    // 等任务文件写好、进程起来
    for (let i = 0; i < 100 && !existsSync(join(out, "job.json")); i += 1) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300));
    await stopMotionRenderers();
    expect(settled).toBe(true);
    const err = await job;
    expect(err).toBeInstanceOf(Error);
    // 任务文件还在：调用方是在进程退出之后才去收拾的
    expect(JSON.parse(await readFile(join(out, "job.json"), "utf8")).mode).toBe("frames");
  });
});
