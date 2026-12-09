/**
 * Today's violations of the architecture rules (tests/arch-*.test.ts), recorded 2026-11-13 by 服务端底座与约束.
 *
 * 棘轮：新的违规让测试失败；修掉一处，就在同一笔提交里把这里调低（`ARCH_REPORT=1 pnpm vitest run tests/arch-`
 * 会列出已经修好、可以删掉的条目）。不要往这里加新条目来让测试通过——要加，先在改动说明里讲清楚为什么。
 */

/** src/web 对 src/server 按值引用（应只用 import type）。要挪进 core 的东西见每条后的说明。 */
export const WEB_VALUE_SERVER: Record<string, string> = {
  "src/web/canvas/CanvasView.tsx -> src/server/canvas/ask.ts": "spentIn：纯函数，挪到 src/core/canvas/",
  "src/web/voices/CloneForm.tsx -> src/server/voices/types.ts": "CONSENT_TEXT：常量，挪到 src/core/voices/（新目录）",
  "src/web/voices/Recorder.tsx -> src/server/voices/read-aloud.ts": "READ_ALOUD、RECORDING_TIPS：常量，同上",
  "src/web/voices/api.ts -> src/server/voices/types.ts": "refOf：纯函数，同上",
  "src/web/voices/clone-vendors.ts -> src/server/voices/types.ts": "baseLang：纯函数，同上（CloneVendor 是类型，可留 import type）",
};

/** src/server 引了工作台（注册表 src/server/workbenches.ts 除外）。工作台模块化时解开 */
export const SERVER_TO_WORKBENCH: Record<string, string> = {
};

/** 剪辑台的界面引了工作台（App.tsx 挂工作台页面除外） */
export const WEB_TO_WORKBENCH: Record<string, string> = {
};

/**
 * 可装卸的模块（包装台、多语言台、切片台、混剪台）直接引了剪辑台的文件：每个「模块 -> 文件」一条（2026-11-13 记的）。
 * 模块只该引 src/core、共享界面（src/web/components|lib|ui）和 src/workbenches/define.ts；服务端的能力以后从模块接口
 * src/server/module-api.ts 拿，网页的跳转从 src/web/module-api.ts 拿，迁一处删一条。
 */
export const MODULE_REACH: string[] = [
];

/** 除 ProjectStore 外直接写 project.json 的地方：都是给渲染临时造一个隐藏项目（样片、改动片段），不进撤销历史 */
export const PROJECT_JSON_WRITES: Record<string, string> = {
  "src/server/agent-flow.ts:92": "样片：裁出一段写成隐藏项目再渲染。应改成 store.create(project) 一类的入口",
  "src/server/change-review.ts:189": "改动片段：同上",
  "src/server/change-review.ts:207": "改动片段所在的隐藏项目：同上",
};

/** 超过 800 行的文件（只记名单，不卡行数；拆到 800 以内就从这里删掉） */
export const OVERSIZED: string[] = [
  "src/core/storyboard/model.ts",
  "src/jianying/draft.ts",
  "private/workbenches/localize/engine/engine.ts",
];

/** 没写原因的 `.catch(() => {})` 和空 `catch {}`，按文件计数。新写的要在同一行、上一行或块里写一句为什么可以不管 */
export const SILENT_CATCHES: Record<string, number> = {
  "src/core/motion/runtime.ts": 10,
  "src/desktop/main.cjs": 1,
  "src/jianying/draft.ts": 3,
  "src/mcp/index.ts": 1,
  "src/server/agent-flow.ts": 5,
  "src/server/agent-models.ts": 4,
  "src/server/agent.ts": 5,
  "src/server/brand/reference.ts": 2,
  "src/server/brand/store.ts": 1,
  "src/server/canvas/assets.ts": 1,
  "src/server/canvas/generate.ts": 3,
  "src/server/canvas/mine.ts": 1,
  "src/server/canvas/paste.ts": 2,
  "src/server/canvas/use.ts": 1,
  "src/server/caption-overlay.ts": 2,
  "src/server/change-review.ts": 8,
  "src/server/chat-files.ts": 1,
  "src/server/checkup/bed.ts": 1,
  "src/server/checkup/index.ts": 1,
  "src/server/composition/import.ts": 1,
  "src/server/enhance/index.ts": 2,
  "src/server/enhance/vision.ts": 1,
  "src/server/exports.ts": 1,
  "src/server/fieldnotes/importer.ts": 1,
  "src/server/fieldnotes/service.ts": 2,
  "src/server/files.ts": 1,
  "src/server/generate/approve.ts": 1,
  "src/server/generate/board-check.ts": 1,
  "src/server/generate/client.ts": 6,
  "src/server/generate/routes.ts": 4,
  "src/server/generate/runner.ts": 1,
  "src/server/index.ts": 1,
  "src/server/keys/store.ts": 1,
  "src/server/keys/tasks.ts": 1,
  "src/server/keys/vendors/dashscope.ts": 1,
  "src/server/keys/vendors/minimax.ts": 4,
  "src/server/media.ts": 1,
  "src/server/motion/craft.ts": 1,
  "src/server/motion/motion-log.ts": 1,
  "src/server/motion/render-motion.cjs": 1,
  "src/server/motion/tools.ts": 2,
  "src/server/motion/vibe-shot.ts": 1,
  "src/server/music/kind.ts": 2,
  "src/server/platform.ts": 3,
  "src/server/project-strip.ts": 1,
  "src/server/proofread.ts": 1,
  "src/server/readings.ts": 1,
  "src/server/runtimes.ts": 4,
  "src/server/services.ts": 3,
  "src/server/skills/blender/index.ts": 2,
  "src/server/skills/index.ts": 1,
  "src/server/skills/library.ts": 2,
  "src/server/sound/add.ts": 2,
  "src/server/store.ts": 1,
  "src/server/visuals/behind.ts": 1,
  "src/server/visuals/broll.ts": 1,
  "src/server/visuals/exports.ts": 1,
  "src/server/visuals/routes.ts": 2,
  "src/server/visuals/scene.ts": 1,
  "src/server/visuals/talking-task.ts": 1,
  "src/server/voices/toolkit.ts": 1,
  "src/web/App.tsx": 1,
  "src/web/canvas/CanvasView.tsx": 2,
  "src/web/components/ExportDialog.tsx": 1,
  "src/web/components/HistoryPopover.tsx": 1,
  "src/web/components/SettingsDialog.tsx": 3,
  "src/web/generate/hooks.ts": 1,
  "src/web/keys/MyKeys.tsx": 2,
  "src/web/lib/store.ts": 4,
  "src/web/onboarding/Onboarding.tsx": 2,
  "src/web/panels/ChangeReview.tsx": 1,
  "src/web/panels/ChatActivity.tsx": 1,
  "src/web/panels/ChatAttachments.tsx": 1,
  "src/web/panels/ChatPanel.tsx": 3,
  "src/web/panels/TranscriptPanel.tsx": 1,
  "src/web/preview/BrollPicker.tsx": 2,
  "src/web/preview/LiveGraphic.tsx": 1,
  "src/web/preview/MediaLayer.tsx": 1,
  "src/web/preview/boost.ts": 1,
  "src/web/scenes/SceneChip.tsx": 1,
  "src/web/scenes/ScenePicker.tsx": 1,
  "src/web/skills/SkillsPage.tsx": 1,
  "src/web/skills/mention-items.ts": 1,
  "src/web/storyboard/DirCard.tsx": 1,
  "src/web/storyboard/ui.tsx": 1,
  "src/web/timeline/ClipView.tsx": 1,
  "src/web/voices/Recorder.tsx": 1,
  "src/web/window-gate.ts": 1,
  "private/workbenches/clips/jobs.ts": 7,
  "private/workbenches/clips/server.ts": 1,
  "private/workbenches/clips/store.ts": 1,
  "private/workbenches/clips/web/Theater.tsx": 3,
  "private/workbenches/clips/web/api.ts": 1,
  "private/workbenches/clips/web/hooks.ts": 2,
  "private/workbenches/clips/web/index.tsx": 2,
  "private/workbenches/clips/web/media.tsx": 1,
  "private/workbenches/clips/web/steps/ClipSettings.tsx": 1,
  "private/workbenches/clips/web/steps/SampleStep.tsx": 1,
  "private/workbenches/localize/engine/draft.ts": 1,
  "private/workbenches/localize/engine/engine.ts": 5,
  "private/workbenches/localize/engine/storage.ts": 2,
  "private/workbenches/localize/server.ts": 1,
  "private/workbenches/localize/web/panels/VoicePicker.tsx": 1,
  "private/workbenches/localize/web/store.ts": 1,
  "private/workbenches/package/routes.ts": 1,
  "private/workbenches/remix/backend/analyze.ts": 1,
  "private/workbenches/remix/backend/pipeline.ts": 7,
  "private/workbenches/remix/backend/sessions.ts": 2,
  "private/workbenches/remix/backend/voice.ts": 1,
  "private/workbenches/remix/web/ResultsStep.tsx": 1,
  "private/workbenches/remix/web/ShotPreview.tsx": 1,
  "private/workbenches/remix/web/index.tsx": 1,
  "src/workbenches/storyboard/film.ts": 2,
  "src/workbenches/storyboard/place.ts": 1,
};

/**
 * 不经 src/server/base/json-file.ts 写 JSON 的地方，按文件计数（2026-11-13：63 个文件 94 处）。迁一处调低一处。
 * jianying/draft.ts 写的是剪映草稿自己的格式、各 usage.jsonl 是追加日志，迁不迁另说，先留在这里。
 */
export const JSON_WRITES: Record<string, number> = {
  "src/jianying/draft.ts": 8,
  "src/server/agent-flow.ts": 2,
  "src/server/agent-models.ts": 1,
  "src/server/audio-gen.ts": 1,
  "src/server/brand/reference.ts": 1,
  "src/server/brand/store.ts": 1,
  "src/server/canvas/mine.ts": 1,
  "src/server/canvas/specs.ts": 1,
  "src/server/caption-overlay.ts": 2,
  "src/server/change-review.ts": 4,
  "src/server/chat-files.ts": 1,
  // chat.json, moved here from agent.ts (written whole through writeAtomic; its shape is checked on reading)
  "src/server/chat-store.ts": 1,
  "src/server/checkup/bed.ts": 1,
  "src/server/checkup/ledger.ts": 1,
  "src/server/checkup/measure.ts": 1,
  "src/server/checkup/sound.ts": 1,
  "src/server/composition/render.ts": 1,
  "src/server/dev-cache.ts": 1,
  "src/server/enhance/index.ts": 3,
  "src/server/enhance/sounds.ts": 1,
  "src/server/fieldnotes/graphics.ts": 1,
  "src/server/generate/board.ts": 1,
  "src/server/generate/center.ts": 1,
  "src/server/generate/client.ts": 3,
  "src/server/graphics.ts": 1,
  "src/server/keys/store.ts": 1,
  "src/server/keys/tasks.ts": 1,
  "src/server/media.ts": 1,
  "src/server/motion/bench.ts": 1,
  "src/server/motion/craft.ts": 5,
  "src/server/motion/film.ts": 2,
  "src/server/motion/film3.ts": 3,
  "src/server/motion/motion-log.ts": 1,
  "src/server/motion/renderer.ts": 3,
  "src/server/motion/shot.ts": 1,
  "src/server/motion/vibe-shot.ts": 2,
  "src/server/motion/voice.ts": 1,
  "src/server/music/analyze.ts": 1,
  "src/server/music/library.ts": 1,
  "src/server/parity/report.ts": 1,
  "src/server/progressbar/bake.ts": 1,
  "src/server/proofread.ts": 1,
  "src/server/readings.ts": 1,
  "src/server/skills/blender/index.ts": 1,
  "src/server/skills/library.ts": 1,
  "src/server/sound/state.ts": 1,
  "src/server/store.ts": 2,
  "src/server/structured.ts": 1,
  "src/server/usage.ts": 2,
  "src/server/visuals/settings.ts": 1,
  "src/server/visuals/talking-task.ts": 1,
  "src/server/voices/files.ts": 1,
  "src/server/voices/index.ts": 1,
  "private/workbenches/clips/jobs.ts": 2,
  "private/workbenches/clips/media.ts": 2,
  "private/workbenches/clips/store.ts": 2,
  "private/workbenches/localize/engine/storage.ts": 1,
  "private/workbenches/remix/backend/analyze.ts": 1,
  "private/workbenches/remix/backend/pipeline.ts": 1,
  "private/workbenches/remix/backend/sessions.ts": 1,
  "src/workbenches/storyboard/steplog.ts": 1,
  "src/workbenches/storyboard/timings.ts": 1,
};

/**
 * JSON written straight onto its final file (not a temporary name renamed into place): a write cut short leaves half a
 * file (chat.json at 0 bytes). Only fewer. The ones left, and why they may stay for now:
 * - files a renderer or helper reads once, written fresh for every run (audio-gen, caption-overlay's job, checkup/measure,
 *   composition/render, fieldnotes/graphics, graphics, motion/renderer ×3, progressbar/bake, skills/blender, structured's schema);
 * - media.ts: `out` is the cache's temporary name, renamed by cached();
 * - voices/index.ts: a marker whose presence is what counts, not its content;
 * - motion/bench.ts, parity/report.ts: developer tools;
 * - src/jianying/draft.ts: the draft is written into a staging folder and moved in whole (tests/jianying-draft-atomic.test.ts);
 * - workbench modules (clips, remix, storyboard): their own code, listed for review.
 */
export const PLAIN_JSON_WRITES: Record<string, number> = {
  "src/jianying/draft.ts": 7,
  "src/server/audio-gen.ts": 1,
  "src/server/caption-overlay.ts": 1,
  "src/server/checkup/measure.ts": 1,
  "src/server/composition/render.ts": 1,
  "src/server/fieldnotes/graphics.ts": 1,
  "src/server/graphics.ts": 1,
  "src/server/media.ts": 1,
  "src/server/motion/bench.ts": 1,
  "src/server/motion/renderer.ts": 3,
  "src/server/parity/report.ts": 1,
  "src/server/progressbar/bake.ts": 1,
  "src/server/skills/blender/index.ts": 1,
  "src/server/structured.ts": 1,
  "src/server/voices/index.ts": 1,
  "private/workbenches/clips/jobs.ts": 2,
  "private/workbenches/clips/media.ts": 1,
  "private/workbenches/remix/backend/pipeline.ts": 1,
  "src/workbenches/storyboard/timings.ts": 1,
};

/**
 * Writes by hand through a temporary file and a rename, outside src/server/base (tests/arch-json.test.ts): the app's
 * one way is writeAtomic in src/server/base/json-file.ts. Only fewer. What is left:
 * - src/server/delivery.ts, src/server/voices/recordings.ts: not that (a marker inside a .part folder; a recording
 *   that came in, put under a temporary name before it is checked);
 * - src/workbenches/localize: its own atomicJson, until S3 hands the 多语言台 over;
 * - clips, remix: the modules' own code, changes go to them as patches.
 */
export const HAND_ATOMIC_WRITES: Record<string, number> = {
  "src/server/delivery.ts": 1,
  "src/server/voices/recordings.ts": 1,
  "private/workbenches/clips/media.ts": 1,
  "private/workbenches/clips/store.ts": 2,
  "private/workbenches/localize/engine/storage.ts": 1,
  "private/workbenches/remix/backend/analyze.ts": 1,
  "private/workbenches/remix/backend/sessions.ts": 1,
};
