import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { AppError } from "../base/app-error.ts";
import { jsonFile } from "../base/json-file.ts";
import { DATA_ROOT } from "../config.ts";
import { live } from "../base/live.ts";
import type { Services } from "../services.ts";
import { windowOnly } from "../window-gate.ts";
import { PRODUCT } from "../../core/product.ts";
import { Draft } from "../../core/recording/screen.ts";
import {
  cancelScreenRecording, pauseScreenRecording, recordingState, requestPermission, resumeScreenRecording, RECORDING_TOPIC,
  screenPermissions, screenSources, startScreenRecording, stopScreenRecording, type ScreenChoice,
} from "./screen.ts";

/**
 * 手动录屏的接口（/api/recording/screen/…）。悬浮条、工作台页面和 AI 看同一份「这次要录什么」（草稿），
 * 谁改了都推给主题 RECORDING_TOPIC：{ type: "draft", draft } 和 { type: "recording", state }。
 * 开始录、弹系统权限询问只认本应用窗口发来的请求：录屏幕是敏感的事，AI 只能把选项摆好，由人按录制。
 */

export { Draft } from "../../core/recording/screen.ts";

// kept with the 录屏 workbench's own data (the folder workbenchDir("record") gives; not imported: that pulls in the workbench registry)
const draftFile = jsonFile({ path: () => join(DATA_ROOT, "workbenches", "record", "draft.json"), schema: Draft, fallback: () => Draft.parse({}) });

export const readDraft = (): Promise<Draft> => draftFile.read();

/** 改草稿（只改给了的字段），推给悬浮条 */
export async function updateDraft(patch: Partial<Draft>): Promise<Draft> {
  const next = await draftFile.update((cur) => Draft.parse({ ...cur, ...patch }));
  live.publish(RECORDING_TOPIC, { type: "draft", draft: next });
  return next;
}

/** 不入镜的应用：本应用自己（安装版和开发时的 Electron） */
export const OWN_BUNDLES = [PRODUCT.appId, "com.github.Electron"];

/** how many manual screen recordings a project folder holds (recordings/rec_* with a meta.json; 录网页 files are not counted) */
function screenRecordings(dir: string): number {
  const at = join(dir, "recordings");
  if (!existsSync(at)) return 0;
  return readdirSync(at, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.startsWith("rec_") && existsSync(join(at, d.name, "meta.json"))).length;
}

const Kind = z.object({ kind: z.enum(["screen", "camera", "microphone", "input"]) });
const Start = z.object({ projectId: z.string().optional() });

export function registerScreenRecordingRoutes(app: Hono, services: Services): void {
  const base = "/api/recording/screen";
  app.get(base, async (c) => c.json({ state: recordingState(), draft: await readDraft() }));
  // the 录屏 home page's 最近的录制: projects that hold a manual screen recording, newest first
  app.get(`${base}/recent`, async (c) => {
    const all = await services.store.list();
    const rows = all.map((p) => ({ ...p, recordings: screenRecordings(services.store.projectDir(p.id)) })).filter((p) => p.recordings > 0);
    return c.json(rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 24));
  });
  app.get(`${base}/permissions`, async (c) => c.json(await screenPermissions()));
  app.get(`${base}/sources`, async (c) => c.json(await screenSources()));
  app.post(`${base}/permissions/request`, async (c) => {
    const gate = windowOnly(c);
    if (gate) return gate;
    const { kind } = Kind.parse(await c.req.json().catch(() => ({})));
    return c.json({ granted: await requestPermission(kind) });
  });
  app.put(`${base}/draft`, async (c) => {
    // only the fields the request names: a partial schema still fills in each field's default
    const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = Draft.partial().parse(raw) as Record<string, unknown>;
    return c.json(await updateDraft(Object.fromEntries(Object.keys(raw).filter((k) => k in parsed).map((k) => [k, parsed[k]])) as Partial<Draft>));
  });
  app.post(`${base}/start`, async (c) => {
    const gate = windowOnly(c);
    if (gate) return gate;
    const { projectId } = Start.parse(await c.req.json().catch(() => ({})));
    const d = await readDraft();
    if (!d.source) throw new AppError("record.errors.noSource");
    const choice: ScreenChoice = { source: { kind: d.source.kind, id: d.source.id }, camera: d.camera, mic: d.mic, fps: d.fps };
    try {
      return c.json(await startScreenRecording(services, choice, { projectId, exclude: OWN_BUNDLES }));
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 409);
    }
  });
  const act = (name: string, fn: () => unknown) => app.post(`${base}/${name}`, async (c) => {
    try { return c.json(await fn()); } catch (e) { return c.json({ error: e instanceof Error ? e.message : String(e) }, 409); }
  });
  act("pause", pauseScreenRecording);
  act("resume", resumeScreenRecording);
  act("stop", stopScreenRecording);
  act("cancel", cancelScreenRecording);
}
