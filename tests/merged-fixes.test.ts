import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { US, type Asset } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { captionProgressText, dropCaptionOverlay, holdCaptionOverlay, type OverlayLayer } from "../src/server/caption-overlay.ts";
import { attachmentPrompt, type ChatAttachment } from "../src/server/chat-files.ts";
import { Jobs, placementOps } from "../src/server/services.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("import with place=true", () => {
  it("lays pictures on the main track with the footage, in import order", () => {
    const first: Asset = { id: "v1", kind: "video", name: "a.mp4", path: "/tmp/a.mp4", duration: 10 * US, width: 1080, height: 1920, fps: 30, hasAudio: false, role: "footage", tags: [] };
    const p = applyOps(createProject("测试", { width: 1080, height: 1920 }), [{ type: "addAssets", assets: [first] }, { type: "addClip", trackKind: "video", clip: { assetId: "v1", start: 0, duration: 10 * US } }]);
    const pic = (id: string): Asset => ({ id, kind: "image", name: `${id}.png`, path: `/tmp/${id}.png`, duration: 5 * US, width: 1080, height: 1920, hasAudio: false, role: "image", tags: [] });
    const clip: Asset = { id: "v2", kind: "video", name: "b.mp4", path: "/tmp/b.mp4", duration: 3 * US, width: 1080, height: 1920, fps: 30, hasAudio: false, role: "footage", tags: [] };
    const ops = placementOps(p, [pic("i1"), clip, pic("i2")]);
    expect(ops.map((o) => o.type === "addClip" && [o.clip.assetId, o.clip.start / US, o.clip.duration / US])).toEqual([["i1", 10, 5], ["v2", 15, 3], ["i2", 18, 5]]);
  });
});

describe("jobs", () => {
  it("keeps how a job ended when its process still reports progress afterwards", async () => {
    const jobs = new Jobs();
    let late: ((p: number, m?: string) => void) | undefined;
    const job = jobs.start("p", "render", "导出成片", async (report) => { late = report; throw new Error("导出超过 40 分钟，已停止"); });
    const done = await jobs.wait(job.id, 1000);
    expect(done.status).toBe("error");
    late!(0.5, "正在合成画面 1:00 / 9:00");
    expect(jobs.get(job.id)!.message).toBe("导出超过 40 分钟，已停止");
  });

  it("reports a job still running at the end of the wait as running, not as a failure", async () => {
    const jobs = new Jobs();
    const job = jobs.start("p", "transcribe", "识别文字", async (report) => { report(0.4, "正在识别"); await sleep(300); return { ok: true }; });
    const early = await jobs.settle(job.id, 50);
    expect(early.status).toBe("running");
    expect(early.next).toContain(`wait_job { jobId: "${job.id}" }`);
    const done = await jobs.settle(job.id, 2000);
    expect(done.status).toBe("done");
    expect(done.next).toBeUndefined();
  });
});

describe("caption frames", () => {
  it("says how many caption frames are done and about how long is left, not the time spent (the export card says that)", () => {
    expect(captionProgressText(0, 754, 0)).toBe("正在绘制字幕 0 / 754 帧");
    expect(captionProgressText(3_100, 12_400, 6 * 60_000)).toBe("正在绘制字幕 3,100 / 12,400 帧，约剩 18 分钟");
    expect(captionProgressText(12_300, 12_400, 20 * 60_000)).toContain("不到 1 分钟");
  });

  it("keeps the frames while another export is still reading them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aicut-frames-"));
    const frames = join(dir, "captions-1080x1920@30-abc");
    await mkdir(frames);
    await writeFile(join(frames, "caption.ffconcat"), "ffconcat version 1.0\n");
    const layers: OverlayLayer[] = [{ kind: "caption", list: join(frames, "caption.ffconcat"), x: 0, y: 0, width: 1080, height: 400 }];
    const a = holdCaptionOverlay(layers);
    const b = holdCaptionOverlay(layers);
    a();
    await dropCaptionOverlay(layers);
    expect(existsSync(frames)).toBe(true);
    b();
    await dropCaptionOverlay(layers);
    expect(existsSync(frames)).toBe(false);
    await rm(dir, { recursive: true, force: true });
  });
});

describe("chat attachments", () => {
  const att = (kind: ChatAttachment["kind"], name: string): ChatAttachment => ({ id: "f_x", name, kind, size: 2048, path: `/tmp/${name}` });

  it("tells the AI attachments are references unless the user asks to use them in the video", () => {
    const text = attachmentPrompt([att("image", "参考.png"), att("video", "b-roll.mp4")], "claude");
    expect(text).toContain("默认只是给你参考");
    expect(text).toContain("明确说要用进片子时才用 import_media");
    expect(text).not.toMatch(/要用进片子就用/);
  });

  it("hands images to Codex with the message and lets Claude read them", () => {
    expect(attachmentPrompt([att("image", "a.png")], "codex")).toContain("图片已随这条消息附上");
    expect(attachmentPrompt([att("image", "a.png")], "claude")).toContain("用 Read 查看");
  });
});
