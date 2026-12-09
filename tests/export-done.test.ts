import { describe, expect, it } from "vitest";
import { FORMATS_TASK } from "../src/core/visuals/formats.ts";
import { isExportJob } from "../src/web/lib/auto-flow.ts";
import { exportDoneNote } from "../src/web/lib/export-done.ts";

/**
 * The editor's top bar says once that an export finished (src/web/components/TopBar.tsx → exportDoneNote). It used to
 * read `result.path` / `result.qa.checks` of every finished "render" task; the export of every size (whose result is
 * a list of sizes) and the storyboard's 合成 (seconds and shots, no file) have no `qa` there, and the throw took the
 * whole editor down to the error page. These are the real result shapes, fed to that logic.
 */

const qaOk = { ok: true, checks: [{ name: "时长", ok: true, detail: "3:01" }] };
const qaWarn = { ok: false, checks: [{ name: "响度", ok: false, detail: "-20 LUFS，偏轻" }, { name: "时长", ok: true, detail: "3:01" }] };
const size = (format: string, extra: Record<string, unknown> = {}) => ({ format, path: `/app/exports/prj_1/片子-成片-${format.replace(":", "x")}-v3.mp4`, width: 1080, height: 1920, qa: qaOk, ...extra });

describe("导出全部尺寸 in the top bar", () => {
  it("counts as an export while it runs (shown as 导出中 in the top bar, not moved into the chat)", () => {
    expect(isExportJob({ kind: FORMATS_TASK })).toBe(true);
    expect(isExportJob({ kind: "render" })).toBe(true);
    expect(isExportJob({ kind: "jianying-export" })).toBe(true);
    expect(isExportJob({ kind: "package.apply" })).toBe(false);
  });

  it("finished and placed in a folder: says how many sizes and where, the folder to show", () => {
    const note = exportDoneNote({ kind: FORMATS_TASK, result: { results: [size("9:16"), size("16:9")], folder: "/Users/a/Downloads/片子-多尺寸-v3" } });
    expect(note).toEqual({ tone: "ok", text: "2 个尺寸已导出，质检全部通过，已放到 ~/Downloads/片子-多尺寸-v3", reveal: "/Users/a/Downloads/片子-多尺寸-v3" });
  });

  it("a size with a check to look at says which size", () => {
    const note = exportDoneNote({ kind: FORMATS_TASK, result: { results: [size("9:16", { qa: qaWarn, delivered: "/Users/a/Downloads/片子-成片-9x16-v3.mp4" })] } });
    expect(note).toMatchObject({ tone: "info", text: "1 个尺寸已导出，质检提示：9:16 响度 -20 LUFS，偏轻，已放到 ~/Downloads/片子-成片-9x16-v3.mp4", reveal: "/Users/a/Downloads/片子-成片-9x16-v3.mp4" });
  });

  it("no qa in a size (or none at all), a preview kept in the app, or not placed: no throw, the reason said", () => {
    expect(exportDoneNote({ kind: FORMATS_TASK, result: { results: [{ format: "9:16", path: "/app/a.mp4" }] } })).toEqual({ tone: "ok", text: "1 个尺寸已导出，质检全部通过", reveal: "/app/a.mp4" });
    expect(exportDoneNote({ kind: FORMATS_TASK, result: { results: [size("9:16")], deliverError: "磁盘满了" } })).toMatchObject({ tone: "error", text: "1 个尺寸已导出，但没能放进导出文件夹：磁盘满了" });
    expect(exportDoneNote({ kind: FORMATS_TASK, result: { results: [] } })).toBeNull();
    expect(exportDoneNote({ kind: FORMATS_TASK, result: undefined })).toBeNull();
  });
});

describe("other finished tasks the top bar sees", () => {
  it("one exported video: as before", () => {
    expect(exportDoneNote({ kind: "render", result: { path: "/Users/a/Downloads/片子-成片-v3.mp4", qa: qaOk } })).toEqual({ tone: "ok", text: "成片已导出，质检全部通过", reveal: "/Users/a/Downloads/片子-成片-v3.mp4" });
    expect(exportDoneNote({ kind: "render", result: { path: "/a.mp4", qa: qaWarn, checkup: { must: [{ title: "字幕", detail: "压到人脸" }], skipped: [{ name: "画面", why: "读不到", failed: true }] } } }))
      .toMatchObject({ tone: "info", text: "已导出，质检提示：响度 -20 LUFS，偏轻；字幕 压到人脸；画面没查成 读不到" });
  });

  it("the storyboard's 合成 (kind render, no file, no qa) and anything else: no note, no throw", () => {
    expect(exportDoneNote({ kind: "render", result: { seconds: 42, shots: 6 } })).toBeNull();
    expect(exportDoneNote({ kind: "render", result: undefined })).toBeNull();
    expect(exportDoneNote({ kind: "render", result: { path: "/a.mp4" } })).toEqual({ tone: "ok", text: "成片已导出，质检全部通过", reveal: "/a.mp4" });
    expect(exportDoneNote({ kind: "package.apply", result: { applied: 2 } })).toBeNull();
  });
});
