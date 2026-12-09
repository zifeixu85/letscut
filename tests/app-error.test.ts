import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-app-error-test-${process.pid}`;
});

import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi as spy } from "vitest";
import { z } from "zod";
import { AppError, userText } from "../src/server/base/app-error.ts";
import { errorReply, refuse } from "../src/server/base/http-errors.ts";
import { Hono } from "hono";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { requestLang, setLangPref } from "../src/server/base/words.ts";
import { registerTool } from "../src/server/tools.ts";
import { registerTaskRoutes } from "../src/server/base/tasks/routes.ts";
import { registerExportRoutes } from "../src/server/exports.ts";
import { probe } from "../src/server/media.ts";
import { renderProject } from "../src/server/render.ts";
import { createProject } from "../src/core/project.ts";
import { keysCall } from "../src/server/keys/router.ts";
import { createApp } from "../src/server/app.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { run } from "../src/server/process.ts";
import { learnSystemLang } from "../src/server/system-lang.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 接口出错统一（docs/requests/app-error.md）：回的一律是 `{ error, code?, params? }`，`error` 是人看得懂的一句话、
 * 按发请求的页面的语言（没说就按设置），`code` 是词条 key；每次出错日志里有一行，没料到的错有堆栈和人看到的同一个编号。
 * 以前：一律 400 回 e.message，坏请求回 zod 的英文 JSON，程序失败回完整路径和 stderr，什么都不记。
 */

let app: ReturnType<typeof createApp>;
const headers = { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1" };
const logged: string[] = [];
const log = (l: string) => { logged.push(l); };

beforeAll(async () => {
  await mkdir(DATA_ROOT, { recursive: true });
  const services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = createApp(services, (a) => {
    registerTaskRoutes(a, services.jobs.runner);
    registerExportRoutes(a, services);
    a.get("/api/test/boom", () => { throw new TypeError("Cannot read properties of undefined (reading 'tracks')"); });
    a.get("/api/test/program", async () => { await run("/bin/sh", ["-c", "echo '/Users/someone/secret/path.mp4: Invalid data found' >&2; exit 3"]); return new Response("没到这里"); });
    a.get("/api/test/legacy", () => { throw new Error("这个项目已经删掉了"); });
  });
  registerTool({ name: "test_program_fails", title: "测试：程序失败", description: "测试用", input: z.object({}), handler: async () => run("/bin/sh", ["-c", "echo 'moov atom not found' >&2; exit 4"]) });
});
afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true, maxRetries: 5 }); });
afterEach(() => { setLangPref("system"); logged.length = 0; });

const call = async (path: string, init: RequestInit = {}) => {
  const r = await app.request(path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
  return { status: r.status, body: (await r.json()) as { error: string; code?: string; params?: Record<string, string | number> } };
};

describe("真接口", () => {
  it("坏请求（字段不对）：400，一句中文，code 是 errors.badRequest，不再回 zod 的英文", async () => {
    const r = await call("/api/projects", { method: "POST", body: JSON.stringify({ name: "x", aspect: "7:5" }) });
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: "这次的请求内容不对，没有执行", code: "errors.badRequest" });
    expect(JSON.stringify(r.body)).not.toMatch(/invalid_|expected|aspect/);
  });

  it("页面说自己是英文（x-aicut-lang: en）：同一个错回英文", async () => {
    const r = await call("/api/projects", { method: "POST", body: "{", headers: { "x-aicut-lang": "en" } });
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: "This request wasn't valid, so nothing was done", code: "errors.badRequest" });
  });

  it("没料到的错：500，「出了内部错误（编号 X）」，编号在 params 里", async () => {
    const r = await call("/api/test/boom");
    expect(r.status).toBe(500);
    expect(r.body.code).toBe("errors.internal");
    expect(r.body.error).toBe(`出了内部错误（编号 ${r.body.params!.ref}）`);
    expect(r.body.error).not.toContain("tracks");
  });

  it("程序失败：只说程序名和退出码，不带路径和它打印的东西", async () => {
    const r = await call("/api/test/program");
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: "sh 没有正常结束（退出码 3）", code: "errors.programFailed", params: { program: "sh", code: 3 } });
  });

  it("还没换成词条的中文报错：原话照回，400", async () => {
    const r = await call("/api/test/legacy");
    expect(r).toEqual({ status: 400, body: { error: "这个项目已经删掉了" } });
  });
});

describe("app.ts 自己的报错（第 3 步第一笔）", () => {
  it("不是从应用发的写请求：403 errors.notFromApp；没找到：404，英文页面回英文", async () => {
    const r = await app.request("/api/projects", { method: "POST", headers: { host: "127.0.0.1", "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: "这个请求不是从应用里发出的，没有执行", code: "errors.notFromApp" });
    expect(await call("/api/projects/prj_none", { method: "DELETE" })).toEqual({ status: 404, body: { error: "这个项目已经不在了", code: "errors.projectMissing" } });
    expect(await call("/api/library/file?id=nope", { headers: { "x-aicut-lang": "en" } })).toEqual({ status: 404, body: { error: "That item no longer exists", code: "errors.notFound" } });
    expect((await call("/api/projects/prj_none/reveal", { method: "POST", body: JSON.stringify({ target: "exports" }) })).body.code).toBe("errors.noExportsYet");
  });

  it("工具调用失败：页面拿到一句人话和 code，不带程序输出；AI 还拿到程序说的话", async () => {
    const asPage = await call("/api/tools/test_program_fails", { method: "POST", body: "{}", headers: { "x-aicut-surface": "app", "x-aicut-author": "user" } });
    expect(asPage.body).toEqual({ ok: false, error: "sh 没有正常结束（退出码 4）", code: "errors.programFailed", params: { program: "sh", code: 4 } });
    const asAi = await call("/api/tools/test_program_fails", { method: "POST", body: "{}", headers: { "x-aicut-author": "codex" } });
    expect(asAi.body).toMatchObject({ ok: false, error: "sh 没有正常结束（退出码 4）", detail: expect.stringContaining("moov atom not found") });
  });
});

describe("项目和任务的报错（第 3 步第 1 组）", () => {
  it("项目不在、没有可撤销的：带状态码和 code；中文的说法和以前一字不差（别处按这句话认）", async () => {
    expect(await call("/api/projects/prj_none")).toEqual({ status: 404, body: { error: "项目不存在：prj_none", code: "errors.projectNotFound", params: { id: "prj_none" } } });
    const made = (await call("/api/projects", { method: "POST", body: JSON.stringify({ name: "撤销" }) })).body as unknown as { id: string };
    expect(await call(`/api/projects/${made.id}/undo`, { method: "POST", body: "{}" })).toEqual({ status: 409, body: { error: "没有可以撤销的操作", code: "errors.nothingToUndo" } });
    expect((await call(`/api/projects/${made.id}/undo`, { method: "POST", body: "{}", headers: { "x-aicut-lang": "en" } })).body.error).toBe("Nothing to undo");
  });

  it("任务：没有这个任务 404；少了 topic 是坏请求", async () => {
    expect(await call("/api/tasks/job_nope/retry", { method: "POST", body: "{}" })).toEqual({ status: 404, body: { error: "任务不存在", code: "errors.taskMissing" } });
    expect(await call("/api/tasks/job_nope/cancel", { method: "POST", body: "{}" })).toMatchObject({ status: 404, body: { code: "errors.taskMissing" } });
    expect(await call("/api/tasks")).toMatchObject({ status: 400, body: { code: "errors.badRequest" } });
  });
});

describe("素材和导出的报错", () => {
  it("不支持的文件、空时间线、要打开的文件不在了：各有 key，中文说法照旧", async () => {
    const unsupported = await probe("/tmp/说明.docx", "footage").then(() => null, (e: unknown) => e as AppError);
    expect(unsupported).toMatchObject({ key: "errors.unsupportedFile", params: { name: "说明.docx" }, message: "不支持的文件类型：说明.docx" });
    const empty = await renderProject({ ...createProject("空"), id: "prj_empty" }, { quality: "preview", output: "/tmp/never.mp4" }).then(() => null, (e: unknown) => e as AppError);
    expect(empty).toMatchObject({ key: "errors.timelineEmpty", message: "时间线是空的，没有可导出的内容" });
    expect(await call("/api/reveal", { method: "POST", body: JSON.stringify({ path: "/tmp/没有这个文件.mp4" }) })).toEqual({ status: 404, body: { error: "这个文件已经不在了", code: "errors.fileMissing" } });
  });
});

describe("自带 Key 的报错", () => {
  it("VendorError 留着自己的 code（页面按它判断），另外带词条；人看到的说法按语言走", async () => {
    const e = await keysCall("GET", "/v1/nothing-here").then(() => null, (x: unknown) => x as Error & { code: string });
    expect(e).toMatchObject({ code: "not_supported", status: 404, message: "这个功能还不能用自己的 Key", words: { key: "errors.keysNotOwnKey" } });
    expect(userText(e, "en")).toBe("This feature can't use your own Key yet");
  });
});

describe("路由自己说不（refuse）", () => {
  it("没有 onError 的 app 上也一样：页面语言的一句、code、参数；extra 可以换掉 code（页面已经认的旧代号）", async () => {
    const bare = new Hono();
    bare.get("/no", (c) => refuse(c, "errors.taskEnded", 404));
    bare.get("/busy", (c) => refuse(c, "errors.noCover", 409, undefined, { code: "talk_running", job: { id: "j1" } }));
    const no = await bare.request("/no", { headers: { "x-aicut-lang": "en" } });
    expect({ status: no.status, body: await no.json() }).toEqual({ status: 404, body: { error: "This task ended a while ago", code: "errors.taskEnded" } });
    const busy = await bare.request("/busy");
    expect(await busy.json()).toEqual({ error: "没有封面", code: "talk_running", job: { id: "j1" } });
  });
});

describe("日志", () => {
  it("每种错都记一行；没料到的错记堆栈，编号和人看到的一样；坏请求记哪个字段不对", () => {
    const boom = errorReply(new TypeError("x is undefined"), "zh", "GET /api/a", log);
    expect(logged[0]).toContain(`编号 ${boom.body.params!.ref}`);
    expect(logged[0]).toMatch(/TypeError: x is undefined\n\s+at /);
    const parsed = z.object({ aspect: z.enum(["16:9"]) }).safeParse({ aspect: "7:5" });
    errorReply(parsed.error, "zh", "POST /api/projects", log);
    expect(logged[1]).toMatch(/^\[接口出错\] POST \/api\/projects 400 errors\.badRequest：aspect：/);
    errorReply(new AppError("errors.programFailed", { program: "FFmpeg", code: 1 }, { detail: "/opt/ffmpeg 退出码 1: moov atom not found" }), "zh", "POST /api/b", log);
    expect(logged[2]).toContain("moov atom not found");
  });

  it("磁盘满了（哪个程序说的都算）：errors.diskFull，507", () => {
    const r = errorReply(new AppError("errors.programFailed", { program: "FFmpeg", code: 1 }, { detail: "ffmpeg 退出码 1: Error writing trailer: No space left on device" }), "en", "POST /x", log);
    // an AppError keeps its own key: the disk check is for errors that have none
    expect(r.body.code).toBe("errors.programFailed");
    const raw = errorReply(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }), "zh", "POST /x", log);
    expect(raw).toEqual({ status: 507, body: { error: "磁盘空间不够了，清出一些空间后再试", code: "errors.diskFull" } });
  });
});

describe("AppError 本身", () => {
  it("message 给日志和代码看（有 detail 就是 detail），人看的从 key 来；语言跟设置走", async () => {
    const e = (await run("/bin/sh", ["-c", "echo 'stderr 里的话' >&2; exit 2"]).then(() => null, (x: unknown) => x)) as AppError;
    expect(e).toBeInstanceOf(AppError);
    expect(e.message).toMatch(/^\/bin\/sh 退出码 2: stderr 里的话/);
    expect(userText(e)).toBe("sh 没有正常结束（退出码 2）");
    setLangPref("en");
    expect(userText(e)).toBe("sh stopped with an error (exit code 2)");
    expect(new AppError("errors.badRequest").message).toBe("This request wasn't valid, so nothing was done");
    expect(new AppError("errors.badRequest", { status: 422 }).status).toBe(422);
  });

  it("设置是「跟系统」时读 Mac 的首选语言（读不到就看系统地区）", async () => {
    expect(await learnSystemLang()).toMatch(/^(zh|en)$/);
  });

  it("页面的语言优先于设置；伪语言原样查表（还没进表的一眼看得出）；没说就跟设置", () => {
    setLangPref("en");
    expect(requestLang("zh")).toBe("zh");
    expect(requestLang(undefined)).toBe("en");
    expect(requestLang("pseudo")).toBe("pseudo");
    expect(userText(new AppError("errors.badRequest"), requestLang("pseudo"))).not.toBe("This request wasn't valid, so nothing was done");
    expect(userText(new Error("还没进表的中文"), requestLang("pseudo"))).toBe("还没进表的中文");
  });

  it("任务失败：任务上写的是程序名和退出码，日志里有完整的 stderr", async () => {
    const write = spy.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const runner = new TaskRunner();
      runner.define<undefined, void>("probe", { run: async () => { await run("/bin/sh", ["-c", "echo '/Volumes/素材/a.mov: moov atom not found' >&2; exit 1"]); } });
      const t = runner.start("probe", { topic: "t", label: "读素材", input: undefined });
      const done = await runner.wait(t.id, 5000);
      expect(done).toMatchObject({ status: "error", message: "sh 没有正常结束（退出码 1）" });
      expect(write.mock.calls.map((c) => String(c[0])).join("")).toMatch(/\[任务出错\] probe「读素材」：\/bin\/sh 退出码 1: \/Volumes\/素材\/a\.mov: moov atom not found/);
    } finally {
      write.mockRestore();
    }
  });
});
