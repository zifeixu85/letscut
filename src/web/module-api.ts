/**
 * What a workbench module's page may use from the app's web code, besides src/web/components, src/web/lib, src/web/ui
 * and src/core. The pieces only 包装台 uses (the editor's preview widgets and
 * their styles) are in module-api-visuals.ts, so other workbenches' pages do not load them.
 *
 * Gathered from where they live, under the names modules already use. Tell 服务端底座 before adding.
 */

// ── 跳转：回首页、打开项目、打开另一个工作台 ──
export { navigate, openWorkbench } from "./App.tsx";

// ── 字幕和文字的预览层 ──
export { CaptionLayer, TextLayer } from "./captions/CaptionView.tsx";

// ── 配音：选声音、声音中心 ──
export { VoicePicker, VoiceHubExtras, forgetVoices, refOf } from "./voices/index.ts";
export type { VoiceInfo } from "../server/voices/types.ts";
export type { Recording, RecordingCheck } from "../server/voices/recordings.ts";

// ── 后台任务（页面上显示的形状；和服务端共用，在 src/core/tasks.ts） ──
export { FINISHED, INTERRUPTED_TEXT } from "../core/tasks.ts";
export type { TaskPart, TaskStage, TaskStatus, TaskView } from "../core/tasks.ts";
