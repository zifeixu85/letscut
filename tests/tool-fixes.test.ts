import { vi } from "vitest";
// keep the app's data folder in a temp dir (set before any module reads it); exports can be given a tiny budget
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-tool-fixes-test-${process.pid}`;
  return { before, exportBudgetMs: null as number | null };
});
vi.mock("../src/core/render-budget.ts", async (original) => {
  const real = await original<typeof import("../src/core/render-budget.ts")>();
  return { ...real, exportBudgetMs: (us: number) => env.exportBudgetMs ?? real.exportBudgetMs(us) };
});
// exports are mocked: each call waits until the test lets it finish (or its signal stops it)
const renders = vi.hoisted(() => ({ calls: [] as Array<{ projectId: string; version?: number; signal?: AbortSignal; finish: () => void }> }));
vi.mock("../src/server/render.ts", () => ({
  renderProject: (p: { id: string; version?: number }, opts: { signal?: AbortSignal; onProgress?: (x: number, detail?: string) => void }) => new Promise((resolve, reject) => {
    opts.onProgress?.(0.1, "正在绘制字幕 10 / 100 帧");
    renders.calls.push({ projectId: p.id, version: p.version, signal: opts.signal, finish: () => resolve({ path: `/tmp/${p.id}.mp4`, duration: 1 }) });
    opts.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  }),
  qaCheck: async () => ({ ok: true, checks: [] }),
}));
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { US, type Asset } from "../src/core/model.ts";
import { audioRenderBudgetMs, exportBudgetMs } from "../src/core/render-budget.ts";
import { makeLoopable, musicClips } from "../src/server/audio-gen.ts";
import { renderJob, settle } from "../src/server/exports.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool, type ToolContext } from "../src/server/tools.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * The render of `projectId` after `seen` earlier ones, once the export has reached the (stand-in) renderer: waited for,
 * not a fixed time. On a busy machine the reads before rendering (project, settings) can take longer than 20 ms, and
 * `renders.calls.at(-1)` was then still the previous export (2026-11-13: red once in a full run).
 */
async function nextRender(projectId: string, seen: number) {
  for (;;) {
    const mine = renders.calls.filter((c) => c.projectId === projectId);
    if (mine.length > seen) return mine[seen]!;
    await sleep(5);
  }
}
const rendersOf = (projectId: string) => renders.calls.filter((c) => c.projectId === projectId).length;

let dir: string;
let services: Services;
let ctx: ToolContext;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "aicut-tool-fixes-"));
  services = new Services(new ProjectStore(join(dir, "projects")), new Jobs());
  ctx = { author: "host", services, surface: "host" };
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(process.env.AICUT_HOME!, { recursive: true, force: true });
  if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
});

/** A project with one 10 s clip of a (never decoded) video on the main track. */
async function projectWithFootage(name: string) {
  const p = await services.store.create(name, { width: 1080, height: 1920 });
  const asset: Asset = { id: `a_${name}`, kind: "video", name: "talk.mp4", path: `/tmp/${name}.mp4`, duration: 10 * US, width: 1080, height: 1920, fps: 30, hasAudio: false, role: "footage", tags: [] };
  await services.store.edit(p.id, [{ type: "addAssets", assets: [asset] }, { type: "addClip", trackKind: "video", clip: { assetId: asset.id, start: 0, duration: 10 * US } }], { author: "user", label: "素材" });
  return p.id;
}

describe("long exports (render_video)", () => {
  it("gives long videos a budget well beyond what a real 23-minute export took", () => {
    expect(exportBudgetMs(23 * 60 * US)).toBeGreaterThan(39 * 60_000 * 1.5);
    expect(exportBudgetMs(60 * US)).toBeGreaterThanOrEqual(30 * 60_000);
  });

  it("returns a job that is still running as running, with the id to wait on, instead of failing", async () => {
    const jobs = new Jobs();
    const job = jobs.start("p", "render", "导出成片", async () => { await sleep(150); return { path: "/x.mp4" }; });
    const early = await settle(jobs, job.id, 20);
    expect(early.status).toBe("running");
    expect(early.next).toContain(job.id);
    const late = await settle(jobs, job.id, 2_000);
    expect(late.status).toBe("done");
    expect(late.result).toEqual({ path: "/x.mp4" });
    await expect(settle(jobs, "job_missing", 10)).rejects.toThrow("任务不存在");
  });

  it("render_video hands back the job id, wait_job waits on it, and a repeated call joins the running export", async () => {
    const projectId = await projectWithFootage("long");
    const first = (await callTool("render_video", { projectId, wait: false }, ctx)) as { id: string; status: string; next?: string };
    expect(first.status).toBe("running");
    expect(first.next).toContain("wait_job");
    const again = (await callTool("render_video", { projectId, wait: false }, ctx)) as { id: string };
    expect(again.id).toBe(first.id);
    expect(renders.calls.filter((c) => c.projectId === projectId)).toHaveLength(1);
    // the caption stage of the export no longer stops at its own 30-minute default: it gets the export's signal
    expect(renders.calls.at(-1)!.signal).toBeInstanceOf(AbortSignal);
    // the export says what it is doing right now (the caption stage passes its detail through)
    expect(services.jobs.get(first.id)!.message).toBe("正在绘制字幕 10 / 100 帧");

    const pending = (await callTool("wait_job", { jobId: first.id, timeout: 0.05 }, ctx)) as { status: string };
    expect(pending.status).toBe("running");
    renders.calls.at(-1)!.finish();
    const done = (await callTool("wait_job", { jobId: first.id, timeout: 5 }, ctx)) as { status: string; result: { path: string } };
    expect(done.status).toBe("done");
    expect(done.result.path).toBe(`/tmp/${projectId}.mp4`);

    // finished: the next request is a new export, and wait=true (the default) returns it finished
    const before = rendersOf(projectId);
    const call = callTool("render_video", { projectId }, ctx) as Promise<{ id: string; status: string; result: { path: string } }>;
    (await nextRender(projectId, before)).finish();
    const blocking = await call;
    expect(blocking.id).not.toBe(first.id);
    expect(blocking.status).toBe("done");
    expect(blocking.result.path).toBe(`/tmp/${projectId}.mp4`);
  });

  it("an edit made while an export runs makes the next request a new export of the new version", async () => {
    const projectId = await projectWithFootage("edited");
    const a = await renderJob(services, projectId, "final");
    await services.store.edit(projectId, [{ type: "rename", name: "改过" }], { author: "user", label: "改名" });
    const b = await renderJob(services, projectId, "final");
    expect(b.id).not.toBe(a.id);
    expect(renders.calls.filter((c) => c.projectId === projectId)).toHaveLength(2);
    for (const c of renders.calls.filter((x) => x.projectId === projectId)) c.finish();
    await Promise.all([services.jobs.wait(a.id), services.jobs.wait(b.id)]);
  });

  it("a retry exports the project as it is when retried, and the task says which version (task-runner.md 十一)", async () => {
    const projectId = await projectWithFootage("retried");
    const a = await renderJob(services, projectId, "final");
    const asked = await nextRender(projectId, 0);
    expect(services.jobs.runner.get(a.id)?.label).toBe(`导出成片 · 第 ${asked.version} 版`);
    // stopped, then the project is edited, then 重试
    services.jobs.cancel(a.id);
    await services.jobs.wait(a.id);
    const edited = await services.store.edit(projectId, [{ type: "rename", name: "重试前改过" }], { author: "user", label: "改名" });
    const again = services.jobs.runner.retry(a.id);
    const retried = await nextRender(projectId, 1);
    expect(retried.version).toBe(edited.project.version);
    retried.finish();
    const done = await services.jobs.runner.wait(again.id, 5_000);
    expect(done).toMatchObject({ status: "done", label: `导出成片 · 第 ${edited.project.version} 版` });
  });

  it("stops an export that runs past its budget with a clear message", async () => {
    const projectId = await projectWithFootage("stuck");
    env.exportBudgetMs = 50;
    try {
      const job = await renderJob(services, projectId, "final");
      const done = await services.jobs.wait(job.id, 5_000);
      expect(done.status).toBe("error");
      expect(done.message).toMatch(/导出超过 .* 分钟仍未完成，已停止/);
    } finally {
      env.exportBudgetMs = null;
    }
  });
});

describe("AI music (create_audio)", () => {
  it("allows the longest music it accepts to render (300 s took 389 s at load 80)", () => {
    expect(audioRenderBudgetMs(300)).toBeGreaterThan(389_000 * 2);
    expect(audioRenderBudgetMs(1)).toBeGreaterThanOrEqual(120_000);
  });

  it("lays looped copies end to end, fading only the very start and end", () => {
    const clips = musicClips(60 * US, 0, 150 * US, true);
    expect(clips.map((c) => [c.start / US, c.duration / US])).toEqual([[0, 60], [60, 60], [120, 30]]);
    expect(clips.map((c) => [c.fadeIn, c.fadeOut])).toEqual([[800_000, 0], [0, 0], [0, 1_500_000]]);
    // less than a second left: stop at the last full copy (which then fades out)
    const near = musicClips(60 * US, 0, 120.5 * US, true);
    expect(near).toHaveLength(2);
    expect(near[1]!.fadeOut).toBe(1_500_000);
    // not looping, or nothing on the timeline yet: one clip
    expect(musicClips(60 * US, 0, 150 * US, false)).toEqual([{ start: 0, duration: 60 * US, fadeIn: 800_000, fadeOut: 1_500_000 }]);
    expect(musicClips(60 * US, 2 * US, 0, true)).toEqual([{ start: 2 * US, duration: 60 * US, fadeIn: 800_000, fadeOut: 1_500_000 }]);
  });

  it("makes a WAV that loops without a seam: the tail is cross-faded into the start, no dip in level", async () => {
    const src = join(dir, "noise.wav");
    const out = join(dir, "noise-loop.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "anoisesrc=color=white:amplitude=0.3:seed=7:sample_rate=48000:duration=6.0123", "-ac", "2", "-c:a", "pcm_s16le", src]);
    const loopUs = await makeLoopable(src, out, 1);

    const pcm = async (file: string) => {
      const raw = join(dir, "pcm.raw");
      await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-f", "s16le", "-ac", "1", "-c:a", "pcm_s16le", raw]);
      const b = await readFile(raw);
      return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    };
    const a = await pcm(src);
    const l = await pcm(out);
    const fade = 48_000;
    // whole milliseconds, so copies on the timeline meet on exact samples; one fade shorter than the source
    expect(loopUs % 1000).toBe(0);
    expect(loopUs).toBe((Math.floor((a.length - fade) / 48) * 48 / 48) * 1000);
    expect(l.length).toBe((loopUs / 1000) * 48);
    const end = l.length + fade;
    // the body is the source itself; the seam starts on the tail and ends on the head
    for (const i of [fade, fade + 1000, l.length - 1]) expect(Math.abs(l[i]! - a[i]!)).toBeLessThanOrEqual(1);
    expect(Math.abs(l[0]! - a[end - fade]!)).toBeLessThanOrEqual(2);
    expect(Math.abs(l[fade - 1]! - a[fade - 1]!)).toBeLessThanOrEqual(2);
    // copy after copy: the last sample of one copy is followed by the source sample that came next
    expect(Math.abs(l[l.length - 1]! - a[end - fade - 1]!)).toBeLessThanOrEqual(1);

    // the level through the cross-fade of three copies laid end to end stays within a dB of the rest
    // (the old per-copy fades dipped it by 20 dB and more at every seam)
    const loop3 = Int16Array.from([...l, ...l, ...l]);
    const db = (from: number, n: number) => {
      let sum = 0;
      for (let i = from; i < from + n; i++) sum += loop3[i]! ** 2;
      return 10 * Math.log10(sum / n);
    };
    const win = 4_800;
    const seamLevels = [l.length, 2 * l.length].flatMap((seam) => Array.from({ length: 12 }, (_, k) => db(seam + (k - 2) * win, win)));
    const overall = db(0, loop3.length - 1);
    for (const level of seamLevels) expect(Math.abs(level - overall)).toBeLessThan(1);
  });
});
