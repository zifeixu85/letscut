/**
 * What a workbench module may use from the app's server. A module's server
 * code imports from here, from src/core/**, and from its own folder, nothing else (tests/arch-modules.test.ts).
 *
 * For now these are the app's own functions, gathered from where they live: the names a module used before are the
 * names here, so moving an import is the only change. Grouped by what a workbench needs. Entries marked 「以后收窄」
 * hand a module a raw path or a low-level tool; they stay until the modules no longer need them, then go.
 *
 * Adding to this file is a decision about the open-source boundary: a pro module may only rely on what is here.
 * Tell 服务端底座 before adding.
 */

// ── 注册：路由、AI 工具、自己的数据目录、打开页面 ──
export { registerTool, callTool } from "./tools.ts";
export { workbenchDir, workbenchUrl, browserHandoff } from "./workbenches.ts";
// a module's own records in its data folder: one JSON file each, written whole and checked (tests/arch-json.test.ts)
export { jsonFile } from "./base/json-file.ts";
// any other file written whole (a temporary file, then a rename), and a lock for a read-change-write of a file
export { writeAtomic, withFileLock } from "./base/json-file.ts";
export type { JsonFile } from "./base/json-file.ts";
export { readSettings, emphasisFor } from "./services.ts";
export type { Services, Job } from "./services.ts";
export type { ProjectStore } from "./store.ts";
export { fromWindow, windowOnly } from "./window-gate.ts";

// ── 后台任务和实时推送 ──
export { defineKinds, tasksOf } from "./base/tasks/kinds.ts";
export type { TaskRunner } from "./base/tasks/runner.ts";
// the shapes the page shares too live in src/core/tasks.ts: a file used by a module's server part and its page imports them from there
export { FINISHED, INTERRUPTED_TEXT } from "../core/tasks.ts";
export type { TaskPart, TaskStage, TaskStatus, TaskView } from "../core/tasks.ts";
export type { TaskContext } from "./base/tasks/types.ts";
export { live } from "./base/live.ts";

// ── 素材：读信息、波形、缩略图、扫描文件夹、移到废纸篓 ──
export { probe, mediaKind, peaks, poster, filmstrip, scanMedia, speechWav } from "./media.ts";
export { moveToTrash } from "./files.ts";

// ── 识别（本机语音转文字）和声音分析 ──
export { transcribe, asrAvailable, parseWhisper } from "./asr.ts";
export { soundEvents, soundMix, soundWindows, SOUND_NAMES } from "./enhance/sounds.ts";

// ── AI：结构化调用（本机 Codex / Claude） ──
export { runStructured } from "./structured.ts";

// ── 渲染、质检、导出、交付 ──
export { renderProject, qaCheck } from "./render.ts";
export { renderGraphic, rendererCommand } from "./graphics.ts";
export { renderCaptionOverlay } from "./caption-overlay.ts";
export { exportJianying } from "./exports.ts";
export { deliverFolder, exportFolder } from "./delivery.ts";
export { suggestCover } from "./cover-suggest.ts";
export { coverBurnedBar } from "./progressbar/cover.ts";

// ── 记账（项目的「AI 消耗」） ──
export { readUsage, recordUsage, summarize } from "./usage.ts";
export type { SpendLine, UsageEntry, UsageSummary } from "./usage.ts";

// ── 配音 ──
export { quoteSpeak, speak, voiceSetup } from "./voice.ts";
export type { Spoken } from "./voice.ts";
export { Voices, CONSENT_TEXT } from "./voices/hub.ts";
export { sharedVoices } from "./voices/index.ts";
export { speakLine, voiceEntry } from "./voices/lines.ts";
export type { LineHow } from "./voices/lines.ts";
export { receive, registerVoiceRoutes } from "./voices/routes.ts";
export { refOf } from "./voices/types.ts";
export type { VoiceProvider, VoiceProviderId } from "./voices/types.ts";

// ── 画面（包装台用：画中画、素材画面、主体、场景） ──
export { registerVisuals } from "./visuals/index.ts";
export { AvatarInput, footageAsset, prepareAvatar } from "./visuals/actions.ts";
export type { FootageSource } from "./visuals/actions.ts";
export { visualAsset } from "./visuals/assets.ts";
export { measureBehind } from "./visuals/behind.ts";
export { BrollQuery, searchBroll } from "./visuals/broll.ts";
export type { BrollCandidate } from "./visuals/broll.ts";
export { pictureAt } from "./visuals/scene.ts";
export { detectSubjects, focusOps } from "./visuals/subject.ts";

// ── 剪映草稿（只读已有草稿） ──
export { listDrafts } from "../jianying/draft.ts";
export { readDraftJson } from "../jianying/codec.ts";

// ── 以后收窄：原始路径和底层工具 ──
export { DATA_ROOT, EXPORTS_DIR, JIANYING_DRAFTS, PROJECTS_DIR, WEB_DIST, WHISPER_DIR } from "./config.ts";
export { FFMPEG, FFPROBE } from "./media.ts";
export { run } from "./process.ts";
// a module that starts a program itself (a stream it reads as it comes): started this way it is ended with the server
export { spawnTracked } from "./process.ts";
export { resolveBinary } from "./runtimes.ts";
// what differs between macOS and Windows: opening a file or folder, showing one in its folder, a program's file name
export { localAbsolutePath, openPath, revealPath } from "./base/os.ts";
export { assertOnThisComputer, requestPath } from "./base/request-path.ts";
export { exe } from "./media-tools.ts";
